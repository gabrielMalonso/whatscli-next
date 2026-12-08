import {
  constants,
  closeSync,
  fstatSync,
  openSync,
  readdirSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { StatementSync } from 'node:sqlite';
import {
  getContentType,
  jidNormalizedUser,
  normalizeMessageContent,
  proto,
  toNumber,
} from 'baileys';
import type {
  AppStatePatchResponse,
  AuthenticationCreds,
  BaileysEventMap,
  Chat,
  ChatAppStateAction,
  ChatUpdate,
  Contact,
  WAMessage,
  WAMessageKey,
  WAMessageUpdate,
} from 'baileys';
import {
  chatOutput,
  isUnreadCount,
  latestReactions,
  messageOutput,
  messageParticipant,
  messageText,
} from './output.js';
import type { Deletion, QuoteReference } from './output.js';
import { chatKind, contactJid, isLid, isPn } from './identity.js';
import type { IdentitySource, RecipientCheck } from './identity.js';
import type { ChatFilters, ChatInclude, QuoteSelector } from './protocol.js';
import type { QuoteSnapshot } from './quoted-text.js';
import { decode, decodeMessage, encode } from './store-codec.js';
import { REACTION_TARGET, createSchema } from './store-schema.js';
import { receiptUserJid } from './send-route.js';
import type { SendRoute } from './send-route.js';
import { CommandError } from './errors.js';
import {
  decodeMessageEdit,
  isMessageEdit,
  messageEditTarget,
  messageEditTimestamp,
  plainEditedContent,
  retainMessageSecret,
  withoutDerivedMessageEdit,
} from './message-edits.js';
import {
  checkPrivatePath,
  ensurePrivateDirectory,
  isMissing,
} from './private-paths.js';

export { decode, encode } from './store-codec.js';

export type Operation =
  | { kind: 'send'; jid: string; text: string; quote?: QuoteSelector }
  | {
      kind: 'send-file';
      jid: string;
      path: string;
      mime: string;
      caption: string;
      bytes: number;
      sha256: string;
    }
  | {
      kind: 'send-contact';
      jid: string;
      name: string;
      phone: string;
      vcard: string;
    }
  | ({ kind: 'archive'; jid: string; value: boolean } & IncomingGuard)
  | ({ kind: 'mark-read'; jid: string; value: boolean } & IncomingGuard);

/**
 * Optional chat-mutation precondition, part of the immutable intent: the ID of
 * the latest locally stored incoming user message the caller saw, or null when
 * it saw none. Absent means unguarded.
 */
export type IncomingGuard = { ifLatestIncoming?: string | null };
/** available: false while the content could still arrive (undecrypted or missing, not deleted). */
export type LatestIncoming = {
  id: string;
  timestamp: number | null;
  available: boolean;
};
type IncomingRow = LatestIncoming & { json: string };

export function isSendOperation(
  operation: Operation,
): operation is Extract<
  Operation,
  { kind: 'send' | 'send-file' | 'send-contact' }
> {
  return (
    operation.kind === 'send' ||
    operation.kind === 'send-file' ||
    operation.kind === 'send-contact'
  );
}

export type RequestRecord = {
  key: string;
  operation: Operation;
  messageId: string | null;
  readonly route?: SendRoute;
  readonly quote?: QuoteSnapshot;
  attempt: 'uncertain' | 'sdk-returned';
  acceptance: 'unknown' | 'server-ack';
  delivery: 'unknown' | 'delivered';
  read: 'unknown' | 'read';
  errorObserved: boolean;
  appStateResponse?: {
    collection: 'regular_low';
    version: number;
    receivedAt: number;
  } & (
    | { status: 'version-matched'; serverVersion: number }
    | { status: 'response-received'; serverVersion?: number }
  );
};

/**
 * An independent observation of the same field on the PN's known LID peer.
 * The PN chat itself is still unobserved; this only retires the requested
 * value from queue matching. It is not a server response or a PN observation.
 */
export type PendingSuperseded = {
  jid: string;
  source: 'linked-peer-observation';
  mapping: 'known';
  observedAt: number;
};
type PendingIntent = {
  key: string;
  value: boolean;
  superseded?: PendingSuperseded;
};
export type PendingChatState = {
  archived?: PendingIntent;
  unread?: PendingIntent;
};
/** Pending keys of a LID's known PN peer when a chat observation was captured. */
export type PeerPendingKeys = {
  jid: string;
} & Record<keyof PendingChatState, string | null>;

/**
 * A visibility hint for the other half of a known PN/LID pair. Only local
 * values observed under the peer's own exact JID; nothing is combined.
 */
export type LinkedPeer =
  | { mapping: 'unknown' | 'conflict'; jid: null }
  | {
      mapping: 'known';
      jid: string;
      observedChat: boolean;
      hasMessages: boolean;
      activity: { timestamp: unknown; source: unknown } | null;
      unread: boolean | null;
      archived: boolean | null;
      latestIncoming: LatestIncoming | null;
    };

/**
 * SQL for the LID of chat `c` when its PN/LID mapping is known (each endpoint
 * has exactly that one partner), as in contactView. NULL otherwise.
 */
const knownLidSql = `(SELECT m.lid FROM identity_mappings m WHERE m.pn=c.jid
  AND NOT EXISTS (SELECT 1 FROM identity_mappings o WHERE o.pn=m.pn AND o.lid<>m.lid)
  AND NOT EXISTS (SELECT 1 FROM identity_mappings o WHERE o.lid=m.lid AND o.pn<>m.pn) LIMIT 1)`;

/** Pure-SQL equivalent of chatOutput(chat).unread, avoiding JS FFI + JSON.parse per row. */
const chatUnreadSql = (col: string): string =>
  `(CASE WHEN json_type(${col},'$.markedAsUnread')='true' THEN 1
    WHEN json_type(${col},'$.unreadCount')='integer'
      AND json_extract(${col},'$.unreadCount') BETWEEN -1 AND 9007199254740991
      THEN json_extract(${col},'$.unreadCount')<>0
    ELSE NULL END)`;

type ReceiptUnreadRange = {
  // Earlier persisted ranges omitted this and required an observed-zero baseline.
  baseline?: 'observed-read' | 'manual-unread';
  // Last message boundary at the observed zero, before the first increment.
  readFrontier?: { timestamp: number; readAt?: number };
  manualMarker?: { timestamp: number; frontier: number; version: number };
  messages: {
    id: string;
    timestamp: number;
    readAt?: number;
    notified?: boolean;
  }[];
};

type BufferedMessageKey = { id: string; timestamp: number | null };

type ManualUnreadMarker = { awaitingCounter: boolean } & (
  | { qualified: false }
  | {
      qualified: true;
      timestamp: number;
      frontier: number;
      version: number;
    }
);

type ReadReconciliation = {
  status: 'insufficient-evidence';
  reason: 'manual-unread-marker-unconfirmed';
  source: 'own-device-receipt';
  scope: 'message';
  message: { id: string; timestamp: number };
  readAt: number;
  receivedAt: number;
};

type SdkChatState = Partial<
  Record<
    'archived' | 'unread',
    {
      value: boolean;
      source: 'sdk-event-during-request' | 'sdk-local-echo';
      requestKey: string;
      reportedAt: number;
    }
  >
>;

type ActivitySource =
  | 'chat.conversationTimestamp'
  | 'chat.lastMsgTimestamp'
  | 'chat.lastMessageRecvTimestamp'
  | 'message.messageTimestamp';

function activityTimestamp(
  value: Chat['conversationTimestamp'],
): number | null {
  if (value == null) return null;
  // Persisted protobuf Longs can be decimal text or plain {low,high,unsigned} objects.
  // rc14's toNumber alone reads only low from a plain object; restore the full value.
  const timestamp = toNumber(
    proto.Conversation.fromObject({ conversationTimestamp: value })
      .conversationTimestamp ?? 0,
  );
  return Number.isSafeInteger(timestamp) && timestamp > 0 ? timestamp : null;
}

/** A decoded reaction never contributes an unread message in the pinned SDK. */
function isReaction(message: WAMessage): boolean {
  return (
    message.messageStubType == null &&
    !!normalizeMessageContent(message.message)?.reactionMessage
  );
}

const missedCalls = new Set<number>([
  proto.WebMessageInfo.StubType.CALL_MISSED_VOICE,
  proto.WebMessageInfo.StubType.CALL_MISSED_VIDEO,
  proto.WebMessageInfo.StubType.CALL_MISSED_GROUP_VOICE,
  proto.WebMessageInfo.StubType.CALL_MISSED_GROUP_VIDEO,
]);

/** Message keys that carry no content of their own. */
const envelopeKeys = new Set([
  'messageContextInfo',
  'senderKeyDistributionMessage',
]);

function hasStubType(message: WAMessage): boolean {
  // UNKNOWN (0) is not a system stub; treat it like an absent stub type.
  return message.messageStubType != null && message.messageStubType !== 0;
}

/**
 * Incoming protocol envelopes (edits, revokes, ephemeral settings, key
 * shares and the stubs a server emits after own sends) and reactions.
 */
function isIncomingNoise(message: WAMessage): boolean {
  if (message.key.fromMe !== false || hasStubType(message)) return false;
  const content = normalizeMessageContent(message.message);
  return (
    !!content &&
    (isMessageEdit(message) ||
      !!content.protocolMessage ||
      !!content.reactionMessage ||
      !!content.encReactionMessage)
  );
}

/**
 * A message the other side of the chat may expect an answer to, for the
 * mutation guard. Excluded: the account's own messages from any device,
 * noise (see isIncomingNoise), system stubs, and in groups only, group call
 * offers and content-free envelopes. Everything else counts, so the guard
 * fails closed: any unrecognized content type (including call logs), missed
 * calls, content the runtime could not decrypt or no longer has, and
 * content-free envelopes outside groups.
 */
function isIncomingUserMessage(message: WAMessage): boolean {
  if (message.key.fromMe !== false || isIncomingNoise(message)) return false;
  if (hasStubType(message))
    return (
      message.messageStubType === proto.WebMessageInfo.StubType.CIPHERTEXT ||
      missedCalls.has(message.messageStubType!)
    );
  if (!message.key.remoteJid?.endsWith('@g.us')) return true;
  const keys = contentKeys(message);
  // The SDK emits {call} for group call offers.
  return keys.length > 0 && !(keys.length === 1 && keys[0] === 'call');
}

/**
 * A message a person wrote: an incoming user message as the guard counts it,
 * or an own message with content that is not a reaction, protocol or edit
 * envelope, system stub or group call offer.
 */
function isPersonMessage(message: WAMessage): boolean {
  if (message.key.fromMe === false) return isIncomingUserMessage(message);
  if (message.key.fromMe !== true || hasStubType(message)) return false;
  const content = normalizeMessageContent(message.message);
  if (
    !content ||
    isMessageEdit(message) ||
    content.protocolMessage ||
    content.reactionMessage ||
    content.encReactionMessage
  )
    return false;
  const keys = contentKeys(message);
  return keys.length > 0 && !(keys.length === 1 && keys[0] === 'call');
}

/** Undecrypted, or missing without a stub; the content could still arrive. */
function contentMissing(message: WAMessage): boolean {
  if (message.messageStubType === proto.WebMessageInfo.StubType.CIPHERTEXT)
    return true;
  return !hasStubType(message) && contentKeys(message).length === 0;
}

/** Content fields of a message, without envelope-only fields. */
function contentKeys(message: WAMessage): string[] {
  return Object.entries(normalizeMessageContent(message.message) ?? {})
    .filter(([key, value]) => value != null && !envelopeKeys.has(key))
    .map(([key]) => key);
}

/**
 * Guard visibility of an incoming row: 0 does not count, 1 counts without
 * readable content yet, 2 counts with content (or deleted, which is final).
 */
function incomingLevel(message: WAMessage, deleted: boolean): 0 | 1 | 2 {
  if (!isIncomingUserMessage(message)) return 0;
  return !deleted && contentMissing(message) ? 1 : 2;
}

type ContactMetadata = Partial<
  Record<
    'name' | 'notify' | 'username' | 'verifiedName' | 'status',
    {
      value: string;
      source: IdentitySource;
      observedAt: number;
    }
  >
>;
type ContactRecord = {
  jid: string;
  source: IdentitySource;
  observedAt: number;
  metadata: ContactMetadata;
};

/** Display fields, in display-hint order: the account's own name, business name, push name. */
const labelFields = ['name', 'verifiedName', 'notify'] as const;
export type ContactLabel = {
  field: (typeof labelFields)[number];
  value: string;
  jid: string;
  source: IdentitySource;
  observedAt: number;
};
/** Lookup aid only: never a recipient identity, verification or authorization. */
export type ContactSummary = {
  phone: string | null;
  mapping: 'known' | 'unknown' | 'conflict';
  labels: ContactLabel[];
};

/** Case-, width- and accent-insensitive comparison form for contact lookup. */
const fold = (value: string): string =>
  value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();

/** One SQLite writer holds a separate lifetime lock DB; the OS releases it on process death. */
export class Store {
  readonly db: DatabaseSync;
  private readonly lock: DatabaseSync;
  private readonly statements = new Map<string, StatementSync>();
  readonly directory: string;

  constructor(directory: string) {
    this.directory = resolve(directory);
    ensurePrivateDirectory(this.directory);
    for (const name of readdirSync(this.directory)) {
      checkPrivatePath(join(this.directory, name));
    }
    const openDatabase = (name: string): DatabaseSync => {
      const path = join(this.directory, name);
      try {
        checkPrivatePath(path, 'file');
      } catch (error) {
        if (!isMissing(error)) throw error;
      }
      const fd = openSync(
        path,
        constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW,
        0o600,
      );
      try {
        if (!fstatSync(fd).isFile())
          throw new Error('Database path must be a regular file');
      } finally {
        closeSync(fd);
      }
      checkPrivatePath(path, 'file');
      return new DatabaseSync(path);
    };
    this.lock = openDatabase('writer-lock.sqlite');
    let opened: DatabaseSync | undefined;
    try {
      try {
        this.lock.exec(
          'PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE; CREATE TABLE IF NOT EXISTS owner (id INTEGER);',
        );
      } catch (error) {
        // SQLITE_BUSY: another live runtime holds this directory's lifetime writer lock.
        if (
          error instanceof Error &&
          'errcode' in error &&
          (error.errcode as number) % 256 === 5
        )
          throw new CommandError(
            'PRECONDITION_FAILED',
            'Data directory is locked by another runtime; stop it before starting a new one',
            { cause: error, details: { reason: 'data-directory-in-use' } },
          );
        throw error;
      }
      this.db = opened = openDatabase('probe.sqlite');
      createSchema(this.db);
      this.db.function('chat_kind', { deterministic: true }, (value) =>
        chatKind(String(value)),
      );
      // The same exact PN/LID test as contactSummary, so SQL pages agree with it.
      this.db.function('contact_jid', { deterministic: true }, (value) =>
        typeof value === 'string' && (isPn(value) || isLid(value)) ? 1 : 0,
      );
      this.db.function('contact_fold', { deterministic: true }, (value) =>
        typeof value === 'string' ? fold(value) : null,
      );
      this.recoverLegacy();
      this.db.exec(
        'CREATE INDEX IF NOT EXISTS chats_activity ON chats(activity_timestamp DESC,jid)',
      );
      this.initializeQueries();
      this.recoverMessageEdits();
      this.recoverOrphanMessageEdits();
      this.recordMissingArrivals();
    } catch (error) {
      opened?.close();
      this.lock.close();
      throw error;
    }
  }

  private recoverLegacy(): void {
    // Preserve old journal evidence and the SDK's explicitly typed mapping storage.
    // Legacy key-store entries have no observation timestamp; do not invent one.
    if (!this.get<boolean>('migration', 'contact-identity-v1'))
      this.transaction(() => {
        for (const row of this.db
          .prepare("SELECT at,json FROM events WHERE kind='lid-mapping'")
          .all()) {
          const value = decode<{ pn?: unknown; lid?: unknown }>(
            String(row.json),
          );
          this.observeMapping(
            value.pn,
            value.lid,
            'lid-mapping.update',
            Number(row.at),
          );
        }
        for (const row of this.db
          .prepare(
            "SELECT id,json FROM values_store WHERE category='lid-mapping'",
          )
          .all()) {
          this.observeSdkMapping(
            String(row.id),
            decode<unknown>(String(row.json)),
            null,
          );
        }
        for (const row of this.db
          .prepare(
            "SELECT json_extract(json,'$.key') AS message_key FROM messages",
          )
          .iterate()) {
          if (typeof row.message_key === 'string')
            this.observeMessageIdentities(
              decode<WAMessageKey>(row.message_key),
              null,
            );
        }
        this.set('migration', 'contact-identity-v1', true);
      });
    // Old runtimes journaled deletes without applying them. Recover the evidence privately.
    if (!this.get<boolean>('migration', 'message-deletions-v1'))
      this.transaction(() => {
        // Snapshot raw provenance before replay can redact a notification itself.
        const messages = this.db
          .prepare('SELECT rowid,json FROM messages')
          .all()
          .map((row) => ({
            rowid: Number(row.rowid),
            message: decodeMessage(String(row.json)),
          }));
        for (const row of this.db
          .prepare(
            "SELECT at,json FROM events WHERE kind='messages.delete' ORDER BY sequence",
          )
          .all()) {
          this.applyDeleteEvent(
            decode<BaileysEventMap['messages.delete']>(String(row.json)),
            Number(row.at),
            true,
          );
        }
        const derivedTargets = new Set<string>();
        for (const { message } of messages) {
          const protocol = normalizeMessageContent(
            message.message,
          )?.protocolMessage;
          if (protocol?.type !== proto.Message.ProtocolMessage.Type.REVOKE)
            continue;
          if (protocol.key?.id)
            derivedTargets.add(
              encode(this.deletionKey({ ...message.key, id: protocol.key.id })),
            );
          this.observeRevocation(message);
        }
        for (const { rowid, message } of messages) {
          if (
            message.messageStubType !== proto.WebMessageInfo.StubType.REVOKE ||
            normalizeMessageContent(message.message)?.protocolMessage?.type ===
              proto.Message.ProtocolMessage.Type.REVOKE
          )
            continue;
          if (!derivedTargets.has(encode(this.deletionKey(message.key))))
            this.observeRevocation(message);
          else if (!this.deletion(message.key)) {
            // The old runtime saved rc14's lossy derived stub on this envelope identity.
            // The raw notification was validated above; don't reinstate its wrong direction.
            delete message.messageStubType;
            delete message.messageStubParameters;
            this.db
              .prepare('UPDATE messages SET json=? WHERE rowid=?')
              .run(encode(message), rowid);
          }
        }
        this.set('migration', 'message-deletions-v1', true);
      });
    if (!this.get<boolean>('migration', 'chat-activity-v1'))
      this.transaction(() => {
        this.db.exec(
          'ALTER TABLE chats ADD COLUMN activity_timestamp INTEGER; ALTER TABLE chats ADD COLUMN activity_source TEXT;',
        );
        for (const row of this.db.prepare('SELECT json FROM chats').all())
          this.observeChatActivity(decode<Chat>(String(row.json)));
        // Legacy own-message rows cannot distinguish SDK returns from independent echoes.
        // Recover only incoming message activity, and only for existing observed chats.
        for (const row of this.db
          .prepare(
            'SELECT m.jid,m.timestamp FROM messages m JOIN chats c ON c.jid=m.jid WHERE m.from_me=0 AND m.timestamp>0',
          )
          .iterate()) {
          this.observeActivity(
            String(row.jid),
            Number(row.timestamp),
            'message.messageTimestamp',
          );
        }
        this.set('migration', 'chat-activity-v1', true);
      });
  }

  private indexMessage(
    rowid: number,
    jid: string,
    timestamp: number,
    message: WAMessage,
  ): void {
    if (
      !message.key.remoteJid ||
      message.message == null ||
      this.deletion(message.key) ||
      (isMessageEdit(message) &&
        this.get<boolean>(
          'resolved-message-edit',
          encode(this.deletionKey(message.key)),
        ))
    )
      return;
    // An edit whose original is not stored is searchable by the content it carries.
    const orphan = isMessageEdit(message)
      ? this.orphanEdit(message)
      : undefined;
    if (orphan && this.deletion(orphan.target)) return;
    const content = orphan?.content ?? message.message;
    const text = (messageText(normalizeMessageContent(content)) ?? '')
      .normalize('NFKC')
      .toLowerCase();
    this.statement('INSERT INTO message_text VALUES (?,?,?,?)').run(
      rowid,
      jid,
      timestamp,
      text,
    );
  }

  private initializeQueries(): void {
    if (
      Number(this.db.prepare('PRAGMA user_version').get()?.user_version) === 1
    )
      return;
    this.transaction(() => {
      // Stream the additive backfill after legacy deletion recovery. Never read audit bodies.
      // Ordering metadata is authoritative in SQLite; decoded protobuf Longs can lose high words.
      for (const row of this.db
        .prepare('SELECT rowid,jid,timestamp,json FROM messages')
        .iterate()) {
        this.indexMessage(
          Number(row.rowid),
          String(row.jid),
          Number(row.timestamp),
          decodeMessage(String(row.json)),
        );
      }
      this.db.exec(`
        CREATE INDEX message_history ON messages(jid,timestamp);
        CREATE INDEX message_text_order ON message_text(timestamp);
        CREATE INDEX message_text_jid_order ON message_text(jid,timestamp);
        CREATE INDEX request_message_id ON requests(json_extract(json,'$.messageId'));
        PRAGMA user_version=1;
      `);
    });
  }

  close(): void {
    this.db.close();
    this.lock.close();
  }

  /** Synchronous mutations join the runtime's surrounding event transaction. */
  transaction<T>(action: () => T): T {
    if (this.db.isTransaction) return action();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = action();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  get<T>(category: string, id: string): T | undefined {
    const row = this.statement(
      'SELECT json FROM values_store WHERE category=? AND id=?',
    ).get(category, id);
    return row ? decode<T>(String(row.json)) : undefined;
  }

  getMany<T>(category: string, ids: readonly string[]): Map<string, T> {
    const result = new Map<string, T>();
    if (ids.length === 0) return result;
    if (ids.length === 1) {
      const value = this.get<T>(category, ids[0]!);
      if (value !== undefined) result.set(ids[0]!, value);
      return result;
    }
    const chunkSize = 500;
    for (let offset = 0; offset < ids.length; offset += chunkSize) {
      const chunk = ids.slice(offset, offset + chunkSize);
      const placeholders = chunk.map(() => '?').join(',');
      const rows = this.db
        .prepare(
          `SELECT id,json FROM values_store WHERE category=? AND id IN (${placeholders})`,
        )
        .all(category, ...chunk);
      for (const row of rows)
        result.set(String(row.id), decode<T>(String(row.json)));
    }
    return result;
  }

  set(category: string, id: string, value: unknown): void {
    if (value === null || value === undefined) {
      this.statement('DELETE FROM values_store WHERE category=? AND id=?').run(
        category,
        id,
      );
    } else {
      this.statement('INSERT OR REPLACE INTO values_store VALUES (?,?,?)').run(
        category,
        id,
        encode(value),
      );
    }
  }

  event(kind: string, value: unknown): number {
    return Number(
      this.statement('INSERT INTO events(at,kind,json) VALUES (?,?,?)').run(
        Date.now(),
        kind,
        encode(value),
      ).lastInsertRowid,
    );
  }

  /**
   * Journal entries after a sequence, always in ascending order. Without tail this is the
   * first page of up to 100; with tail it is the latest N, optionally of one kind.
   */
  events(
    after: number,
    filter: { tail?: number; kind?: string } = {},
  ): unknown[] {
    const where = `sequence>?${filter.kind === undefined ? '' : ' AND kind=?'}`;
    const parameters: (number | string)[] = [after];
    if (filter.kind !== undefined) parameters.push(filter.kind);
    const sql =
      filter.tail === undefined
        ? `SELECT * FROM events WHERE ${where} ORDER BY sequence LIMIT 100`
        : `SELECT * FROM (SELECT * FROM events WHERE ${where} ORDER BY sequence DESC LIMIT ?) ORDER BY sequence`;
    if (filter.tail !== undefined) parameters.push(filter.tail);
    return this.db
      .prepare(sql)
      .all(...parameters)
      .map((row) => ({
        sequence: row.sequence,
        at: row.at,
        kind: row.kind,
        // Older journal entries can contain chats with embedded raw messages too.
        data:
          row.kind === 'chats.update' || row.kind === 'chats.upsert'
            ? decode<ChatUpdate[]>(String(row.json)).map(chatOutput)
            : decode<unknown>(String(row.json)),
      }));
  }

  /** Keep every distinct association, including contradictions; never last-write-wins identity. */
  observeMapping(
    pn: unknown,
    lid: unknown,
    source: IdentitySource,
    observedAt: number | null = Date.now(),
  ): void {
    if (
      typeof pn !== 'string' ||
      typeof lid !== 'string' ||
      !isPn(pn) ||
      !isLid(lid)
    )
      return;
    this.statement(
      `INSERT INTO identity_mappings VALUES (?,?,?,?) ON CONFLICT(pn,lid,source)
      DO UPDATE SET observed_at=COALESCE(MAX(observed_at,excluded.observed_at),observed_at,excluded.observed_at)`,
    ).run(pn, lid, source, observedAt);
  }

  observeSdkMapping(
    id: string,
    value: unknown,
    observedAt: number | null = Date.now(),
  ): void {
    // Baileys LIDMappingStore writes PN-user -> LID-user and LID-user_reverse -> PN-user.
    // Both directions are evidence, so stale/conflicting reverse entries remain visible.
    if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)) return;
    if (/^[1-9]\d*$/.test(id))
      this.observeMapping(
        `${id}@s.whatsapp.net`,
        `${value}@lid`,
        'baileys.key-store',
        observedAt,
      );
    else if (/^[1-9]\d*_reverse$/.test(id))
      this.observeMapping(
        `${value}@s.whatsapp.net`,
        `${id.slice(0, -8)}@lid`,
        'baileys.key-store',
        observedAt,
      );
  }

  observeContact(contact: Partial<Contact>, source: IdentitySource): void {
    const jid = contact.id;
    if (!jid || (!isPn(jid) && !isLid(jid))) return;
    const observedAt = Date.now();
    const previous = this.get<ContactRecord>('contact', jid);
    const metadata: ContactMetadata = { ...previous?.metadata };
    for (const field of [
      'name',
      'notify',
      'username',
      'verifiedName',
      'status',
    ] as const) {
      if (typeof contact[field] === 'string')
        metadata[field] = { value: contact[field], source, observedAt };
    }
    this.set('contact', jid, {
      jid,
      source,
      observedAt,
      metadata,
    } satisfies ContactRecord);
    const pn = isPn(jid) ? jid : contact.phoneNumber;
    const lid = isLid(jid) ? jid : contact.lid;
    this.observeMapping(pn, lid, source, observedAt);
    // Contradictory same-domain fields must be retained too, rather than hidden by id.
    if (contact.phoneNumber && contact.lid)
      this.observeMapping(contact.phoneNumber, contact.lid, source, observedAt);
  }

  recipientCheck(jid: string): RecipientCheck | undefined {
    return this.get<RecipientCheck>('recipient-check', jid);
  }

  private observeMessageIdentities(
    key: WAMessageKey,
    observedAt: number | null = Date.now(),
  ): void {
    for (const [first, second] of [
      [key.remoteJid, key.remoteJidAlt],
      [key.participant, key.participantAlt],
    ]) {
      if (first && second) {
        if (isPn(first))
          this.observeMapping(first, second, 'message-key', observedAt);
        else if (isLid(first))
          this.observeMapping(second, first, 'message-key', observedAt);
      }
    }
  }

  private resolveMapping(jid: string) {
    const direct = this.statement(
      'SELECT pn,lid FROM identity_mappings WHERE pn=? OR lid=?',
    ).all(jid, jid);
    // Include reverse conflicts at the other endpoint (PN -> LID -> another PN, or vice versa).
    const evidence = this.statement(
      `SELECT pn,lid,source,observed_at FROM identity_mappings
      WHERE pn=? OR lid=? OR pn IN (SELECT pn FROM identity_mappings WHERE lid=?)
      OR lid IN (SELECT lid FROM identity_mappings WHERE pn=?) ORDER BY pn,lid,source`,
    )
      .all(jid, jid, jid, jid)
      .map((row) => ({
        pn: String(row.pn),
        lid: String(row.lid),
        source: String(row.source),
        observedAt: row.observed_at,
      }));
    const pns = new Set(evidence.map((row) => row.pn));
    const lids = new Set(evidence.map((row) => row.lid));
    const status: ContactSummary['mapping'] =
      direct.length === 0
        ? 'unknown'
        : pns.size === 1 && lids.size === 1
          ? 'known'
          : 'conflict';
    const pn = isPn(jid)
      ? jid
      : status === 'known'
        ? (evidence[0]?.pn ?? null)
        : null;
    const lid = isLid(jid)
      ? jid
      : status === 'known'
        ? (evidence[0]?.lid ?? null)
        : null;
    const identities = new Set([
      jid,
      ...(status === 'known' && pn && lid ? [pn, lid] : []),
    ]);
    return { status, pn, lid, evidence, identities };
  }

  contactView(jid: string) {
    contactJid(jid);
    const { status, pn, lid, evidence, identities } = this.resolveMapping(jid);
    return {
      jid,
      source: 'local' as const,
      historical: true,
      phone: pn ? `+${pn.split('@')[0]}` : null,
      mapping: { status, pn, lid, evidence },
      verification: this.recipientCheck(jid) ?? {
        status: 'unknown',
        source: null,
        observedAt: null,
      },
      contacts: [...identities].flatMap((id) => {
        const record = this.get<ContactRecord>('contact', id);
        return record ? [record] : [];
      }),
    };
  }

  /** A proposed pair must agree with every known edge at either endpoint. */
  hasMappingConflict(pn: string, lid: string): boolean {
    return (
      this.statement(
        'SELECT 1 FROM identity_mappings WHERE (pn=? AND lid<>?) OR (lid=? AND pn<>?) LIMIT 1',
      ).get(pn, lid, lid, pn) !== undefined
    );
  }

  /**
   * Observed display labels for a PN/LID chat, null for any other JID. Labels
   * come from the exact JID and, only while the PN/LID mapping is known, its
   * alias; phone only from a PN JID or a known mapping, never from LID digits.
   */
  contactSummary(jid: string): ContactSummary | null {
    if (!isPn(jid) && !isLid(jid)) return null;
    const { status, pn, identities } = this.resolveMapping(jid);
    const contacts = [...identities].flatMap((id) => {
      const record = this.get<ContactRecord>('contact', id);
      return record ? [record] : [];
    });
    return {
      phone: pn ? `+${pn.split('@')[0]}` : null,
      mapping: status,
      labels: labelFields.flatMap((field) =>
        contacts.flatMap((record) => {
          const label = record.metadata[field];
          return label
            ? [
                {
                  field,
                  value: label.value,
                  jid: record.jid,
                  source: label.source,
                  observedAt: label.observedAt,
                },
              ]
            : [];
        }),
      ),
    };
  }

  /**
   * The newest stored message a person wrote, in `messages` order, reduced to
   * its key and type. Reactions, protocol and edit envelopes and system stubs
   * are skipped; a deleted message is classified by its original content.
   */
  lastMessage(jid: string) {
    for (const row of this.statement(
      `SELECT m.json,COALESCE(d.audit_json,m.json) AS original FROM messages m
      LEFT JOIN message_deletions d ON d.jid=m.jid AND d.id=m.id AND d.from_me=m.from_me
      AND d.participant=CASE WHEN m.from_me=1 THEN '' ELSE m.participant END
      WHERE m.jid=? AND NOT EXISTS (
        SELECT 1 FROM values_store v WHERE v.category='resolved-message-edit'
        AND v.id=json_array(m.jid,m.id,m.from_me,CASE WHEN m.from_me=1 THEN '' ELSE m.participant END)
        AND v.json='true'
      ) ORDER BY m.timestamp DESC,m.rowid DESC`,
    ).iterate(jid)) {
      const rawJson = String(row.json);
      const origJson = String(row.original);
      const original = decodeMessage(origJson);
      if (!isPersonMessage(original)) continue;
      const decoded = origJson === rawJson ? original : decodeMessage(rawJson);
      const { id, fromMe, timestamp, contentType } = this.messageView(
        this.visibleMessage(decoded),
        { reactions: false },
      );
      return { id, fromMe, timestamp, contentType };
    }
    return null;
  }

  /**
   * Read-only lookup over observed contact labels and phone numbers. A LID
   * matches a phone query only through a known mapping. Results are exact
   * PN/LID JIDs to inspect, never an addressing or authorization decision.
   * SQLite selects and orders the matches; summaries are built for the
   * returned page only, so a broad query does not block the runtime.
   */
  contactSearch(query: string, limit = 20, offset = 0) {
    const text = fold(query.trim());
    const digits = /^\+?[\d\s().-]+$/.test(query.trim())
      ? query.replace(/\D/g, '')
      : '';
    const phone = digits.length >= 3 ? digits : null;
    const user = (column: string) =>
      `instr(substr(${column},1,instr(${column},'@')-1),$phone)>0`;
    // Direct matches carry their own label or PN digits. A known PN/LID pair
    // (each endpoint has exactly that one partner, as in contactView) also
    // lends them to its alias. Unknown or conflicting pairs lend nothing.
    const rows = this.db
      .prepare(
        `WITH direct(jid) AS (
          SELECT id FROM values_store WHERE category='contact' AND (
            instr(contact_fold(json_extract(json,'$.metadata.name.value')),$text)>0
            OR instr(contact_fold(json_extract(json,'$.metadata.verifiedName.value')),$text)>0
            OR instr(contact_fold(json_extract(json,'$.metadata.notify.value')),$text)>0
            OR ($phone IS NOT NULL AND id GLOB '*@s.whatsapp.net' AND ${user('id')}))
          UNION SELECT pn FROM identity_mappings WHERE $phone IS NOT NULL AND ${user('pn')}
          UNION SELECT jid FROM chats WHERE $phone IS NOT NULL
            AND jid GLOB '*@s.whatsapp.net' AND ${user('jid')}
        ),
        known(pn,lid) AS (
          SELECT DISTINCT m.pn,m.lid FROM identity_mappings m
          WHERE (m.pn IN (SELECT jid FROM direct) OR m.lid IN (SELECT jid FROM direct))
          AND NOT EXISTS (SELECT 1 FROM identity_mappings o WHERE o.pn=m.pn AND o.lid<>m.lid)
          AND NOT EXISTS (SELECT 1 FROM identity_mappings o WHERE o.lid=m.lid AND o.pn<>m.pn)
        ),
        candidates(jid) AS (
          SELECT jid FROM direct UNION SELECT pn FROM known UNION SELECT lid FROM known
        )
        SELECT k.jid,c.jid IS NOT NULL AS observed FROM candidates k
        LEFT JOIN chats c ON c.jid=k.jid
        WHERE contact_jid(k.jid)
        ORDER BY c.jid IS NULL,COALESCE(c.activity_timestamp,0) DESC,k.jid COLLATE BINARY ASC
        LIMIT $limit OFFSET $offset`,
      )
      .all({ text, phone, limit, offset });
    return rows.flatMap((row) => {
      const jid = String(row.jid);
      const contact = this.contactSummary(jid);
      if (!contact) return [];
      const matchedFields: (ContactLabel['field'] | 'phone')[] = [
        ...new Set(
          contact.labels
            .filter((label) => fold(label.value).includes(text))
            .map((label) => label.field),
        ),
      ];
      if (phone !== null && contact.phone?.slice(1).includes(phone) === true)
        matchedFields.push('phone');
      return [
        {
          jid,
          observedChat: Number(row.observed) === 1,
          matchedFields,
          contact,
        },
      ];
    });
  }

  chat(jid: string): Chat | undefined {
    const row = this.statement('SELECT json FROM chats WHERE jid=?').get(jid);
    return row ? decode<Chat>(String(row.json)) : undefined;
  }

  observeChatDeletion(jid: string): void {
    this.statement('DELETE FROM chats WHERE jid=?').run(jid);
    for (const category of [
      'receipt-unread-range',
      'manual-unread-marker',
      'chat-read-observation',
      'read-reconciliation',
      'captured-unread',
      'unpaired-upserts',
      'read-covered-upserts',
    ])
      this.set(category, jid, null);
  }

  private buildChatView(jid: string, row: Record<string, unknown>) {
    const chat = decode<Chat>(String(row.json));
    const pending = this.effectivePending(
      jid,
      row.pending !== undefined
        ? row.pending === null
          ? {}
          : decode<PendingChatState>(String(row.pending))
        : undefined,
    );
    const sdkReported = this.get<SdkChatState>('sdk-chat-state', jid) ?? {};
    const readObservation = this.get('chat-read-observation', jid);
    const readReconciliation = this.get<ReadReconciliation>(
      'read-reconciliation',
      jid,
    );
    return {
      ...chatOutput(chat),
      ...(pending.archived ? { archived: null } : {}),
      ...(pending.unread ? { unread: null, unreadCount: null } : {}),
      pending,
      ...(readObservation ? { readObservation } : {}),
      ...(readReconciliation ? { readReconciliation } : {}),
      ...(Object.keys(sdkReported).length ? { sdkReported } : {}),
      latestIncoming: this.latestIncoming(jid),
      observedAt: row.observed_at,
      activity: {
        timestamp: row.activity_timestamp,
        source: row.activity_source,
      },
    };
  }

  chatView(jid: string) {
    const row = this.statement(
      'SELECT json,observed_at,activity_timestamp,activity_source FROM chats WHERE jid=?',
    ).get(jid);
    if (!row) return null;
    return this.buildChatView(jid, row);
  }

  /**
   * Pending intents as stored, except that a superseded marker counts only
   * while the PN's mapping to that exact LID is still known. A later conflict
   * or change returns the intent to ordinary pending.
   */
  private effectivePending(
    jid: string,
    preloaded?: PendingChatState,
  ): PendingChatState {
    const pending =
      preloaded ?? this.get<PendingChatState>('pending-chat', jid) ?? {};
    if (!pending.unread?.superseded && !pending.archived?.superseded)
      return pending;
    const peer = this.knownPeer(jid);
    for (const field of ['unread', 'archived'] as const) {
      const entry = pending[field];
      if (entry?.superseded && entry.superseded.jid !== peer) {
        const { key, value } = entry;
        pending[field] = { key, value };
      }
    }
    return pending;
  }

  /** The other half of a PN/LID pair while its mapping is known, else null. */
  knownPeer(jid: string): string | null {
    if (!isPn(jid) && !isLid(jid)) return null;
    const { status, pn, lid } = this.resolveMapping(jid);
    if (status !== 'known') return null;
    return (isPn(jid) ? lid : pn) ?? null;
  }

  private hasMessages(jid: string): boolean {
    return (
      this.statement(
        `SELECT 1 FROM messages m WHERE m.jid=? AND NOT EXISTS (
          SELECT 1 FROM values_store v WHERE v.category='resolved-message-edit'
          AND v.id=json_array(m.jid,m.id,m.from_me,CASE WHEN m.from_me=1 THEN '' ELSE m.participant END)
          AND v.json='true'
        ) LIMIT 1`,
      ).get(jid) !== undefined
    );
  }

  /**
   * Visibility hint for `chat`, `messages` and `incoming` on a PN or LID JID.
   * Only the mapping status unless it is known; the peer's own local values
   * otherwise. Histories stay under their own JIDs. Undefined for other JIDs.
   */
  linkedPeer(jid: string): LinkedPeer | undefined {
    if (!isPn(jid) && !isLid(jid)) return undefined;
    const { status, pn, lid } = this.resolveMapping(jid);
    const peer = status === 'known' ? (isPn(jid) ? lid : pn) : null;
    if (!peer)
      return {
        mapping: status === 'conflict' ? 'conflict' : 'unknown',
        jid: null,
      };
    const chat = this.chatView(peer);
    return {
      mapping: 'known',
      jid: peer,
      observedChat: chat !== null,
      hasMessages: this.hasMessages(peer),
      activity: chat?.activity ?? null,
      unread: chat?.unread ?? null,
      archived: chat?.archived ?? null,
      latestIncoming: chat ? chat.latestIncoming : this.latestIncoming(peer),
    };
  }

  /**
   * Pending keys of a LID's known PN peer, captured with a chat observation;
   * null when there is no known PN peer at capture time.
   */
  peerPendingKeys(jid: string): PeerPendingKeys | null {
    if (!isLid(jid)) return null;
    const pn = this.knownPeer(jid);
    if (!pn) return null;
    const pending = this.get<PendingChatState>('pending-chat', pn) ?? {};
    return {
      jid: pn,
      unread: pending.unread?.key ?? null,
      archived: pending.archived?.key ?? null,
    };
  }

  /**
   * An independent observation of a LID chat's own read/archive field retires
   * the same field's pending intent on its known PN peer from queue matching.
   * The PN's observed field stays null and its request record is untouched.
   * Never on unknown or conflicting mappings; never for a newer PN intent.
   */
  private supersedeLinkedPending(
    lid: string,
    fields: readonly (keyof PendingChatState)[],
    // undefined: an immediate observation; null: no known peer at capture.
    captured?: PeerPendingKeys | null,
  ): void {
    if (!isLid(lid) || fields.length === 0 || captured === null) return;
    const pn = this.knownPeer(lid);
    if (!pn || (captured && captured.jid !== pn)) return;
    const pending = this.get<PendingChatState>('pending-chat', pn);
    if (!pending) return;
    let changed = false;
    for (const field of fields) {
      const entry = pending[field];
      if (!entry || entry.superseded?.jid === lid) continue;
      // An intent persisted after the observation was captured stays pending.
      if (captured && captured[field] !== entry.key) continue;
      entry.superseded = {
        jid: lid,
        source: 'linked-peer-observation',
        mapping: 'known',
        observedAt: Date.now(),
      };
      changed = true;
      this.event('chat-pending-superseded', {
        jid: pn,
        field,
        key: entry.key,
        peer: lid,
      });
    }
    if (changed) this.set('pending-chat', pn, pending);
  }

  invalidateChatState(key: string, operation: Operation): void {
    if (isSendOperation(operation)) return;
    const pending =
      this.get<PendingChatState>('pending-chat', operation.jid) ?? {};
    if (operation.kind === 'archive')
      pending.archived = { key, value: operation.value };
    else {
      pending.unread = { key, value: !operation.value };
      this.set('receipt-unread-range', operation.jid, null);
      this.set('chat-read-observation', operation.jid, null);
      this.set('read-reconciliation', operation.jid, null);
      this.set('manual-unread-marker', operation.jid, null);
    }
    this.set('pending-chat', operation.jid, pending);
    const sdkReported =
      this.get<SdkChatState>('sdk-chat-state', operation.jid) ?? {};
    delete sdkReported[operation.kind === 'archive' ? 'archived' : 'unread'];
    this.set(
      'sdk-chat-state',
      operation.jid,
      Object.keys(sdkReported).length ? sdkReported : null,
    );
  }

  private reportSdkChat(
    event: Extract<ChatAppStateAction, { source: 'local-echo' }>,
  ): void {
    const key = event.requestId;
    if (
      !key ||
      event.collection !== 'regular_low' ||
      !Number.isSafeInteger(event.version) ||
      event.version < 1
    )
      return;
    const request = this.request(key);
    if (!request || isSendOperation(request.operation)) return;
    const { operation } = request;
    if (event.jid !== operation.jid) return;
    if ((operation.kind === 'archive') !== (event.action.kind === 'archive'))
      return;
    const field = operation.kind === 'archive' ? 'archived' : 'unread';
    const pending = this.get<PendingChatState>('pending-chat', operation.jid);
    // Late completions cannot overwrite a newer intent or independent state.
    if (pending?.[field]?.key !== key) return;
    const value =
      event.action.kind === 'archive'
        ? event.action.archived
        : !event.action.read;
    if (typeof value !== 'boolean') return;
    const sdkReported =
      this.get<SdkChatState>('sdk-chat-state', operation.jid) ?? {};
    const report = {
      value,
      source: 'sdk-local-echo' as const,
      requestKey: key,
      reportedAt: Date.now(),
    };
    sdkReported[field] = report;
    this.set('sdk-chat-state', operation.jid, sdkReported);
    this.event('sdk-chat-state', { jid: operation.jid, field, ...report });
  }

  recordAppStateResponse(event: AppStatePatchResponse): void {
    if (!event.requestId || event.collection !== 'regular_low') return;
    const request = this.request(event.requestId);
    if (
      !request ||
      isSendOperation(request.operation) ||
      request.appStateResponse
    )
      return;
    if (
      !Number.isSafeInteger(event.version) ||
      event.version < 1 ||
      (event.serverVersion !== undefined &&
        (!Number.isSafeInteger(event.serverVersion) || event.serverVersion < 0))
    )
      return;
    if (
      event.status !== 'response-received' &&
      (event.status !== 'version-matched' ||
        event.serverVersion !== event.version)
    )
      return;
    const common = {
      collection: 'regular_low' as const,
      version: event.version,
      receivedAt: Date.now(),
    };
    request.appStateResponse =
      event.status === 'version-matched'
        ? {
            ...common,
            status: event.status,
            serverVersion: event.serverVersion,
          }
        : {
            ...common,
            status: event.status,
            ...(event.serverVersion !== undefined
              ? { serverVersion: event.serverVersion }
              : {}),
          };
    this.saveRequest(request);
    this.event('app-state.response', {
      key: request.key,
      ...request.appStateResponse,
    });
  }

  recordAppStateChatAction(event: ChatAppStateAction): void {
    if (event.source === 'local-echo') this.reportSdkChat(event);
    this.captureReadAction(event);
    const range = event.messageRange;
    this.event('app-state.chat-action', {
      kind: 'chat-action',
      source: event.source,
      collection: event.collection,
      version: event.version,
      jid: event.jid,
      ...(event.source === 'local-echo'
        ? event.requestId !== undefined
          ? { requestId: event.requestId }
          : {}
        : {
            representation: event.representation,
            initialSync: event.initialSync,
            macVerified: event.macVerified,
          }),
      action:
        event.action.kind === 'archive'
          ? { kind: 'archive', archived: event.action.archived }
          : { kind: 'mark-read', read: event.action.read },
      ...(event.timestamp !== undefined ? { timestamp: event.timestamp } : {}),
      ...(range
        ? {
            messageRange: {
              ...(range.lastMessageTimestamp !== undefined
                ? { lastMessageTimestamp: range.lastMessageTimestamp }
                : {}),
              ...(range.lastSystemMessageTimestamp !== undefined
                ? {
                    lastSystemMessageTimestamp:
                      range.lastSystemMessageTimestamp,
                  }
                : {}),
              ...(range.messages
                ? {
                    messages: range.messages.map((message) => ({
                      ...(message.id !== undefined ? { id: message.id } : {}),
                      ...(message.fromMe !== undefined
                        ? { fromMe: message.fromMe }
                        : {}),
                      ...(message.participant !== undefined
                        ? { participant: message.participant }
                        : {}),
                      ...(message.timestamp !== undefined
                        ? { timestamp: message.timestamp }
                        : {}),
                    })),
                  }
                : {}),
            },
          }
        : {}),
    });
  }

  private captureReadAction(event: ChatAppStateAction): void {
    if (
      event.action.kind !== 'mark-read' ||
      event.source !== 'sync' ||
      event.collection !== 'regular_low' ||
      !Number.isSafeInteger(event.version) ||
      event.version <= 0
    )
      return;
    const previous = this.get<{ version: number; timestamp?: number }>(
      'chat-read-action',
      event.jid,
    );
    if (previous && event.version <= previous.version) return;
    const chat = this.chat(event.jid);
    const pending = this.get<PendingChatState>('pending-chat', event.jid);
    const range = this.get<ReceiptUnreadRange>(
      'receipt-unread-range',
      event.jid,
    );
    const marker = this.get<ManualUnreadMarker>(
      'manual-unread-marker',
      event.jid,
    );
    const timestamp = event.timestamp;
    const frontier = event.messageRange?.lastMessageTimestamp;
    const members = event.messageRange?.messages;
    const rebase =
      !marker &&
      range?.baseline === 'observed-read' &&
      range.readFrontier !== undefined &&
      range.readFrontier.timestamp === frontier &&
      timestamp !== undefined &&
      range.messages.length > 0 &&
      range.messages.every((message) => message.timestamp * 1000 > timestamp);
    // An unbuffered new action retires message coverage before its legacy
    // counter can be delayed/merged. This never promotes observed chat state.
    this.set('receipt-unread-range', event.jid, null);
    this.set('read-reconciliation', event.jid, null);
    this.set(
      'manual-unread-marker',
      event.jid,
      event.action.read ? null : { qualified: false, awaitingCounter: true },
    );
    this.set('chat-read-action', event.jid, {
      version: event.version,
      ...(Number.isSafeInteger(event.timestamp)
        ? { timestamp: event.timestamp }
        : {}),
    });
    if (
      event.action.read ||
      event.initialSync ||
      event.representation !== 'patch' ||
      !chat ||
      (!rebase && chatOutput(chat).unread !== false) ||
      pending?.unread ||
      (!rebase && this.get<boolean>('captured-unread', event.jid)) ||
      this.get<BufferedMessageKey[]>('unpaired-upserts', event.jid)?.some(
        (entry) =>
          !rebase ||
          !range?.messages.some(
            (member) =>
              member.id === entry.id && member.timestamp === entry.timestamp,
          ),
      ) ||
      marker ||
      (!rebase && range?.messages.length) ||
      timestamp === undefined ||
      !Number.isSafeInteger(timestamp) ||
      timestamp <= 0 ||
      (previous?.timestamp !== undefined && timestamp <= previous.timestamp) ||
      frontier === undefined ||
      !Number.isSafeInteger(frontier) ||
      frontier <= 0 ||
      frontier * 1000 >= timestamp ||
      !members?.length ||
      members.some(
        (member) =>
          !member.id ||
          typeof member.fromMe !== 'boolean' ||
          member.participant ||
          member.timestamp === undefined ||
          !Number.isSafeInteger(member.timestamp) ||
          member.timestamp <= 0 ||
          member.timestamp > frontier,
      ) ||
      !members.some((member) => member.timestamp === frontier) ||
      (!rebase &&
        this.chatMutationMessages(event.jid).some(
          (message) => activityTimestamp(message.messageTimestamp) !== frontier,
        )) ||
      members.some(
        (member) =>
          !member.id ||
          typeof member.fromMe !== 'boolean' ||
          activityTimestamp(
            this.message({
              remoteJid: event.jid,
              id: member.id,
              fromMe: member.fromMe,
            })?.messageTimestamp,
          ) !== member.timestamp,
      )
    )
      return;
    const read = rebase
      ? range?.readFrontier
      : this.get<{ readAt: number }>('chat-read-observation', event.jid);
    if (read?.readAt !== undefined && read.readAt * 1000 >= timestamp) return;
    this.set('manual-unread-marker', event.jid, {
      qualified: true,
      awaitingCounter: true,
      timestamp,
      frontier,
      version: event.version,
    } satisfies ManualUnreadMarker);
    if (rebase && range)
      this.set('receipt-unread-range', event.jid, {
        ...range,
        manualMarker: { timestamp, frontier, version: event.version },
      } satisfies ReceiptUnreadRange);
  }

  captureChatUpdate(chat: ChatUpdate): void {
    if (
      !chat.id ||
      chat.conditional ||
      (!isUnreadCount(chat.unreadCount) &&
        typeof chat.markedAsUnread !== 'boolean')
    )
      return;
    this.trackUnreadRange(
      chat,
      this.chat(chat.id),
      this.get<PendingChatState>('pending-chat', chat.id) ?? {},
      'update',
    );
    this.set('chat-read-observation', chat.id, null);
    this.set('read-reconciliation', chat.id, null);
    if (
      (isUnreadCount(chat.unreadCount) && chat.unreadCount !== 0) ||
      chat.markedAsUnread === true
    )
      this.set('captured-unread', chat.id, true);
  }

  observeChat(
    chat: ChatUpdate,
    source:
      | 'snapshot'
      | 'update'
      | 'buffered-update'
      | 'buffered-snapshot' = 'snapshot',
    pendingKeys?: Partial<Record<keyof PendingChatState, string | null>>,
    failedReplayTimes?: ReadonlySet<number>,
    peerPendingKeys?: PeerPendingKeys | null,
  ): void {
    const jid = chat.id;
    if (!jid) {
      this.event('incomplete-chat-key', {});
      return;
    }
    for (const { message } of chat.messages ?? [])
      if (
        message?.key &&
        message.key.remoteJid === jid &&
        isMessageEdit(message)
      )
        this.observeMessage({ ...message, key: message.key }, false);
    const previous = this.chat(jid);
    const merged = { ...previous, ...chat };
    const pending = this.get<PendingChatState>('pending-chat', jid) ?? {};
    if (
      isUnreadCount(chat.unreadCount) ||
      typeof chat.markedAsUnread === 'boolean'
    ) {
      if (source === 'update') this.captureChatUpdate(chat);
      else if (source === 'snapshot') {
        this.set('manual-unread-marker', jid, null);
        this.trackUnreadRange(chat, previous, pending, source);
      }
      this.set('chat-read-observation', jid, null);
      this.set('read-reconciliation', jid, null);
    }
    // Null/absent fields are neutral SDK updates, not observations of false.
    merged.archived =
      typeof chat.archived === 'boolean'
        ? chat.archived
        : (previous?.archived ?? null);
    const freshUnread =
      isUnreadCount(chat.unreadCount) ||
      typeof chat.markedAsUnread === 'boolean';
    merged.unreadCount =
      pending.unread && freshUnread ? null : (previous?.unreadCount ?? null);
    merged.markedAsUnread =
      pending.unread && freshUnread ? null : (previous?.markedAsUnread ?? null);
    // READ absorption can remove a buffered delta. Without complete receipt
    // coverage that absence cannot preserve a stale zero as a new read result.
    if (
      (source === 'buffered-update' || source === 'buffered-snapshot') &&
      !freshUnread &&
      previous?.unreadCount === 0 &&
      this.get<boolean>('captured-unread', jid) &&
      (source === 'buffered-snapshot' ||
        chat.messages?.some(({ message }) => message?.key?.fromMe === false))
    ) {
      merged.unreadCount = null;
      merged.markedAsUnread = null;
    }
    if (isUnreadCount(chat.unreadCount)) {
      merged.unreadCount = chat.unreadCount;
      if (chat.unreadCount === 0 || chat.unreadCount === -1)
        merged.markedAsUnread = chat.unreadCount === -1;
      else if (
        this.get<ReceiptUnreadRange>('receipt-unread-range', jid)?.manualMarker
      )
        merged.markedAsUnread = false;
    }
    if (typeof chat.markedAsUnread === 'boolean') {
      merged.markedAsUnread = chat.markedAsUnread;
      // -1 is a manual-unread marker, not a remaining message count.
      if (
        !chat.markedAsUnread &&
        !isUnreadCount(chat.unreadCount) &&
        merged.unreadCount === -1
      )
        merged.unreadCount = null;
    }
    const sdkReported = this.get<SdkChatState>('sdk-chat-state', jid) ?? {};
    if (
      typeof chat.archived === 'boolean' &&
      (pendingKeys?.archived === undefined ||
        pendingKeys.archived === (pending.archived?.key ?? null))
    ) {
      delete pending.archived;
      delete sdkReported.archived;
    }
    // A valid counter supersedes pending state, not the request's unknown phone effect.
    // Positive counters establish unread even when they are increments, not totals.
    if (
      (isUnreadCount(chat.unreadCount) || chat.markedAsUnread === true) &&
      (pendingKeys?.unread === undefined ||
        pendingKeys.unread === (pending.unread?.key ?? null))
    ) {
      delete pending.unread;
      delete sdkReported.unread;
    }
    this.set(
      'sdk-chat-state',
      jid,
      Object.keys(sdkReported).length ? sdkReported : null,
    );
    this.set('pending-chat', jid, Object.keys(pending).length ? pending : null);
    // The same observations that resolve this chat's own pending fields.
    this.supersedeLinkedPending(
      jid,
      [
        ...(typeof chat.archived === 'boolean' ? (['archived'] as const) : []),
        ...(isUnreadCount(chat.unreadCount) || chat.markedAsUnread === true
          ? (['unread'] as const)
          : []),
      ],
      peerPendingKeys,
    );
    // SDK event-buffer conditions are functions, not persisted state.
    delete merged.conditional;
    this.statement(
      `INSERT INTO chats(jid,json,observed_at) VALUES (?,?,?)
      ON CONFLICT(jid) DO UPDATE SET json=excluded.json,observed_at=excluded.observed_at`,
    ).run(jid, encode(merged), Date.now());
    // Consolidated callbacks cannot reapply activity already accepted at capture.
    if (source === 'snapshot' || source === 'update')
      this.observeChatActivity(chat, failedReplayTimes);
    // Persist loss of coverage across a crash before flush. Only a persisted
    // counter/positive manual observation supersedes that pre-buffer evidence.
    if (isUnreadCount(chat.unreadCount) || chat.markedAsUnread === true)
      this.set('captured-unread', jid, null);
  }

  private trackUnreadRange(
    chat: ChatUpdate,
    previous: Chat | undefined,
    pending: PendingChatState,
    source: 'snapshot' | 'update',
  ): void {
    const jid = chat.id;
    if (!jid) return;
    const marker = this.get<ManualUnreadMarker>('manual-unread-marker', jid);
    const range = previous
      ? this.get<ReceiptUnreadRange>('receipt-unread-range', jid)
      : undefined;
    // The paired legacy -1 belongs to the action already rebased above;
    // it must not retire the newer IDs a second time. An unpaired -1 still does.
    if (
      source === 'update' &&
      chat.unreadCount === -1 &&
      !chat.messages?.length &&
      marker?.qualified &&
      marker.awaitingCounter &&
      range?.manualMarker?.version === marker.version
    ) {
      this.set('manual-unread-marker', jid, null);
      return;
    }
    const messages = (chat.messages ?? []).flatMap(({ message }) => {
      const timestamp = activityTimestamp(message?.messageTimestamp);
      const key = message?.key;
      if (
        !message ||
        !key ||
        key.remoteJid !== jid ||
        key.fromMe !== false ||
        key.participant ||
        !key.id ||
        message.messageStubType ||
        isMessageEdit(message) ||
        timestamp === null
      )
        return [];
      return [{ id: key.id, timestamp }];
    });
    // Pair pre-buffer SDK increments with exact keys, before READ absorption
    // can erase their deltas or concatChats can discard earlier message keys.
    if (
      source !== 'update' ||
      !(isPn(jid) || isLid(jid)) ||
      !isUnreadCount(chat.unreadCount) ||
      chat.unreadCount <= 0 ||
      chat.markedAsUnread === true ||
      messages.length !== chat.unreadCount ||
      new Set(messages.map(({ id }) => id)).size !== messages.length
    ) {
      if (chat.unreadCount === 0) {
        const pending =
          this.get<BufferedMessageKey[]>('unpaired-upserts', jid) ?? [];
        for (const { id, timestamp } of range?.messages ?? []) {
          if (
            activityTimestamp(
              this.message({ remoteJid: jid, id, fromMe: false })
                ?.messageTimestamp,
            ) !== timestamp &&
            !pending.some(
              (entry) => entry.id === id && entry.timestamp === timestamp,
            )
          )
            pending.push({ id, timestamp });
        }
        if (pending?.length) {
          const covered =
            this.get<BufferedMessageKey[]>('read-covered-upserts', jid) ?? [];
          this.set('read-covered-upserts', jid, [
            ...covered.filter(
              (entry) =>
                !pending.some(
                  (member) =>
                    member.id === entry.id &&
                    member.timestamp === entry.timestamp,
                ),
            ),
            ...pending,
          ]);
          this.set('unpaired-upserts', jid, null);
        }
      }
      this.set('receipt-unread-range', jid, null);
      this.set(
        'manual-unread-marker',
        jid,
        source === 'update' &&
          (chat.unreadCount === -1 || chat.markedAsUnread === true)
          ? marker?.awaitingCounter
            ? { ...marker, awaitingCounter: false }
            : { qualified: false, awaitingCounter: false }
          : isUnreadCount(chat.unreadCount) && chat.unreadCount > 0 && marker
            ? { qualified: false, awaitingCounter: false }
            : null,
      );
      return;
    }
    // Pairing proves a delta's membership, not that its upsert was delivered.
    // Keep keys until projection even when the old baseline cannot form a range.
    const unprojected =
      this.get<BufferedMessageKey[]>('unpaired-upserts', jid) ?? [];
    for (const { id, timestamp } of messages) {
      if (
        activityTimestamp(
          this.message({ remoteJid: jid, id, fromMe: false })?.messageTimestamp,
        ) !== timestamp &&
        !unprojected.some(
          (entry) => entry.id === id && entry.timestamp === timestamp,
        )
      )
        unprojected.push({ id, timestamp });
    }
    this.set('unpaired-upserts', jid, unprojected.length ? unprojected : null);
    if (
      pending.unread?.value === true ||
      (!range &&
        !marker &&
        (this.get<boolean>('captured-unread', jid) ||
          (previous?.unreadCount !== 0 && previous?.markedAsUnread !== true)))
    ) {
      this.set('receipt-unread-range', jid, null);
      return;
    }
    let manualMarker = range?.manualMarker;
    if (marker?.qualified && !manualMarker) {
      if (
        !range &&
        messages.every(
          (message) =>
            message.timestamp * 1000 > marker.timestamp &&
            message.timestamp > marker.frontier &&
            !this.message({ remoteJid: jid, id: message.id, fromMe: false }),
        )
      ) {
        manualMarker = {
          timestamp: marker.timestamp,
          frontier: marker.frontier,
          version: marker.version,
        };
        this.set('manual-unread-marker', jid, null);
      } else {
        this.set('manual-unread-marker', jid, {
          qualified: false,
          awaitingCounter: false,
        });
      }
    }
    if (
      manualMarker &&
      messages.some(
        (message) =>
          message.timestamp * 1000 <= manualMarker.timestamp ||
          message.timestamp <= manualMarker.frontier ||
          range?.messages.some((member) => member.id === message.id) ||
          this.message({ remoteJid: jid, id: message.id, fromMe: false }),
      )
    ) {
      this.set('receipt-unread-range', jid, null);
      this.set('manual-unread-marker', jid, {
        qualified: false,
        awaitingCounter: false,
      });
      return;
    }
    const combined = new Map(
      range?.messages.map((message) => [message.id, message]),
    );
    let readFrontier: ReceiptUnreadRange['readFrontier'];
    if (
      !manualMarker &&
      !marker &&
      !pending.unread &&
      messages.every(
        (message) =>
          !combined.has(message.id) &&
          !this.message({ remoteJid: jid, id: message.id, fromMe: false }),
      )
    ) {
      if (range) readFrontier = range.readFrontier;
      else if (
        previous &&
        chatOutput(previous).unread === false &&
        !this.get<boolean>('captured-unread', jid)
      ) {
        const timestamp = activityTimestamp(
          this.chatMutationMessages(jid)[0]?.messageTimestamp,
        );
        const read = this.get<{ readAt: number }>('chat-read-observation', jid);
        if (timestamp !== null)
          readFrontier = {
            timestamp,
            ...(read ? { readAt: read.readAt } : {}),
          };
      }
    }
    for (const message of messages) {
      if (combined.get(message.id)?.timestamp !== message.timestamp)
        combined.set(message.id, message);
    }
    this.set('receipt-unread-range', jid, {
      baseline: manualMarker
        ? 'observed-read'
        : marker || previous?.markedAsUnread === true
          ? 'manual-unread'
          : (range?.baseline ?? 'observed-read'),
      ...(manualMarker ? { manualMarker } : {}),
      ...(readFrontier !== undefined ? { readFrontier } : {}),
      messages: [...combined.values()],
    } satisfies ReceiptUnreadRange);
  }

  observeOwnReadReceipt(key: WAMessageKey, readAt: number): void {
    if (
      key.fromMe !== false ||
      !key.id ||
      !key.remoteJid ||
      key.participant ||
      !(isPn(key.remoteJid) || isLid(key.remoteJid)) ||
      !Number.isSafeInteger(readAt) ||
      readAt <= 0 ||
      this.get<PendingChatState>('pending-chat', key.remoteJid)?.unread
    )
      return;
    const range = this.get<ReceiptUnreadRange>(
      'receipt-unread-range',
      key.remoteJid,
    );
    const member = range?.messages.find(({ id }) => id === key.id);
    const message = this.message(key);
    if (
      !range ||
      !member ||
      member.readAt !== undefined ||
      !message ||
      activityTimestamp(message.messageTimestamp) !== member.timestamp ||
      readAt < member.timestamp
    )
      return;
    member.readAt = readAt;
    this.set('receipt-unread-range', key.remoteJid, range);
    if (range.baseline === 'manual-unread') {
      const previous = this.get<ReadReconciliation>(
        'read-reconciliation',
        key.remoteJid,
      );
      if (previous && previous.readAt >= readAt) return;
      const reconciliation: ReadReconciliation = {
        status: 'insufficient-evidence',
        reason: 'manual-unread-marker-unconfirmed',
        source: 'own-device-receipt',
        scope: 'message',
        message: { id: member.id, timestamp: member.timestamp },
        readAt,
        receivedAt: Date.now(),
      };
      this.set('read-reconciliation', key.remoteJid, reconciliation);
      this.event('chat-read-insufficient', {
        jid: key.remoteJid,
        ...reconciliation,
      });
      return;
    }
    if (range.messages.some(({ readAt }) => readAt === undefined)) return;
    if (
      this.get<BufferedMessageKey[]>('unpaired-upserts', key.remoteJid)?.length
    )
      return;
    if (range.manualMarker && range.messages.some(({ notified }) => !notified))
      return;
    this.observeChat({ id: key.remoteJid, unreadCount: 0 });
    const observation = {
      source: 'own-device-receipts',
      scope: 'tracked-incoming-messages',
      messages: range.messages.map(({ id, timestamp }) => ({ id, timestamp })),
      readAt: Math.max(...range.messages.map(({ readAt }) => readAt ?? 0)),
      ...(range.manualMarker
        ? { replacedManualMarker: range.manualMarker }
        : {}),
    };
    this.set('chat-read-observation', key.remoteJid, observation);
    this.event('chat-read-receipts', { jid: key.remoteJid, ...observation });
  }

  private observeActivity(
    jid: string,
    value: Chat['conversationTimestamp'],
    source: ActivitySource,
  ): void {
    const timestamp = activityTimestamp(value);
    if (timestamp === null) return;
    // Preserve the maximum event time; late history and metadata arrival time cannot bump it.
    // Equal timestamps choose a stable field provenance regardless of observation order.
    this.statement(
      `UPDATE chats SET activity_timestamp=?,activity_source=? WHERE jid=? AND
      (activity_timestamp IS NULL OR activity_timestamp<? OR (activity_timestamp=? AND activity_source>?))`,
    ).run(timestamp, source, jid, timestamp, timestamp, source);
  }

  failedReplayTimes(
    messages: readonly proto.IWebMessageInfo[],
  ): Map<string, Set<number>> {
    const times = new Map<string, Set<number>>();
    for (const message of messages) {
      const jid = message.key?.remoteJid;
      const timestamp = activityTimestamp(message.messageTimestamp);
      if (
        !jid ||
        message.key?.fromMe !== false ||
        timestamp === null ||
        !this.isFailedReplay(message)
      )
        continue;
      const chatTimes = times.get(jid) ?? new Set<number>();
      chatTimes.add(timestamp);
      times.set(jid, chatTimes);
    }
    return times;
  }

  private observeChatActivity(
    chat: ChatUpdate,
    failedReplayTimes?: ReadonlySet<number>,
  ): void {
    if (!chat.id) return;
    const messages = (chat.messages ?? []).flatMap(({ message }) =>
      message ? [message] : [],
    );
    const replayTimes =
      failedReplayTimes ?? this.failedReplayTimes(messages).get(chat.id);
    for (const field of [
      'conversationTimestamp',
      'lastMsgTimestamp',
      'lastMessageRecvTimestamp',
    ] as const) {
      // processHistoryMessage can derive this field from a failed replay, even
      // when that incoming message is not the chat's one embedded message.
      if (
        field === 'lastMessageRecvTimestamp' &&
        replayTimes?.has(activityTimestamp(chat[field]) ?? 0)
      )
        continue;
      this.observeActivity(chat.id, chat[field], `chat.${field}`);
    }
    for (const message of messages) {
      if (isMessageEdit(message)) continue;
      if (message.key?.remoteJid === chat.id && !this.isFailedReplay(message))
        this.observeActivity(
          chat.id,
          message.messageTimestamp,
          'message.messageTimestamp',
        );
    }
  }

  chats(
    limit = 100,
    offset = 0,
    filters: ChatFilters = {},
    include: readonly ChatInclude[] = [],
  ) {
    const clauses: string[] = [];
    const states: (number | null)[] = [];
    for (const field of ['unread', 'archived'] as const) {
      const filter = filters[field];
      if (filter === undefined) continue;
      const column =
        filter === 'unknown' || filters.observedOnly
          ? field
          : `${field}_requested`;
      // 'not-true' keeps unknown (NULL) state, unlike an explicit false filter.
      clauses.push(`${column} ${filter === 'not-true' ? 'IS NOT' : 'IS'} ?`);
      states.push(
        filter === 'unknown'
          ? null
          : filter === 'not-true'
            ? 1
            : Number(filter),
      );
    }
    const values: (number | string | null)[] = states;
    if (filters.kinds) {
      clauses.push(
        `chat_kind(jid) IN (${filters.kinds.map(() => '?').join(',')})`,
      );
      values.push(...filters.kinds);
    }
    return this.statement(
      `SELECT jid,json,observed_at,activity_timestamp,activity_source,pending FROM (
      SELECT jid,json,observed_at,activity_timestamp,activity_source,pending,
        CASE WHEN json_type(pending,'$.unread')='object' THEN NULL ELSE raw_unread END AS unread,
        CASE WHEN json_type(pending,'$.archived')='object' THEN NULL
          WHEN json_type(json,'$.archived') IN ('true','false') THEN json_extract(json,'$.archived') ELSE NULL END AS archived,
        CASE WHEN json_type(pending,'$.unread')='object' THEN
          -- A superseded intent no longer matches as requested state; the
          -- chat's own observed value is still unknown.
          CASE WHEN json_extract(pending,'$.unread.superseded.jid')=known_lid THEN NULL
          WHEN json_type(pending,'$.unread.value') IN ('true','false') THEN json_extract(pending,'$.unread.value') ELSE NULL END
          ELSE raw_unread END AS unread_requested,
        CASE WHEN json_type(pending,'$.archived')='object' THEN
          CASE WHEN json_extract(pending,'$.archived.superseded.jid')=known_lid THEN NULL
          WHEN json_type(pending,'$.archived.value') IN ('true','false') THEN json_extract(pending,'$.archived.value') ELSE NULL END
          WHEN json_type(json,'$.archived') IN ('true','false') THEN json_extract(json,'$.archived') ELSE NULL END AS archived_requested
      FROM (
        SELECT c.jid,c.json,c.observed_at,c.activity_timestamp,c.activity_source,p.json AS pending,
          ${chatUnreadSql('c.json')} AS raw_unread,
          CASE WHEN json_type(p.json,'$.unread.superseded')='object'
            OR json_type(p.json,'$.archived.superseded')='object'
            THEN ${knownLidSql} END AS known_lid
        FROM chats c LEFT JOIN values_store p ON p.category='pending-chat' AND p.id=c.jid
      )
    ) ${clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''}
      ORDER BY activity_timestamp DESC,jid COLLATE BINARY ASC LIMIT ? OFFSET ?`,
    )
      .all(...values, limit, offset)
      .map((row) => {
        const jid = String(row.jid);
        const chat = this.buildChatView(jid, row);
        const enrichment = {
          ...(include.includes('contact')
            ? { contact: this.contactSummary(jid) }
            : {}),
          ...(include.includes('last-message')
            ? { lastMessage: this.lastMessage(jid) }
            : {}),
        };
        const matchedBy: Partial<
          Record<'unread' | 'archived', 'pending-intent'>
        > = {};
        for (const field of ['unread', 'archived'] as const) {
          const filter = filters[field];
          const intent = chat.pending[field];
          const pending = intent?.superseded ? undefined : intent?.value;
          if (
            !filters.observedOnly &&
            typeof pending === 'boolean' &&
            (filter === 'not-true' ? !pending : pending === filter)
          )
            matchedBy[field] = 'pending-intent';
        }
        return {
          ...chat,
          ...enrichment,
          ...(Object.keys(matchedBy).length ? { matchedBy } : {}),
        };
      });
  }

  captureMessageRange(
    message: WAMessage,
    phase: 'buffered' | 'observed' = 'buffered',
  ): void {
    const { remoteJid: jid, id, fromMe, participant } = message.key;
    if (
      !jid ||
      fromMe !== false ||
      participant ||
      isReaction(message) ||
      isMessageEdit(message) ||
      this.isFailedReplay(message)
    )
      return;
    const timestamp = activityTimestamp(message.messageTimestamp);
    const covered =
      this.get<BufferedMessageKey[]>('read-covered-upserts', jid) ?? [];
    if (
      covered.some((entry) => entry.id === id && entry.timestamp === timestamp)
    ) {
      if (phase === 'observed') {
        const remaining = covered.filter(
          (entry) => entry.id !== id || entry.timestamp !== timestamp,
        );
        this.set(
          'read-covered-upserts',
          jid,
          remaining.length ? remaining : null,
        );
      }
      return;
    }
    const pending =
      this.get<BufferedMessageKey[]>('unpaired-upserts', jid) ?? [];
    const captured = pending.some(
      (entry) => entry.id === id && entry.timestamp === timestamp,
    );
    if (phase === 'observed' && captured) {
      const remaining = pending.filter(
        (entry) => entry.id !== id || entry.timestamp !== timestamp,
      );
      this.set('unpaired-upserts', jid, remaining.length ? remaining : null);
    }
    const range = this.get<ReceiptUnreadRange>('receipt-unread-range', jid);
    if (
      range?.messages.some(
        (member) => member.id === id && member.timestamp === timestamp,
      )
    )
      return;
    const previous = this.message(message.key);
    if (
      phase === 'observed' &&
      !captured &&
      previous &&
      activityTimestamp(previous.messageTimestamp) === timestamp
    )
      return;
    const marker = this.get<ManualUnreadMarker>('manual-unread-marker', jid);
    if (phase === 'buffered' && id) {
      if (
        !range &&
        !marker &&
        previous &&
        activityTimestamp(previous.messageTimestamp) === timestamp
      )
        return;
      this.set('unpaired-upserts', jid, [
        ...pending.filter(
          (entry) => entry.id !== id || entry.timestamp !== timestamp,
        ),
        { id, timestamp },
      ] satisfies BufferedMessageKey[]);
      return;
    }
    if (!range && !marker && !captured) return;
    // An unpaired arrival can precede the first range. Its observation does
    // not restore the earlier zero as a complete baseline for later receipts.
    this.set('captured-unread', jid, true);
    this.set('receipt-unread-range', jid, null);
    this.set('read-reconciliation', jid, null);
    this.set(
      'manual-unread-marker',
      jid,
      marker || range?.manualMarker
        ? { qualified: false, awaitingCounter: false }
        : null,
    );
  }

  observeMessage(
    message: WAMessage,
    chatObserved = true,
    source?: BaileysEventMap['messages.upsert']['type'],
  ): void {
    this.transaction(() => {
      if (isMessageEdit(message)) {
        this.writeObservedMessage(message, false);
        this.observeMessageEdit(message);
        return;
      }
      if (this.isFailedReplay(message)) {
        // A later decryption failure cannot replace already decoded content,
        // its original time, or the coverage established for that exact key.
        this.event('message-content-unavailable', {
          jid: message.key.remoteJid,
          id: message.key.id,
          stubType: message.messageStubType,
          retainedContent: true,
        });
        this.observeMessageIdentities(message.key);
        const jid = message.key.remoteJid;
        if (chatObserved && jid && !this.chat(jid))
          this.observeChat({ id: jid });
        if (message.status != null)
          this.updateMessage({
            key: message.key,
            update: { status: message.status },
          });
        return;
      }
      const reaction = isReaction(message);
      if ((chatObserved || source !== undefined) && !reaction) {
        this.captureMessageRange(message, 'observed');
        const jid = message.key.remoteJid;
        if (jid && this.get<boolean>('captured-unread', jid)) {
          // Uncovered observed content (also replayed after a crash) cannot
          // preserve an earlier zero as the current complete read baseline.
          this.statement(
            `UPDATE chats SET json=json_set(json,'$.unreadCount',NULL,'$.markedAsUnread',NULL)
              WHERE jid=? AND ${chatUnreadSql('json')}=0`,
          ).run(jid);
          this.set('chat-read-observation', jid, null);
        }
      }
      this.writeObservedMessage(message, chatObserved);
      this.retryMessageEdits(message.key);
      // Group history sync can carry the author only on the message, not its key.
      const author = messageParticipant(message);
      if (!message.key.fromMe && !message.key.participant && author)
        this.retryMessageEdits({ ...message.key, participant: author });
      if (
        reaction ||
        (!chatObserved && source === undefined) ||
        !message.key.remoteJid
      )
        return;
      const range = this.get<ReceiptUnreadRange>(
        'receipt-unread-range',
        message.key.remoteJid,
      );
      const member = range?.messages.find(({ id }) => id === message.key.id);
      if (!range || (!member && range.readFrontier === undefined)) return;
      if (
        member &&
        source === 'notify' &&
        message.key.fromMe === false &&
        !message.key.participant &&
        activityTimestamp(message.messageTimestamp) === member.timestamp
      )
        member.notified = true;
      else {
        delete range.readFrontier;
        if (range.manualMarker && source !== undefined) {
          range.baseline = 'manual-unread';
          delete range.manualMarker;
          this.set('manual-unread-marker', message.key.remoteJid, {
            qualified: false,
            awaitingCounter: false,
          });
        }
      }
      this.set('receipt-unread-range', message.key.remoteJid, range);
    });
  }

  private isFailedReplay(message: proto.IWebMessageInfo): boolean {
    if (
      !message.key ||
      message.messageStubType !== proto.WebMessageInfo.StubType.CIPHERTEXT ||
      getContentType(normalizeMessageContent(message.message))
    )
      return false;
    const previous = this.message(message.key);
    return (
      previous?.messageStubType == null &&
      !!getContentType(normalizeMessageContent(previous?.message))
    );
  }

  private writeObservedMessage(
    message: WAMessage,
    chatObserved: boolean,
    applyingEdit = false,
  ): void {
    const { remoteJid: jid, id, fromMe, participant } = message.key;
    if (!jid || !id || typeof fromMe !== 'boolean') {
      this.event('incomplete-message-key', {});
      return;
    }
    this.observeRevocation(message);
    const previousRow = this.messageRow(message.key);
    const previous = previousRow
      ? this.visibleMessage(decodeMessage(String(previousRow.json)))
      : undefined;
    const merged = {
      ...previous,
      ...message,
      key: { ...previous?.key, ...message.key },
    };
    if (previous?.message && !message.message)
      merged.message = previous.message;
    if (
      !applyingEdit &&
      previous?.message &&
      this.get('message-edit-version', encode(this.deletionKey(message.key)))
    ) {
      // An old history snapshot cannot undo an observed edit. It may supply a
      // previously missing secret without restoring its old visible body.
      merged.message = retainMessageSecret(previous.message, message.message);
      merged.messageTimestamp = previous.messageTimestamp ?? null;
    }
    if (
      message.message &&
      message.messageStubType === undefined &&
      previous?.messageStubType === proto.WebMessageInfo.StubType.CIPHERTEXT
    ) {
      delete merged.messageStubType;
      delete merged.messageStubParameters;
    }
    // Own messages always have the same author. Reuse any existing slot so an
    // older history row and a later phone echo do not require rewriting stored history.
    const participantSlot = fromMe
      ? String(
          this.statement(
            'SELECT participant FROM messages WHERE jid=? AND id=? AND from_me=1 ORDER BY rowid LIMIT 1',
          ).get(jid, id)?.participant ?? '',
        )
      : (participant ?? '');
    const barrier = this.get<number>('chat-delete-boundary', jid);
    if (
      barrier !== undefined &&
      toNumber(merged.messageTimestamp ?? 0) * 1000 <= barrier &&
      !this.deletion(message.key)
    ) {
      // The all:true event carries no server time/range. A late old/undated arrival is uncertain.
      this.markDeleted(message.key, 'chat-delete-boundary', barrier);
    }
    // Classify before a deletion clears the body.
    const deleted = !!this.deletion(message.key);
    const level = fromMe ? 0 : incomingLevel(merged, deleted);
    if (deleted) {
      this.retainAudit(message.key, merged);
      merged.message = null;
      delete merged.messageStubParameters;
    }
    const timestamp = toNumber(merged.messageTimestamp ?? 0);
    const inserted = this.statement(
      'INSERT OR REPLACE INTO messages VALUES (?,?,?,?,?,?)',
    ).run(jid, id, Number(fromMe), participantSlot, timestamp, encode(merged));
    if (!fromMe) this.recordArrival(jid, id, participantSlot, level);
    if (previousRow)
      this.statement('DELETE FROM message_text WHERE message_rowid=?').run(
        Number(previousRow.rowid),
      );
    this.indexMessage(Number(inserted.lastInsertRowid), jid, timestamp, merged);
    // Seeing a message proves the conversation exists, not its archive/read state.
    if (chatObserved && !this.chat(jid)) this.observeChat({ id: jid });
    if (chatObserved)
      this.observeActivity(
        jid,
        message.messageTimestamp,
        'message.messageTimestamp',
      );
    this.observeMessageIdentities(message.key);
    const ciphertext =
      message.messageStubType === proto.WebMessageInfo.StubType.CIPHERTEXT;
    const unexplainedMissingContent =
      !message.message && message.messageStubType == null;
    if (ciphertext || unexplainedMissingContent) {
      this.event('message-content-unavailable', {
        jid,
        id,
        stubType: message.messageStubType ?? null,
      });
    }
    if (message.status !== null && message.status !== undefined)
      this.receipt(message.key, message.status);
  }

  private messageRow(key: WAMessageKey) {
    if (!key.remoteJid || !key.id || typeof key.fromMe !== 'boolean')
      return undefined;
    return key.fromMe
      ? this.statement(
          'SELECT rowid,json FROM messages WHERE jid=? AND id=? AND from_me=1 ORDER BY rowid LIMIT 1',
        ).get(key.remoteJid, key.id)
      : this.statement(
          'SELECT rowid,json FROM messages WHERE jid=? AND id=? AND from_me=0 AND participant=?',
        ).get(key.remoteJid, key.id, key.participant ?? '');
  }

  message(key: WAMessageKey): WAMessage | undefined {
    const row = this.messageRow(key);
    return row
      ? this.visibleMessage(decodeMessage(String(row.json)))
      : undefined;
  }

  messages(jid: string, limit = 20, offset = 0): WAMessage[] {
    return this.statement(
      `SELECT m.json FROM messages m WHERE m.jid=? AND NOT EXISTS (
          SELECT 1 FROM values_store v WHERE v.category='resolved-message-edit'
          AND v.id=json_array(m.jid,m.id,m.from_me,CASE WHEN m.from_me=1 THEN '' ELSE m.participant END)
          AND v.json='true'
        ) ORDER BY m.timestamp DESC,m.rowid DESC LIMIT ? OFFSET ?`,
    )
      .all(jid, limit, offset)
      .map((row) => this.visibleMessage(decodeMessage(String(row.json))));
  }

  /**
   * Messages in this exact chat after the named one, oldest first, bounded;
   * from the oldest when it is null or not stored. Order is the sender
   * timestamp (undated rows first), then the stored key, so it is stable
   * across receipts and rewrites. A message stored later with an earlier
   * timestamp (history sync, late delivery) sorts before the anchor and is
   * not listed after it. The anchor is the first stored row with that ID.
   * The same rows as messages(): own messages, reaction rows and unresolved
   * edit envelopes are listed; resolved edit envelopes are not.
   */
  messagesAfter(
    jid: string,
    after: string | null,
    limit: number,
  ): { messages: WAMessage[]; truncated: boolean; afterStored: boolean } {
    const anchor =
      after === null
        ? undefined
        : this.statement(
            'SELECT timestamp,id,from_me,participant FROM messages WHERE jid=? AND id=? ORDER BY timestamp,id,from_me,participant LIMIT 1',
          ).get(jid, after);
    const rows = this.statement(
      `SELECT m.json FROM messages m WHERE m.jid=?
      AND (m.timestamp,m.id,m.from_me,m.participant)>(?,?,?,?)
      AND NOT EXISTS (
        SELECT 1 FROM values_store v WHERE v.category='resolved-message-edit'
        AND v.id=json_array(m.jid,m.id,m.from_me,CASE WHEN m.from_me=1 THEN '' ELSE m.participant END)
        AND v.json='true'
      ) ORDER BY m.timestamp,m.id,m.from_me,m.participant LIMIT ?`,
    ).all(
      jid,
      anchor ? Number(anchor.timestamp) : -1,
      anchor ? String(anchor.id) : '',
      anchor ? Number(anchor.from_me) : 0,
      anchor ? String(anchor.participant) : '',
      limit + 1,
    );
    return {
      messages: rows
        .slice(0, limit)
        .map((row) => this.visibleMessage(decodeMessage(String(row.json)))),
      truncated: rows.length > limit,
      afterStored: anchor !== undefined,
    };
  }

  /**
   * Arrival positions are kept across rewrites (receipts, re-deliveries), but
   * a row whose visibility rises (content arrives for a placeholder, or an
   * excluded key now counts) moves to a fresh position, so it reads as newer
   * than everything an agent could have seen before it had content.
   */
  private recordArrival(
    jid: string,
    id: string,
    participant: string,
    level: 0 | 1 | 2,
  ): void {
    const arrival = this.statement(
      'SELECT sequence,first_sequence,excluded,unavailable FROM message_arrivals WHERE jid=? AND id=? AND participant=?',
    ).get(jid, id, participant);
    const previous = !arrival
      ? undefined
      : Number(arrival.excluded)
        ? 0
        : Number(arrival.unavailable)
          ? 1
          : 2;
    if (previous === level) return;
    if (previous !== undefined && level < previous) {
      this.statement(
        'UPDATE message_arrivals SET excluded=?,unavailable=? WHERE sequence=?',
      ).run(
        Number(level === 0),
        Number(level === 1),
        Number(arrival!.sequence),
      );
      return;
    }
    if (arrival)
      this.statement('DELETE FROM message_arrivals WHERE sequence=?').run(
        Number(arrival.sequence),
      );
    // A moved row keeps its first position, where listings anchor on its ID.
    const inserted = this.statement(
      'INSERT INTO message_arrivals(jid,id,participant,excluded,unavailable,first_sequence) VALUES (?,?,?,?,?,?)',
    ).run(
      jid,
      id,
      participant,
      Number(level === 0),
      Number(level === 1),
      arrival ? Number(arrival.first_sequence ?? arrival.sequence) : null,
    );
    if (!arrival)
      this.statement(
        'UPDATE message_arrivals SET first_sequence=sequence WHERE sequence=?',
      ).run(Number(inserted.lastInsertRowid));
  }

  private statement(sql: string): StatementSync {
    let statement = this.statements.get(sql);
    if (!statement) {
      statement = this.db.prepare(sql);
      this.statements.set(sql, statement);
    }
    return statement;
  }

  /**
   * Local coverage only: incoming user messages in this exact chat JID, by
   * current arrival position (listings anchor at each ID's first position).
   * Positions are stable across receipts and same-content re-deliveries,
   * move forward once when a message gains content, and are independent of sender
   * timestamps, which have second resolution, can be earlier than an already
   * stored message, or be missing. Other JIDs of the same person and
   * unsynchronized history are not consulted.
   */
  private *incomingByArrival(
    jid: string,
    order: 'newest-first' | 'oldest-first' = 'newest-first',
    after = 0,
    onlyUnavailable = false,
  ): Generator<IncomingRow> {
    // Deleted bodies are cleared; classify them by the retained private audit copy.
    // The exclusion flag is an index hint; every candidate is classified here.
    const rows = this.statement(
      `SELECT m.id,m.timestamp,m.json,COALESCE(d.audit_json,m.json) AS original,
      d.id IS NOT NULL AS deleted
      FROM message_arrivals a JOIN messages m ON m.jid=a.jid AND m.id=a.id
      AND m.from_me=0 AND m.participant=a.participant
      LEFT JOIN message_deletions d ON d.jid=m.jid AND d.id=m.id
      AND d.from_me=0 AND d.participant=m.participant
      WHERE a.jid=? AND a.excluded=0 AND a.sequence>?${onlyUnavailable ? ' AND a.unavailable=1' : ''}
      ORDER BY a.sequence ${order === 'newest-first' ? 'DESC' : 'ASC'}`,
    ).iterate(jid, after);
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

  latestIncoming(jid: string): LatestIncoming | null {
    for (const { json: _json, ...message } of this.incomingByArrival(jid))
      return message;
    return null;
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
        : this.statement(
            'SELECT MIN(COALESCE(first_sequence,sequence)) AS sequence FROM message_arrivals WHERE jid=? AND id=?',
          ).get(jid, after)?.sequence;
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
    return {
      jid,
      after,
      afterStored,
      messages: rows.map((row) => ({
        ...this.messageView(this.visibleMessage(decodeMessage(row.json))),
        available: row.available,
      })),
      truncated,
      latestIncoming: this.latestIncoming(jid),
      coverage: 'local',
    };
  }

  /**
   * Give rows that lack an arrival (an existing directory, or rows written by
   * an older build) one after every recorded arrival, oldest timestamp first.
   * Equal counts mean every incoming row has one (neither table loses rows).
   */
  private recordMissingArrivals(): void {
    const count = (sql: string) => Number(this.db.prepare(sql).get()?.n ?? 0);
    if (
      count('SELECT COUNT(*) AS n FROM messages WHERE from_me=0') ===
      count('SELECT COUNT(*) AS n FROM message_arrivals')
    )
      return;
    this.transaction(() => {
      let after = count(
        'SELECT COALESCE(MAX(sequence),0) AS n FROM message_arrivals',
      );
      this.db
        .prepare(
          `INSERT INTO message_arrivals(jid,id,participant)
          SELECT m.jid,m.id,m.participant FROM messages m WHERE m.from_me=0
          AND NOT EXISTS (SELECT 1 FROM message_arrivals a
            WHERE a.jid=m.jid AND a.id=m.id AND a.participant=m.participant)
          ORDER BY m.timestamp=0,m.timestamp,m.rowid`,
        )
        .run();
      this.db.exec(
        'UPDATE message_arrivals SET first_sequence=sequence WHERE first_sequence IS NULL',
      );
      // Classify the new arrivals in bounded batches. Undated rows were placed
      // last above, so an unknown time never sorts as the oldest arrival.
      const batch = this.db.prepare(
        `SELECT a.sequence,COALESCE(d.audit_json,m.json) AS json,
        d.id IS NOT NULL AS deleted
        FROM message_arrivals a JOIN messages m ON m.jid=a.jid AND m.id=a.id
        AND m.from_me=0 AND m.participant=a.participant
        LEFT JOIN message_deletions d ON d.jid=m.jid AND d.id=m.id
        AND d.from_me=0 AND d.participant=m.participant
        WHERE a.sequence>? ORDER BY a.sequence LIMIT 500`,
      );
      const mark = this.db.prepare(
        'UPDATE message_arrivals SET excluded=?,unavailable=? WHERE sequence=?',
      );
      for (;;) {
        const rows = batch.all(after);
        if (rows.length === 0) break;
        for (const row of rows) {
          const level = incomingLevel(
            decodeMessage(String(row.json)),
            Number(row.deleted) === 1,
          );
          if (level !== 2)
            mark.run(
              Number(level === 0),
              Number(level === 1),
              Number(row.sequence),
            );
        }
        after = Number(rows.at(-1)!.sequence);
      }
    });
  }

  /** Receipt updates can reorder equal-second rowids; keep the whole newest boundary. */
  chatMutationMessages(jid: string): WAMessage[] {
    return this.statement(
      `SELECT json FROM messages WHERE jid=? AND timestamp=(
          SELECT MAX(timestamp) FROM messages WHERE jid=?
        ) ORDER BY rowid DESC`,
    )
      .all(jid, jid)
      .map((row) => this.visibleMessage(decodeMessage(String(row.json))));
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
        ? this.statement(
            'SELECT message_rowid FROM message_text WHERE instr(text,?)>0 ORDER BY timestamp DESC,message_rowid DESC LIMIT ? OFFSET ?',
          ).all(text, limit, offset)
        : this.statement(
            'SELECT message_rowid FROM message_text WHERE jid=? AND instr(text,?)>0 ORDER BY timestamp DESC,message_rowid DESC LIMIT ? OFFSET ?',
          ).all(jid, text, limit, offset);
    const body = this.statement('SELECT json FROM messages WHERE rowid=?');
    return rows.map((row) => {
      const stored = body.get(Number(row.message_rowid));
      if (!stored)
        throw new Error('Search projection references a missing message');
      return this.visibleMessage(decodeMessage(String(stored.json)));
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
      // The same author as messageParticipant: group history sync can carry it
      // only on the message, not in its key.
      clauses.push(
        "COALESCE(json_extract(json,'$.key.participant'),NULLIF(json_extract(json,'$.participant'),''))=?",
      );
      args.push(ref.participant);
    }
    const rows = this.db
      .prepare(
        `SELECT json FROM messages WHERE ${clauses.join(' AND ')} LIMIT 2`,
      )
      .all(...args);
    if (rows.length === 0) {
      // Only an edit of the original may have arrived; name it, never guess.
      const edits = this.orphanEditRows(ref.jid, ref.id)
        .filter(
          ({ target }) =>
            (ref.fromMe === undefined || target.fromMe === ref.fromMe) &&
            (ref.participant === undefined ||
              (target.participant || '') === ref.participant),
        )
        .map(({ message }) => message.key.id!);
      throw new CommandError(
        'PRECONDITION_FAILED',
        edits.length
          ? 'Message is not stored for that exact identity; only an edit of it is, under the ID in details.edits'
          : 'Message is not stored for that exact identity',
        edits.length ? { details: { edits: [...new Set(edits)] } } : undefined,
      );
    }
    if (rows.length > 1)
      throw new CommandError(
        'PRECONDITION_FAILED',
        'Ambiguous message ID; provide fromMe and participant',
      );
    const message = decodeMessage(String(rows[0]?.json));
    if (this.deletion(message.key))
      throw new CommandError(
        'PRECONDITION_FAILED',
        'Message content is unavailable after deletion or an uncertain chat deletion boundary',
      );
    return message;
  }

  /**
   * The stored message whose media `download` reads. An edit envelope whose
   * original is not stored carries the edited media itself; other protocol
   * envelopes have none.
   */
  mediaMessage(ref: Parameters<Store['locateMessage']>[0]): WAMessage {
    const message = this.locateMessage(ref);
    if (!isMessageEdit(message)) return message;
    const orphan = this.orphanEdit(message);
    if (!orphan)
      throw new CommandError(
        'PRECONDITION_FAILED',
        'That ID is an edit envelope; download the edited message by its own ID',
      );
    if (this.deletion(orphan.target))
      throw new CommandError(
        'PRECONDITION_FAILED',
        'Message content is unavailable after deletion or an uncertain chat deletion boundary',
      );
    return { ...message, message: orphan.content };
  }

  messageView(message: WAMessage, options: { reactions?: boolean } = {}) {
    const orphan = isMessageEdit(message)
      ? this.orphanEdit(message)
      : undefined;
    // The envelope stands in for its missing original: the original's deletion
    // and reactions are this content's too.
    const deletion =
      this.deletion(message.key) ??
      (orphan ? this.deletion(orphan.target) : undefined);
    const targetMessage = orphan && {
      key: orphan.target,
      participant: orphan.target.participant ?? null,
    };
    return messageOutput(message, {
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
      // Reactions follow the body: deletion evidence withholds them too.
      ...(options.reactions === false || deletion
        ? {}
        : {
            reactions: latestReactions(message, [
              ...this.reactionEnvelopes(message),
              ...(targetMessage ? this.reactionEnvelopes(targetMessage) : []),
            ]),
          }),
      quoteVisibility: (ref) => this.quoteVisibility(ref),
    });
  }

  /**
   * Stored reaction envelopes that target this message in its exact chat, in
   * storage order. Message IDs identify the target; only when several stored
   * messages of the chat share that ID must the target key's direction and
   * author match too.
   */
  private reactionEnvelopes(
    message: Pick<WAMessage, 'key' | 'participant'>,
  ): WAMessage[] {
    const { remoteJid: jid, id } = message.key;
    if (!jid || !id) return [];
    const envelopes = this.statement(
      `SELECT json FROM messages WHERE jid=? AND ${REACTION_TARGET}=?
      AND ${REACTION_TARGET} IS NOT NULL ORDER BY rowid`,
    )
      .all(jid, id)
      .map((row) => decodeMessage(String(row.json)));
    if (!envelopes.length) return [];
    const shared = Number(
      this.statement(
        'SELECT COUNT(*) AS n FROM messages WHERE jid=? AND id=?',
      ).get(jid, id)?.n ?? 0,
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

  private deletionKey(
    key: WAMessageKey,
  ): [string, string, number, string] | undefined {
    if (!key.remoteJid || !key.id || typeof key.fromMe !== 'boolean')
      return undefined;
    return [
      key.remoteJid,
      key.id,
      Number(key.fromMe),
      key.fromMe ? '' : (key.participant ?? ''),
    ];
  }

  deletion(key: WAMessageKey): Deletion | undefined {
    const identity = this.deletionKey(key);
    if (!identity) return undefined;
    const row = this.statement(
      'SELECT at,source FROM message_deletions WHERE jid=? AND id=? AND from_me=? AND participant=?',
    ).get(...identity);
    if (!row) return undefined;
    const source =
      row.source === 'revoke'
        ? 'revoke'
        : row.source === 'messages.delete'
          ? 'messages.delete'
          : 'chat-delete-boundary';
    return {
      status: source === 'chat-delete-boundary' ? 'unknown' : 'deleted',
      source,
      observedAt: Number(row.at),
    };
  }

  private visibleMessage(message: WAMessage): WAMessage {
    if (!this.deletion(message.key)) return message;
    const visible = { ...message, message: null };
    delete visible.messageStubParameters;
    return visible;
  }

  private retainAudit(key: WAMessageKey, message: WAMessage): void {
    const identity = this.deletionKey(key);
    if (!identity || !message.message) return;
    this.statement(
      'UPDATE message_deletions SET audit_json=COALESCE(audit_json,?) WHERE jid=? AND id=? AND from_me=? AND participant=?',
    ).run(encode(message), ...identity);
  }

  private markDeleted(
    key: WAMessageKey,
    source: Exclude<Deletion['source'], null>,
    at = Date.now(),
    entireChat = false,
  ): void {
    const identity = this.deletionKey(key);
    const missingAuthor =
      !key.fromMe &&
      (key.remoteJid?.endsWith('@g.us') ||
        key.remoteJid?.endsWith('@broadcast')) &&
      !key.participant;
    if (
      !identity ||
      (missingAuthor && source !== 'chat-delete-boundary' && !entireChat)
    ) {
      this.event('message-deletion-unknown', {
        jid: key.remoteJid ?? null,
        id: key.id ?? null,
        reason: 'incomplete-target-identity',
      });
      return;
    }
    this.statement(
      `INSERT INTO message_deletions VALUES (?,?,?,?,?,?,NULL) ON CONFLICT(jid,id,from_me,participant)
      DO UPDATE SET at=CASE WHEN source='chat-delete-boundary' THEN excluded.at ELSE at END,
      source=CASE WHEN source='chat-delete-boundary' THEN excluded.source ELSE source END`,
    ).run(...identity, at, source);
    const [jid, id, fromMe, participant] = identity;
    // An edit standing in for this missing original loses its searchable text too.
    // A whole-chat deletion already reaches every envelope row itself.
    if (!entireChat)
      for (const orphan of this.orphanEditRows(jid, id))
        if (encode(this.deletionKey(orphan.target)) === encode(identity))
          this.statement('DELETE FROM message_text WHERE message_rowid=?').run(
            orphan.rowid,
          );
    const rows = fromMe
      ? this.statement(
          'SELECT rowid,json FROM messages WHERE jid=? AND id=? AND from_me=1',
        ).all(jid, id)
      : this.statement(
          'SELECT rowid,json FROM messages WHERE jid=? AND id=? AND from_me=0 AND participant=?',
        ).all(jid, id, participant);
    for (const row of rows) {
      const message = decodeMessage(String(row.json));
      this.retainAudit(key, message);
      message.message = null;
      delete message.messageStubParameters;
      this.statement('UPDATE messages SET json=? WHERE rowid=?').run(
        encode(message),
        Number(row.rowid),
      );
      this.statement('DELETE FROM message_text WHERE message_rowid=?').run(
        Number(row.rowid),
      );
    }
  }

  deleteMessages(event: BaileysEventMap['messages.delete']): void {
    this.transaction(() => {
      this.applyDeleteEvent(event, Date.now());
      this.event(
        'messages.delete',
        'keys' in event
          ? {
              keys: event.keys.map(
                ({ remoteJid, id, fromMe, participant }) => ({
                  remoteJid,
                  id,
                  fromMe,
                  participant,
                }),
              ),
            }
          : { jid: event.jid, all: true },
      );
    });
  }

  private applyDeleteEvent(
    event: BaileysEventMap['messages.delete'],
    at: number,
    recovering = false,
  ): void {
    if ('keys' in event) {
      for (const key of event.keys)
        this.markDeleted(key, 'messages.delete', at);
      return;
    }
    this.set(
      'chat-delete-boundary',
      event.jid,
      Math.max(this.get<number>('chat-delete-boundary', event.jid) ?? 0, at),
    );
    // Deletion also covers private control envelopes omitted from public history.
    for (const row of this.db
      .prepare('SELECT json FROM messages WHERE jid=?')
      .all(event.jid)) {
      const message = decodeMessage(String(row.json));
      if (!recovering)
        this.markDeleted(message.key, 'messages.delete', at, true);
      else if (toNumber(message.messageTimestamp ?? 0) * 1000 <= at)
        this.markDeleted(message.key, 'chat-delete-boundary', at);
    }
  }

  private revocationTarget(message: WAMessage): WAMessageKey | undefined {
    const protocol = normalizeMessageContent(message.message)?.protocolMessage;
    if (
      protocol?.type !== proto.Message.ProtocolMessage.Type.REVOKE ||
      !protocol.key ||
      !message.key.remoteJid ||
      typeof message.key.fromMe !== 'boolean'
    )
      return undefined;
    return this.senderRelativeTarget(message, protocol.key);
  }

  private senderRelativeTarget(
    message: WAMessage,
    target: WAMessageKey,
  ): WAMessageKey | undefined {
    const id = target.id;
    if (
      !id ||
      !message.key.remoteJid ||
      typeof message.key.fromMe !== 'boolean'
    )
      return undefined;
    const jid = message.key.remoteJid;
    const direct = isPn(jid) || isLid(jid);
    const me = this.get<Pick<AuthenticationCreds, 'me'>>('auth', 'creds')?.me;
    const self = [me?.id, me?.lid]
      .filter((jid): jid is string => Boolean(jid))
      .map(jidNormalizedUser);
    // In an inbound 1:1 the sender's remoteJid can name us. Accept that perspective
    // only against authenticated self identities; the local target stays in this exact chat.
    const addressedToSelf =
      !message.key.fromMe &&
      direct &&
      target.fromMe === true &&
      target.remoteJid != null &&
      self.includes(target.remoteJid);
    if (target.remoteJid && target.remoteJid !== jid && !addressedToSelf)
      return undefined;
    // Embedded fromMe is relative to the notification's sender. Only true identifies
    // that same author; another sender's false cannot establish our account's direction.
    if (target.fromMe === true) {
      if (
        target.participant &&
        target.participant !== message.key.participant &&
        !(message.key.fromMe && self.includes(target.participant)) &&
        !(!message.key.fromMe && direct && target.participant === jid)
      )
        return undefined;
      return { ...message.key, id };
    }
    if (target.fromMe !== false || message.key.fromMe !== true)
      return undefined;
    // Our own administrative revoke supplies account-relative false. In a group it
    // still needs the original participant, not the administrator on the envelope.
    if (
      (message.key.remoteJid?.endsWith('@g.us') ||
        message.key.remoteJid?.endsWith('@broadcast')) &&
      !target.participant
    )
      return undefined;
    if (
      target.participant &&
      (target.participant === message.key.participant ||
        self.includes(target.participant))
    )
      return undefined;
    return {
      remoteJid: message.key.remoteJid,
      id,
      fromMe: false,
      participant: target.participant ?? null,
    };
  }

  private recoverMessageEdits(): void {
    if (
      this.get<boolean>('migration', 'message-edits-v1') &&
      this.get<boolean>('migration', 'resolved-message-edits-v1')
    )
      return;
    this.transaction(() => {
      const rows = this.db
        .prepare(
          `SELECT json FROM messages WHERE instr(json,'"secretEncryptedMessage"')>0
          OR instr(json,'"protocolMessage"')>0 ORDER BY timestamp,rowid`,
        )
        .all();
      for (const row of rows) {
        const message = decodeMessage(String(row.json));
        if (isMessageEdit(message) && !this.deletion(message.key))
          this.observeMessageEdit(message);
      }
      this.set('migration', 'message-edits-v1', true);
      this.set('migration', 'resolved-message-edits-v1', true);
    });
  }

  private retryMessageEdits(key: WAMessageKey): void {
    const target = this.deletionKey(key);
    if (!target) return;
    const identity = encode(target);
    const pending = this.get<WAMessageKey[]>('message-edit-pending', identity);
    if (!pending?.length) return;
    this.set('message-edit-pending', identity, null);
    for (const envelopeKey of pending) {
      const envelope = this.message(envelopeKey);
      if (envelope?.message) this.observeMessageEdit(envelope);
    }
  }

  private addPendingEdit(target: WAMessageKey, envelope: WAMessageKey): void {
    const identity = encode(this.deletionKey(target));
    const pending =
      this.get<WAMessageKey[]>('message-edit-pending', identity) ?? [];
    if (!pending.some((key) => encode(key) === encode(envelope)))
      this.set('message-edit-pending', identity, [...pending, envelope]);
  }

  /**
   * A plain edit recorded from this account's perspective, as our own phone's
   * history sync stores another person's edit: the embedded key says fromMe
   * false and, in a group, names the author. Authors edit only their own
   * messages, so the target must be the envelope author's message in this
   * exact chat. Encrypted edits always arrive in the sender's perspective.
   */
  private receiverRelativeTarget(
    envelope: WAMessage,
    target: WAMessageKey,
  ): WAMessageKey | undefined {
    const jid = envelope.key.remoteJid;
    if (
      !jid ||
      !target.id ||
      envelope.key.fromMe !== false ||
      !normalizeMessageContent(envelope.message)?.protocolMessage ||
      (target.remoteJid && target.remoteJid !== jid)
    )
      return undefined;
    const author = messageParticipant(envelope);
    const direct = isPn(jid) || isLid(jid);
    if (
      direct
        ? target.participant && target.participant !== jid
        : !author || target.participant !== author
    )
      return undefined;
    const exact: WAMessageKey = {
      remoteJid: jid,
      id: target.id,
      fromMe: false,
      participant: direct ? (envelope.key.participant ?? null) : author,
    };
    if (direct || this.messageRow(exact)) return exact;
    // History sync stores a group author only on the message, in the empty slot.
    const slot = { ...exact, participant: '' };
    const row = this.messageRow(slot);
    return row && messageParticipant(decodeMessage(String(row.json))) === author
      ? slot
      : exact;
  }

  /**
   * The local target of a plain edit whose original is not stored, so its own
   * envelope is the only evidence of the current content.
   */
  orphanEdit(
    message: WAMessage,
  ): { target: WAMessageKey; content: proto.IMessage } | undefined {
    const content = plainEditedContent(message);
    if (
      !content ||
      this.get<boolean>(
        'resolved-message-edit',
        encode(this.deletionKey(message.key)),
      )
    )
      return undefined;
    const raw = messageEditTarget(message);
    const target =
      raw?.fromMe === true
        ? this.senderRelativeTarget(message, raw)
        : raw?.fromMe === false
          ? this.receiverRelativeTarget(message, raw)
          : undefined;
    if (!target?.id || target.id === message.key.id) return undefined;
    return { target, content };
  }

  /** Stored plain edits in this chat standing in for the missing original `id`. */
  private orphanEditRows(jid: string, id: string) {
    return this.statement(
      `SELECT rowid,json FROM messages WHERE jid=?
        AND instr(json,'"MESSAGE_EDIT"')>0 AND instr(json,?)>0`,
    )
      .all(jid, JSON.stringify(id))
      .flatMap((row) => {
        const message = decodeMessage(String(row.json));
        const target = this.orphanEdit(message)?.target;
        return target?.id === id
          ? [{ rowid: Number(row.rowid), message, target }]
          : [];
      });
  }

  private recoverOrphanMessageEdits(): void {
    if (this.get<boolean>('migration', 'orphan-message-edits-v1')) return;
    this.transaction(() => {
      const rows = this.db
        .prepare(
          `SELECT rowid,jid,timestamp,json FROM messages
          WHERE instr(json,'"protocolMessage"')>0 ORDER BY timestamp,rowid`,
        )
        .all();
      for (const row of rows) {
        const message = decodeMessage(String(row.json));
        if (!plainEditedContent(message) || this.deletion(message.key))
          continue;
        this.observeMessageEdit(message);
        this.db
          .prepare('DELETE FROM message_text WHERE message_rowid=?')
          .run(Number(row.rowid));
        this.indexMessage(
          Number(row.rowid),
          String(row.jid),
          Number(row.timestamp),
          message,
        );
      }
      this.set('migration', 'orphan-message-edits-v1', true);
    });
  }

  private observeMessageEdit(envelope: WAMessage): void {
    if (!envelope.key.id) return;
    const rawTarget = messageEditTarget(envelope);
    // Authors may edit only their own messages. Embedded fromMe is sender-relative;
    // retain the authenticated envelope's exact local chat/direction/participant.
    const target =
      rawTarget?.fromMe === true
        ? this.senderRelativeTarget(envelope, rawTarget)
        : rawTarget?.fromMe === false
          ? this.receiverRelativeTarget(envelope, rawTarget)
          : undefined;
    if (!target?.id || target.id === envelope.key.id) {
      this.event('message-edit-unavailable', { reason: 'inconsistent-target' });
      return;
    }
    if (this.deletion(target) || this.deletion(envelope.key)) return;
    const original = this.message(target);
    const secret =
      original?.message?.messageContextInfo?.messageSecret ??
      normalizeMessageContent(original?.message)?.messageContextInfo
        ?.messageSecret;
    const encrypted = !!normalizeMessageContent(envelope.message)
      ?.secretEncryptedMessage;
    if (!original?.message || (encrypted && !secret)) {
      this.addPendingEdit(target, envelope.key);
      this.event('message-edit-unavailable', {
        jid: target.remoteJid,
        id: target.id,
        reason: original?.message ? 'missing-secret' : 'missing-original',
      });
      return;
    }
    const me = this.get<Pick<AuthenticationCreds, 'me'>>('auth', 'creds')?.me;
    const jids = envelope.key.fromMe
      ? [me?.id, me?.lid]
      : isPn(envelope.key.remoteJid ?? '') ||
          isLid(envelope.key.remoteJid ?? '')
        ? [envelope.key.remoteJid, envelope.key.remoteJidAlt]
        : [envelope.key.participant, envelope.key.participantAlt];
    const authors = new Set<string>();
    for (const jid of jids) {
      if (!jid) continue;
      const normalized = jidNormalizedUser(jid);
      if (!isPn(normalized) && !isLid(normalized)) continue;
      authors.add(normalized);
      const { mapping } = this.contactView(normalized);
      if (mapping.status === 'known') {
        if (mapping.pn) authors.add(mapping.pn);
        if (mapping.lid) authors.add(mapping.lid);
      }
    }
    const protocol = decodeMessageEdit(envelope, original, [...authors]);
    if (!protocol?.editedMessage) {
      this.event('message-edit-unavailable', {
        jid: target.remoteJid,
        id: target.id,
        reason: 'invalid-or-undecryptable-content',
      });
      return;
    }
    if (
      this.applyMessageEdit(
        target,
        protocol.editedMessage,
        messageEditTimestamp(protocol, envelope),
      )
    ) {
      this.set(
        'resolved-message-edit',
        encode(this.deletionKey(envelope.key)),
        true,
      );
      const row = this.messageRow(envelope.key);
      if (row)
        this.statement('DELETE FROM message_text WHERE message_rowid=?').run(
          Number(row.rowid),
        );
    }
  }

  private applyMessageEdit(
    key: WAMessageKey,
    content: proto.IMessage,
    timestamp: number | null,
  ): boolean {
    const original = this.message(key);
    if (!original?.message || this.deletion(key)) return false;
    const identity = encode(this.deletionKey(key));
    const previous = this.get<{ timestamp: number | null }>(
      'message-edit-version',
      identity,
    );
    if (previous && timestamp === null) return false;
    if (
      previous?.timestamp != null &&
      timestamp !== null &&
      timestamp <= previous.timestamp
    )
      // A validated older envelope is already represented by the newer projection.
      return true;
    this.writeObservedMessage(
      {
        ...original,
        message: retainMessageSecret(content, original.message),
      },
      false,
      true,
    );
    this.set('message-edit-version', identity, { timestamp });
    this.event('message-edited', { jid: key.remoteJid, id: key.id });
    return true;
  }

  private observeRevocation(message: WAMessage): void {
    const protocol = normalizeMessageContent(message.message)?.protocolMessage;
    if (protocol?.type !== proto.Message.ProtocolMessage.Type.REVOKE) {
      if (message.messageStubType === proto.WebMessageInfo.StubType.REVOKE)
        this.markDeleted(message.key, 'revoke');
      return;
    }
    const target = this.revocationTarget(message);
    if (!target) {
      this.event('message-deletion-unknown', {
        reason: 'inconsistent-protocol-target',
      });
      return;
    }
    this.markDeleted(target, 'revoke');
  }

  updateMessage(change: WAMessageUpdate): void {
    this.transaction(() =>
      this.writeMessageUpdate(withoutDerivedMessageEdit(change)),
    );
  }

  private writeMessageUpdate({ key, update }: WAMessageUpdate): void {
    // update.key in a REVOKE is the notification key, not the target key.
    if (update.messageStubType === proto.WebMessageInfo.StubType.REVOKE) {
      if (update.key) {
        const notification = this.message(update.key);
        const expected = notification
          ? this.revocationTarget(notification)
          : undefined;
        // rc14's derived update drops the embedded target's chat/participant. It cannot
        // override the raw notification's rejection, or establish a target without it.
        if (
          !expected ||
          encode(this.deletionKey(expected)) !== encode(this.deletionKey(key))
        ) {
          this.event('message-deletion-unknown', {
            jid: key.remoteJid ?? null,
            id: key.id ?? null,
            reason: 'unverified-revoke-notification',
          });
          if (update.status != null) this.receipt(key, update.status);
          return;
        }
      }
      this.markDeleted(key, 'revoke');
    }
    const previous = this.message(key);
    // Status/content edits do not establish a newly active conversation.
    if (previous) {
      const merged = { ...previous, ...update, key };
      // Content delivered to an undecrypted placeholder replaces it, as an upsert would.
      if (
        update.message &&
        update.messageStubType === undefined &&
        previous.messageStubType === proto.WebMessageInfo.StubType.CIPHERTEXT
      ) {
        delete merged.messageStubType;
        delete merged.messageStubParameters;
      }
      this.observeMessage(merged, false);
    }
    if (update.status != null) this.receipt(key, update.status);
  }

  private quoteVisibility(
    ref: QuoteReference,
  ): 'deleted' | 'unknown' | undefined {
    if (!ref.jid) return undefined;
    if (!ref.id)
      return this.get<number>('chat-delete-boundary', ref.jid) === undefined
        ? undefined
        : 'unknown';
    const rows = this.statement(
      'SELECT from_me,participant,source FROM message_deletions WHERE jid=? AND id=?',
    ).all(ref.jid, ref.id);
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
    const barrier = this.get<number>('chat-delete-boundary', ref.jid);
    if (barrier === undefined) return undefined;
    // An embedded quote has no timestamp. Only an exact newer observation can clear the boundary.
    const known = this.statement(
      'SELECT json FROM messages WHERE jid=? AND id=?',
    )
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

  request(key: string): RequestRecord | undefined {
    const row = this.statement('SELECT json FROM requests WHERE key=?').get(
      key,
    );
    return row ? decode<RequestRecord>(String(row.json)) : undefined;
  }

  saveRequest(record: RequestRecord): void {
    this.statement('INSERT OR REPLACE INTO requests VALUES (?,?)').run(
      record.key,
      encode(record),
    );
  }

  receipt(key: WAMessageKey, status: number): void {
    if (key.fromMe !== true || !key.id || !key.remoteJid) return;
    if (
      !Number.isInteger(status) ||
      status < proto.WebMessageInfo.Status.ERROR ||
      status > proto.WebMessageInfo.Status.PLAYED
    )
      return;
    for (const row of this.statement(
      "SELECT json FROM requests WHERE json_extract(json,'$.messageId')=?",
    ).all(key.id)) {
      const request = decode<RequestRecord>(String(row.json));
      if (!isSendOperation(request.operation) || request.messageId !== key.id)
        continue;
      const destination =
        request.route?.status === 'proven'
          ? request.route.jid
          : request.operation.jid;
      if (request.route?.status === 'proven') {
        if (key.participant || receiptUserJid(key.remoteJid) !== destination)
          continue;
      } else if (destination !== key.remoteJid) continue;
      // Monotonic evidence: late PENDING/ERROR events cannot erase an observed receipt.
      if (status === proto.WebMessageInfo.Status.ERROR)
        request.errorObserved = true;
      if (status >= proto.WebMessageInfo.Status.SERVER_ACK)
        request.acceptance = 'server-ack';
      if (status >= proto.WebMessageInfo.Status.DELIVERY_ACK)
        request.delivery = 'delivered';
      if (status >= proto.WebMessageInfo.Status.READ) request.read = 'read';
      this.saveRequest(request);
    }
  }
}
