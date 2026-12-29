import { isChange } from '../bridge.ts';
import type { BridgeEvent, Call } from '../bridge.ts';
import {
  kindOf,
  pageSize,
  readMessages,
  reuse,
} from '../conversation/message.ts';
import type { Message } from '../conversation/message.ts';
import type { ChatRow } from '../list/rows.ts';

/** How many messages show of a chat where none waits, or where nobody knows how many do. */
export const few = 5;
/** Reactions and the like take room in a page, and show nothing. */
const spare = 20;
/** The chats kept in memory, of every account. */
const most = 30;

/** What a chat shows without being opened: some messages, newest first. Never empty. */
export type Glance = readonly Message[];

type Chat = Pick<ChatRow, 'unread' | 'unreadMessages'>;

const waitsIn = ({ unread, unreadMessages }: Chat): number =>
  unread ? (unreadMessages?.count ?? 0) : 0;

/** The messages that wait, with what was sent between them, or else the last few. */
export function glanceOf(page: readonly Message[], chat: Chat): Glance | null {
  const shown = page.filter((message) => {
    const kind = kindOf(message);
    return kind === 'normal' || kind === 'waiting';
  });
  if (!shown.length) return null;
  const waits = waitsIn(chat);
  if (!waits) return shown.slice(0, few);
  const received = shown.filter(({ fromMe }) => !fromMe);
  const first = received[waits - 1];
  return first ? shown.slice(0, shown.indexOf(first) + 1) : shown;
}

type Kept = { page: readonly Message[]; version: number };

/**
 * The last messages of the chats that were looked at without being opened, in memory only. It
 * asks a runtime for nothing but `messages`, which reads what is stored there: it marks nothing,
 * tells nobody and asks the phone for nothing.
 */
export class Glances {
  private readonly call: Call;
  /** The one used longest ago first. */
  private readonly kept = new Map<string, Kept>();
  /** One more for each change of an account. */
  private readonly versions = new Map<string, number>();
  private readonly listeners = new Set<(account: string) => void>();

  constructor(call: Call) {
    this.call = call;
  }

  /** Hears of each account whose chats can have something else by now. */
  readonly subscribe = (listener: (account: string) => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  readonly receive = (event: BridgeEvent): void => {
    if (!isChange(event)) return;
    const { account } = event;
    this.versions.set(account, this.version(account) + 1);
    for (const listener of this.listeners) listener(account);
  };

  /** The account is no longer in the app. */
  forget(account: string): void {
    for (const key of this.kept.keys())
      if (key.startsWith(`${account} `)) this.kept.delete(key);
  }

  /**
   * The page in memory, for `glanceOf`, or undefined when it has to be read. Without a connection nothing can be
   * read, so what was there before is still shown, and null says that there is nothing.
   */
  known(
    account: string,
    connected: boolean,
    chat: ChatRow,
  ): readonly Message[] | null | undefined {
    const key = `${account} ${chat.jid}`;
    const kept = this.kept.get(key);
    if (!kept) return connected ? undefined : null;
    if (connected && kept.version !== this.version(account)) return undefined;
    this.keep(key, kept);
    return glanceOf(kept.page, chat) && kept.page;
  }

  async read(
    account: string,
    chat: ChatRow,
  ): Promise<readonly Message[] | null> {
    const { jid } = chat;
    const version = this.version(account);
    const answer = readMessages(
      await this.call(account, {
        command: 'messages',
        jid,
        limit: Math.min(pageSize, waitsIn(chat) + spare),
        offset: 0,
        include: ['media-preview'],
      }),
      jid,
    );
    const key = `${account} ${jid}`;
    const kept = this.kept.get(key);
    const page = reuse(kept?.page ?? [], answer);
    // One asked for later can be here already.
    if (!kept || kept.version <= version) this.keep(key, { page, version });
    return glanceOf(page, chat) && page;
  }

  private version(account: string): number {
    return this.versions.get(account) ?? 0;
  }

  private keep(key: string, kept: Kept): void {
    this.kept.delete(key);
    this.kept.set(key, kept);
    const [oldest] = this.kept.keys();
    if (this.kept.size > most) this.kept.delete(oldest!);
  }
}
