import type { ChatUpdate, Contact, WAMessage, WAMessageKey } from 'baileys';
import type { ChatAppStateAction } from './app-state.js';
import { chatOutput, isUnreadCount } from './output.js';
import { ownRead } from './own-read.js';
import {
  activityTimestamp,
  chatUnreadSql,
  isOwnRangeMessage,
  isPin,
  unreadWeight,
} from './store-classify.js';
import { decode, decodeMessage } from './store-codec.js';
import type { Contacts } from './store-contacts.js';
import { OWN_CLOCK_MARGIN_SECONDS } from './store-history.js';
import type { MessageHistory } from './store-history.js';
import type { StoredMessages } from './store-messages.js';
import type {
  CliRead,
  CounterFrontier,
  OwnReadCoverage,
  PendingChatState,
  StoreRecords,
} from './store-types.js';

type UnreadCandidate = { id: string; timestamp: number; placeholder: boolean };

type UnstoredMessage = { id: string; timestamp: number | null };

type JournaledRead = { sequence: number; key: WAMessageKey; readAt: number };

/** The incoming messages an SDK unread increment carried. */
export function incrementMessages(
  chat: ChatUpdate,
): { id: string; timestamp: number }[] {
  return (chat.messages ?? []).flatMap(({ message }) => {
    const key = message?.key;
    const timestamp = activityTimestamp(message?.messageTimestamp);
    if (
      !message ||
      !key?.id ||
      key.remoteJid !== chat.id ||
      key.fromMe !== false ||
      timestamp === null ||
      unreadWeight({ ...message, key }) !== 'message'
    )
      return [];
    return [{ id: key.id, timestamp }];
  });
}

/**
 * Receipts are cumulative: reading the newest receipted messages reads
 * everything older. Every counted message at that second needs its own
 * receipt (the order within a second is unknown), and an unavailable
 * placeholder counts as read up to the read time.
 */
export function covers(
  coverage: OwnReadCoverage,
  message: UnreadCandidate,
): boolean {
  return (
    message.timestamp < coverage.timestamp ||
    (message.timestamp === coverage.timestamp &&
      coverage.ids.includes(message.id)) ||
    (message.placeholder && message.timestamp <= coverage.readAt)
  );
}

/** What it needs from the store. */
type Source = Pick<StoreRecords, 'statement' | 'get' | 'ids' | 'request'> &
  Pick<Contacts, 'knownPeer' | 'chat'> &
  Pick<MessageHistory, 'hasIncoming'> &
  Pick<StoredMessages, 'visibleMessage'>;

/** What the journal and the stored messages prove, or leave in doubt, about what was read and archived. */
export class ReadEvidence {
  constructor(private readonly store: Source) {}

  /**
   * Whether the person's other half knows of an incoming message from the
   * range's boundary on that was never stored. Older ones say nothing: that
   * part of the conversation ended before this one.
   */
  unstoredInPeer(jid: string, from: number): boolean {
    const peer = this.store.knownPeer(jid);
    if (!peer) return false;
    const frontier = this.store.get<CounterFrontier>('counter-frontier', peer);
    return (
      this.store
        .statement(
          `SELECT 1 FROM values_store WHERE category='unstored-arrival'
          AND id>?1||' ' AND id<?1||'!' LIMIT 1`,
        )
        .get(peer) !== undefined ||
      this.unstoredInState(peer).some(
        ({ timestamp }) => timestamp !== null && timestamp >= from,
      ) ||
      (frontier !== undefined &&
        frontier.timestamp >= from &&
        frontier.ids.some((id) => !this.store.hasIncoming(peer, id)))
    );
  }

  /**
   * Whether a message was outside the range this CLI's `read` sent. Incoming:
   * any counted one first stored (or first readable) after it, whatever its
   * timestamp, unless the own device read it. Own: only until the response, as
   * WhatsApp Web discards a range that misses one of its own newest messages.
   */
  outsideRead(read: CliRead, message: WAMessage): boolean {
    const { remoteJid: jid, id, fromMe, participant } = message.key;
    const timestamp = activityTimestamp(message.messageTimestamp);
    if (!jid || !id) return false;
    if (fromMe)
      return (
        !read.accepted &&
        isOwnRangeMessage(message) &&
        timestamp !== null &&
        timestamp >= read.timestamp - OWN_CLOCK_MARGIN_SECONDS &&
        !read.ids.includes(id)
      );
    const weight = unreadWeight(message);
    if (!weight) return false;
    if (timestamp === null) return true;
    const coverage = this.store.get<OwnReadCoverage>('own-read', jid);
    if (
      coverage &&
      covers(coverage, { id, timestamp, placeholder: weight === 'placeholder' })
    )
      return false;
    const arrival = this.store
      .statement(
        'SELECT sequence FROM message_arrivals WHERE jid=? AND id=? AND participant=?',
      )
      .get(jid, id, participant ?? '')?.sequence;
    return (
      arrival === undefined ||
      Number(arrival) > read.arrival ||
      timestamp > read.timestamp ||
      (timestamp === read.timestamp && !read.ids.includes(id))
    );
  }

  /** Pending intents on one field whose stored response is version-matched. */
  acceptedIntents(field: keyof PendingChatState) {
    const kind = field === 'archived' ? 'archive' : 'mark-read';
    return this.store.ids('pending-chat').flatMap((jid) => {
      const intent = this.store.get<PendingChatState>('pending-chat', jid)?.[
        field
      ];
      if (!intent) return [];
      const request = this.store.request(intent.key);
      const response = request?.appStateResponse;
      return request?.operation.kind === kind &&
        response?.status === 'version-matched'
        ? [{ jid, intent, response }]
        : [];
    });
  }

  /**
   * An SDK increment whose messages the own device already read: content
   * arriving late for a covered placeholder, or an out-of-order delivery.
   */
  coveredIncrement(chat: ChatUpdate): boolean {
    if (
      !chat.id ||
      !isUnreadCount(chat.unreadCount) ||
      chat.unreadCount <= 0 ||
      chat.markedAsUnread !== undefined
    )
      return false;
    const coverage = this.store.get<OwnReadCoverage>('own-read', chat.id);
    const incoming = incrementMessages(chat);
    if (!coverage || !incoming.length) return false;
    return incoming.every((message) => {
      const stored = this.store
        .statement(
          'SELECT json FROM messages WHERE jid=? AND id=? AND from_me=0',
        )
        .all(chat.id!, message.id);
      const placeholder =
        stored.length === 1 &&
        unreadWeight(
          this.store.visibleMessage(decodeMessage(String(stored[0]!.json))),
        ) === 'placeholder';
      return covers(coverage, { ...message, placeholder });
    });
  }

  /**
   * Counted incoming messages at or after `from`: stored rows, and the newest
   * message an SDK increment carried even if its upsert was never stored.
   */
  unreadCandidates(jid: string, from: number): UnreadCandidate[] {
    const found = new Map<string, UnreadCandidate>();
    // Older builds counted one, and kept it as the newest message.
    const pins = new Set<string>();
    for (const row of this.store
      .statement(
        'SELECT id,timestamp,json FROM messages WHERE jid=? AND from_me=0 AND timestamp>=?',
      )
      .all(jid, from)) {
      const message = decodeMessage(String(row.json));
      if (isPin(message)) pins.add(String(row.id));
      const weight = unreadWeight(this.store.visibleMessage(message));
      if (weight)
        found.set(String(row.id), {
          id: String(row.id),
          timestamp: Number(row.timestamp),
          placeholder: weight === 'placeholder',
        });
    }
    const frontier = this.store.get<CounterFrontier>('counter-frontier', jid);
    if (frontier && frontier.timestamp >= from)
      for (const id of frontier.ids)
        if (!found.has(id) && !pins.has(id))
          found.set(id, {
            id,
            timestamp: frontier.timestamp,
            // Its increment counted it; a deletion since makes it unavailable.
            placeholder: this.incomingDeleted(jid, id),
          });
    return [...found.values()];
  }

  incomingDeleted(jid: string, id: string): boolean {
    return !!this.store
      .statement(
        'SELECT 1 FROM message_deletions WHERE jid=? AND id=? AND from_me=0',
      )
      .get(jid, id);
  }

  newestIncomingTimestamp(jid: string): number | null {
    const frontier = this.store.get<CounterFrontier>('counter-frontier', jid);
    for (const row of this.store
      .statement(
        'SELECT timestamp,json FROM messages WHERE jid=? AND from_me=0 AND timestamp>? ORDER BY timestamp DESC',
      )
      .iterate(jid, frontier?.timestamp ?? 0))
      if (
        unreadWeight(
          this.store.visibleMessage(decodeMessage(String(row.json))),
        ) === 'message'
      )
        return Number(row.timestamp);
    return frontier?.timestamp ?? null;
  }

  /**
   * Journaled own read receipts, in order, for stored messages of the chats that
   * are unread now, without a pending `read`/`unread`. A history chunk can carry
   * a newer unread count and journals no JIDs, so a receipt from before the last
   * one counts only if the chat was not observed since the receipt.
   */
  journaledOwnReads(
    me: Pick<Contact, 'id' | 'lid'>,
  ): Map<string, JournaledRead[]> {
    const unread = new Map(
      this.store
        .statement(
          `SELECT jid,observed_at FROM chats WHERE ${chatUnreadSql('json')}=1`,
        )
        .all()
        .map((row) => [String(row.jid), Number(row.observed_at)] as const)
        .filter(
          ([jid]) =>
            !this.store.get<PendingChatState>('pending-chat', jid)?.unread,
        ),
    );
    const reads = new Map<string, JournaledRead[]>();
    if (!unread.size) return reads;
    const chunk = Number(
      this.store
        .statement(
          `SELECT MAX(sequence) AS sequence FROM events
          WHERE kind='history-chunk' AND json_extract(json,'$.chats')>0`,
        )
        .get()?.sequence ?? 0,
    );
    for (const row of this.store
      .statement(
        `SELECT e.sequence,e.at,r.value AS json FROM events e,json_each(e.json) r
        WHERE e.kind='participant-receipts'
        AND json_extract(r.value,'$.receipt.readTimestamp') IS NOT NULL
        AND json_extract(r.value,'$.key.remoteJid') IN (SELECT value FROM json_each(?))
        ORDER BY e.sequence`,
      )
      .iterate(JSON.stringify([...unread.keys()]))) {
      const read = ownRead(me, decode(String(row.json)));
      const jid = read?.key.remoteJid;
      if (
        !read ||
        !jid ||
        !read.key.id ||
        !this.store.hasIncoming(jid, read.key.id)
      )
        continue;
      const list = reads.get(jid) ?? [];
      const sequence = Number(row.sequence);
      if (sequence > chunk || unread.get(jid)! < Number(row.at))
        list.push({ sequence, ...read });
      reads.set(jid, list);
    }
    return reads;
  }

  /** The incoming messages an SDK increment carried that were never stored. */
  private unstoredMessages(
    jid: string,
    { messages }: ChatUpdate,
  ): UnstoredMessage[] {
    return (messages ?? []).flatMap(({ message }) =>
      message?.key?.id &&
      message.key.fromMe === false &&
      !isPin(message) &&
      !this.store.hasIncoming(jid, message.key.id)
        ? [
            {
              id: message.key.id,
              timestamp: activityTimestamp(message.messageTimestamp),
            },
          ]
        : [],
    );
  }

  /**
   * As `unstoredMessages`, for what older builds left outside the journal. The
   * chat row is written before the SDK's buffer, the journal and messages after
   * it: a stop in between leaves the last increment only in the row.
   */
  unstoredInState(
    jid: string,
    chat: ChatUpdate = this.store.chat(jid) ?? {},
  ): UnstoredMessage[] {
    const unpaired =
      this.store.get<UnstoredMessage[]>('unpaired-upserts', jid) ?? [];
    return [
      ...unpaired.filter(({ id }) => !this.store.hasIncoming(jid, id)),
      ...this.unstoredMessages(jid, chat),
    ];
  }

  /**
   * For each chat, the last journal sequence of anything that made it unread:
   * only a later own receipt can have read it. No entry when the chat must stay
   * unread whatever its receipts say. Markers and deletions also count on a JID
   * ever mapped to the chat, which can be the same conversation.
   */
  unreadDoubts(
    receipts: ReadonlyMap<string, readonly JournaledRead[]>,
  ): Map<string, number> {
    if (!receipts.size) return new Map();
    const chunkAt = Number(
      this.store
        .statement(
          `SELECT MAX(at) AS at FROM events
          WHERE kind='history-chunk' AND json_extract(json,'$.chats')>0`,
        )
        .get()?.at ?? 0,
    );
    const chats = [...receipts].map(([jid, reads]) => ({
      jid,
      reads,
      newest: this.newestIncomingTimestamp(jid),
      after: 0,
      journaledAt: chunkAt,
      blocked: false,
    }));
    type Doubted = (typeof chats)[number];
    const own = new Map(chats.map((chat) => [chat.jid, chat]));
    const linked = new Map<string, Doubted[]>();
    for (const chat of chats)
      for (const jid of [chat.jid, ...this.everLinked(chat.jid)])
        linked.set(jid, [...(linked.get(jid) ?? []), chat]);
    const watched = JSON.stringify([...linked.keys()]);

    // As `supersedeMarker`: only a message from a strictly later second
    // replaces a marker. A deletion hides everything up to its time.
    const reset = (jid: string, sequence: number, at: number | null): void => {
      for (const chat of linked.get(jid) ?? []) {
        chat.after = Math.max(chat.after, sequence);
        if (
          at === null ||
          chat.newest === null ||
          chat.newest <= Math.floor(at / 1000)
        )
          chat.blocked = true;
      }
    };

    // A marker the stored state still shows, also as builds before #88 kept it.
    for (const [jid, affected] of linked) {
      const state = this.store.chat(jid);
      if (
        state?.markedAsUnread === true ||
        state?.unreadCount === -1 ||
        this.store.get<unknown>('unread-marker', jid) ||
        this.store.get<unknown>('manual-unread-marker', jid)
      )
        for (const chat of affected) chat.blocked = true;
    }
    // A counted message that was never stored cannot be seen as unread later.
    const lost = (chat: Doubted, messages: UnstoredMessage[]): void => {
      if (
        messages.some(
          ({ timestamp }) =>
            timestamp === null ||
            chat.newest === null ||
            timestamp >= chat.newest,
        )
      )
        chat.blocked = true;
    };
    for (const chat of chats) lost(chat, this.unstoredInState(chat.jid));

    // WhatsApp can deliver a message again after its receipt (undecryptable
    // first, for one). Neutral only when receipted messages explain the whole
    // count: the SDK can merge counts and keep only the last message.
    const redelivered = (
      { jid, reads }: Doubted,
      { unreadCount, messages }: ChatUpdate,
      sequence: number,
    ): boolean => {
      const keys = (messages ?? []).map(({ message }) => message?.key);
      return (
        new Set(keys.map((key) => key?.id)).size >= unreadCount! &&
        keys.every(
          (key) =>
            key?.remoteJid === jid &&
            key.fromMe === false &&
            reads.some(
              (read) => read.key.id === key.id && read.sequence < sequence,
            ),
        )
      );
    };

    for (const row of this.store
      .statement(
        `SELECT e.sequence,e.at,e.kind,c.value AS json FROM events e,json_each(e.json) c
        WHERE e.kind IN ('chats.update','chats.upsert')
        AND json_extract(c.value,'$.id') IN (SELECT value FROM json_each(?))`,
      )
      .iterate(watched)) {
      const update = decode<ChatUpdate>(String(row.json));
      const jid = update.id!;
      const sequence = Number(row.sequence);
      if (update.markedAsUnread === true || update.unreadCount === -1)
        reset(jid, sequence, Number(row.at));
      const chat = own.get(jid);
      if (!chat) continue;
      // The journal keeps only the JID of an upsert, not the count it carried.
      if (
        row.kind === 'chats.upsert' ||
        (isUnreadCount(update.unreadCount) &&
          update.unreadCount > 0 &&
          !redelivered(chat, update, sequence))
      )
        chat.after = Math.max(chat.after, sequence);
      chat.journaledAt = Math.max(chat.journaledAt, Number(row.at));
      lost(chat, this.unstoredMessages(jid, update));
    }
    // Likewise a snapshot's count, which names no message: an observation newer
    // than its journal is one the repair cannot see.
    for (const chat of chats)
      if (this.observedAt(chat.jid) > chat.journaledAt) chat.blocked = true;
    for (const row of this.store
      .statement(
        `SELECT sequence,at,jid FROM (
        SELECT sequence,at,d.value AS jid FROM events e,json_each(e.json) d
          WHERE kind='chats.delete'
        UNION ALL
        SELECT sequence,at,json_extract(json,'$.jid') FROM events
          WHERE kind='chat-read-insufficient'
        UNION ALL
        SELECT sequence,CASE WHEN json_extract(json,'$.timestamp')>0
            THEN json_extract(json,'$.timestamp') ELSE at END,json_extract(json,'$.jid')
          FROM events WHERE kind='app-state.chat-action'
          AND json_extract(json,'$.source')='sync'
          AND json_extract(json,'$.action.kind')='mark-read'
          AND json_extract(json,'$.action.read')=0
      ) WHERE jid IN (SELECT value FROM json_each(?))`,
      )
      .all(watched))
      reset(String(row.jid), Number(row.sequence), Number(row.at));
    // This CLI's own `unread`: dated by the server's response, as its marker is.
    for (const row of this.store
      .statement(
        `SELECT json_extract(json,'$.operation.jid') AS jid,
        json_extract(json,'$.appStateResponse.receivedAt') AS at FROM requests
        WHERE json_extract(json,'$.operation.kind')='mark-read'
        AND json_extract(json,'$.operation.value')=0
        AND json_extract(json,'$.operation.jid') IN (SELECT value FROM json_each(?))`,
      )
      .all(watched))
      reset(String(row.jid), 0, row.at === null ? null : Number(row.at));
    return new Map(
      chats
        .filter(({ blocked }) => !blocked)
        .map(({ jid, after }) => [jid, after]),
    );
  }

  /** The range each `read` sent, from the SDK's local echo of its patch. */
  journaledReadRanges(
    candidates: readonly { intent: { key: string } }[],
  ): Map<string, { lastMessageTimestamp: number; ids: string[] }> {
    if (!candidates.length) return new Map();
    return new Map(
      this.store
        .statement(
          `SELECT json FROM events WHERE kind='app-state.chat-action'
          AND json_extract(json,'$.source')='local-echo'
          AND json_extract(json,'$.action.read')=1
          AND json_extract(json,'$.requestId') IN (SELECT value FROM json_each(?))`,
        )
        .all(JSON.stringify(candidates.map(({ intent }) => intent.key)))
        .flatMap(({ json }) => {
          const echo = decode<{
            requestId: string;
            messageRange?: ChatAppStateAction['messageRange'];
          }>(String(json));
          const { lastMessageTimestamp, messages } = echo.messageRange ?? {};
          return lastMessageTimestamp && messages
            ? [
                [
                  echo.requestId,
                  {
                    lastMessageTimestamp,
                    ids: messages.flatMap(({ id }) => id ?? []),
                  },
                ] as const,
              ]
            : [];
        }),
    );
  }

  /**
   * Why an accepted `read` must stay pending, per chat; no entry when nothing
   * unread outside its range can exist. "After" starts at the intent: what came
   * between it and the response has no provable order. A JID ever mapped to the
   * chat can be the same conversation, so its events count too.
   */
  acceptedReadDoubts(
    candidates: ReturnType<ReadEvidence['acceptedIntents']>,
    ranges: ReadonlyMap<
      string,
      { lastMessageTimestamp: number; ids: string[] }
    >,
  ): Map<string, string> {
    const doubts = new Map<string, string>();
    if (!candidates.length) return doubts;
    const attempts = new Map(
      this.store
        .statement(
          `SELECT json_extract(json,'$.key') AS key,MIN(sequence) AS sequence,at
          FROM events WHERE kind='operation-attempt'
          AND json_extract(json,'$.key') IN (SELECT value FROM json_each(?))
          GROUP BY 1`,
        )
        .all(JSON.stringify(candidates.map(({ intent }) => intent.key)))
        .map(
          (row) =>
            [
              String(row.key),
              { sequence: Number(row.sequence), at: Number(row.at) },
            ] as const,
        ),
    );
    const reads = candidates.flatMap(({ jid, intent, response }) => {
      const attempt = attempts.get(intent.key);
      const range = ranges.get(intent.key);
      if (intent.superseded || !this.store.chat(jid) || !attempt || !range) {
        doubts.set(
          jid,
          intent.superseded
            ? 'linked-chat-observed'
            : !this.store.chat(jid)
              ? 'no-chat'
              : 'no-journaled-range',
        );
        return [];
      }
      return [{ jid, attempt, range, response, linked: this.everLinked(jid) }];
    });
    if (!reads.length) return doubts;
    const doubt = (jid: string, reason: string): void => {
      if (!doubts.has(jid)) doubts.set(jid, reason);
    };
    const own = new Map(reads.map((read) => [read.jid, read]));
    const watching = new Map<string, typeof reads>();
    for (const read of reads)
      for (const jid of [read.jid, ...read.linked])
        watching.set(jid, [...(watching.get(jid) ?? []), read]);
    const watched = JSON.stringify([...watching.keys()]);
    const first = Math.min(...reads.map(({ attempt }) => attempt.sequence));
    const after = (jid: string, sequence: number, reason: string): void => {
      for (const read of watching.get(jid) ?? [])
        if (sequence > read.attempt.sequence) doubt(read.jid, reason);
    };

    // Anything that made a chat unread, or ended its conversation. An upsert's
    // journal entry does not say what count it carried.
    for (const row of this.store
      .statement(
        `SELECT * FROM (
        SELECT sequence,d.value AS jid,'deletion' AS reason
          FROM events e,json_each(e.json) d WHERE kind='chats.delete' AND sequence>?1
        UNION ALL
        SELECT sequence,json_extract(c.value,'$.id'),'chat-snapshot'
          FROM events e,json_each(e.json) c WHERE kind='chats.upsert' AND sequence>?1
        UNION ALL
        SELECT sequence,json_extract(json,'$.jid'),'unread-marker'
          FROM events WHERE kind='chat-read-insufficient' AND sequence>?1
        UNION ALL
        SELECT sequence,json_extract(json,'$.jid'),'unread-marker'
          FROM events WHERE kind='app-state.chat-action' AND sequence>?1
          AND json_extract(json,'$.action.read')=0
        UNION ALL
        SELECT sequence,json_extract(json,'$.jid'),'unread-marker'
          FROM events WHERE kind='operation-attempt' AND sequence>?1
          AND json_extract(json,'$.kind')='mark-read'
          AND (SELECT json_extract(r.json,'$.operation.value') FROM requests r
            WHERE r.key=json_extract(events.json,'$.key'))=0
      ) WHERE jid IN (SELECT value FROM json_each(?2))`,
      )
      .all(first, watched))
      after(String(row.jid), Number(row.sequence), String(row.reason));
    for (const row of this.store
      .statement(
        `SELECT e.sequence,c.value AS json FROM events e,json_each(e.json) c
        WHERE e.kind='chats.update'
        AND json_extract(c.value,'$.id') IN (SELECT value FROM json_each(?))`,
      )
      .iterate(watched)) {
      const update = decode<ChatUpdate>(String(row.json));
      const jid = update.id!;
      if (chatOutput(update).unread)
        after(jid, Number(row.sequence), 'unread-count');
      if (own.has(jid) && this.unstoredMessages(jid, update).length)
        doubt(jid, 'unknown-message');
    }

    // Incoming messages delivered after the intent, or given content after it
    // (an update without a status), whatever their timestamp.
    for (const row of this.store
      .statement(
        `SELECT * FROM (
        SELECT sequence,json_extract(k.value,'$.remoteJid') AS jid,json_extract(k.value,'$.id') AS id
          FROM events e,json_each(e.json,'$.keys') k
          WHERE kind='messages.upsert' AND sequence>?1 AND json_extract(k.value,'$.fromMe')=0
        UNION ALL
        SELECT sequence,json_extract(u.value,'$.key.remoteJid'),json_extract(u.value,'$.key.id')
          FROM events e,json_each(e.json) u
          WHERE kind='messages.update' AND sequence>?1 AND json_extract(u.value,'$.key.fromMe')=0
          AND json_extract(u.value,'$.status') IS NULL
      ) WHERE jid IN (SELECT value FROM json_each(?2))`,
      )
      .all(first, watched)) {
      const jid = String(row.jid);
      const stored = this.store
        .statement(
          'SELECT json FROM messages WHERE jid=? AND id=? AND from_me=0',
        )
        .all(jid, String(row.id));
      if (
        !stored.length ||
        stored.some(({ json }) =>
          unreadWeight(this.store.visibleMessage(decodeMessage(String(json)))),
        )
      )
        after(jid, Number(row.sequence), 'message-after');
    }

    // History sync journals no message keys: once a chunk came after an intent,
    // only a message journaled before that intent was certainly stored by then.
    const chunk = Number(
      this.store
        .statement(
          `SELECT MAX(sequence) AS sequence FROM events
          WHERE kind='history-chunk' AND json_extract(json,'$.messages')>0`,
        )
        .get()?.sequence ?? 0,
    );
    const known = new Map<string, number>();
    if (chunk > first)
      for (const row of this.store
        .statement(
          `SELECT json_extract(k.value,'$.remoteJid') AS jid,json_extract(k.value,'$.id') AS id,
          MIN(sequence) AS sequence FROM events e,json_each(e.json,'$.keys') k
          WHERE kind='messages.upsert'
          AND json_extract(k.value,'$.remoteJid') IN (SELECT value FROM json_each(?))
          GROUP BY 1,2`,
        )
        .all(JSON.stringify([...own.keys()])))
        known.set(`${String(row.jid)} ${String(row.id)}`, Number(row.sequence));

    for (const { jid, attempt, range, response, linked } of reads) {
      if (doubts.has(jid)) continue;
      for (const id of [jid, ...linked])
        if (
          this.store.get<unknown>('unread-marker', id) ||
          this.store.get<unknown>('manual-unread-marker', id)
        )
          doubt(jid, 'unread-marker');
      // The linked chat's own messages are outside this chat's range.
      for (const id of linked) {
        const state = this.store.chat(id);
        if (state && chatOutput(state).unread) doubt(jid, 'linked-chat-unread');
        if (this.unreadCandidates(id, Math.floor(attempt.at / 1000)).length > 0)
          doubt(jid, 'message-after');
      }
      const boundary = range.lastMessageTimestamp;
      if (
        this.unreadCandidates(jid, boundary).some(
          ({ id, timestamp }) =>
            timestamp !== boundary || !range.ids.includes(id),
        )
      )
        doubt(jid, 'message-outside-range');
      // Ranges sent before #89 could miss an own reply, and WhatsApp Web
      // discards such a read.
      if (
        this.store
          .statement(
            'SELECT id,json FROM messages WHERE jid=? AND from_me=1 AND timestamp BETWEEN ? AND ?',
          )
          .all(
            jid,
            boundary - OWN_CLOCK_MARGIN_SECONDS,
            Math.floor(response.receivedAt / 1000) + OWN_CLOCK_MARGIN_SECONDS,
          )
          .some(
            ({ id, json }) =>
              !range.ids.includes(String(id)) &&
              isOwnRangeMessage(decodeMessage(String(json))),
          )
      )
        doubt(jid, 'own-message-outside-range');
      if (
        chunk > attempt.sequence &&
        this.unreadCandidates(jid, 0).some(
          ({ id }) =>
            (known.get(`${jid} ${id}`) ?? Infinity) > attempt.sequence,
        )
      )
        doubt(jid, 'history-after');
    }
    return doubts;
  }

  private observedAt(jid: string): number {
    return Number(
      this.store.statement('SELECT observed_at FROM chats WHERE jid=?').get(jid)
        ?.observed_at ?? 0,
    );
  }

  /** Every JID ever mapped to this one, also after a conflict. */
  everLinked(jid: string): string[] {
    return this.store
      .statement(
        'SELECT lid AS jid FROM identity_mappings WHERE pn=?1 UNION SELECT pn FROM identity_mappings WHERE lid=?1',
      )
      .all(jid)
      .map((row) => String(row.jid));
  }
}
