import { isPerson } from '../conversation/people.ts';
import type { Answers } from './answers.ts';
import { recentSince } from './blocks.ts';
import type { Pages } from './pages.ts';
import type { Pending } from './pending.ts';
import type { ChatRow } from './rows.ts';

/** For how long one that was read, and not answered, still waits. */
const readSeconds = 24 * 3600;
/** WhatsApp itself writes from it, and takes no answer. */
const whatsApp = '0@s.whatsapp.net';

/** The newest message of the person, as far as it is known, and when it was read. */
type Known = { incoming: string; at: number | null };

/** The people of one account who wait for an answer. */
export class Waiting {
  /** Those that wait if the person wrote last, and when the first one no longer does. */
  private asking: readonly ChatRow[] = [];
  private leaves = Infinity;
  /** When each chat was read, by what the runtime says and by what was seen here. */
  private readonly reads = new Map<string, Known>();
  private readonly answers: Answers;
  private readonly pending: Pending;

  constructor(answers: Answers, pending: Pending) {
    this.answers = answers;
    this.pending = pending;
  }

  clear(): void {
    this.asking = [];
    this.leaves = Infinity;
  }

  /**
   * Looks for them again: among all the unread chats, and as far as the others were read.
   * `canWait` says whether a chat has no other place in the list.
   */
  find(
    unread: Pages,
    pages: Pages,
    canWait: (chat: ChatRow) => boolean,
    now: number,
  ): void {
    this.clear();
    const listed = new Set(unread.rows.flatMap(({ jids }) => jids));
    const seen = new Set<string>();
    // One marked read here leaves the unread ones, and can be further down than was read.
    const marked = this.pending.markedRead.filter(
      ({ timestamp }) => !pages.covers(timestamp ?? 0),
    );
    this.asking = [...unread.rows, ...pages.rows, ...marked]
      // One that is in both counts once, as last heard of.
      .sort((one, other) => (other.timestamp ?? 0) - (one.timestamp ?? 0))
      .filter((chat) => {
        const { jid, jids, saidAt } = chat;
        if (jids.some((jid) => seen.has(jid))) return false;
        for (const jid of jids) seen.add(jid);
        if (!isPerson(jid) || jid === whatsApp || saidAt === null) return false;
        if (!canWait(chat)) return false;
        // A page further down is not read again when one of its chats is read elsewhere.
        const isOld =
          chat.unread &&
          unread.complete &&
          !jids.some((jid) => listed.has(jid));
        const until = this.until(chat, !isOld && chat.unread, now);
        if (until <= now) return false;
        this.leaves = Math.min(this.leaves, until);
        return true;
      });
  }

  /**
   * Until when a chat waits, in seconds: always while it is unread. Reading it again changes
   * nothing. Without the time of a read, it is that of the message.
   */
  private until(chat: ChatRow, unread: boolean | null, now: number): number {
    const { jid, last, latestIncoming, readAt, saidAt } = chat;
    const incoming = latestIncoming ?? last.id;
    const before = this.reads.get(jid);
    const known = before?.incoming === incoming ? before : undefined;
    if (unread) {
      this.reads.set(jid, { incoming, at: null });
      return Infinity;
    }
    const at =
      known && known.at !== null
        ? Math.min(known.at, readAt ?? Infinity)
        : // It was unread here a moment ago.
          (readAt ?? (known && unread === false ? now : (saidAt ?? 0)));
    // Nobody knows whether it was read: what is learned later counts.
    if (unread === false) this.reads.set(jid, { incoming, at });
    return at + readSeconds;
  }

  /** The person wrote last, the newest message first. */
  get rows(): ChatRow[] {
    return this.asking
      .filter((chat) => this.answers.lastIsOwn(chat) === false)
      .sort((one, other) => other.saidAt! - one.saidAt!);
  }

  /** Reads who wrote last where the rows do not tell it. */
  findOut(): void {
    this.answers.read(
      this.asking.filter((chat) => this.answers.needs(chat, 'last')),
    );
  }

  /** Whether others can still be found. */
  more(unread: Pages, pages: Pages, now: Date): boolean {
    return (
      !unread.complete ||
      !pages.covers(recentSince(now)) ||
      this.asking.some((chat) => this.answers.lastIsOwn(chat) === undefined)
    );
  }

  /** Whether one no longer waits, only because time went by. */
  isOver(now: number): boolean {
    return now >= this.leaves;
  }
}
