import type { StatementSync } from 'node:sqlite';
import type { Chat, ChatUpdate, WAMessage } from 'baileys';
import { isLid } from './identity.js';
import { chatOutput, isUnreadCount } from './output.js';
import {
  activityTimestamp,
  countsAsUnread,
  isPin,
  unreadWeight,
} from './store-classify.js';
import { decode, decodeMessage } from './store-codec.js';
import { unreadJournal } from './store-unread-journal.js';
import type {
  CliRead,
  CounterFrontier,
  OrphanReceipt,
  OwnReadCoverage,
  PendingChatState,
  UnreadBase,
  UnreadMessages,
} from './store-types.js';

/** Unread messages counted per chat; more than that is a lower bound. */
const UNREAD_MESSAGES_LIMIT = 1000;

/** What the number of unread messages needs from the store. */
type Source = {
  transaction(work: () => void): void;
  statement(sql: string): StatementSync;
  get<T>(category: string, id: string): T | undefined;
  set(category: string, id: string, value: unknown): void;
  event(kind: string, data: unknown): void;
  chat(jid: string): Chat | undefined;
  /** The JID, then the person's other one when proven. */
  halves(jid: string): string[];
  hasIncoming(jid: string, id: string): boolean;
  /** Messages the journal or the chat row names and that were never stored. */
  unstored(
    jid: string,
    chat?: ChatUpdate,
  ): { id: string; timestamp: number | null }[];
};

/** A point up to which everything was read. */
type Read = { timestamp: number; ids?: string[] };

const seconds = (milliseconds: number): number =>
  Math.floor(milliseconds / 1000);

const counted = `FROM messages m
  JOIN message_arrivals a ON a.jid=m.jid AND a.id=m.id
    AND a.participant=m.participant AND a.excluded=0`;

const kept = `NOT EXISTS (SELECT 1 FROM message_deletions d WHERE d.jid=m.jid
  AND d.id=m.id AND d.from_me=0 AND d.participant=m.participant)`;

/** Without weight, but not a pin, which builds before it was known kept as a message. */
function uncertain(json: string): boolean {
  const message = decodeMessage(json);
  return unreadWeight(message) === null && !isPin(message);
}

/** Whether a message is at or before the position of a base. */
function within(base: UnreadBase, id: string, timestamp: number): boolean {
  return (
    timestamp < base.timestamp ||
    (timestamp === base.timestamp && (base.ids?.includes(id) ?? true))
  );
}

/**
 * The number of unread messages of a chat: a base (`unread-base/<jid>`) and the
 * live messages after it. A read only moves a base forward. Whatever is not
 * strictly in order (a tie, a late message, a history chunk) is never counted
 * and leaves a doubt. See docs/internals/read-unread.md.
 */
export class UnreadNumber {
  /** Only after a seed do the bases follow every change; after a failed one, none is trusted. */
  private bases: 'not-seeded' | 'failed' | 'current' = 'not-seeded';

  constructor(private readonly store: Source) {}

  /** `unreadMessages` of a chat, when it is unread, not by hand, and known. */
  output(
    jid: string,
    answering: string,
    state: {
      chat: Chat;
      output: { unread: boolean | null };
      pending: PendingChatState;
    },
  ): { unreadMessages?: UnreadMessages } {
    const { chat } = state;
    if (
      this.bases === 'failed' ||
      !state.output.unread ||
      state.pending.unread ||
      chat.markedAsUnread === true ||
      chat.unreadCount === -1 ||
      this.store.get('unread-marker', answering) ||
      this.store.get<CliRead>('cli-read', answering)?.accepted
    )
      return {};
    const unreadMessages = this.count(jid, answering, chat);
    return unreadMessages ? { unreadMessages } : {};
  }

  private count(
    jid: string,
    answering: string,
    chat: ChatUpdate,
  ): UnreadMessages | undefined {
    const halves = this.store.halves(jid);
    const start = halves
      .flatMap((half) => {
        const base = this.base(half);
        return base ? [{ half, base }] : [];
      })
      .sort((a, b) => b.base.timestamp - a.base.timestamp)[0];
    if (!start) return undefined;
    const { half, base } = start;
    // The total was of a person whose two JIDs are no longer known as one.
    if (base.total && base.joined && halves.length < 2) return undefined;
    const later = new Set<string>();
    let atLeast = halves.some((one) => {
      const doubt = this.base(one)?.doubt;
      return doubt !== undefined && (one === half || doubt >= base.timestamp);
    });
    for (const row of this.store
      .statement(
        `SELECT m.id,m.timestamp,m.json,a.unavailable ${counted}
          WHERE m.jid IN (?1,?2) AND m.from_me=0 AND m.timestamp>=?3 AND ${kept}`,
      )
      .iterate(halves[0]!, halves[1] ?? null, base.timestamp)) {
      if (later.size === UNREAD_MESSAGES_LIMIT) {
        atLeast = true;
        break;
      }
      const id = String(row.id);
      if (within(base, id, Number(row.timestamp))) continue;
      const json = String(row.json);
      // The order within a second is unknown. Whether WhatsApp Web counts an
      // unavailable message or a missed call is not observed (web-parity.md).
      if (Number(row.timestamp) === base.timestamp || row.unavailable)
        atLeast = true;
      else if (countsAsUnread(json)) later.add(id);
      else if (uncertain(json)) atLeast = true;
    }
    const deleted = base.total ? this.deletedInside(halves, base) : 0;
    const count = base.total + later.size - deleted;
    // Nothing is provably left, though the chat is unread: unknown, not zero.
    if (count < 1) return undefined;
    atLeast ||=
      deleted > 0 ||
      halves.some(
        (one) =>
          (one !== half && this.unreadBefore(one, base.timestamp)) ||
          this.missed(one, base, one === answering ? chat : undefined),
      );
    return { count, ...(atLeast ? { atLeast: true as const } : {}) };
  }

  /** An observed read state: a zero, or the phone's total in a history chunk. */
  observe(jid: string, chat: ChatUpdate, source: string): void {
    if (source === 'history') {
      this.observeTotal(jid, chat);
      return;
    }
    if (chat.unreadCount !== 0) return;
    const halves = this.store.halves(jid);
    const action =
      source === 'update'
        ? this.store.get<{ read?: boolean; timestamp?: number }>(
            'chat-read-action',
            jid,
          )
        : undefined;
    if (!action?.read || !action.timestamp) {
      const read = this.newest(halves) ?? { timestamp: seconds(Date.now()) };
      // Receipts gave a `snapshot` zero: they may not reach a doubt's end.
      const certain = source === 'update';
      const doubt = certain ? 0 : this.unreadUnavailable(halves);
      for (const half of halves) this.move(half, read, certain, doubt);
      return;
    }
    // A read synced from another device reads up to its own time.
    const timestamp = seconds(Math.min(action.timestamp, Date.now()));
    const tie =
      this.newest(halves, timestamp)?.timestamp === timestamp ||
      halves.some((half) => this.unstoredAt(half, timestamp));
    for (const half of halves) {
      const base = this.base(half);
      if (base && timestamp < (base.total ? seconds(base.at) : base.timestamp))
        continue;
      this.move(half, { timestamp }, false, tie ? timestamp : undefined);
    }
  }

  /** An own-device receipt for a stored message, read at `readAt` (seconds). */
  receipt(jid: string, read: Read, readAt: number): void {
    for (const half of this.store.halves(jid)) {
      const base = this.base(half);
      const made = base?.total ? seconds(base.at) : 0;
      // Read before the newest message of the total: already out of it.
      if (readAt < made) continue;
      // The other half's own unread messages may be from before it was joined.
      const apart = half !== jid && this.unreadBefore(half, read.timestamp);
      const doubt = apart ? read.timestamp : 0;
      if (!base?.total) this.move(half, read, false, doubt);
      else if (readAt === made) this.move(half, { timestamp: made });
      // Of the total, what is stored after the message is left.
      else
        this.save(
          half,
          read.timestamp > (base.after ?? 0)
            ? read
            : { timestamp: base.after! },
          Math.max(doubt, base.timestamp, base.doubt ?? 0),
        );
    }
  }

  /** A receipt for a message not stored: only what came after it is unread. */
  unknownReceipt(jid: string, readAt: number): void {
    for (const half of this.store.halves(jid)) {
      const base = this.base(half);
      if (base && readAt >= (base.total ? seconds(base.at) : base.timestamp))
        this.move(half, { timestamp: readAt }, false, readAt);
    }
  }

  /** This CLI's accepted `read`: its range names one half, it reads the person. */
  accepted(jid: string, range: Read): void {
    const halves = this.store.halves(jid);
    const newest = this.newest(halves);
    const read = newest && newest.timestamp > range.timestamp ? newest : range;
    for (const half of halves) this.move(half, read);
  }

  /** Deleting the LID chat covers the PN half; the reverse does not. */
  chatDeleted(jid: string, through: number): void {
    const halves = isLid(jid) ? this.store.halves(jid) : [jid];
    const announced = Math.max(
      ...halves.map((half) => this.newestUnstored(half)),
    );
    for (const half of halves) {
      const timestamp = Math.max(
        through,
        announced,
        this.base(half)?.timestamp ?? 0,
      );
      // One not stored yet came before or after the deletion, nobody knows.
      const doubt = announced > through ? announced : undefined;
      if (timestamp > 0) this.save(half, { timestamp }, doubt);
    }
  }

  /**
   * A live message, before it is stored. One older than what is already known
   * is late: a read of a newer message says nothing about it, not even one the
   * SDK's buffer still holds.
   */
  announced(message: WAMessage): void {
    const { remoteJid: jid, id } = message.key;
    if (!jid || !id) return;
    const halves = this.store.halves(jid);
    const known = Math.max(
      this.newest(halves)?.timestamp ?? 0,
      ...halves.map((half) => this.newestUnstored(half, id)),
      ...halves.map((half) => this.base(half)?.timestamp ?? 0),
    );
    const timestamp = activityTimestamp(message.messageTimestamp);
    if (timestamp !== null && timestamp > known) return;
    const read = halves.some((half) => {
      const base = this.base(half);
      return base && (timestamp ?? 0) <= base.timestamp;
    });
    // The order within a second is settled by the IDs a read names.
    if (timestamp === known && !read) return;
    for (const half of halves) {
      const late = timestamp ?? seconds(Date.now());
      this.store.set(
        'unread-late',
        half,
        Math.max(known, late, this.late(half)),
      );
      const base = this.base(half);
      if (base && (timestamp ?? 0) <= base.timestamp)
        this.store.set('unread-base', half, {
          ...base,
          doubt: Math.max(late, base.timestamp, base.doubt ?? 0),
        } satisfies UnreadBase);
    }
  }

  private late(half: string): number {
    return this.store.get<number>('unread-late', half) ?? 0;
  }

  /** The newest message announced and not stored, other than `id`. */
  private newestUnstored(jid: string, id = ''): number {
    return Number(
      this.store
        .statement(
          `SELECT MAX(CAST(json AS INTEGER)) AS at FROM values_store
            WHERE category='unstored-arrival' AND id>?1||' ' AND id<?1||'!'
              AND id<>?1||' '||?2`,
        )
        .get(jid, id)?.at ?? 0,
    );
  }

  /** Whether a message of this second was announced and is not stored yet. */
  private unstoredAt(jid: string, timestamp: number): boolean {
    return (
      this.store
        .statement(
          `SELECT 1 FROM values_store WHERE category='unstored-arrival'
            AND id>?1||' ' AND id<?1||'!' AND json=?2 LIMIT 1`,
        )
        .get(jid, String(timestamp)) !== undefined
    );
  }

  /** The newest unavailable message no own receipt covers, or 0. */
  private unreadUnavailable(halves: readonly string[]): number {
    const reads = halves.flatMap((half) => {
      const read = this.store.get<OwnReadCoverage>('own-read', half);
      return read ? [read] : [];
    });
    for (const row of this.store
      .statement(
        `SELECT m.id,m.timestamp ${counted}
          WHERE m.jid IN (?,?) AND m.from_me=0 AND a.unavailable=1
          ORDER BY m.timestamp DESC`,
      )
      .iterate(halves[0]!, halves[1] ?? null)) {
      const timestamp = Number(row.timestamp);
      const read = reads.some(
        (one) =>
          timestamp < one.timestamp ||
          (timestamp === one.timestamp && one.ids.includes(String(row.id))),
      );
      if (!read) return timestamp;
    }
    return 0;
  }

  /** Before a message from history is stored: read or not, it never counts. */
  fromHistory(message: WAMessage): void {
    const { remoteJid: jid, id, fromMe } = message.key;
    const timestamp = activityTimestamp(message.messageTimestamp);
    if (!jid || !id || fromMe !== false || timestamp === null) return;
    if (
      !unreadWeight(message) ||
      this.store.halves(jid).some((half) => this.store.hasIncoming(half, id))
    )
      return;
    for (const half of this.store.halves(jid)) {
      const base = this.base(half);
      if (!base || timestamp <= base.timestamp) continue;
      this.store.set('unread-base', half, {
        total: base.total,
        timestamp,
        at: base.at,
        ...(base.after ? { after: base.after } : {}),
        ...(base.joined ? { joined: true as const } : {}),
        ...(base.seen ? { seen: base.seen } : {}),
        doubt: Math.max(timestamp, base.doubt ?? 0),
      } satisfies UnreadBase);
    }
  }

  private base(half: string): UnreadBase | undefined {
    return this.store.get<UnreadBase>('unread-base', half);
  }

  /** Saves a read point learned now. */
  private save(half: string, { timestamp, ids }: Read, doubt?: number): void {
    this.store.set('unread-base', half, {
      total: 0,
      timestamp,
      ...(ids ? { ids } : {}),
      at: Date.now(),
      ...(doubt === undefined ? {} : { doubt }),
    } satisfies UnreadBase);
  }

  /**
   * Moves a half to a read point, never backwards. An earlier doubt, or the end
   * of a total, stays until a read goes past it, or `certain` ends it.
   */
  private move(half: string, read: Read, certain = false, doubt = 0): void {
    const base = this.base(half);
    if (base && !base.total && read.timestamp < base.timestamp && !certain)
      return;
    const open = Math.max(base?.total ? base.timestamp : 0, base?.doubt ?? 0);
    const timestamp = Math.max(read.timestamp, base?.timestamp ?? 0);
    const late = this.late(half);
    const left = Math.max(
      certain || open < read.timestamp ? 0 : open,
      certain || late < read.timestamp ? 0 : late,
    );
    const tied = base && base.timestamp === timestamp;
    const ids =
      tied && read.timestamp === timestamp
        ? base.ids && read.ids && [...new Set([...base.ids, ...read.ids])]
        : tied
          ? base.ids
          : read.ids;
    this.save(
      half,
      { timestamp, ...(ids ? { ids } : {}) },
      Math.max(left, doubt) || undefined,
    );
  }

  /**
   * A chunk does not say when it was made, only that it was after its newest
   * message. Unless that is later than all we know, it changes no number.
   */
  private observeTotal(jid: string, chat: ChatUpdate): void {
    const total = chat.unreadCount;
    if (!isUnreadCount(total) || total < 0) return;
    const messages = (chat.messages ?? []).flatMap(({ message }) =>
      message ? [message] : [],
    );
    const position = Math.max(
      ...[
        chat.conversationTimestamp,
        chat.lastMsgTimestamp,
        ...messages.map(({ messageTimestamp }) => messageTimestamp),
      ].map((value) => activityTimestamp(value) ?? 0),
    );
    const own = this.base(jid);
    if (!position && own) return;
    const timestamp = position || (this.newest([jid])?.timestamp ?? 0);
    const at = timestamp * 1000;
    let known = false;
    for (const half of this.store.halves(jid)) {
      const base = this.base(half);
      if (!base) continue;
      if (base.at >= at && base.at > base.timestamp * 1000) {
        known = true;
        if (timestamp > base.timestamp)
          this.store.set('unread-base', half, {
            ...base,
            doubt: Math.max(timestamp, base.doubt ?? 0),
          } satisfies UnreadBase);
      } else if (half === jid && base.timestamp >= timestamp) {
        known = true;
        // Two totals for one moment: the lower one is safe.
        if (base.timestamp === timestamp && total !== base.total)
          this.store.set('unread-base', half, {
            ...base,
            total: Math.min(total, base.total),
            doubt: timestamp,
          } satisfies UnreadBase);
      }
    }
    if (known) return;
    // Stored before the chunk: it may have been made without them.
    const before = this.store
      .statement(
        `SELECT m.id ${counted}
          WHERE m.jid=? AND m.from_me=0 AND m.timestamp>? AND m.timestamp<=?`,
      )
      .all(jid, own?.timestamp ?? 0, timestamp)
      .some((row) => !messages.some(({ key }) => key?.id === row.id));
    const after = own?.total ? own.after : own?.timestamp;
    this.store.set('unread-base', jid, {
      total,
      timestamp,
      at,
      ...(after ? { after } : {}),
      ...(this.store.halves(jid).length > 1 ? { joined: true as const } : {}),
      ...(position && !before && own?.doubt === undefined
        ? {}
        : { doubt: timestamp }),
    } satisfies UnreadBase);
    for (const half of this.store.halves(jid))
      for (const { readAt } of this.store.get<OrphanReceipt[]>(
        'own-read-orphans',
        half,
      ) ?? [])
        this.unknownReceipt(jid, readAt);
  }

  /** Deletions since a total was made: of its messages, or of unknown ones. */
  private deletedInside(halves: readonly string[], base: UnreadBase): number {
    return Number(
      this.store
        .statement(
          `SELECT COUNT(DISTINCT d.id) AS n FROM message_deletions d
            LEFT JOIN messages m ON m.jid=d.jid AND m.id=d.id AND m.from_me=0
              AND m.participant=d.participant
            WHERE d.jid IN (?1,?2) AND d.from_me=0 AND d.at>=?3
              AND (m.id IS NULL OR m.timestamp<=?4)`,
        )
        .get(halves[0]!, halves[1] ?? null, base.at, base.timestamp)?.n,
    );
  }

  /** Whether this half, alone, had unread messages up to `timestamp`. */
  private unreadBefore(jid: string, timestamp: number): boolean {
    const base = this.base(jid);
    if (!base) {
      const oldest = this.store
        .statement(
          `SELECT MIN(m.timestamp) AS oldest ${counted} WHERE m.jid=? AND m.from_me=0`,
        )
        .get(jid)?.oldest;
      return (
        chatOutput(this.store.chat(jid) ?? { id: jid }).unread === true &&
        Number(oldest ?? 0) <= timestamp
      );
    }
    return (
      base.total > 0 ||
      this.store
        .statement(
          `SELECT m.id,m.timestamp ${counted}
            WHERE m.jid=? AND m.from_me=0 AND m.timestamp BETWEEN ? AND ?`,
        )
        .all(jid, base.timestamp, timestamp)
        .some((row) => !within(base, String(row.id), Number(row.timestamp)))
    );
  }

  /** Whether a message was announced or counted after `base` and never stored. */
  private missed(jid: string, base: UnreadBase, chat?: ChatUpdate): boolean {
    const frontier = this.store.get<CounterFrontier>('counter-frontier', jid);
    return (
      this.store
        .statement(
          `SELECT 1 FROM values_store WHERE category='unstored-arrival'
            AND id>?1||' ' AND id<?1||'!'
            AND (json='true' OR CAST(json AS INTEGER)>=?2) LIMIT 1`,
        )
        .get(jid, base.timestamp) !== undefined ||
      this.store
        .unstored(jid, chat)
        .some(
          ({ id, timestamp }) =>
            timestamp === null || !within(base, id, timestamp),
        ) ||
      (frontier?.ids.some(
        (id) =>
          !within(base, id, frontier.timestamp) &&
          !this.store.hasIncoming(jid, id),
      ) ??
        false)
    );
  }

  /** The newest counted incoming message of these chats, up to `until`. */
  private newest(
    jids: readonly string[],
    until = Number.MAX_SAFE_INTEGER,
  ): { timestamp: number; ids: string[] } | undefined {
    const known = jids.flatMap((jid) => {
      const frontier = this.store.get<CounterFrontier>('counter-frontier', jid);
      const rows = this.store
        .statement(
          `SELECT m.id,m.timestamp ${counted} WHERE m.jid=?1 AND m.from_me=0
            AND m.timestamp=(SELECT MAX(m.timestamp) ${counted}
              WHERE m.jid=?1 AND m.from_me=0 AND m.timestamp<=?2)`,
        )
        .all(jid, until);
      return [
        ...rows.map((row) => ({
          timestamp: Number(row.timestamp),
          ids: [String(row.id)],
        })),
        ...(frontier && frontier.timestamp <= until ? [frontier] : []),
      ];
    });
    const timestamp = Math.max(...known.map((one) => one.timestamp));
    if (!(timestamp > 0)) return undefined;
    return {
      timestamp,
      ids: known.flatMap((one) => (one.timestamp === timestamp ? one.ids : [])),
    };
  }

  /**
   * When the runtime starts on a directory an older build wrote: at first, and
   * again after a rollback. Every base it makes is a lower bound.
   */
  seed(): void {
    this.bases = 'failed';
    this.store.transaction(() => this.seedAll());
    this.bases = 'current';
  }

  /**
   * This build changed a chat's state (`order`) or journaled chat deletions.
   * After a failed seed it is not noted, so the next start seeds.
   */
  followed(order?: number): void {
    if (this.bases !== 'current') return;
    if (order === undefined)
      this.store.set('unread-bases-deletion', 'all', this.lastDeletion());
    else this.store.set('unread-bases-order', 'all', order);
  }

  /** Whether an own receipt did not move its base, as every one does in this build. */
  private readBehindBases(): boolean {
    return (
      this.store
        .statement(
          `SELECT 1 FROM values_store r LEFT JOIN values_store b
              ON b.category='unread-base' AND b.id=r.id
            WHERE r.category='own-read' AND r.id IN (SELECT jid FROM chats) AND (
              b.id IS NULL
              OR json_extract(r.json,'$.timestamp')>json_extract(b.json,'$.timestamp')
              OR (json_extract(b.json,'$.total')>0
                AND json_extract(r.json,'$.readAt')*1000>=json_extract(b.json,'$.at')
                AND json_extract(r.json,'$.readAt')<>COALESCE(json_extract(b.json,'$.seen'),0)))
            LIMIT 1`,
        )
        .get() !== undefined
    );
  }

  /** The place in the journal of the last chat deletion, by any build. */
  private lastDeletion(): number {
    return Number(
      this.store
        .statement(
          "SELECT MAX(sequence) AS last FROM events WHERE kind='chats.delete'",
        )
        .get()?.last ?? 0,
    );
  }

  private seedAll(): void {
    const { store } = this;
    const marker = 'unread-bases';
    const order = store.get<number>('state-order-last', 'all') ?? 0;
    const deletion = this.lastDeletion();
    // Older builds change states and delete chats without these copies.
    if (
      store.get('store-repair', marker) !== undefined &&
      (store.get<number>('unread-bases-order', 'all') ?? 0) === order &&
      (store.get<number>('unread-bases-deletion', 'all') ?? 0) === deletion &&
      !this.readBehindBases()
    )
      return;
    // Those builds kept no time for these; the next read covers them.
    store
      .statement(
        `UPDATE values_store SET json=? WHERE category='unstored-arrival' AND json='true'`,
      )
      .run(String(seconds(Date.now())));
    const journal = unreadJournal((sql) => store.statement(sql));
    const seeded = { read: 0, total: 0 };
    const rows = new Map(
      store
        .statement('SELECT jid,json,activity_timestamp FROM chats')
        .all()
        .map((row) => [String(row.jid), row]),
    );
    const deleted = store
      .statement(
        "SELECT id FROM values_store WHERE category='chat-deleted-through'",
      )
      .all()
      .map((row) => String(row.id));
    const bases = [...new Set([...rows.keys(), ...deleted])].map((jid) => {
      const row = rows.get(jid);
      const chat = row ? decode<Chat>(String(row.json)) : ({ id: jid } as Chat);
      const activity = Number(row?.activity_timestamp ?? 0);
      return [jid, this.olderBase(jid, chat, activity, journal)] as const;
    });
    for (const [jid, base] of bases) {
      store.set('unread-base', jid, base);
      if (base) seeded[base.total ? 'total' : 'read']++;
    }
    store.event('unread-bases-seeded', seeded);
    store.set('store-repair', marker, { at: Date.now(), ...seeded });
    store.set('unread-bases-order', 'all', order);
    store.set('unread-bases-deletion', 'all', deletion);
  }

  /** How far the person was read, and when that was last known, if ever. */
  private olderRead(
    jid: string,
    reads: ReadonlyMap<string, number>,
  ): { timestamp: number; at: number } {
    const known = this.store.halves(jid).flatMap((half) => {
      const coverage = this.store.get<OwnReadCoverage>('own-read', half);
      const action = this.store.get<{ read?: boolean; timestamp?: number }>(
        'chat-read-action',
        half,
      );
      const base = this.base(half);
      const times = [
        reads.get(half) ?? 0,
        action?.read ? (action.timestamp ?? 0) : 0,
        (this.store.get<number>('chat-deleted-through', half) ?? 0) * 1000,
        ...(
          this.store.get<OrphanReceipt[]>('own-read-orphans', half) ?? []
        ).map(({ readAt }) => readAt * 1000),
      ];
      return [
        ...times.map((at) => ({ timestamp: seconds(at), at })),
        ...(coverage
          ? [{ timestamp: coverage.timestamp, at: coverage.readAt * 1000 }]
          : []),
        ...(base && !base.total
          ? [{ timestamp: base.timestamp, at: base.timestamp * 1000 }]
          : []),
      ];
    });
    return {
      timestamp: Math.max(...known.map(({ timestamp }) => timestamp)),
      at: Math.max(...known.map(({ at }) => at)),
    };
  }

  private olderBase(
    jid: string,
    chat: Chat,
    activity: number,
    journal: ReturnType<typeof unreadJournal>,
  ): UnreadBase | null {
    const newest = Math.max(this.newest([jid])?.timestamp ?? 0, activity);
    const read = this.olderRead(jid, journal.reads);
    const readTo = (timestamp: number): UnreadBase | null =>
      timestamp > 0
        ? { total: 0, timestamp, at: Date.now(), doubt: timestamp }
        : null;
    if (!chatOutput(chat).unread)
      return readTo(Math.max(newest, read.timestamp));
    const count =
      isUnreadCount(chat.unreadCount) && chat.unreadCount > 0
        ? chat.unreadCount
        : 0;
    const rows = this.store
      .statement(
        `SELECT m.id,m.timestamp,a.unavailable ${counted}
          WHERE m.jid=? AND m.from_me=0`,
      )
      .all(jid);
    // A history total is only known to be later than the newest readable message
    // that came with it: not than an own or an unavailable one.
    let made = 0;
    let historyEnd = 0;
    for (const row of rows) {
      if (journal.live.has(`${jid} ${String(row.id)}`)) continue;
      historyEnd = Math.max(historyEnd, Number(row.timestamp));
      if (!row.unavailable) made = Math.max(made, Number(row.timestamp));
    }
    // A count nothing in the journal explains is the phone's, from history.
    const total = count > 0 && !journal.countEvents.has(jid);
    if (
      (read.at > 0 || !count) &&
      !(total && read.at < made * 1000) &&
      !(
        count &&
        journal.chunkAt > read.at &&
        rows.filter((row) => Number(row.timestamp) > read.timestamp).length >
          count
      )
    )
      return readTo(Math.max(read.timestamp, historyEnd));
    const seen = this.store.get<OwnReadCoverage>('own-read', jid)?.readAt;
    return {
      total: count,
      timestamp: newest,
      at: made * 1000,
      ...(seen ? { seen } : {}),
      ...(read.timestamp > 0 ? { after: read.timestamp } : {}),
      ...(this.store.halves(jid).length > 1 ? { joined: true as const } : {}),
      doubt: newest,
    };
  }
}
