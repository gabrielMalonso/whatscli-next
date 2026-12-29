import type { ReadCommand } from '../bridge.ts';
import type { ChatRow, RawPage } from './rows.ts';

export type Query = Pick<
  Extract<ReadCommand, { command: 'chats' }>,
  'unread' | 'archived' | 'pinned'
>;
/** A page of chats, and the turn at which it was asked for. */
export type TurnedPage = RawPage & { turn: number };

/** What was asked of one chat, and is on screen before the runtime lists it. */
export type PendingChange = {
  /** Of the action that asked for it. */
  readonly key: string;
  readonly kind: 'archived' | 'unread' | 'pinned';
  readonly value: boolean;
  /** The chat as last listed, for a list that does not have it yet. */
  readonly chat: ChatRow;
  /** The newest incoming message that the person had on screen. */
  readonly incoming: ChatRow['latestIncoming'];
  /** A message came that the change did not know. The chat then shows the reverse of it. */
  readonly overtaken: boolean;
  /** The place of a pin among the others. */
  readonly at: number;
  /** The turn at which it was asked for, and the one at which it was in effect, or null. */
  readonly asked: number;
  readonly settled: number | null;
};

/** As many as can still matter to a page that was not read again since. */
const settledKept = 50;

const isOf = ({ chat }: PendingChange, jids: readonly string[]): boolean =>
  chat.jids.some((jid) => jids.includes(jid));

/** Whether it takes the chat, or that it has something new, out of sight. */
const hides = ({ kind, value }: PendingChange): boolean =>
  kind === 'archived' ? value : kind === 'unread' && !value;

function changed(chat: ChatRow, change: PendingChange): ChatRow {
  const { kind, value, at, overtaken } = change;
  switch (kind) {
    case 'archived':
      // WhatsApp unpins what it archives, and it comes back without its pin.
      return {
        ...chat,
        archived: value,
        pinnedAt: overtaken ? chat.pinnedAt : null,
      };
    case 'unread':
      return {
        ...chat,
        unread: value,
        unreadMessages: value ? chat.unreadMessages : null,
      };
    case 'pinned':
      return { ...chat, pinnedAt: value ? at : null };
  }
}

/** Whether the runtime would list the chat for this query. */
const fits = ({ archived, unread, pinned }: Query, chat: ChatRow): boolean =>
  (archived === undefined ||
    (chat.archived === true) === (archived === true)) &&
  (unread !== true || chat.unread === true) &&
  (!pinned || chat.pinnedAt !== null);

/** The page where the chat would be, if it was read. */
const pageOf = (
  pages: readonly TurnedPage[],
  { pinned }: Query,
  { timestamp }: ChatRow,
  complete: boolean,
): TurnedPage | undefined =>
  pinned
    ? pages[0]
    : (pages.find(({ until }) => (until ?? 0) <= (timestamp ?? 0)) ??
      (complete ? pages.at(-1) : undefined));

/**
 * The changes of archive, read and pin that were asked for in one account, apart from what its
 * runtime said. Every list and count of the account is the rows of the runtime with these over
 * them, made again each time: nothing is written into a row, and no row is added or taken out by
 * an event, so quick changes back and forth cannot lose one.
 *
 * A change stays over each page until that page was asked for after the change was in effect. It
 * then has the change itself, so the row never comes back in between.
 */
export class Pending {
  /** One for each chat and kind, the last one asked for last. */
  private changes: readonly PendingChange[] = [];
  /** One more for each change that was asked for or took effect. A page notes it as it is asked for. */
  turn = 0;
  /** Another number whenever `over` can give something else. */
  version = 0;
  private newestPin = 0;
  private readonly listeners = new Set<() => void>();
  /** Told once of each change that a message overtook. */
  onOvertaken: (change: PendingChange) => void = () => {};

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private set(changes: readonly PendingChange[]): void {
    this.changes = changes;
    this.version++;
    for (const listener of this.listeners) listener();
  }

  /** On screen from here on. It takes the place of the one before it of the same chat and kind. */
  ask(asked: Pick<PendingChange, 'key' | 'kind' | 'value' | 'chat'>): void {
    const { kind, value, chat } = asked;
    this.newestPin = Math.max(Date.now(), this.newestPin + 1);
    this.set([
      ...this.changes.filter(
        (one) =>
          !isOf(one, chat.jids) ||
          (one.kind !== kind &&
            // An archived chat takes no pin.
            !(kind === 'archived' && value && one.kind === 'pinned')),
      ),
      {
        ...asked,
        incoming: chat.latestIncoming,
        overtaken: false,
        at: this.newestPin,
        asked: ++this.turn,
        settled: null,
      },
    ]);
  }

  /** The change, unless another one took its place or it is over. */
  waiting(key: string): PendingChange | undefined {
    return this.changes.find(
      (change) => change.key === key && change.settled === null,
    );
  }

  /** The keys of all that wait for the runtime. */
  get keys(): readonly string[] {
    return this.changes.flatMap(({ key, settled }) =>
      settled === null ? [key] : [],
    );
  }

  /** The chats that were marked read here, as they are with every change. */
  get markedRead(): readonly ChatRow[] {
    return this.changes.flatMap(({ kind, value, chat }) => {
      const now = this.now(chat, 0);
      return kind === 'unread' && !value && now.archived !== true ? [now] : [];
    });
  }

  /** Whether a message could come without any list showing it. */
  get hidesNew(): boolean {
    return this.changes.some(
      (change) => change.settled === null && !change.overtaken && hides(change),
    );
  }

  /** It is in effect: what is asked for from here on has it. */
  settle(key: string): void {
    const settled = ++this.turn;
    const changes = this.changes.map((change) =>
      change.key === key ? { ...change, settled } : change,
    );
    const over = changes.filter((change) => change.settled !== null);
    const old = new Set(over.slice(0, -settledKept));
    this.set(changes.filter((change) => !old.has(change)));
  }

  /** It did not happen: the chat is again what the runtime says. */
  drop(key: string): void {
    this.set(this.changes.filter((change) => change.key !== key));
  }

  /** The account is no longer in use here. */
  clear(): void {
    if (this.changes.length) this.set([]);
  }

  /** Rows as the runtime sent them, asked for at that turn. */
  seen(rows: readonly ChatRow[], turn: number): void {
    for (const { pinnedAt } of rows)
      this.newestPin = Math.max(this.newestPin, pinnedAt ?? 0);
    const overtaken: PendingChange[] = [];
    const changes = this.changes.map((change) => {
      if (change.asked > turn) return change;
      const chat = rows.find(({ jids }) => isOf(change, jids));
      if (!chat) return change;
      const isNew =
        change.settled === null &&
        !change.overtaken &&
        hides(change) &&
        chat.latestIncoming !== undefined &&
        chat.latestIncoming !== change.incoming;
      if (!isNew) return { ...change, chat };
      const now = { ...change, chat, value: !change.value, overtaken: true };
      overtaken.push(now);
      return now;
    });
    if (overtaken.length) this.set(changes);
    else if (this.changes.length) {
      // Whoever read them draws them.
      this.changes = changes;
      this.version++;
    }
    for (const change of overtaken) this.onOvertaken(change);
  }

  private now(chat: ChatRow, turn: number): ChatRow {
    return this.changes.reduce(
      (row, change) =>
        (change.settled === null || turn < change.settled) &&
        isOf(change, chat.jids)
          ? changed(row, change)
          : row,
      chat,
    );
  }

  /** The chats of these pages as they are with the changes over them, in the order of the query. */
  over(
    pages: readonly TurnedPage[],
    query: Query,
    complete: boolean,
  ): ChatRow[] {
    // A chat that moved up while a page below waits is in both: the upper one is newer.
    const seen = new Set<string>();
    const isFirst = ({ jids }: ChatRow): boolean => {
      if (jids.some((jid) => seen.has(jid))) return false;
      for (const jid of jids) seen.add(jid);
      return true;
    };
    let moved = false;
    const rows = pages.flatMap((page) =>
      page.rows.filter(isFirst).flatMap((chat) => {
        const now = this.now(chat, page.turn);
        if (now === chat) return [chat];
        moved ||= query.pinned === true;
        // Here a row leaves a list: in the same moment that `ask` was called.
        return fits(query, now) ? [now] : [];
      }),
    );
    // And here one comes to a list that the runtime did not give it to yet.
    for (const { chat } of this.changes) {
      if (!isFirst(chat)) continue;
      const page = pageOf(pages, query, chat, complete);
      const now = page ? this.now(chat, page.turn) : chat;
      if (now === chat || !fits(query, now)) continue;
      rows.push(now);
      moved = true;
    }
    const placeOf = ({ pinnedAt, timestamp }: ChatRow): number =>
      (query.pinned ? pinnedAt : timestamp) ?? 0;
    return moved
      ? rows.sort((one, other) => placeOf(other) - placeOf(one))
      : rows;
  }
}

/** One for each account. */
export class Pendings {
  private readonly accounts = new Map<string, Pending>();
  private readonly listeners = new Set<(account: string) => void>();

  /** Hears of a change of any account. */
  readonly subscribe = (listener: (account: string) => void): void =>
    void this.listeners.add(listener);

  of(account: string): Pending {
    let pending = this.accounts.get(account);
    if (!pending) {
      pending = new Pending();
      this.accounts.set(account, pending);
      pending.subscribe(() => {
        for (const listener of this.listeners) listener(account);
      });
    }
    return pending;
  }
}
