import {
  jidNormalizedUser,
  normalizeMessageContent,
  proto,
  toNumber,
} from 'baileys';
import type { WAMessage } from 'baileys';
import { CommandError } from './errors.js';
import type { GroupReceipts } from './group-receipts.js';
import { isMessageEdit } from './message-edits.js';
import {
  latestReactions,
  messageOutput,
  messageParticipant,
} from './output.js';
import type { QuoteReference } from './output.js';
import {
  contentMissing,
  isIncomingUserMessage,
  isLastMessage,
  isOwnRangeMessage,
  isPin,
  unreadWeight,
} from './store-classify.js';
import { decodeMessage } from './store-codec.js';
import type { Contacts } from './store-contacts.js';
import type { StoredMessages } from './store-messages.js';
import { REACTION_TARGET } from './store-schema.js';
import type { MessagePins } from './store-message-pins.js';
import type { Stars } from './store-stars.js';
import { deletionJoin, eitherHalf, notResolvedEdit } from './store-sql.js';
import type {
  IncomingRow,
  LatestIncoming,
  StoreRecords,
} from './store-types.js';

/**
 * Own messages stored up to this many seconds before a read range's boundary
 * also enter it: the CLI stores its send clock, which can trail the server
 * stamp other devices see by a second.
 */
export const OWN_CLOCK_MARGIN_SECONDS = 2;

/** WhatsApp Web lists at most this many messages in a message range. */
const MESSAGE_RANGE_LIMIT = 1000;

/** The author a chat mutation range names; a group cannot cite an unknown one. */
function rangeAuthor(jid: string, message: WAMessage): string | null {
  const author = messageParticipant(message);
  const participant = author ? jidNormalizedUser(author) : null;
  if (!message.key.fromMe && !participant && jid.endsWith('@g.us'))
    throw new CommandError(
      'PRECONDITION_FAILED',
      'An incoming group message in the message range has no recorded author; nothing was changed',
      { details: { reason: 'incomplete-message-key' } },
    );
  return participant;
}

/** What it needs from the store. */
type Source = Pick<
  StoreRecords,
  'transaction' | 'statement' | 'get' | 'set' | 'event'
> &
  Pick<Contacts, 'knownPeer'> &
  Pick<
    StoredMessages,
    | 'visibleMessage'
    | 'orphanEditRows'
    | 'otherHalfOf'
    | 'deletion'
    | 'orphanEdit'
    | 'isEdited'
    | 'storesId'
  > & {
    groupReceipts: GroupReceipts['of'];
    isStarred: Stars['isStarred'];
    messagePins: MessagePins['of'];
  };

/**
 * An incoming message of a read range. A pin is in it, though never unread:
 * what WhatsApp Web does with one there was not observed, and a missing
 * message can make it discard the mark.
 */
const inReadRange = (message: WAMessage): boolean =>
  unreadWeight(message) !== null || isPin(message);

/** What is built from stored messages: message views, search, arrivals, and the ranges that a chat mutation cites. */
export class MessageHistory {
  constructor(private readonly store: Source) {}

  /**
   * The newest stored message a person wrote, or the notice of a pin, in
   * `messages` order, reduced to its key and type. Reactions, unpins,
   * protocol and edit envelopes and system stubs are skipped; a deleted message
   * is classified by its original content.
   */
  lastMessage(jid: string) {
    for (const row of this.store
      .statement(
        `${eitherHalf(
          (half) => `SELECT m.json,COALESCE(d.audit_json,m.json) AS original,
      m.timestamp AS timestamp,m.rowid AS position FROM messages m
      ${deletionJoin}
      WHERE m.jid=${half} AND ${notResolvedEdit}`,
        )} ORDER BY timestamp DESC,position DESC`,
      )
      .iterate(jid, this.store.knownPeer(jid))) {
      const rawJson = String(row.json);
      const origJson = String(row.original);
      const original = decodeMessage(origJson);
      if (!isLastMessage(original)) continue;
      const decoded = origJson === rawJson ? original : decodeMessage(rawJson);
      const { id, fromMe, timestamp, contentType } = this.messageView(
        this.store.visibleMessage(decoded),
        { reactions: false },
      );
      return { id, fromMe, timestamp, contentType };
    }
    return null;
  }

  hasIncoming(jid: string, id: string): boolean {
    return (
      this.store
        .statement(
          'SELECT 1 FROM messages WHERE jid=? AND id=? AND from_me=0 LIMIT 1',
        )
        .get(jid, id) !== undefined
    );
  }

  /**
   * Arrival positions are kept across rewrites (receipts, re-deliveries), but
   * a row whose visibility rises (content arrives for a placeholder, or an
   * excluded key now counts) moves to a fresh position, so it reads as newer
   * than everything an agent could have seen before it had content.
   */
  recordArrival(
    jid: string,
    id: string,
    participant: string,
    level: 0 | 1 | 2,
  ): void {
    const arrival = this.store
      .statement(
        'SELECT sequence,first_sequence,excluded,unavailable FROM message_arrivals WHERE jid=? AND id=? AND participant=?',
      )
      .get(jid, id, participant);
    const previous = !arrival
      ? undefined
      : Number(arrival.excluded)
        ? 0
        : Number(arrival.unavailable)
          ? 1
          : 2;
    if (previous === level) return;
    if (previous !== undefined && level < previous) {
      this.store
        .statement(
          'UPDATE message_arrivals SET excluded=?,unavailable=? WHERE sequence=?',
        )
        .run(
          Number(level === 0),
          Number(level === 1),
          Number(arrival!.sequence),
        );
      return;
    }
    if (arrival)
      this.store
        .statement('DELETE FROM message_arrivals WHERE sequence=?')
        .run(Number(arrival.sequence));
    // A moved row keeps its first position, where listings anchor on its ID;
    // NULL means it never moved.
    this.store
      .statement(
        'INSERT INTO message_arrivals(jid,id,participant,excluded,unavailable,first_sequence) VALUES (?,?,?,?,?,?)',
      )
      .run(
        jid,
        id,
        participant,
        Number(level === 0),
        Number(level === 1),
        arrival ? Number(arrival.first_sequence ?? arrival.sequence) : null,
      );
  }

  /**
   * Local coverage only: incoming user messages of this conversation, by
   * current arrival position (listings anchor at each ID's first position).
   * Positions are stable across receipts and same-content re-deliveries,
   * move forward once when a message gains content, and are independent of sender
   * timestamps, which have second resolution, can be earlier than an already
   * stored message, or be missing. Positions are one sequence over all chats, so
   * both halves of a proven person share one order. Unsynchronized history is
   * not consulted.
   */
  private *incomingByArrival(
    jid: string,
    order: 'newest-first' | 'oldest-first' = 'newest-first',
    after = 0,
    onlyUnavailable = false,
  ): Generator<IncomingRow> {
    // Deleted bodies are cleared; classify them by the retained private audit copy.
    // The exclusion flag is an index hint; every candidate is classified here.
    const rows = this.store
      .statement(
        `${eitherHalf(
          (
            half,
          ) => `SELECT m.id,m.timestamp,m.json,COALESCE(d.audit_json,m.json) AS original,
      d.id IS NOT NULL AS deleted,a.sequence AS sequence
      FROM message_arrivals a JOIN messages m ON m.jid=a.jid AND m.id=a.id
      AND m.from_me=0 AND m.participant=a.participant
      LEFT JOIN message_deletions d ON d.jid=m.jid AND d.id=m.id
      AND d.from_me=0 AND d.participant=m.participant
      WHERE a.jid=${half} AND a.excluded=0 AND a.sequence>?3${onlyUnavailable ? ' AND a.unavailable=1' : ''}`,
        )} ORDER BY sequence ${order === 'newest-first' ? 'DESC' : 'ASC'}`,
      )
      .iterate(jid, this.store.knownPeer(jid), after);
    for (const row of rows) {
      const original = decodeMessage(String(row.original));
      if (!isIncomingUserMessage(original)) continue;
      const available = Number(row.deleted) === 1 || !contentMissing(original);
      if (onlyUnavailable && available) continue;
      yield {
        id: String(row.id),
        timestamp: Number(row.timestamp) || null,
        available,
        json: String(row.json),
      };
    }
  }

  /**
   * The most recently stored incoming user message (arrival order, the order
   * `--if-latest-incoming` checks), flagged when it is not the newest by timestamp.
   */
  latestIncoming(jid: string): LatestIncoming | null {
    for (const { json: _json, ...message } of this.incomingByArrival(jid))
      return message.timestamp !== null &&
        this.hasIncomingAfterTimestamp(jid, message.timestamp)
        ? { ...message, notNewestByTimestamp: true }
        : message;
    return null;
  }

  /** Whether a stored incoming user message has a timestamp after the given one. */
  private hasIncomingAfterTimestamp(jid: string, timestamp: number): boolean {
    const rows = this.store
      .statement(
        `SELECT COALESCE(d.audit_json,m.json) AS original
      FROM messages m JOIN message_arrivals a ON a.jid=m.jid AND a.id=m.id
      AND a.participant=m.participant
      LEFT JOIN message_deletions d ON d.jid=m.jid AND d.id=m.id
      AND d.from_me=0 AND d.participant=m.participant
      WHERE m.jid IN (?,?) AND m.from_me=0 AND m.timestamp>? AND a.excluded=0`,
      )
      .iterate(jid, this.store.knownPeer(jid), timestamp);
    for (const row of rows)
      if (isIncomingUserMessage(decodeMessage(String(row.original))))
        return true;
    return false;
  }

  /**
   * Incoming user messages positioned after the named one, oldest first,
   * bounded; from the first stored one when it is null or not stored. The
   * anchor is the earliest first position with that ID, so a row that moved
   * when it gained content still anchors where it was first stored: paging by
   * the last listed ID never skips a message, and lists the moved one again.
   */
  private incomingAfterRows(
    jid: string,
    after: string | null,
    limit: number,
  ): { rows: IncomingRow[]; truncated: boolean; afterStored: boolean } {
    const anchor =
      after === null
        ? null
        : this.store
            .statement(
              'SELECT MIN(COALESCE(first_sequence,sequence)) AS sequence FROM message_arrivals WHERE jid IN (?,?) AND id=?',
            )
            .get(jid, this.store.knownPeer(jid), after)?.sequence;
    const afterStored = anchor != null;
    const rows: IncomingRow[] = [];
    for (const row of this.incomingByArrival(
      jid,
      'oldest-first',
      afterStored ? Number(anchor) : 0,
    )) {
      if (rows.length === limit) return { rows, truncated: true, afterStored };
      rows.push(row);
    }
    return { rows, truncated: false, afterStored };
  }

  newerIncoming(
    jid: string,
    expected: string | null,
    limit = 20,
  ): {
    messages: LatestIncoming[];
    truncated: boolean;
    expectedStored: boolean;
  } {
    const { rows, truncated, afterStored } = this.incomingAfterRows(
      jid,
      expected,
      limit,
    );
    return {
      messages: rows.map(({ json: _json, ...message }) => message),
      truncated,
      expectedStored: afterStored,
    };
  }

  /** Counted incoming messages that have no readable content yet, oldest first. */
  unavailableIncoming(
    jid: string,
    limit = 20,
  ): { messages: LatestIncoming[]; truncated: boolean } {
    const messages: LatestIncoming[] = [];
    for (const { json: _json, ...message } of this.incomingByArrival(
      jid,
      'oldest-first',
      0,
      true,
    )) {
      if (messages.length === limit) return { messages, truncated: true };
      messages.push(message);
    }
    return { messages, truncated: false };
  }

  /** Read-only public listing for the guard's follow-up: full message projections. */
  incomingView(jid: string, after: string | null, limit: number) {
    const { rows, truncated, afterStored } = this.incomingAfterRows(
      jid,
      after,
      limit,
    );
    const pins = this.store.messagePins(jid);
    return {
      jid,
      after,
      afterStored,
      messages: rows.map((row) => ({
        ...this.messageView(
          this.store.visibleMessage(decodeMessage(row.json)),
          { pins },
        ),
        available: row.available,
      })),
      truncated,
      latestIncoming: this.latestIncoming(jid),
      coverage: 'local',
    };
  }

  /** Older builds reordered equal-second rowids; keep the whole newest boundary. */
  chatMutationMessages(jid: string): WAMessage[] {
    return this.store
      .statement(
        `SELECT json FROM messages WHERE jid=? AND timestamp=(
          SELECT MAX(timestamp) FROM messages WHERE jid=?
        ) ORDER BY rowid DESC`,
      )
      .all(jid, jid)
      .map((row) => this.store.visibleMessage(decodeMessage(String(row.json))));
  }

  /**
   * The message range of an `archive` patch: every message of the newest
   * second. The SDK sends a ready range unchecked, so an incoming group
   * message without an author is refused here; the caller refuses a chat
   * without a timestamped message.
   */
  chatArchiveRange(jid: string): proto.SyncActionValue.ISyncActionMessageRange {
    const messages = this.chatMutationMessages(jid).map((message) => {
      const { key } = message;
      // History sync can carry a group author only on the message.
      const participant =
        key.fromMe || !jid.endsWith('@g.us')
          ? key.participant
          : rangeAuthor(jid, message);
      return {
        key: participant
          ? { ...key, participant: jidNormalizedUser(participant) }
          : key,
        timestamp: toNumber(message.messageTimestamp ?? 0),
      };
    });
    return { lastMessageTimestamp: messages[0]?.timestamp ?? null, messages };
  }

  /**
   * The message range of a `read`/`unread` patch, in WhatsApp Web's shape
   * (`constructMessageRange`): `lastMessageTimestamp` is the newest counted
   * incoming message, and `messages` lists the counted incoming messages of
   * that second and every own message from it on. WhatsApp Web discards a
   * mark whose range its own range encloses, and it stamps our sends with the
   * server's clock while we store the send clock, up to a second earlier; so
   * own messages stored up to `OWN_CLOCK_MARGIN_SECONDS` earlier enter too
   * (an extra one is harmless, a missing one is not). Without counted
   * incoming messages, the newest own message sets the boundary. Null when
   * the chat has no message either way.
   */
  chatReadRange(
    jid: string,
  ): proto.SyncActionValue.ISyncActionMessageRange | null {
    let last: number | null = null;
    for (const row of this.store
      .statement(
        'SELECT timestamp,json FROM messages WHERE jid=? AND from_me=0 AND timestamp>0 ORDER BY timestamp DESC',
      )
      .iterate(jid))
      if (
        inReadRange(this.store.visibleMessage(decodeMessage(String(row.json))))
      ) {
        last = Number(row.timestamp);
        break;
      }
    if (last === null)
      for (const row of this.store
        .statement(
          'SELECT timestamp,json FROM messages WHERE jid=? AND from_me=1 AND timestamp>0 ORDER BY timestamp DESC',
        )
        .iterate(jid))
        if (isOwnRangeMessage(decodeMessage(String(row.json)))) {
          last = Number(row.timestamp);
          break;
        }
    if (last === null) return null;
    const incoming: proto.SyncActionValue.ISyncActionMessage[] = [];
    const own: proto.SyncActionValue.ISyncActionMessage[] = [];
    for (const row of this.store
      .statement(
        'SELECT id,timestamp,from_me,json FROM messages WHERE jid=? AND timestamp>=? ORDER BY timestamp DESC,rowid DESC',
      )
      .all(jid, last - OWN_CLOCK_MARGIN_SECONDS)) {
      const timestamp = Number(row.timestamp);
      // Deletion redacts content; an own message keeps its kind for the range.
      const stored = decodeMessage(String(row.json));
      const fromMe = Number(row.from_me) === 1;
      if (
        fromMe
          ? !isOwnRangeMessage(stored)
          : timestamp !== last ||
            !inReadRange(this.store.visibleMessage(stored))
      )
        continue;
      const participant = rangeAuthor(jid, stored);
      (fromMe ? own : incoming).push({
        key: {
          remoteJid: stored.key.remoteJid ?? jid,
          fromMe,
          id: String(row.id),
          ...(participant ? { participant } : {}),
        },
        timestamp,
      });
    }
    return {
      lastMessageTimestamp: last,
      messages: [...incoming, ...own].slice(0, MESSAGE_RANGE_LIMIT),
    };
  }

  search(
    query: string,
    limit: number,
    offset: number,
    jid?: string,
  ): WAMessage[] {
    const text = query.normalize('NFKC').toLowerCase();
    // SQLite scans normalized text only. Fetch SDK bodies only for the selected page.
    const rows =
      jid === undefined
        ? this.store
            .statement(
              'SELECT message_rowid FROM message_text WHERE instr(text,?)>0 ORDER BY timestamp DESC,message_rowid DESC LIMIT ? OFFSET ?',
            )
            .all(text, limit, offset)
        : this.store
            .statement(
              `${eitherHalf(
                (half) =>
                  `SELECT message_rowid,timestamp FROM message_text WHERE jid=${half} AND instr(text,?3)>0`,
              )} ORDER BY timestamp DESC,message_rowid DESC LIMIT ?4 OFFSET ?5`,
            )
            .all(jid, this.store.knownPeer(jid), text, limit, offset);
    const body = this.store.statement(
      'SELECT json FROM messages WHERE rowid=?',
    );
    return rows.map((row) => {
      const stored = body.get(Number(row.message_rowid));
      if (!stored)
        throw new Error('Search projection references a missing message');
      return this.store.visibleMessage(decodeMessage(String(stored.json)));
    });
  }

  locateMessage(ref: {
    jid: string;
    id: string;
    fromMe?: boolean;
    participant?: string;
  }): WAMessage {
    const clauses = ['jid=?', 'id=?'];
    const args: (string | number)[] = [ref.jid, ref.id];
    if (ref.fromMe !== undefined) {
      clauses.push('from_me=?');
      args.push(Number(ref.fromMe));
    }
    if (ref.participant !== undefined) {
      // The same author as messageParticipant: group history sync and a late
      // placeholder resend can carry it only on the message, not in its key.
      clauses.push(
        "COALESCE(NULLIF(json_extract(json,'$.key.participant'),''),NULLIF(json_extract(json,'$.participant'),''),json_extract(json,'$.key.participant'))=?",
      );
      args.push(ref.participant);
    }
    const rows = this.store
      .statement(
        `SELECT json FROM messages WHERE ${clauses.join(' AND ')} LIMIT 2`,
      )
      .all(...args);
    if (rows.length === 0) {
      // Only an edit of the original may have arrived; name it, never guess.
      const edits = this.store
        .orphanEditRows(ref.jid, ref.id)
        .filter(
          ({ target }) =>
            (ref.fromMe === undefined || target.fromMe === ref.fromMe) &&
            (ref.participant === undefined ||
              (target.participant || '') === ref.participant),
        )
        .map(({ message }) => message.key.id!);
      const storedIn = edits.length ? undefined : this.store.otherHalfOf(ref);
      throw new CommandError(
        'PRECONDITION_FAILED',
        edits.length
          ? 'Message is not stored for that exact identity; only an edit of it is, under the ID in details.edits'
          : storedIn
            ? 'Message is stored under the other JID of this person, in details.storedIn'
            : 'Message is not stored for that exact identity',
        edits.length
          ? { details: { edits: [...new Set(edits)] } }
          : storedIn
            ? { details: { storedIn } }
            : undefined,
      );
    }
    if (rows.length > 1)
      throw new CommandError(
        'PRECONDITION_FAILED',
        'Ambiguous message ID; provide fromMe and participant',
      );
    const message = decodeMessage(String(rows[0]?.json));
    if (this.store.deletion(message.key))
      throw new CommandError(
        'PRECONDITION_FAILED',
        'Message content is unavailable after deletion or an uncertain chat deletion boundary',
      );
    return message;
  }

  /**
   * The stored message whose media `download` reads, in either half of a proven
   * person. An edit envelope whose
   * original is not stored carries the edited media itself; other protocol
   * envelopes have none.
   */
  mediaMessage(ref: Parameters<MessageHistory['locateMessage']>[0]): WAMessage {
    const message = this.locateMessage({
      ...ref,
      jid: this.store.otherHalfOf(ref) ?? ref.jid,
    });
    return this.withOwnMedia(message);
  }

  /** The same for a stored message already at hand, which must not be deleted. */
  withOwnMedia(message: WAMessage): WAMessage {
    if (!isMessageEdit(message)) return message;
    const orphan = this.store.orphanEdit(message);
    if (!orphan)
      throw new CommandError(
        'PRECONDITION_FAILED',
        'That ID is an edit envelope; use the ID of the edited message',
      );
    if (this.store.deletion(orphan.target))
      throw new CommandError(
        'PRECONDITION_FAILED',
        'Message content is unavailable after deletion or an uncertain chat deletion boundary',
      );
    return { ...message, message: orphan.content };
  }

  messageViews(
    messages: readonly WAMessage[],
    options: { mediaPreview?: boolean } = {},
  ) {
    // The pins of a chat are read once for all its rows.
    const chats = new Map<string, ReturnType<MessagePins['of']>>();
    return messages.map((message) => {
      const jid = message.key.remoteJid ?? '';
      const pins = chats.get(jid) ?? this.store.messagePins(jid);
      chats.set(jid, pins);
      return this.messageView(message, { ...options, pins });
    });
  }

  messageView(
    message: WAMessage,
    options: {
      reactions?: boolean;
      mediaPreview?: boolean;
      pins?: ReturnType<MessagePins['of']>;
    } = {},
  ) {
    const orphan = this.store.orphanEdit(message);
    // The envelope stands in for its missing original: the original's deletion
    // and reactions are this content's too.
    const deletion =
      this.store.deletion(message.key) ??
      (orphan ? this.store.deletion(orphan.target) : undefined);
    return messageOutput(message, {
      ...(options.mediaPreview ? { mediaPreview: true } : {}),
      ...(deletion ? { deletion } : {}),
      ...(orphan
        ? {
            edit: {
              content: orphan.content,
              target: {
                jid: orphan.target.remoteJid ?? null,
                id: orphan.target.id ?? null,
                participant: orphan.target.participant || null,
              },
            },
          }
        : {}),
      edited: this.store.isEdited(message.key),
      pinned: deletion ? undefined : options.pins?.(message.key),
      starred: !deletion && this.store.isStarred(message, orphan?.target),
      // Reactions and receipts follow the body: deletion evidence withholds them too.
      ...(options.reactions === false || deletion
        ? {}
        : {
            reactions: latestReactions(message, [
              ...this.reactionEnvelopes(message),
              ...(orphan ? this.reactionEnvelopes({ key: orphan.target }) : []),
            ]),
          }),
      receipts: deletion ? undefined : this.store.groupReceipts(message.key),
      quoteVisibility: (ref) => this.quoteVisibility(ref),
    });
  }

  /**
   * Stored reaction envelopes that target this message in its chat, or in the
   * person's other half unless that half stores the same ID, in storage order. Message IDs identify the target; only when several stored
   * messages of the chat share that ID must the target key's direction and
   * author match too.
   */
  private reactionEnvelopes(
    message: Pick<WAMessage, 'key' | 'participant'>,
  ): WAMessage[] {
    const { remoteJid: jid, id } = message.key;
    if (!jid || !id) return [];
    const peer = this.store.knownPeer(jid);
    const envelopes = this.store
      .statement(
        `SELECT json FROM messages WHERE jid IN (?,?) AND ${REACTION_TARGET}=?
      AND ${REACTION_TARGET} IS NOT NULL ORDER BY rowid`,
      )
      .all(jid, peer && !this.store.storesId(peer, id) ? peer : null, id)
      .map((row) => decodeMessage(String(row.json)));
    if (!envelopes.length) return [];
    const shared = Number(
      this.store
        .statement('SELECT COUNT(*) AS n FROM messages WHERE jid=? AND id=?')
        .get(jid, id)?.n ?? 0,
    );
    if (shared <= 1) return envelopes;
    const author = messageParticipant(message) ?? '';
    return envelopes.filter((envelope) => {
      const content = normalizeMessageContent(envelope.message);
      const target =
        content?.reactionMessage?.key ??
        content?.encReactionMessage?.targetMessageKey;
      return (
        target?.fromMe === message.key.fromMe &&
        (target?.participant || '') === author
      );
    });
  }

  /**
   * One-off repair, run once per data directory when the runtime starts. Builds
   * before #38 let a failed replay leave its CIPHERTEXT stub on a decoded
   * message, and a reaction stored that way was flagged as an incoming message
   * without content. Clears the flag of the rows that do not count; every other
   * row keeps its flag and position. One transaction with its completion marker;
   * sends nothing.
   */
  repairEnvelopeArrivals(): void {
    const marker = 'envelope-arrivals';
    if (this.store.get<unknown>('store-repair', marker) !== undefined) return;
    this.store.transaction(() => {
      let excluded = 0;
      const rows = this.store
        .statement(
          `SELECT m.jid,m.id,m.participant,m.json
          FROM message_arrivals a JOIN messages m ON m.jid=a.jid AND m.id=a.id
          AND m.from_me=0 AND m.participant=a.participant
          WHERE a.unavailable=1`,
        )
        .all();
      for (const row of rows) {
        if (isIncomingUserMessage(decodeMessage(String(row.json)))) continue;
        this.recordArrival(
          String(row.jid),
          String(row.id),
          String(row.participant),
          0,
        );
        excluded++;
      }
      if (excluded)
        this.store.event('envelope-arrivals-repaired', { excluded });
      this.store.set('store-repair', marker, { at: Date.now(), excluded });
    });
  }

  /** Also hides a quote of a message deleted under the person's other JID. */
  private quoteVisibility(
    ref: QuoteReference,
  ): 'deleted' | 'unknown' | undefined {
    const own = this.quoteVisibilityIn(ref);
    if (own || !ref.jid || !ref.id) return own;
    const peer = this.store.otherHalfOf({ jid: ref.jid, id: ref.id });
    return peer
      ? this.quoteVisibilityIn({
          ...ref,
          jid: peer,
          participant:
            ref.participant === ref.jid ? peer : (ref.participant ?? null),
        })
      : undefined;
  }

  private quoteVisibilityIn(
    ref: QuoteReference,
  ): 'deleted' | 'unknown' | undefined {
    if (!ref.jid) return undefined;
    if (!ref.id)
      return this.store.get<number>('chat-delete-boundary', ref.jid) ===
        undefined
        ? undefined
        : 'unknown';
    const rows = this.store
      .statement(
        'SELECT from_me,participant,source FROM message_deletions WHERE jid=? AND id=?',
      )
      .all(ref.jid, ref.id);
    if (rows.length && !ref.participant) return 'unknown';
    const matches = rows.filter(
      (row) =>
        row.participant === ref.participant ||
        (row.from_me === 0 &&
          row.participant === '' &&
          ref.participant === ref.jid),
    );
    if (matches.length)
      return matches.some((row) => row.source !== 'chat-delete-boundary')
        ? 'deleted'
        : 'unknown';
    // An own message may have no stored participant. Do not attribute it by guesswork.
    if (rows.some((row) => row.from_me === 1)) return 'unknown';
    const barrier = this.store.get<number>('chat-delete-boundary', ref.jid);
    if (barrier === undefined) return undefined;
    // An embedded quote has no timestamp. Only an exact newer observation can clear the boundary.
    const known = this.store
      .statement('SELECT json FROM messages WHERE jid=? AND id=?')
      .all(ref.jid, ref.id)
      .map((row) => decodeMessage(String(row.json)))
      .filter(
        (message) =>
          ref.participant &&
          (messageParticipant(message) === ref.participant ||
            (message.key.fromMe === false &&
              !messageParticipant(message) &&
              ref.participant === ref.jid)),
      );
    return known.length === 1 &&
      toNumber(known[0]?.messageTimestamp ?? 0) * 1000 > barrier
      ? undefined
      : 'unknown';
  }
}
