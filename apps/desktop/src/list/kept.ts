import type { Call, ReadCommand } from '../bridge.ts';
import { queries } from './filters.ts';
import { Pages } from './pages.ts';
import type { Pending } from './pending.ts';
import { isOpen as isOpened } from './opened.ts';
import type { ChatRow } from './rows.ts';

type Rows = readonly ChatRow[];

/**
 * The open chat among the unread ones. To open it reads it, and it would go from under the mouse:
 * as in WhatsApp Web, it stays there until the person goes on to another.
 */
export class Kept {
  /** The open chat as "Não lidas" last had it, and the turn of `Pending` by then. */
  private last: { chat: ChatRow; turn: number } | null = null;
  /** It is there only because it is kept. */
  private alone = false;
  /** That chat as last shown there, or null. */
  row: ChatRow | null = null;
  private readonly pending: Pending;
  /** What it says now, such as an answer: a chat where something happens is among the first. */
  private readonly newest: Pages;

  constructor(
    call: (command: ReadCommand) => ReturnType<Call>,
    pending: Pending,
    wanted: () => boolean,
    changed: () => void,
  ) {
    this.pending = pending;
    this.newest = new Pages(
      call,
      queries.all,
      () => this.alone && wanted(),
      changed,
      undefined,
      pending,
    );
  }

  /** Something changed in the account. */
  touch(): void {
    this.newest.touch();
  }

  /** What is on screen is read. */
  look(): void {
    if (this.alone) this.newest.look(new Set(), 1);
  }

  /** Another list, or another chat, took its place. */
  drop(): void {
    this.last = this.row = null;
    this.alone = false;
  }

  /**
   * The pinned unread chats and the others, with the open one still in its place when it was
   * there and is read by now.
   */
  among(
    opened: Pick<ChatRow, 'jids'> | null,
    first: Rows,
    rest: Rows,
    /** Every pinned one, also read. */
    pinned: Rows,
  ): [first: Rows, rest: Rows] {
    const isOpen = (chat: ChatRow) => isOpened(chat, opened);
    const chat = first.find(isOpen) ?? rest.find(isOpen);
    if (chat) {
      this.last = { chat, turn: this.pending.turn };
      this.row = null;
    } else if (!this.last || !isOpen(this.last.chat)) this.drop();
    else this.row = pinned.find(isOpen) ?? this.now(this.last, isOpen);
    this.alone = !chat && this.last !== null;
    const { row } = this;
    if (!row) return [first, rest];
    return row.pinnedAt === null
      ? [first, withRow(rest, row, 'timestamp')]
      : [withRow(first, row, 'pinnedAt'), rest];
  }

  private now(
    { chat, turn }: NonNullable<Kept['last']>,
    isOpen: (chat: ChatRow) => boolean,
  ): ChatRow | null {
    const page = { rows: [chat], size: 1, edge: null, until: null, turn };
    // Archived meanwhile, it goes.
    const kept = this.pending.over([page], queries.all, false).find(isOpen);
    if (!kept) return null;
    const newer = this.newest.rows.find(isOpen);
    return newer && (newer.timestamp ?? 0) >= (kept.timestamp ?? 0)
      ? newer
      : { ...kept, unread: false, unreadMessages: null };
  }
}

const withRow = (
  rows: Rows,
  row: ChatRow,
  place: 'pinnedAt' | 'timestamp',
): Rows => {
  const at = rows.findIndex((one) => (one[place] ?? 0) < (row[place] ?? 0));
  return at < 0
    ? [...rows, row]
    : [...rows.slice(0, at), row, ...rows.slice(at)];
};
