import type { Call } from '../bridge.ts';
import { parseText } from '../conversation/format.ts';
import type { Inline } from '../conversation/format.ts';
import { addressOf } from '../conversation/link.ts';
import { place, readMessages, reuse } from '../conversation/message.ts';
import type { Message } from '../conversation/message.ts';
import { record } from '../json.ts';
import { text as string } from '../list/rows.ts';
import { safeText } from '../list/text.ts';
import { inPlace } from '../media/look.ts';
import { reasonOf } from './search.ts';

export type SharedKind = 'media' | 'documents' | 'links';

const page = 60;

export type SharedView = {
  /** Newest first. */
  messages: readonly Message[];
  state: 'reading' | 'more' | 'done' | 'failed';
  problem: string | null;
};
type Page = { messages: readonly Message[]; next: string | null };

/** The messages of a chat that have a photo or video, a document, or a link. It only reads. */
export class SharedMessages {
  private view: SharedView = { messages: [], state: 'reading', problem: null };
  private readonly listeners = new Set<() => void>();
  private readonly ask: (before: string | null) => Promise<unknown>;
  private readonly jid: string;
  /** Changes when what is on its way no longer counts. */
  private turn = 0;
  private running = false;
  /** One at a time, so a busy chat never cuts a long reading short. */
  private readonly todo = new Set<'all' | 'top' | 'more'>();
  private before: string | null = null;
  private wanted: number;

  constructor(
    call: Call,
    account: string,
    jid: string,
    has: SharedKind,
    /** With so many it stops, until more are asked for. */
    enough = page,
  ) {
    this.jid = jid;
    this.wanted = enough;
    this.ask = (before) =>
      call(account, {
        command: 'messages',
        jid,
        limit: page,
        offset: 0,
        has,
        ...(has === 'media' && { include: ['media-preview'] }),
        ...(before !== null && { beforeId: before }),
      });
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  readonly snapshot = (): SharedView => this.view;

  private show(change: Partial<SharedView>): void {
    this.view = { ...this.view, ...change };
    for (const listener of this.listeners) listener();
  }

  /** From the newest again, as far as it had come. What is on screen stays until then. */
  readonly refresh = (): void => {
    this.show({ state: 'reading', problem: null });
    this.start('all');
  };

  /** Only the newest page: something arrived. */
  readonly arrived = (): void => this.start('top');

  readonly more = (): void => {
    const { state, messages } = this.view;
    if (state !== 'more') return;
    this.wanted = messages.length + page;
    this.show({ state: 'reading' });
    this.start('more');
  };

  /** What is still on its way no longer counts. */
  readonly stop = (): void => {
    this.turn++;
    this.running = false;
    this.todo.clear();
  };

  private start(what: 'all' | 'top' | 'more'): void {
    this.todo.add(what);
    if (!this.running) void this.run();
  }

  private async run(): Promise<void> {
    const { turn, todo } = this;
    const counts = () => turn === this.turn;
    this.running = true;
    try {
      while (counts() && todo.size) {
        if (todo.has('all')) {
          todo.clear();
          // With what arrived since, it is longer than what was asked for.
          this.wanted = Math.max(this.wanted, this.view.messages.length);
          await this.fill([], null, counts);
        } else if (todo.delete('top')) await this.top(counts);
        else {
          todo.clear();
          await this.fill(this.view.messages, this.before, counts);
        }
      }
    } catch (error) {
      if (!counts()) return;
      todo.clear();
      this.show({ state: 'failed', problem: reasonOf(error) });
    }
    if (counts()) this.running = false;
  }

  private async read(before: string | null): Promise<Page> {
    const answer = await this.ask(before);
    if (Array.isArray(answer)) throw outdated;
    const data = record(answer);
    const next = string(data?.next);
    if (next !== null && next === before) throw new Error('no way on');
    return { messages: readMessages(data?.messages, this.jid), next };
  }

  private async fill(
    messages: readonly Message[],
    before: string | null,
    counts: () => boolean,
  ): Promise<void> {
    const again = !messages.length && this.view.messages.length > 0;
    // One answer looks at a limited number of messages, so it can have few or none.
    do {
      const found = await this.read(before);
      if (!counts()) return;
      const known = new Set(messages.map(({ key }) => key));
      messages = [
        ...messages,
        ...found.messages.filter(({ key }) => !known.has(key)),
      ];
      before = found.next;
      if (!again) this.show({ messages });
    } while (before !== null && messages.length < this.wanted);
    this.before = before;
    this.show({
      messages: reuse(this.view.messages, messages),
      state: before === null ? 'done' : 'more',
    });
  }

  private async top(counts: () => boolean): Promise<void> {
    const found = await this.read(null);
    if (!counts()) return;
    const messages = place(this.view.messages, found.messages, true);
    // Without one in common, nobody knows what is between them.
    if (messages) this.show({ messages });
    else this.todo.add('all');
  }
}

/** It ignores what is asked for, and gives every message. */
const outdated = {
  code: 'SHARED_OUTDATED',
  message: 'Atualize o runtime desta conta para ver o que foi enviado.',
};

/** The addresses of the web in a message, each one once. */
export function linksOf({ text }: Message): string[] {
  const found = new Set<string>();
  const look = (nodes: readonly Inline[]): void => {
    for (const node of nodes) {
      if (typeof node === 'string') continue;
      if ('children' in node) look(node.children);
      else if (
        node.type === 'link' &&
        // One without http is not in this list on WhatsApp Web either, nor in the runtime's.
        !node.before &&
        addressOf(node.text) !== null
      )
        found.add(node.text);
    }
  };
  for (const block of parseText(safeText(text ?? '')))
    if (block.type === 'list') block.items.forEach(look);
    else if (block.type !== 'code') look(block.children);
  return [...found];
}

/** Whether the list of this kind has something to show of a message. */
export function carries(message: Message, kind: SharedKind): boolean {
  if (message.id === null || message.deletion) return false;
  if (kind === 'links') return linksOf(message).length > 0;
  const shows = inPlace(message);
  return kind === 'documents'
    ? shows === 'document'
    : shows === 'photo' || shows === 'video';
}

/** How much to read again after a change in the messages of the conversation, newest first. */
export function touched(
  before: readonly Message[],
  after: readonly Message[],
  kind: SharedKind,
): 'all' | 'top' | null {
  const gone = new Map(before.map((message) => [message.key, message]));
  const [newest, oldest] = [before[0], before.at(-1)].map(
    (message) => message?.timestamp ?? 0,
  ) as [number, number];
  let arrived = false;
  for (const message of after) {
    const old = gone.get(message.key);
    gone.delete(message.key);
    if (old === message) continue;
    const same =
      old?.deletion === message.deletion &&
      old.text === message.text &&
      old.contentType === message.contentType;
    if (same || !(carries(message, kind) || (old && carries(old, kind))))
      continue;
    const at = message.timestamp ?? 0;
    // Older ones were only loaded now.
    if (!old && at < oldest) continue;
    if (old || at < newest) return 'all';
    arrived = true;
  }
  if ([...gone.values()].some((message) => carries(message, kind)))
    return 'all';
  return arrived ? 'top' : null;
}
