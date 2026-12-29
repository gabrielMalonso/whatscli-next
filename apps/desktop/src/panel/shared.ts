import type { Call } from '../bridge.ts';
import { parseText } from '../conversation/format.ts';
import type { Inline } from '../conversation/format.ts';
import { addressOf } from '../conversation/link.ts';
import { readMessages, reuse } from '../conversation/message.ts';
import type { Message } from '../conversation/message.ts';
import { record } from '../json.ts';
import { strange, text as string } from '../list/rows.ts';
import { safeText } from '../list/text.ts';
import { reasonOf } from './search.ts';

export type SharedKind = 'media' | 'documents' | 'links';

/** More than the tallest panel shows, so there is always something to scroll. */
const page = 60;

export type SharedView = {
  /** Newest first. */
  messages: readonly Message[];
  state: 'reading' | 'more' | 'done' | 'failed';
  problem: string | null;
};

/** The messages of a chat that have a photo or video, a document, or a link. It only reads. */
export class SharedMessages {
  private view: SharedView = { messages: [], state: 'reading', problem: null };
  private readonly listeners = new Set<() => void>();
  private readonly read: (before: string | null) => Promise<unknown>;
  private readonly jid: string;
  private lookup = 0;
  private before: string | null = null;
  private wanted = page;

  constructor(call: Call, account: string, jid: string, has: SharedKind) {
    this.jid = jid;
    this.read = (before) =>
      call(account, {
        command: 'messages',
        jid,
        limit: page,
        offset: 0,
        include: ['media-preview'],
        has,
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
  readonly refresh = (): void => void this.fill([], null);

  readonly more = (): void => {
    const { state, messages } = this.view;
    if (state !== 'more') return;
    this.wanted = messages.length + page;
    void this.fill(messages, this.before);
  };

  /** What is still on its way no longer counts. */
  readonly stop = (): void => void this.lookup++;

  private async fill(
    messages: readonly Message[],
    before: string | null,
  ): Promise<void> {
    const lookup = ++this.lookup;
    const again = !messages.length && this.view.messages.length > 0;
    this.show({ state: 'reading', problem: null });
    try {
      // One answer looks at a limited number of messages, so it can have few or none.
      do {
        const answer = await this.read(before);
        if (lookup !== this.lookup) return;
        if (Array.isArray(answer)) return this.fail(outdated);
        const data = record(answer);
        const next = string(data?.next);
        if (next !== null && next === before) return this.fail(strange);
        const known = new Set(messages.map(({ key }) => key));
        messages = [
          ...messages,
          ...readMessages(data?.messages, this.jid).filter(
            ({ key }) => !known.has(key),
          ),
        ];
        before = next;
        if (!again) this.show({ messages });
      } while (before !== null && messages.length < this.wanted);
      this.before = before;
      this.show({
        messages: reuse(this.view.messages, messages),
        state: before === null ? 'done' : 'more',
      });
    } catch (error) {
      if (lookup === this.lookup) this.fail(reasonOf(error));
    }
  }

  private fail(problem: string): void {
    this.show({ state: 'failed', problem });
  }
}

/** It ignores what is asked for, and gives every message. */
const outdated = 'Atualize o runtime desta conta para ver o que foi enviado.';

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
