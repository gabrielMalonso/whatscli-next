import { isOpen } from './opened.ts';
import type { Opened } from './opened.ts';
import type { Pages } from './pages.ts';
import type { Pending } from './pending.ts';
import type { ChatRow } from './rows.ts';
import type { Unsent } from './unsent.ts';

/** What the list tells of itself. */
type Around = {
  /** Those that it reads for itself, in the order in which they are believed. */
  lists: () => readonly Pages[];
  /** Whether it shows the ones left, and which chat is open there. */
  shown: () => boolean;
  opened: () => Opened | null;
};

/**
 * The chats of a list where something was written or recorded and did not go, wherever they are:
 * archived, or too old for the pages that the list reads.
 */
export class Left {
  /** Every chat, read down to those that no other list has. */
  readonly far: Pages;
  /** Those chats as last seen: one that is archived leaves a list before `far` has it. */
  private readonly seen = new Map<string, { chat: ChatRow; turn: number }>();
  /**
   * What the open chat was as it was opened, when it stood among those. It stays there until the
   * person goes on, or until something else moves it: nothing slides because of what is written.
   */
  private stood: { left: number; timestamp: number | null } | null = null;
  /** The list has the place of the open chat, so it is one that the person left. */
  aside = false;
  private readonly unsent: Unsent;
  private readonly pending: Pending;
  private readonly around: Around;

  constructor(
    unsent: Unsent,
    pending: Pending,
    around: Around,
    /** Every chat, read while this says so. */
    every: (wanted: () => boolean) => Pages,
  ) {
    this.unsent = unsent;
    this.pending = pending;
    this.around = around;
    this.far = every(() => around.shown() && this.missing.length > 0);
  }

  private get opened(): Opened | null {
    return this.aside ? null : this.around.opened();
  }

  /** True when it was not so before. */
  setAside(aside: boolean): boolean {
    if (aside === this.aside) return false;
    const opened = this.around.opened();
    const timestamp = (opened && this.near(opened.jid)?.timestamp) ?? null;
    if (aside) this.goOn(opened, null, null);
    this.aside = aside;
    if (!aside) this.goOn(null, opened, timestamp);
    return true;
  }

  /** What a list that is read says of a chat, or else what it was. */
  private near(jid: string): ChatRow | undefined {
    for (const { rows } of [...this.around.lists(), this.far]) {
      const chat = rows.find(({ jids }) => jids.includes(jid));
      if (!chat) continue;
      this.seen.set(jid, { chat, turn: this.pending.turn });
      return chat;
    }
    const known = this.seen.get(jid);
    if (!known) return undefined;
    const page = { rows: [known.chat], size: 1, edge: null, until: null };
    return this.pending
      .over([{ ...page, turn: known.turn }], {}, false)
      .find(({ jids }) => jids.includes(jid));
  }

  /** The addresses of the ones left, with the open one while it still stands there. */
  private get wanted(): readonly string[] {
    const open = this.stood && this.opened;
    return [...this.unsent.jids, ...(open ? [open.jid] : [])];
  }

  /** Those that no list on screen has. */
  private get missing(): readonly string[] {
    const near = this.around.lists();
    return this.wanted.filter(
      (jid) =>
        !near.some(({ rows }) => rows.some(({ jids }) => jids.includes(jid))),
    );
  }

  /** The chats of `wanted`, each one once. */
  get rows(): readonly ChatRow[] {
    if (!this.around.shown()) return [];
    const seen = new Set<string>();
    return this.wanted.flatMap((jid) => {
      const chat = seen.has(jid) ? undefined : this.near(jid);
      for (const one of chat?.jids ?? []) seen.add(one);
      return chat ?? [];
    });
  }

  /** Those that stand above for it, and when each one was left, the last one first. */
  get chats(): { chat: ChatRow; left: number }[] {
    return this.rows
      .flatMap((chat) => {
        const left = this.at(chat);
        return left === null ? [] : [{ chat, left }];
      })
      .sort((one, other) => other.left - one.left);
  }

  private at(chat: ChatRow): number | null {
    const left = this.unsent.of(chat.jids);
    if (!isOpen(chat, this.opened)) return left;
    const { stood } = this;
    return stood && (left !== null || chat.timestamp === stood.timestamp)
      ? stood.left
      : null;
  }

  /** Whether one can still be found. */
  get more(): boolean {
    return !this.far.complete && this.missing.some((jid) => !this.near(jid));
  }

  /** Reads down to the last that is not found yet, and then only the pages where they are. */
  look(): void {
    const { missing, far } = this;
    const has = (jid: string) =>
      far.rows.some(({ jids }) => jids.includes(jid));
    far.look(new Set(missing), missing.every(has) ? 1 : far.depth + 1);
  }

  /**
   * The person went from one chat to another, or to none. Only here one comes to the ones left, or
   * goes. True when the list has to be made again.
   */
  goOn(
    from: Opened | null,
    to: Opened | null,
    timestamp: number | null,
  ): boolean {
    if (this.aside || (from && to && isOpen(to, from))) return false;
    const { stood } = this;
    const left = to && this.unsent.of(to.jids);
    this.stood = left === null ? null : { left, timestamp };
    if (from) this.unsent.leave(from.jids);
    // What was written there can be gone by now.
    return stood !== null;
  }
}
