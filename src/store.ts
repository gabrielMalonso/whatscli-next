import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readdirSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { StatementSync } from 'node:sqlite';
import {
  jidNormalizedUser,
  normalizeMessageContent,
  proto,
  toNumber,
} from 'baileys';
import type {
  AuthenticationCreds,
  BaileysEventMap,
  Chat,
  ChatUpdate,
  Contact,
  WAMessage,
  WAMessageKey,
  WAMessageUpdate,
} from 'baileys';
import type { AppStatePatchResponse, ChatAppStateAction } from './app-state.js';
import { CommandError } from './errors.js';
import { chatKind, isLid, isPn } from './identity.js';
import type { IdentitySource, RecipientCheck } from './identity.js';
import {
  decodeMessageEdit,
  isMessageEdit,
  messageEditTimestamp,
  retainMessageSecret,
  withoutDerivedMessageEdit,
} from './message-edits.js';
import { chatOutput, isUnreadCount, messageParticipant } from './output.js';
import type { Deletion } from './output.js';
import {
  checkPrivatePath,
  ensurePrivateDirectory,
  isMissing,
} from './private-paths.js';
import type { ChatFilters, ChatInclude } from './protocol.js';
import { receiptUserJid } from './send-route.js';
import {
  activityTimestamp,
  chatUnreadSql,
  fold,
  incomingLevel,
  isIncomingUserMessage,
  isPersonMessage,
  isReaction,
  knownLidSql,
  replacesPlaceholder,
  unreadWeight,
} from './store-classify.js';
import { decode, decodeMessage, encode } from './store-codec.js';
import { Contacts } from './store-contacts.js';
import { ReadEvidence, covers, incrementMessages } from './store-evidence.js';
import { MessageHistory } from './store-history.js';
import { StoredMessages } from './store-messages.js';
import { OwnSendActivity } from './store-own-send.js';
import { createSchema } from './store-schema.js';
import {
  namedByLidSql,
  newestSql,
  pnDeletedSql,
  talkedSql,
} from './store-sql.js';
import { isSendOperation } from './store-types.js';
import type {
  ActivitySource,
  ArchiveBasis,
  ArchiveBasisOutput,
  ChatExistence,
  CliRead,
  ContactSummary,
  CounterFrontier,
  Joined,
  LatestIncoming,
  LinkedPeer,
  Operation,
  OrphanReceipt,
  OwnReadCoverage,
  PeerPendingKeys,
  PendingChatState,
  ReadReconciliation,
  RequestRecord,
  SdkChatState,
  StateOrder,
  StoreRecords,
  UnreadBasisOutput,
  UnreadMarker,
} from './store-types.js';
import { UnreadNumber } from './store-unread.js';

export { decode, encode } from './store-codec.js';
export { isSendOperation } from './store-types.js';
export type {
  LinkedPeer,
  Operation,
  PendingChatState,
  RequestRecord,
} from './store-types.js';

/**
 * The archive answer for a chat: unknown while an intent is pending, else an
 * accepted or derived value with its basis, else the observed value.
 */
function archiveView(
  observed: boolean | null,
  pending: PendingChatState,
  basis: ArchiveBasis | undefined,
): { archived: boolean | null; archivedBasis?: ArchiveBasisOutput } {
  if (pending.archived) return { archived: null };
  if (!basis) return { archived: observed };
  const { value, ...archivedBasis } = basis;
  return { archived: value, archivedBasis };
}

/**
 * The read answer for a chat: unknown while an intent is pending, else read by
 * an accepted `read` with its basis, else the observed value.
 */
function unreadView(
  observed: { unread: boolean | null; unreadCount: number | null },
  pending: PendingChatState,
  basis: UnreadBasisOutput | undefined,
): {
  unread: boolean | null;
  unreadCount: number | null;
  unreadBasis?: UnreadBasisOutput;
} {
  if (pending.unread) return { unread: null, unreadCount: null };
  if (basis) return { unread: false, unreadCount: null, unreadBasis: basis };
  return { unread: observed.unread, unreadCount: observed.unreadCount };
}

/** Own-device receipts kept per chat while their messages are not stored. */
const ORPHAN_RECEIPTS = 64;

/** Counted messages remembered per chat until the SDK's buffer delivers them. */
const COUNTED_ARRIVALS = 1000;

/** One SQLite writer holds a separate lifetime lock DB; the OS releases it on process death. */
export class Store {
  readonly db: DatabaseSync;
  private readonly lock: DatabaseSync;
  private readonly statements = new Map<string, StatementSync>();
  /**
   * Messages an SDK increment counted and whose upsert has not arrived yet: the
   * increment is captured before the SDK's buffer, the message after its flush.
   * In memory, as that buffer is: without it the read state is only unknown.
   */
  private readonly countedArrivals = new Map<string, Set<string>>();
  readonly directory: string;
  /** What every part of the store receives. */
  private readonly records: StoreRecords = {
    transaction: (work) => this.transaction(work),
    statement: (sql) => this.statement(sql),
    get: (category, id) => this.get(category, id),
    ids: (category) => this.ids(category),
    set: (category, id, value) => this.set(category, id, value),
    event: (kind, value, at) => this.event(kind, value, at),
    request: (key) => this.request(key),
  };

  private readonly contacts = new Contacts(this.records);
  private readonly stored = new StoredMessages({
    ...this.records,
    knownPeer: (jid) => this.contacts.knownPeer(jid),
    halves: (jid) => this.contacts.halves(jid),
  });
  private readonly history = new MessageHistory({
    ...this.records,
    knownPeer: (jid) => this.contacts.knownPeer(jid),
    visibleMessage: (message) => this.stored.visibleMessage(message),
    orphanEditRows: (jid, id) => this.stored.orphanEditRows(jid, id),
    otherHalfOf: (ref) => this.stored.otherHalfOf(ref),
    deletion: (key) => this.stored.deletion(key),
    orphanEdit: (message) => this.stored.orphanEdit(message),
    storesId: (jid, id) => this.stored.storesId(jid, id),
  });
  private readonly evidence = new ReadEvidence({
    ...this.records,
    knownPeer: (jid) => this.contacts.knownPeer(jid),
    chat: (jid) => this.contacts.chat(jid),
    hasIncoming: (jid, id) => this.history.hasIncoming(jid, id),
    visibleMessage: (message) => this.stored.visibleMessage(message),
  });

  readonly unreadNumber = new UnreadNumber({
    transaction: (work) => this.transaction(work),
    statement: (sql) => this.statement(sql),
    get: (category, id) => this.get(category, id),
    set: (category, id, value) => this.set(category, id, value),
    event: (kind, data) => this.event(kind, data),
    chat: (jid) => this.contacts.chat(jid),
    halves: (jid) => this.contacts.halves(jid),
    hasIncoming: (jid, id) => this.history.hasIncoming(jid, id),
    unstored: (jid, chat) => this.evidence.unstoredInState(jid, chat),
  });

  readonly ownSendActivity = new OwnSendActivity({
    transaction: (work) => this.transaction(work),
    statement: (sql) => this.statement(sql),
    get: (category, id) => this.get(category, id),
    set: (category, id, value) => this.set(category, id, value),
    event: (kind, data) => this.event(kind, data),
    updateMessage: (change) => this.updateMessage(change),
    observeActivity: (jid, timestamp) =>
      this.observeActivity(jid, timestamp, 'own-send'),
  });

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
      this.db.function('person_message', { deterministic: true }, (value) =>
        Number(isPersonMessage(decodeMessage(String(value)))),
      );
      // The same exact PN/LID test as contactSummary, so SQL pages agree with it.
      this.db.function('contact_jid', { deterministic: true }, (value) =>
        typeof value === 'string' && (isPn(value) || isLid(value)) ? 1 : 0,
      );
      this.db.function('contact_fold', { deterministic: true }, (value) =>
        typeof value === 'string' ? fold(value) : null,
      );
    } catch (error) {
      opened?.close();
      this.lock.close();
      throw error;
    }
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
      // SQLite already rolled back on a full disk, for one; a second ROLLBACK
      // would throw and hide the original error.
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
      throw error;
    }
  }

  get<T>(category: string, id: string): T | undefined {
    const row = this.statement(
      'SELECT json FROM values_store WHERE category=? AND id=?',
    ).get(category, id);
    return row ? decode<T>(String(row.json)) : undefined;
  }

  /** Every id stored under one category, for the SDK key store's `listIds`. */
  ids(category: string): string[] {
    return this.statement('SELECT id FROM values_store WHERE category=?')
      .all(category)
      .map((row) => String(row.id));
  }

  getMany<T>(category: string, ids: readonly string[]): Map<string, T> {
    const rows = this.statement(
      'SELECT id,json FROM values_store WHERE category=? AND id IN (SELECT value FROM json_each(?))',
    ).all(category, JSON.stringify(ids));
    return new Map(
      rows.map((row) => [String(row.id), decode<T>(String(row.json))]),
    );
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

  /** Per-field chat state: a row with no field left is deleted. */
  private setOrClear(category: string, id: string, value: object): void {
    this.set(category, id, Object.keys(value).length ? value : null);
  }

  event(kind: string, value: unknown, at = Date.now()): void {
    this.statement('INSERT INTO events(at,kind,json) VALUES (?,?,?)').run(
      at,
      kind,
      encode(value),
    );
  }

  /**
   * Issue occurrences from the `diagnostic` journal, which every build has written: totals
   * per code (including occurrences from before the issue log kept timing), and each
   * occurrence at or after `since` with its scope label when one was recorded.
   */
  diagnosticJournal(since: number): {
    totals: Map<string, { count: number; firstAt: number; lastAt: number }>;
    recent: { code: string; at: number; scope: string | null }[];
  } {
    const totals = new Map<
      string,
      { count: number; firstAt: number; lastAt: number }
    >();
    for (const row of this.statement(
      `SELECT json_extract(json,'$.issue') AS code,COUNT(*) AS count,MIN(at) AS first,MAX(at) AS last
      FROM events WHERE kind='diagnostic' AND json_valid(json) GROUP BY 1`,
    ).all())
      if (typeof row.code === 'string')
        totals.set(row.code, {
          count: Number(row.count),
          firstAt: Number(row.first),
          lastAt: Number(row.last),
        });
    const recent = this.statement(
      `SELECT json_extract(json,'$.issue') AS code,json_extract(json,'$.scope') AS scope,at
      FROM events WHERE kind='diagnostic' AND at>=? AND json_valid(json) ORDER BY sequence`,
    )
      .all(since)
      .flatMap((row) =>
        typeof row.code === 'string'
          ? [
              {
                code: row.code,
                at: Number(row.at),
                scope: typeof row.scope === 'string' ? row.scope : null,
              },
            ]
          : [],
      );
    return { totals, recent };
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
    return this.statement(sql)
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

  observeChatDeletion(jid: string): void {
    this.dropCliRead(jid);
    this.statement('DELETE FROM chats WHERE jid=?').run(jid);
    // A late receipt for a message from before the deletion reads nothing.
    // WhatsApp keeps one chat per person, under the LID: deleting it covers what
    // the PN half has by now.
    const through = Math.max(
      ...(isLid(jid) ? this.contacts.halves(jid) : [jid]).map((half) =>
        this.newestTimestamp(half),
      ),
    );
    if (through > 0) this.set('chat-deleted-through', jid, through);
    this.unreadNumber.chatDeleted(jid, through);
    this.statement(
      `DELETE FROM values_store WHERE category='unstored-arrival' AND id>?1||' ' AND id<?1||'!'`,
    ).run(jid);
    for (const category of [
      'chat-existence',
      'archive-basis',
      'own-read',
      'own-read-orphans',
      'unread-marker',
      'counter-frontier',
      'chat-read-observation',
      'read-reconciliation',
    ])
      this.set(category, jid, null);
    this.countedArrivals.delete(jid);
    // An unconfirmed archive was for the deleted conversation: a later one with
    // this JID must not look archived because of it.
    for (const category of ['pending-chat', 'sdk-chat-state']) {
      const state = this.get<{ archived?: unknown }>(category, jid);
      if (!state?.archived) continue;
      delete state.archived;
      this.setOrClear(category, jid, state);
    }
  }

  private newestTimestamp(jid: string): number {
    return Number(
      this.statement(`SELECT ${newestSql('?')} AS newest`).get(jid)?.newest,
    );
  }

  /**
   * The conversation a JID belongs to: its own row, or both rows of a proven
   * person. Read from the mapping each time, so a later conflict separates the
   * halves again. `active` holds the newest stored message, the LID on a tie.
   * `unread` and `archived` name the half that answers for that field: the one
   * whose state changed last. Rows from builds that recorded no change order
   * tie: then the active one, unless its state is unknown and the other is
   * unread or not archived, which must stay visible. `chats` repeats these
   * rules in SQL. Null when there is no row.
   */
  private conversation(jid: string) {
    const peer = this.contacts.knownPeer(jid);
    const pn = isPn(jid) ? jid : peer;
    const lid = isLid(jid) ? jid : peer;
    const rowOf = (half: string) =>
      this.statement(
        'SELECT json,observed_at,activity_timestamp,activity_source FROM chats WHERE jid=?',
      ).get(half);
    if (!peer || !pn || !lid) {
      const row = rowOf(jid);
      return row
        ? {
            active: jid,
            unread: jid,
            archived: jid,
            rows: new Map([[jid, row]]),
          }
        : null;
    }
    const rows = new Map<string, NonNullable<ReturnType<typeof rowOf>>>();
    const lidRow = rowOf(lid);
    if (lidRow) rows.set(lid, lidRow);
    const pnRow = rowOf(pn);
    if (
      pnRow &&
      !Number(
        this.statement(`SELECT ${pnDeletedSql('?1', '?2')} AS deleted`).get(
          pn,
          lid,
        )?.deleted,
      )
    )
      rows.set(pn, pnRow);
    const only = rows.size === 1 ? [...rows.keys()][0]! : null;
    if (only) return { active: only, unread: only, archived: only, rows };
    if (!lidRow || !pnRow) return null;
    const newer =
      this.newestTimestamp(lid) - this.newestTimestamp(pn) ||
      Number(lidRow.activity_timestamp ?? 0) -
        Number(pnRow.activity_timestamp ?? 0);
    const active = newer >= 0 ? lid : pn;
    const intents = this.effectivePending(pn);
    const answering = (field: keyof PendingChatState): string => {
      const order = this.stateOrder(lid, field) - this.stateOrder(pn, field);
      if (order > 0 || intents[field]?.superseded) return lid;
      if (order < 0) return pn;
      const other = active === lid ? pn : lid;
      return this.answerOf(active, field) === null &&
        this.answerOf(other, field) === (field === 'unread')
        ? other
        : active;
    };
    return {
      active,
      unread: answering('unread'),
      archived: answering('archived'),
      rows,
    };
  }

  /** One half's own answer for a field, or the value its pending intent asks for. */
  private answerOf(
    half: string,
    field: keyof PendingChatState,
  ): boolean | null {
    const intent = this.effectivePending(half)[field];
    if (intent) return intent.superseded ? null : intent.value;
    const observed = chatOutput(this.contacts.chat(half)!);
    return field === 'unread'
      ? unreadView(observed, {}, this.unreadBasis(half)).unread
      : archiveView(observed.archived, {}, this.archiveBasis(half)).archived;
  }

  /** The half a mark goes to: WhatsApp gets one patch, citing that half's own keys. */
  activeHalf(jid: string): string {
    return this.conversation(jid)?.active ?? jid;
  }

  /** Where this half's last state change stands among all chats' changes; 0 before any. */
  private stateOrder(jid: string, field: keyof PendingChatState): number {
    return this.get<StateOrder>('state-order', jid)?.[field] ?? 0;
  }

  private markStateChange(jid: string, field: keyof PendingChatState): void {
    const next = (this.get<number>('state-order-last', 'all') ?? 0) + 1;
    this.set('state-order-last', 'all', next);
    this.unreadNumber.followed(next);
    this.set('state-order', jid, {
      ...this.get<StateOrder>('state-order', jid),
      [field]: next,
    } satisfies StateOrder);
  }

  /**
   * Whether an observation on this JID may answer for the person. Not one on a
   * PN whose conversation already moved to the LID, unless a message there
   * caused it: an app-state resync replays old PN records.
   */
  private observationCounts(chat: ChatUpdate, source: string): boolean {
    const jid = chat.id!;
    return (
      !isPn(jid) ||
      (source === 'update' && Boolean(chat.messages?.length)) ||
      [undefined, jid].includes(this.conversation(jid)?.active)
    );
  }

  chatView(jid: string) {
    const conversation = this.conversation(jid);
    if (!conversation) return null;
    const { active, rows } = conversation;
    const state = (half: string) => {
      const pending = this.effectivePending(half);
      const sdkReported = this.get<SdkChatState>('sdk-chat-state', half) ?? {};
      const chat = decode<Chat>(String(rows.get(half)!.json));
      return {
        chat,
        output: chatOutput(chat),
        pending,
        sdkReported,
      };
    };
    const unread = state(conversation.unread);
    const archived = state(conversation.archived);
    const pending: PendingChatState = {
      ...(archived.pending.archived
        ? { archived: archived.pending.archived }
        : {}),
      ...(unread.pending.unread ? { unread: unread.pending.unread } : {}),
    };
    const sdkReported: SdkChatState = {
      ...(archived.sdkReported.archived
        ? { archived: archived.sdkReported.archived }
        : {}),
      ...(unread.sdkReported.unread
        ? { unread: unread.sdkReported.unread }
        : {}),
    };
    const readObservation = this.get(
      'chat-read-observation',
      conversation.unread,
    );
    const readReconciliation = this.get<ReadReconciliation>(
      'read-reconciliation',
      conversation.unread,
    );
    const existence = this.chatExistence(jid);
    const joined = this.contacts.joined(jid);
    const activity = [rows.get(active)!, ...rows.values()].reduce((a, b) =>
      Number(b.activity_timestamp ?? 0) > Number(a.activity_timestamp ?? 0)
        ? b
        : a,
    );
    const names = [active, ...rows.keys()].map(
      (half) => chatOutput(decode<Chat>(String(rows.get(half)!.json))).name,
    );
    return {
      jid,
      name: names.find((name) => name !== null) ?? null,
      ...(joined ? { joined } : {}),
      ...(existence ? { existence } : {}),
      ...archiveView(
        archived.output.archived,
        pending,
        this.archiveBasis(conversation.archived),
      ),
      ...unreadView(
        unread.output,
        pending,
        this.unreadBasis(conversation.unread),
      ),
      pending,
      ...(readObservation ? { readObservation } : {}),
      ...(readReconciliation ? { readReconciliation } : {}),
      ...(Object.keys(sdkReported).length ? { sdkReported } : {}),
      ...this.unreadNumber.output(jid, conversation.unread, unread),
      latestIncoming: this.history.latestIncoming(jid),
      observedAt: Math.max(
        ...[...rows.values()].map((row) => Number(row.observed_at)),
      ),
      activity: {
        timestamp: activity.activity_timestamp,
        source: activity.activity_source,
      },
    };
  }

  /**
   * Pending intents as stored, except that a superseded marker counts only
   * while the PN's mapping to that exact LID is still known. A later conflict
   * or change returns the intent to ordinary pending.
   */
  private effectivePending(jid: string): PendingChatState {
    const pending = this.get<PendingChatState>('pending-chat', jid) ?? {};
    if (!pending.unread?.superseded && !pending.archived?.superseded)
      return pending;
    const peer = this.contacts.knownPeer(jid);
    for (const field of ['unread', 'archived'] as const) {
      const entry = pending[field];
      if (entry?.superseded && entry.superseded.jid !== peer) {
        const { key, value } = entry;
        pending[field] = { key, value };
      }
    }
    return pending;
  }

  /** The accepted or derived archive state in effect, if not observed. */
  archiveBasis(jid: string): ArchiveBasis | undefined {
    return this.get<ArchiveBasis>('archive-basis', jid);
  }

  /**
   * The archive state an observation captured now would be newer than: the
   * pending intent, else the accepted/derived state in effect.
   */
  archiveIntentKey(jid: string): string | null {
    return (
      this.get<PendingChatState>('pending-chat', jid)?.archived?.key ??
      this.archiveBasis(jid)?.key ??
      null
    );
  }

  /** The accepted `read` in effect, if the chat's read state is not observed. */
  private unreadBasis(jid: string): UnreadBasisOutput | undefined {
    const read = this.get<CliRead>('cli-read', jid);
    return read?.accepted
      ? { source: 'server-accepted', key: read.key, ...read.accepted }
      : undefined;
  }

  /** As `archiveIntentKey`, for an observation of the read state. */
  readIntentKey(jid: string): string | null {
    return (
      this.get<PendingChatState>('pending-chat', jid)?.unread?.key ??
      this.unreadBasis(jid)?.key ??
      null
    );
  }

  /**
   * The other half of a PN or LID JID, for `chat`, `messages` and `incoming`.
   * Only the mapping status unless it is known. `observedChat`, `hasMessages`
   * and `activity` are that half's own; the state and `latestIncoming` are the
   * whole conversation's, as under either JID. Undefined for other JIDs.
   */
  linkedPeer(jid: string): LinkedPeer | undefined {
    if (!isPn(jid) && !isLid(jid)) return undefined;
    const { status, pn, lid } = this.contacts.resolveMapping(jid);
    const peer = status === 'known' ? (isPn(jid) ? lid : pn) : null;
    if (!peer)
      return {
        mapping: status === 'conflict' ? 'conflict' : 'unknown',
        jid: null,
      };
    const row = this.statement(
      'SELECT activity_timestamp,activity_source FROM chats WHERE jid=?',
    ).get(peer);
    const view = this.chatView(peer);
    const existence = this.chatExistence(peer);
    return {
      mapping: 'known',
      jid: peer,
      observedChat: row !== undefined,
      ...(existence ? { existence } : {}),
      hasMessages: this.contacts.hasMessages(peer),
      activity: row
        ? { timestamp: row.activity_timestamp, source: row.activity_source }
        : null,
      unread: view?.unread ?? null,
      ...(view?.unreadBasis ? { unreadBasis: view.unreadBasis } : {}),
      archived: view?.archived ?? null,
      ...(view?.archivedBasis ? { archivedBasis: view.archivedBasis } : {}),
      latestIncoming: this.history.latestIncoming(peer),
    };
  }

  /**
   * Pending keys of a LID's known PN peer, captured with a chat observation;
   * null when there is no known PN peer at capture time.
   */
  peerPendingKeys(jid: string): PeerPendingKeys | null {
    if (!isLid(jid)) return null;
    const pn = this.contacts.knownPeer(jid);
    if (!pn) return null;
    return {
      jid: pn,
      unread: this.readIntentKey(pn),
      archived: this.archiveIntentKey(pn),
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
    const pn = this.contacts.knownPeer(lid);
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

  /** `half` is the JID a mark patches; a send keeps the one it names. */
  invalidateChatState(
    key: string,
    operation: Operation,
    half = operation.jid,
  ): void {
    if (isSendOperation(operation)) {
      // A reaction is not a message: its acknowledgment unarchives nothing.
      if (operation.kind === 'react') return;
      this.captureSendArchiveOrder(key, operation.jid);
      return;
    }
    const pending = this.get<PendingChatState>('pending-chat', half) ?? {};
    if (operation.kind === 'archive') {
      pending.archived = { key, value: operation.value };
      // A newer intent replaces any accepted or derived state until resolved.
      this.set('archive-basis', half, null);
      this.bumpArchiveGeneration(half);
    } else {
      pending.unread = { key, value: !operation.value };
      this.set('cli-read', half, null);
      this.set('chat-read-observation', half, null);
      this.set('read-reconciliation', half, null);
      // The CLI's own marker takes effect when the server accepts it.
      this.set(
        'unread-marker',
        half,
        operation.value
          ? null
          : ({ source: 'cli', at: null, key } satisfies UnreadMarker),
      );
    }
    this.set('pending-chat', half, pending);
    this.markStateChange(
      half,
      operation.kind === 'archive' ? 'archived' : 'unread',
    );
    const sdkReported = this.get<SdkChatState>('sdk-chat-state', half) ?? {};
    delete sdkReported[operation.kind === 'archive' ? 'archived' : 'unread'];
    this.setOrClear('sdk-chat-state', half, sdkReported);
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
    const jid = request.patchJid ?? operation.jid;
    if (event.jid !== jid) return;
    if ((operation.kind === 'archive') !== (event.action.kind === 'archive'))
      return;
    const field = operation.kind === 'archive' ? 'archived' : 'unread';
    const pending = this.get<PendingChatState>('pending-chat', jid);
    // Late completions cannot overwrite a newer intent or independent state.
    // The server response that accepted this same intent precedes its echo.
    const basis =
      field === 'archived' ? this.archiveBasis(jid) : this.unreadBasis(jid);
    if (pending?.[field]?.key !== key && basis?.key !== key) return;
    const value =
      event.action.kind === 'archive'
        ? event.action.archived
        : !event.action.read;
    if (typeof value !== 'boolean') return;
    const sdkReported = this.get<SdkChatState>('sdk-chat-state', jid) ?? {};
    const report = {
      value,
      source: 'sdk-local-echo' as const,
      requestKey: key,
      reportedAt: Date.now(),
    };
    sdkReported[field] = report;
    this.set('sdk-chat-state', jid, sdkReported);
    this.event('sdk-chat-state', { jid, field, ...report });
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
    const jid = request.patchJid ?? request.operation.jid;
    if (
      request.operation.kind === 'mark-read' &&
      !request.operation.value &&
      this.get<UnreadMarker>('unread-marker', jid)?.key === request.key
    )
      this.markUnread(jid, {
        source: 'cli',
        key: request.key,
        at: request.appStateResponse.receivedAt,
      });
    if (request.appStateResponse.status !== 'version-matched') return;
    if (request.operation.kind === 'archive')
      this.acceptArchive(request.key, jid, request.appStateResponse);
    else this.acceptRead(request.key, jid, request.appStateResponse);
  }

  /**
   * Remembers the range a `read` is about to send, so its acceptance can count
   * as read. Not when the CLI knows of a counted incoming message the range
   * cannot answer for: one counted or announced but not stored, or one without
   * a timestamp. That read stays pending until an observation.
   */
  trackReadRange(
    key: string,
    jid: string,
    range: {
      lastMessageTimestamp?: Parameters<typeof toNumber>[0];
      ids: string[];
    },
  ): void {
    const timestamp = toNumber(range.lastMessageTimestamp ?? 0);
    const unknown =
      timestamp <= 0 ||
      this.statement(
        `SELECT 1 FROM values_store WHERE category='unstored-arrival'
          AND id>?1||' ' AND id<?1||'!' LIMIT 1`,
      ).get(jid) !== undefined ||
      this.evidence.unstoredInState(jid).length > 0 ||
      this.get<CounterFrontier>('counter-frontier', jid)?.ids.some(
        (id) => !this.history.hasIncoming(jid, id),
      ) ||
      this.statement(
        'SELECT json FROM messages WHERE jid=? AND from_me=0 AND timestamp<=0',
      )
        .all(jid)
        .some(({ json }) =>
          unreadWeight(this.stored.visibleMessage(decodeMessage(String(json)))),
        ) ||
      this.evidence.unstoredInPeer(jid, timestamp);
    const arrival = Number(
      this.statement(
        'SELECT MAX(sequence) AS sequence FROM message_arrivals',
      ).get()?.sequence ?? 0,
    );
    this.set(
      'cli-read',
      jid,
      unknown
        ? null
        : ({ key, timestamp, ids: range.ids, arrival } satisfies CliRead),
    );
  }

  /**
   * As `acceptArchive`, for a `read`: the server stored the patch, and an
   * observation often never follows. Other devices apply it only to the messages
   * its range covers, so it counts only while `cli-read` still stands: nothing
   * unread outside that range was seen since it was sent.
   */
  private acceptRead(
    key: string,
    jid: string,
    response: { serverVersion: number; receivedAt: number },
  ): boolean {
    const pending = this.get<PendingChatState>('pending-chat', jid);
    const read = this.get<CliRead>('cli-read', jid);
    if (
      !pending?.unread ||
      pending.unread.superseded ||
      // A newer intent or an observation has already dropped or replaced it.
      read?.key !== key
    )
      return false;
    const accepted = {
      serverVersion: response.serverVersion,
      at: response.receivedAt,
    };
    delete pending.unread;
    this.setOrClear('pending-chat', jid, pending);
    this.set('cli-read', jid, { ...read, accepted } satisfies CliRead);
    this.unreadNumber.accepted(jid, read);
    this.event('chat-read-effective', { jid, ...this.unreadBasis(jid) });
    return true;
  }

  /**
   * Ends this CLI's `read`: something it does not cover may be unread. Before
   * the server's response, the intent stays pending; after it, the chat returns
   * to what was observed, except that an older zero is no longer known to hold.
   */
  private dropCliRead(jid: string): void {
    const accepted = this.unreadBasis(jid);
    this.set('cli-read', jid, null);
    if (!accepted) return;
    const sdkReported = this.get<SdkChatState>('sdk-chat-state', jid) ?? {};
    delete sdkReported.unread;
    this.setOrClear('sdk-chat-state', jid, sdkReported);
    this.forgetObservedZero(jid);
  }

  private forgetObservedZero(jid: string): void {
    this.statement(
      `UPDATE chats SET json=json_set(json,'$.unreadCount',NULL,'$.markedAsUnread',NULL)
        WHERE jid=? AND ${chatUnreadSql('json')}=0`,
    ).run(jid);
  }

  private checkCliRead(message: WAMessage): void {
    const jid = message.key.remoteJid;
    if (!jid) return;
    // A read answers for the whole person, whichever half the message is in.
    for (const half of this.contacts.halves(jid)) {
      const read = this.get<CliRead>('cli-read', half);
      if (read && this.evidence.outsideRead(read, message))
        this.dropCliRead(half);
    }
  }

  /**
   * Messages as the SDK announces them, before its buffer can hold them back:
   * a chat must not count as read meanwhile, or after a stop that loses them.
   */
  announceMessages(messages: readonly WAMessage[], live = false): void {
    for (const message of messages) {
      const { remoteJid: jid, id, fromMe } = message.key ?? {};
      if (!jid || !id || this.stored.isFailedReplay(message)) continue;
      if (
        fromMe === false &&
        unreadWeight(message) &&
        !this.history.hasIncoming(jid, id)
      ) {
        // Kept on disk until stored: the SDK acknowledges a message before its
        // buffer delivers it, so one lost in a stop may never come again.
        this.set(
          'unstored-arrival',
          `${jid} ${id}`,
          activityTimestamp(message.messageTimestamp) ??
            Math.floor(Date.now() / 1000),
        );
        if (live) this.unreadNumber.announced(message);
      }
      this.checkCliRead(message);
    }
  }

  /**
   * WhatsApp never echoes this device's own app-state patch back to it, so a
   * version-matched archive patch is the last evidence that will arrive. It
   * puts the requested value in effect, with that basis, until a newer
   * observation or intent. Only while it is still the chat's current intent.
   */
  private acceptArchive(
    key: string,
    jid: string,
    response: { serverVersion: number; receivedAt: number },
  ): void {
    const pending = this.get<PendingChatState>('pending-chat', jid);
    const intent = pending?.archived;
    if (!pending || intent?.key !== key) return;
    const basis: ArchiveBasis = {
      source: 'server-accepted',
      key,
      value: intent.value,
      serverVersion: response.serverVersion,
      at: response.receivedAt,
    };
    delete pending.archived;
    this.setOrClear('pending-chat', jid, pending);
    this.set('archive-basis', jid, basis);
    this.event('chat-archive-effective', { jid, ...basis });
  }

  /**
   * One-off repair, run once per data directory when the runtime starts. Builds
   * before #82 stored a version-matched archive response without applying it,
   * so the intent stayed pending forever. Applies it now through
   * `acceptArchive`, unless something after the intent may have undone it: a
   * chat wrongly shown as archived hides its messages, so any doubt leaves the
   * chat pending. One transaction with its completion marker; sends nothing.
   */
  repairAcceptedArchives(): void {
    const marker = 'accepted-archives';
    if (this.get<unknown>('store-repair', marker) !== undefined) return;
    this.transaction(() => {
      const counts = { accepted: 0, skipped: 0 };
      const candidates = this.evidence.acceptedIntents('archived');
      const newest = candidates.length
        ? this.newestArchiveEvidence()
        : new Map<string, number>();
      for (const { jid, intent, response } of candidates) {
        if (
          intent.superseded ||
          !this.contacts.chat(jid) ||
          this.archiveMayBeUndone(jid, intent, newest)
        ) {
          counts.skipped++;
          continue;
        }
        this.acceptArchive(intent.key, jid, response);
        const sdkReported = this.get<SdkChatState>('sdk-chat-state', jid) ?? {};
        delete sdkReported.archived;
        this.setOrClear('sdk-chat-state', jid, sdkReported);
        counts.accepted++;
      }
      if (candidates.length) this.event('accepted-archives-repaired', counts);
      this.set('store-repair', marker, { at: Date.now(), ...counts });
    });
  }

  /**
   * Whether anything after an archive intent, in its chat or in a JID ever
   * mapped to it, may have undone it. Starts at the intent, not the response:
   * what arrived in between has no provable order. A message counts whatever
   * its kind and the `unarchiveChats` setting now: older builds derived nothing
   * from their own sends, nor the SDK from a message it could not decrypt, and
   * past values of the setting are not recorded.
   */
  private archiveMayBeUndone(
    jid: string,
    intent: { key: string; value: boolean },
    newest: ReadonlyMap<string, number>,
  ): boolean {
    const attempt = this.statement(
      `SELECT sequence,at FROM events WHERE kind='operation-attempt'
        AND json_extract(json,'$.key')=? ORDER BY sequence LIMIT 1`,
    ).get(intent.key);
    if (!attempt) return true;
    const undoing = intent.value
      ? ['deleted', 'unarchived', 'message']
      : ['deleted', 'archived'];
    return [jid, ...this.evidence.everLinked(jid)].some(
      (id) =>
        undoing.some(
          (what) =>
            (newest.get(`${what} ${id}`) ?? 0) > Number(attempt.sequence),
        ) ||
        // History sync stores messages without journaling their keys. Not the
        // same second: a reply sent just before its archive shares it.
        (intent.value &&
          this.statement(
            'SELECT 1 FROM messages WHERE jid=? AND timestamp>? LIMIT 1',
          ).get(id, Math.floor(Number(attempt.at) / 1000)) !== undefined),
    );
  }

  /** Last journal sequence of each `<what> <jid>` that can change an archive. */
  private newestArchiveEvidence(): Map<string, number> {
    const archived = (value: string) =>
      `CASE ${value} WHEN 1 THEN 'archived' WHEN 0 THEN 'unarchived' END`;
    return new Map(
      this.statement(
        `SELECT what||' '||jid AS id,MAX(sequence) AS sequence FROM (
          SELECT 'deleted' AS what,d.value AS jid,sequence
            FROM events e,json_each(e.json) d WHERE kind='chats.delete'
          UNION ALL
          SELECT ${archived("json_extract(c.value,'$.archived')")},json_extract(c.value,'$.id'),sequence
            FROM events e,json_each(e.json) c WHERE kind='chats.update'
          UNION ALL
          SELECT ${archived("json_extract(json,'$.action.archived')")},json_extract(json,'$.jid'),sequence
            FROM events WHERE kind='app-state.chat-action' AND json_extract(json,'$.source')='sync'
          UNION ALL
          SELECT 'message',json_extract(k.value,'$.remoteJid'),sequence
            FROM events e,json_each(e.json,'$.keys') k WHERE kind='messages.upsert'
          UNION ALL
          SELECT 'message',json_extract(json,'$.jid'),sequence
            FROM events WHERE kind='operation-attempt' AND json_extract(json,'$.messageId') IS NOT NULL
        ) WHERE what IS NOT NULL AND jid IS NOT NULL GROUP BY what,jid`,
      )
        .all()
        .map((row) => [String(row.id), Number(row.sequence)]),
    );
  }

  /**
   * Counts archive-state changes in their real order (intents, observations,
   * own-send unarchives), so a send's late acknowledgment can tell whether it
   * still is the newest. A server response only resolves an earlier intent.
   */
  private bumpArchiveGeneration(jid: string): void {
    this.set(
      'archive-generation',
      jid,
      (this.get<number>('archive-generation', jid) ?? 0) + 1,
    );
  }

  /** The archive-state generation of the send's destination, at its intent. */
  private captureSendArchiveOrder(key: string, jid: string): void {
    const route = this.request(key)?.route;
    const destination = route?.status === 'proven' ? route.jid : jid;
    this.set('send-archive-order', key, {
      jid: destination,
      generation: this.get<number>('archive-generation', destination) ?? 0,
      order: this.get<number>('state-order-last', 'all') ?? 0,
    });
  }

  /**
   * With the synced `unarchiveChats` setting enabled, a message in the chat
   * unarchives it on every device, including one this CLI sent: the SDK only
   * derives that for messages it processes, and not for our own sends. Applied
   * at the send's first server acknowledgment, to the chat that stores it.
   * Replaces a pending archive intent (the safe side: the chat stays visible).
   * Never creates a chat row, and never replaces an observed or accepted false.
   */
  private unarchiveForOwnSend(
    key: string,
    jid: string,
    messageId: string,
  ): void {
    const order = this.get<{
      jid: string;
      generation: number;
      order?: number;
    }>('send-archive-order', key);
    this.set('send-archive-order', key, null);
    // Acknowledgment can be a delivery receipt long after the send: an archive
    // intent or observation since the send is newer than this message.
    if (
      !order ||
      order.jid !== jid ||
      order.generation !== (this.get<number>('archive-generation', jid) ?? 0) ||
      // The same, for an archive that went to the person's other half.
      (order.order !== undefined &&
        this.contacts
          .halves(jid)
          .slice(1)
          .some((peer) => this.stateOrder(peer, 'archived') > order.order!))
    )
      return;
    if (
      this.get<{ accountSettings?: { unarchiveChats?: boolean } }>(
        'auth',
        'creds',
      )?.accountSettings?.unarchiveChats !== true
    )
      return;
    const chat = this.contacts.chat(jid);
    if (!chat) return;
    const pending = this.get<PendingChatState>('pending-chat', jid) ?? {};
    const current = this.archiveBasis(jid);
    if (
      !pending.archived &&
      (current ? current.value === false : chat.archived === false)
    ) {
      // Newer than an archive on the person's other half.
      this.markStateChange(jid, 'archived');
      return;
    }
    const basis: ArchiveBasis = {
      source: 'own-send',
      key,
      messageId,
      value: false,
      at: Date.now(),
    };
    if (pending.archived) {
      this.event('chat-pending-superseded', {
        jid,
        field: 'archived',
        key: pending.archived.key,
        by: key,
        reason: 'own-send',
      });
      delete pending.archived;
      this.setOrClear('pending-chat', jid, pending);
    }
    const sdkReported = this.get<SdkChatState>('sdk-chat-state', jid) ?? {};
    if (sdkReported.archived) {
      delete sdkReported.archived;
      this.setOrClear('sdk-chat-state', jid, sdkReported);
    }
    this.set('archive-basis', jid, basis);
    this.markStateChange(jid, 'archived');
    this.event('chat-archive-effective', { jid, ...basis });
    this.bumpArchiveGeneration(jid);
  }

  recordAppStateChatAction(event: ChatAppStateAction): void {
    if (event.source === 'local-echo') this.reportSdkChat(event);
    this.captureReadAction(event);
    // Already an allowlisted projection (src/app-state.ts); encoding drops absent fields.
    this.event('app-state.chat-action', { kind: 'chat-action', ...event });
  }

  observeChat(
    chat: ChatUpdate,
    source: 'history' | 'snapshot' | 'update' | 'buffered' = 'snapshot',
    pendingKeys?: Partial<Record<keyof PendingChatState, string | null>>,
    failedReplayTimes?: ReadonlySet<number>,
    peerPendingKeys?: PeerPendingKeys | null,
  ): void {
    const jid = chat.id;
    if (!jid) {
      this.event('incomplete-chat-key', {});
      return;
    }
    // An SDK observation now establishes the conversation independently.
    this.set('chat-existence', jid, null);
    for (const { message } of chat.messages ?? [])
      if (
        message?.key &&
        message.key.remoteJid === jid &&
        isMessageEdit(message)
      )
        this.observeMessage({ ...message, key: message.key }, false);
    if (source === 'update' && this.evidence.coveredIncrement(chat)) {
      // The own device already read these messages: not a new unread one.
      chat = { ...chat };
      delete chat.unreadCount;
    }
    const previous = this.contacts.chat(jid);
    const merged = { ...previous, ...chat };
    const pending = this.get<PendingChatState>('pending-chat', jid) ?? {};
    const freshUnread =
      isUnreadCount(chat.unreadCount) ||
      typeof chat.markedAsUnread === 'boolean';
    let markerReplaced = false;
    if (freshUnread) {
      if (source !== 'buffered')
        markerReplaced = this.trackUnreadObservation(jid, chat, source);
      this.set('chat-read-observation', jid, null);
      this.set('read-reconciliation', jid, null);
    }
    if (typeof chat.archived === 'boolean') this.bumpArchiveGeneration(jid);
    // Null/absent fields are neutral SDK updates, not observations of false.
    merged.archived =
      typeof chat.archived === 'boolean'
        ? chat.archived
        : (previous?.archived ?? null);
    merged.unreadCount =
      pending.unread && freshUnread ? null : (previous?.unreadCount ?? null);
    merged.markedAsUnread =
      pending.unread && freshUnread ? null : (previous?.markedAsUnread ?? null);
    if (isUnreadCount(chat.unreadCount)) {
      merged.unreadCount = chat.unreadCount;
      if (chat.unreadCount === 0 || chat.unreadCount === -1)
        merged.markedAsUnread = chat.unreadCount === -1;
      else if (markerReplaced) merged.markedAsUnread = false;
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
    const basis = this.archiveBasis(jid);
    const stateChange = (field: keyof PendingChatState): boolean => {
      // Captured without the PN half's current intent: not newer than it.
      const pn =
        peerPendingKeys !== undefined && isLid(jid)
          ? this.contacts.knownPeer(jid)
          : null;
      const intent =
        pn &&
        (field === 'archived'
          ? this.archiveIntentKey(pn)
          : this.readIntentKey(pn));
      const captured =
        peerPendingKeys?.jid === pn ? peerPendingKeys?.[field] : null;
      if (intent && intent !== captured) return false;
      if (!this.observationCounts(chat, source)) return false;
      this.markStateChange(jid, field);
      return true;
    };
    if (
      typeof chat.archived === 'boolean' &&
      (pendingKeys?.archived === undefined ||
        pendingKeys.archived === (pending.archived?.key ?? basis?.key ?? null))
    ) {
      delete pending.archived;
      delete sdkReported.archived;
      // A newer independent observation replaces accepted or derived state.
      if (basis) this.set('archive-basis', jid, null);
      stateChange('archived');
    }
    // A valid counter supersedes pending state, not the request's unknown phone effect.
    // Positive counters establish unread even when they are increments, not totals.
    if (isUnreadCount(chat.unreadCount) || chat.markedAsUnread === true) {
      const newer =
        pendingKeys?.unread === undefined ||
        pendingKeys.unread === this.readIntentKey(jid);
      if (newer) {
        delete pending.unread;
        delete sdkReported.unread;
        if (stateChange('unread')) this.unreadNumber.observe(jid, chat, source);
      }
      // Unread ends this CLI's `read` in any order; only a newer zero replaces it.
      if (newer || chatOutput(chat).unread) this.set('cli-read', jid, null);
    }
    this.setOrClear('sdk-chat-state', jid, sdkReported);
    this.setOrClear('pending-chat', jid, pending);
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
    if (source !== 'buffered')
      this.observeChatActivity(chat, failedReplayTimes);
  }

  /**
   * A synced manual read/unread action. Applied before its legacy counter so
   * the marker carries the action's own time; never promotes chat state.
   */
  private captureReadAction(event: ChatAppStateAction): void {
    if (
      event.action.kind !== 'mark-read' ||
      event.source !== 'sync' ||
      event.collection !== 'regular_low' ||
      !Number.isSafeInteger(event.version) ||
      event.version <= 0
    )
      return;
    const previous = this.get<{ version: number }>(
      'chat-read-action',
      event.jid,
    );
    if (previous && event.version <= previous.version) return;
    const timestamp =
      event.timestamp !== undefined &&
      Number.isSafeInteger(event.timestamp) &&
      event.timestamp > 0
        ? event.timestamp
        : undefined;
    this.set('chat-read-action', event.jid, {
      version: event.version,
      read: event.action.read,
      ...(timestamp !== undefined ? { timestamp } : {}),
    });
    this.set('read-reconciliation', event.jid, null);
    if (event.action.read) this.set('unread-marker', event.jid, null);
    else {
      this.dropCliRead(event.jid);
      this.markUnread(event.jid, {
        source: 'app-state',
        at: timestamp ?? Date.now(),
      });
    }
  }

  /**
   * Records a manual unread marker, unless a newer incoming message already
   * replaced it (WhatsApp turns the -1 into a count).
   */
  private markUnread(jid: string, marker: UnreadMarker): void {
    const newest = this.evidence.newestIncomingTimestamp(jid);
    const replaced =
      marker.at !== null &&
      newest !== null &&
      newest > Math.floor(marker.at / 1000);
    this.set('unread-marker', jid, replaced ? null : marker);
  }

  /**
   * A message newer than the marker (strictly later second) turns it into an
   * ordinary count. The same second keeps the marker.
   */
  private supersedeMarker(
    jid: string,
    message: { id: string; timestamp: number },
  ): boolean {
    const marker = this.get<UnreadMarker>('unread-marker', jid);
    if (
      !marker ||
      marker.at === null ||
      message.timestamp <= Math.floor(marker.at / 1000)
    )
      return false;
    this.set('unread-marker', jid, null);
    this.event('chat-unread-marker-superseded', { jid, marker, message });
    return true;
  }

  /**
   * Keeps the manual marker and the newest counted message in step with an
   * independent unread observation. True when a newer message replaced the
   * marker.
   */
  private trackUnreadObservation(
    jid: string,
    chat: ChatUpdate,
    source: 'history' | 'snapshot' | 'update',
  ): boolean {
    if (chat.unreadCount === -1 || chat.markedAsUnread === true) {
      const marker = this.get<UnreadMarker>('unread-marker', jid);
      if (!marker || marker.source === 'cli') {
        const action = this.get<{ read?: boolean; timestamp?: number }>(
          'chat-read-action',
          jid,
        );
        this.markUnread(
          jid,
          action?.read === false && action.timestamp !== undefined
            ? { source: 'app-state', at: action.timestamp }
            : { source: 'sdk-counter', at: Date.now() },
        );
      }
      return false;
    }
    if (chat.unreadCount === 0 || chat.markedAsUnread === false)
      this.set('unread-marker', jid, null);
    if (
      source !== 'update' ||
      !isUnreadCount(chat.unreadCount) ||
      chat.unreadCount <= 0
    )
      return false;
    const incoming = incrementMessages(chat);
    if (!incoming.length) return false;
    const newest = incoming.reduce((a, b) =>
      b.timestamp > a.timestamp ? b : a,
    );
    let counted = this.countedArrivals.get(jid);
    if (!counted) this.countedArrivals.set(jid, (counted = new Set()));
    for (const { id } of incoming) counted.add(id);
    for (const id of counted) {
      if (counted.size <= COUNTED_ARRIVALS) break;
      counted.delete(id);
    }
    const ids = incoming
      .filter(({ timestamp }) => timestamp === newest.timestamp)
      .map(({ id }) => id);
    const frontier = this.get<CounterFrontier>('counter-frontier', jid);
    if (!frontier || newest.timestamp > frontier.timestamp)
      this.set('counter-frontier', jid, {
        timestamp: newest.timestamp,
        ids,
      } satisfies CounterFrontier);
    else if (newest.timestamp === frontier.timestamp)
      this.set('counter-frontier', jid, {
        timestamp: frontier.timestamp,
        ids: [...new Set([...frontier.ids, ...ids])],
      } satisfies CounterFrontier);
    return this.supersedeMarker(jid, newest);
  }

  /**
   * A read receipt from this account's own device (the runtime checked
   * `userJid`). Reading the newest incoming message reads the chat, as in
   * WhatsApp Web. A receipt for a message not stored yet waits for it.
   */
  observeOwnReadReceipt(key: WAMessageKey, readAt: number): void {
    const jid = key.remoteJid;
    if (
      !jid ||
      !key.id ||
      key.fromMe !== false ||
      !Number.isSafeInteger(readAt) ||
      readAt <= 0
    )
      return;
    const group = chatKind(jid) === 'group';
    if (!(isPn(jid) || isLid(jid) || group) || (!group && key.participant))
      return;
    const stored = this.stored.storedHalf(key);
    if (stored !== key) {
      this.observeOwnReadReceipt(
        { remoteJid: stored.remoteJid!, id: key.id, fromMe: false },
        readAt,
      );
      return;
    }
    const rows = key.participant
      ? this.statement(
          'SELECT timestamp,json FROM messages WHERE jid=? AND id=? AND from_me=0 AND participant=?',
        ).all(jid, key.id, key.participant)
      : this.statement(
          'SELECT timestamp,json FROM messages WHERE jid=? AND id=? AND from_me=0',
        ).all(jid, key.id);
    if (!rows.length) {
      const orphans = (
        this.get<OrphanReceipt[]>('own-read-orphans', jid) ?? []
      ).filter(
        (orphan) =>
          orphan.id !== key.id || orphan.participant !== key.participant,
      );
      orphans.push({
        id: key.id,
        ...(key.participant ? { participant: key.participant } : {}),
        readAt,
      });
      this.set('own-read-orphans', jid, orphans.slice(-ORPHAN_RECEIPTS));
      this.unreadNumber.unknownReceipt(jid, readAt);
      return;
    }
    // One message per ID in a chat; an ambiguous group ID proves nothing.
    if (rows.length !== 1) return;
    const row = rows[0]!;
    const timestamp = Number(row.timestamp);
    if (
      timestamp <= 0 ||
      readAt < timestamp ||
      // A deleted row no longer looks like a person's message; the increment
      // that counted it proves it was one.
      !(
        isIncomingUserMessage(decodeMessage(String(row.json))) ||
        (this.get<CounterFrontier>('counter-frontier', jid)?.ids.includes(
          key.id,
        ) &&
          this.evidence.incomingDeleted(jid, key.id))
      )
    )
      return;
    if (timestamp <= (this.get<number>('chat-deleted-through', jid) ?? 0)) {
      // It arrived late, after the deletion: a history total may count it.
      this.unreadNumber.receipt(jid, { timestamp, ids: [key.id] }, readAt);
      return;
    }
    const current = this.get<OwnReadCoverage>('own-read', jid);
    const coverage: OwnReadCoverage =
      !current || timestamp > current.timestamp
        ? {
            timestamp,
            ids: [key.id],
            readAt: Math.max(readAt, current?.readAt ?? 0),
          }
        : {
            timestamp: current.timestamp,
            ids:
              timestamp === current.timestamp && !current.ids.includes(key.id)
                ? [...current.ids, key.id]
                : current.ids,
            readAt: Math.max(readAt, current.readAt),
          };
    this.set('own-read', jid, coverage);
    this.unreadNumber.receipt(jid, coverage, readAt);
    this.settleOwnRead(jid, coverage, { id: key.id, timestamp }, readAt);
  }

  /**
   * A delivered incoming message the SDK did not count (an undecryptable
   * placeholder, for one) cannot leave an earlier zero standing as read,
   * unless the own device already read it.
   */
  private observeUncountedArrival(key: WAMessageKey): void {
    const jid = key.remoteJid;
    if (!jid || !key.id || key.fromMe !== false) return;
    if (this.countedArrivals.get(jid)?.delete(key.id)) return;
    const message = this.stored.message(key);
    const weight = message && unreadWeight(message);
    const timestamp = activityTimestamp(message?.messageTimestamp);
    if (
      !weight ||
      timestamp === null ||
      this.get<CounterFrontier>('counter-frontier', jid)?.ids.includes(key.id)
    )
      return;
    const coverage = this.get<OwnReadCoverage>('own-read', jid);
    if (
      coverage &&
      covers(coverage, {
        id: key.id,
        timestamp,
        placeholder: weight === 'placeholder',
      })
    )
      return;
    this.forgetObservedZero(jid);
    this.set('chat-read-observation', jid, null);
    // Unknown here does not hide an unread state known from the other half.
    if (!this.chatView(jid)?.unread) this.markStateChange(jid, 'unread');
  }

  /** Applies receipts that arrived before this incoming message was stored. */
  private applyOrphanReceipts(key: WAMessageKey): void {
    const jid = key.remoteJid;
    if (!jid || !key.id || key.fromMe !== false) return;
    const orphans = this.get<OrphanReceipt[]>('own-read-orphans', jid);
    const matching = orphans?.filter(
      (orphan) =>
        orphan.id === key.id &&
        (!orphan.participant || orphan.participant === key.participant),
    );
    if (!orphans || !matching?.length) return;
    const remaining = orphans.filter((orphan) => !matching.includes(orphan));
    this.set('own-read-orphans', jid, remaining.length ? remaining : null);
    for (const orphan of matching)
      this.observeOwnReadReceipt(
        {
          remoteJid: jid,
          id: orphan.id,
          fromMe: false,
          ...(orphan.participant ? { participant: orphan.participant } : {}),
        },
        orphan.readAt,
      );
  }

  private settleOwnRead(
    jid: string,
    coverage: OwnReadCoverage,
    message: { id: string; timestamp: number },
    readAt: number,
  ): void {
    if (!this.contacts.chat(jid)) return;
    // A person is read by the newest incoming message of both halves.
    for (const half of this.contacts.halves(jid)) {
      const read =
        half === jid ? undefined : this.get<OwnReadCoverage>('own-read', half);
      if (
        this.evidence
          .unreadCandidates(half, coverage.timestamp)
          .some(
            (candidate) =>
              !covers(coverage, candidate) &&
              !(read && covers(read, candidate)),
          )
      )
        return;
    }
    // This half's own state, and the state shown when the other half answers.
    const answering = this.conversation(jid)?.unread ?? jid;
    const shown = [...new Set([jid, answering])];
    // The other half counts something newer that is not stored.
    if (
      answering !== jid &&
      chatOutput(this.contacts.chat(answering)!).unread &&
      Number(
        this.statement(
          "SELECT activity_timestamp FROM chats WHERE jid=? AND activity_source<>'own-send'",
        ).get(answering)?.activity_timestamp ?? 0,
      ) > Math.max(coverage.timestamp, this.newestTimestamp(answering))
    )
      return;
    const marked = shown.find(
      (half) =>
        this.get<UnreadMarker>('unread-marker', half) ||
        this.effectivePending(half).unread?.value === true,
    );
    if (marked) {
      // Reading a message the marker already covered does not clear it.
      const previous = this.get<ReadReconciliation>(
        'read-reconciliation',
        marked,
      );
      if (previous && previous.readAt >= readAt) return;
      const reconciliation: ReadReconciliation = {
        status: 'insufficient-evidence',
        reason: 'manual-unread-marker-unconfirmed',
        source: 'own-device-receipt',
        scope: 'message',
        message,
        readAt,
        receivedAt: Date.now(),
      };
      this.set('read-reconciliation', marked, reconciliation);
      this.event('chat-read-insufficient', { jid: marked, ...reconciliation });
      return;
    }
    if (
      shown.every(
        (half) =>
          chatOutput(this.contacts.chat(half)!).unread === false &&
          !this.effectivePending(half).unread,
      )
    )
      return;
    this.observeChat({ id: jid, unreadCount: 0 });
    if (answering !== jid) this.markStateChange(jid, 'unread');
    const observation = {
      source: 'own-device-receipts',
      scope: 'newest-incoming',
      messages: coverage.ids.map((id) => ({
        id,
        timestamp: coverage.timestamp,
      })),
      readAt: coverage.readAt,
    };
    this.set('chat-read-observation', jid, observation);
    this.event('chat-read-receipts', { jid, ...observation });
  }

  /**
   * One-off repair, run once per data directory when the runtime starts. Builds
   * before #88 journaled this account's own read receipts without reading the
   * chat. Replays them through `observeOwnReadReceipt` for chats that are unread
   * now. Those builds did not store what that path needs to refuse a read (a
   * marker, a deletion, a counted message never stored), so `unreadDoubts` looks
   * for it in the journal: a chat wrongly shown as read hides a message, so any
   * doubt leaves it unread. Waits for credentials that name the account.
   */
  repairOwnReadReceipts(me: Pick<Contact, 'id' | 'lid'> | undefined): void {
    const marker = 'own-read-receipts';
    if (
      !me?.id ||
      !me.lid ||
      this.get<unknown>('store-repair', marker) !== undefined
    )
      return;
    this.transaction(() => {
      const receipts = this.evidence.journaledOwnReads(me);
      const doubts = this.evidence.unreadDoubts(receipts);
      const counts = { read: 0, skipped: 0 };
      for (const [jid, reads] of receipts) {
        const after = doubts.get(jid);
        for (const { sequence, key, readAt } of reads)
          if (after !== undefined && sequence > after)
            this.observeOwnReadReceipt(key, readAt);
        if (chatOutput(this.contacts.chat(jid)!).unread === false)
          counts.read++;
        else counts.skipped++;
      }
      if (receipts.size) this.event('own-read-receipts-repaired', counts);
      this.set('store-repair', marker, { at: Date.now(), ...counts });
    });
  }

  /**
   * One-off repair, run once per data directory when the runtime starts: puts
   * in effect the `read` patches the server accepted while an older build kept
   * them pending, through `acceptRead`. A chat wrongly shown as read hides a
   * message, so any doubt leaves the intent pending. One transaction with its
   * completion marker; sends nothing. The journal gets the counts per reason,
   * never a chat.
   */
  repairAcceptedReads(): void {
    const marker = 'accepted-reads';
    if (this.get<unknown>('store-repair', marker) !== undefined) return;
    this.transaction(() => {
      const candidates = this.evidence
        .acceptedIntents('unread')
        .filter(({ intent }) => !intent.value);
      const ranges = this.evidence.journaledReadRanges(candidates);
      const doubts = this.evidence.acceptedReadDoubts(candidates, ranges);
      const skipped: Record<string, number> = {};
      let accepted = 0;
      for (const { jid, intent, response } of candidates) {
        let doubt = doubts.get(jid);
        if (!doubt) {
          this.trackReadRange(intent.key, jid, ranges.get(intent.key)!);
          if (this.acceptRead(intent.key, jid, response)) accepted++;
          else doubt = 'unknown-message';
        }
        if (doubt) skipped[doubt] = (skipped[doubt] ?? 0) + 1;
      }
      const result = { accepted, skipped };
      if (candidates.length) this.event('accepted-reads-repaired', result);
      this.set('store-repair', marker, { at: Date.now(), ...result });
    });
  }

  private observeActivity(
    jid: string,
    value: Chat['conversationTimestamp'],
    source: ActivitySource,
  ): boolean {
    const timestamp = activityTimestamp(value);
    if (timestamp === null) return false;
    // Preserve the maximum event time; late history and metadata arrival time cannot bump it.
    // Equal timestamps choose a stable field provenance regardless of observation order.
    const { changes } = this.statement(
      `UPDATE chats SET activity_timestamp=?,activity_source=? WHERE jid=? AND
      (activity_timestamp IS NULL OR activity_timestamp<? OR (activity_timestamp=? AND activity_source>?))`,
    ).run(timestamp, source, jid, timestamp, timestamp, source);
    return Number(changes) > 0;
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
        !this.stored.isFailedReplay(message)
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
      if (
        message.key?.remoteJid === chat.id &&
        !this.stored.isFailedReplay(message)
      )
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
      // Observed-only never counts intents or accepted/derived state; unknown
      // matches the answer shown, which is null while an intent is pending.
      const column = filters.observedOnly
        ? field
        : filter === 'unknown'
          ? `${field}_effective`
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
    // The person's row, whichever half has the messages and gives it its name.
    if (filters.withMessages)
      clauses.push(`jid<>'status@broadcast' AND jid IN (
        SELECT jid FROM talked
        UNION ALL SELECT lid FROM known WHERE pn IN (SELECT jid FROM talked)
        UNION ALL SELECT pn FROM known WHERE lid IN (SELECT jid FROM talked))`);
    // Reading state from every row is most of the cost: only what a filter needs.
    const fields = (['unread', 'archived'] as const).filter(
      (field) => filters[field] !== undefined,
    );
    /** Observed value, accepted or derived value, and change position, per row. */
    const stored = {
      unread: `,${chatUnreadSql('c.json')} AS raw_unread,
          CASE WHEN json_type(r.json,'$.accepted')='object' THEN 0 END AS basis_unread,
          json_type(r.json,'$.accepted') IS 'object' AS based_unread,
          COALESCE(json_extract(o.json,'$.unread'),0) AS unread_order`,
      archived: `,CASE WHEN json_type(c.json,'$.archived') IN ('true','false') THEN json_extract(c.json,'$.archived') END AS raw_archived,
          CASE WHEN json_type(b.json,'$.value') IN ('true','false') THEN json_extract(b.json,'$.value') END AS basis_archived,
          b.json IS NOT NULL AS based_archived,
          COALESCE(json_extract(o.json,'$.archived'),0) AS archived_order`,
    };
    /** `_effective` is the answer shown; `_requested` counts a pending intent's value. */
    const state = (field: 'unread' | 'archived') => {
      const pending = `json_type(pending,'$.${field}')='object'`;
      const superseded = `json_extract(pending,'$.${field}.superseded.jid')=known_lid`;
      return `,${field}_order,${superseded} AS ${field}_superseded,
        CASE WHEN ${pending} OR based_${field} THEN NULL ELSE raw_${field} END AS ${field},
        CASE WHEN ${pending} THEN NULL
          ELSE COALESCE(basis_${field},raw_${field}) END AS ${field}_effective,
        CASE WHEN ${pending} THEN
          -- A superseded intent no longer matches as requested state; the
          -- chat's own observed value is still unknown.
          CASE WHEN ${superseded} THEN NULL
          WHEN json_type(pending,'$.${field}.value') IN ('true','false') THEN json_extract(pending,'$.${field}.value') ELSE NULL END
          ELSE COALESCE(basis_${field},raw_${field}) END AS ${field}_requested`;
    };
    // The same rules as `conversation` and `joined`, for every row at once.
    const answer = (field: 'unread' | 'archived', visible: 0 | 1) =>
      ['', '_effective', '_requested']
        .map(
          (kind) => `,CASE WHEN l.jid IS NOT NULL AND (
          l.${field}_order>s.${field}_order OR s.${field}_superseded IS 1
          OR (l.${field}_order=s.${field}_order AND CASE WHEN d.lid_active
            THEN NOT (l.${field}_requested IS NULL AND s.${field}_requested IS ${visible})
            ELSE s.${field}_requested IS NULL AND l.${field}_requested IS ${visible} END)
        ) THEN l.${field}${kind} ELSE s.${field}${kind} END AS ${field}${kind}`,
        )
        .join('');
    const rows = this.statement(
      `WITH known(pn,lid) AS MATERIALIZED (
        SELECT a.pn,a.lid FROM
          (SELECT pn,MIN(lid) AS lid FROM identity_mappings GROUP BY pn HAVING MIN(lid)=MAX(lid)) a
          JOIN (SELECT lid,MIN(pn) AS pn FROM identity_mappings GROUP BY lid HAVING MIN(pn)=MAX(pn)) b
          ON b.lid=a.lid AND b.pn=a.pn
      ),
      ${filters.withMessages ? talkedSql : ''}
      person AS MATERIALIZED (
        SELECT k.pn,k.lid,l.jid AS lid_row,${pnDeletedSql('k.pn', 'k.lid')} AS pn_deleted,
          (${newestSql('k.lid')},COALESCE(l.activity_timestamp,0))>=
            (${newestSql('k.pn')},COALESCE(p.activity_timestamp,0)) AS lid_active,
          ${namedByLidSql('k.lid', 'l.jid', 'TRUE')} AS lid_named
        FROM known k JOIN chats p ON p.jid=k.pn LEFT JOIN chats l ON l.jid=k.lid
      ),
      state AS MATERIALIZED (
      SELECT jid,activity_timestamp${fields.map(state).join('')}
      FROM (
        SELECT c.jid,c.activity_timestamp${
          fields.length
            ? `,p.json AS pending,
          CASE WHEN json_type(p.json,'$.unread.superseded')='object'
            OR json_type(p.json,'$.archived.superseded')='object'
            THEN ${knownLidSql} END AS known_lid`
            : ''
        }${fields.map((field) => stored[field]).join('')}
        FROM chats c${
          fields.length
            ? ` LEFT JOIN values_store p ON p.category='pending-chat' AND p.id=c.jid
          LEFT JOIN values_store b ON b.category='archive-basis' AND b.id=c.jid
          LEFT JOIN values_store r ON r.category='cli-read' AND r.id=c.jid
          LEFT JOIN values_store o ON o.category='state-order' AND o.id=c.jid`
            : ''
        }
      )
      )
      SELECT jid FROM (
        SELECT CASE WHEN l.jid IS NOT NULL AND d.lid_named THEN l.jid ELSE s.jid END AS jid,
          MAX(COALESCE(s.activity_timestamp,l.activity_timestamp),
            COALESCE(l.activity_timestamp,s.activity_timestamp)) AS activity_timestamp
          ${fields.map((field) => answer(field, field === 'unread' ? 1 : 0)).join('')}
        FROM state s LEFT JOIN person d ON d.pn=s.jid LEFT JOIN state l ON l.jid=d.lid
        WHERE d.pn_deleted IS NOT 1
          AND s.jid NOT IN (SELECT lid FROM person WHERE lid_row IS NOT NULL AND NOT pn_deleted)
      ) ${clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''}
      ORDER BY activity_timestamp DESC,jid COLLATE BINARY ASC LIMIT ? OFFSET ?`,
    ).all(...values, limit, offset);
    return rows.flatMap((row) => {
      const jid = String(row.jid);
      const chat = this.chatView(jid);
      if (!chat) return [];
      const enrichment = {
        ...(include.includes('contact')
          ? { contact: this.contacts.contactSummary(jid) }
          : {}),
        ...(include.includes('last-message')
          ? { lastMessage: this.history.lastMessage(jid) }
          : {}),
      };
      const matchedBy: Partial<
        Record<'unread' | 'archived', 'pending-intent' | ArchiveBasis['source']>
      > = {};
      for (const field of ['unread', 'archived'] as const) {
        const filter = filters[field];
        const intent = chat.pending[field];
        const pending = intent?.superseded ? undefined : intent?.value;
        const basis =
          field === 'archived' ? chat.archivedBasis : chat.unreadBasis;
        if (
          !filters.observedOnly &&
          typeof pending === 'boolean' &&
          (filter === 'not-true' ? !pending : pending === filter)
        )
          matchedBy[field] = 'pending-intent';
        else if (
          !filters.observedOnly &&
          basis &&
          (filter === 'not-true' ? !chat[field] : chat[field] === filter)
        )
          matchedBy[field] = basis.source;
      }
      return {
        ...chat,
        ...enrichment,
        ...(Object.keys(matchedBy).length ? { matchedBy } : {}),
      };
    });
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
      if (this.stored.isFailedReplay(message)) {
        // A later decryption failure cannot replace already decoded content,
        // its original time, or the coverage established for that exact key.
        this.event('message-content-unavailable', {
          jid: message.key.remoteJid,
          id: message.key.id,
          stubType: message.messageStubType,
          retainedContent: true,
        });
        this.contacts.observeMessageIdentities(message.key);
        const jid = message.key.remoteJid;
        if (chatObserved && jid) this.observeChatExistence(jid);
        if (message.status != null)
          this.updateMessage({
            key: message.key,
            update: { status: message.status },
          });
        return;
      }
      // A redelivered message was already accounted for when first counted.
      const stored =
        source !== undefined && message.key.fromMe === false
          ? this.stored.message(message.key)
          : undefined;
      const arrival =
        source !== undefined &&
        (!stored ||
          !unreadWeight(stored) ||
          activityTimestamp(stored.messageTimestamp) !==
            activityTimestamp(message.messageTimestamp));
      if (source === undefined) this.unreadNumber.fromHistory(message);
      this.writeObservedMessage(message, chatObserved);
      this.retryMessageEdits(message.key);
      // Group history sync can carry the author only on the message, not its key.
      const author = messageParticipant(message);
      if (!message.key.fromMe && !message.key.participant && author)
        this.retryMessageEdits({ ...message.key, participant: author });
      if (isReaction(message) || (!chatObserved && source === undefined))
        return;
      if (arrival) this.observeUncountedArrival(message.key);
      this.applyOrphanReceipts(message.key);
    });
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
    const previousRow = this.stored.messageRow(message.key);
    const previous = previousRow
      ? this.stored.visibleMessage(decodeMessage(String(previousRow.json)))
      : undefined;
    const merged = {
      ...previous,
      ...message,
      key: { ...previous?.key, ...message.key },
    };
    if (previous?.message && !message.message)
      merged.message = previous.message;
    // A late receipt, an older copy or the SDK's own return cannot take back an
    // observed acknowledgment, as in receipt().
    if (
      previous?.status != null &&
      previous.status >= proto.WebMessageInfo.Status.SERVER_ACK &&
      (merged.status ?? 0) < previous.status
    )
      merged.status = previous.status;
    if (
      !applyingEdit &&
      previous?.message &&
      this.get(
        'message-edit-version',
        encode(this.stored.deletionKey(message.key)),
      )
    ) {
      // An old history snapshot cannot undo an observed edit. It may supply a
      // previously missing secret without restoring its old visible body.
      merged.message = retainMessageSecret(previous.message, message.message);
      merged.messageTimestamp = previous.messageTimestamp ?? null;
    }
    // Spreading a decoded protobuf does not copy its prototype's null stub type,
    // so the stored CIPHERTEXT survives the merge unless it is cleared here.
    if (
      previous?.messageStubType === proto.WebMessageInfo.StubType.CIPHERTEXT &&
      replacesPlaceholder(message)
    ) {
      delete merged.messageStubType;
      delete merged.messageStubParameters;
    }
    // Own messages always have the same author. Reuse any existing slot so an
    // older history row and a later phone echo do not require rewriting stored history.
    const participantSlot = fromMe
      ? String(previousRow?.participant ?? '')
      : (participant ?? '');
    const barrier = this.get<number>('chat-delete-boundary', jid);
    if (
      barrier !== undefined &&
      toNumber(merged.messageTimestamp ?? 0) * 1000 <= barrier &&
      !this.stored.deletion(message.key)
    ) {
      // The all:true event carries no server time/range. A late old/undated arrival is uncertain.
      this.stored.markDeleted(message.key, 'chat-delete-boundary', barrier);
    }
    // A deletion names the author; this history copy carries it only on the message.
    const author = fromMe || participant ? null : messageParticipant(message);
    const authored =
      author && !this.stored.deletion(message.key)
        ? this.stored.deletion({ ...message.key, participant: author })
        : undefined;
    if (authored?.source)
      this.stored.redactStored(
        message.key,
        authored.source,
        authored.observedAt ?? Date.now(),
      );
    // Classify before a deletion clears the body.
    const deleted = !!this.stored.deletion(message.key);
    const level = fromMe ? 0 : incomingLevel(merged, deleted);
    if (deleted) {
      this.stored.retainAudit(message.key, merged);
      merged.message = null;
      delete merged.messageStubParameters;
    }
    const timestamp = toNumber(merged.messageTimestamp ?? 0);
    // A row written again keeps its rowid, its place within its second.
    const written = this.statement(
      `INSERT INTO messages VALUES (?,?,?,?,?,?)
        ON CONFLICT(jid,id,from_me,participant)
        DO UPDATE SET timestamp=excluded.timestamp,json=excluded.json RETURNING rowid`,
    ).get(jid, id, Number(fromMe), participantSlot, timestamp, encode(merged));
    if (!fromMe) {
      this.history.recordArrival(jid, id, participantSlot, level);
      this.set('unstored-arrival', `${jid} ${id}`, null);
    }
    this.checkCliRead(merged);
    if (previousRow)
      this.statement('DELETE FROM message_text WHERE message_rowid=?').run(
        Number(previousRow.rowid),
      );
    this.stored.indexMessage(Number(written!.rowid), jid, timestamp, merged);
    // Seeing a message proves the conversation exists, not its archive/read state.
    if (chatObserved) this.observeChatExistence(jid);
    if (chatObserved)
      this.observeActivity(
        jid,
        message.messageTimestamp,
        'message.messageTimestamp',
      );
    // Rewriting an edited body re-reads the original's stored key: no new identity evidence.
    if (!applyingEdit) this.contacts.observeMessageIdentities(message.key);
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
    // Its acceptance may have arrived first. After the receipt above, which may
    // establish the chat.
    if (fromMe && !chatObserved && !previousRow)
      this.ownSendActivity.stored(jid, id);
  }

  private statement(sql: string): StatementSync {
    let statement = this.statements.get(sql);
    if (!statement) {
      statement = this.db.prepare(sql);
      this.statements.set(sql, statement);
    }
    return statement;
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
  ): void {
    if ('keys' in event) {
      for (const key of event.keys)
        this.stored.deleteStored(key, 'messages.delete', at);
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
      this.stored.markDeleted(message.key, 'messages.delete', at, true);
    }
  }

  /** Retries the edits that waited for this message, under either JID of a person. */
  private retryMessageEdits(key: WAMessageKey): void {
    if (!key.remoteJid) return;
    for (const remoteJid of this.contacts.halves(key.remoteJid)) {
      const target = this.stored.deletionKey({ ...key, remoteJid });
      if (!target) return;
      const identity = encode(target);
      const pending = this.get<WAMessageKey[]>(
        'message-edit-pending',
        identity,
      );
      if (!pending?.length) continue;
      this.set('message-edit-pending', identity, null);
      for (const envelopeKey of pending) {
        const envelope = this.stored.message(envelopeKey);
        if (envelope?.message) this.observeMessageEdit(envelope);
      }
    }
  }

  private observeMessageEdit(envelope: WAMessage): void {
    if (!envelope.key.id) return;
    const target = this.stored.localEditTarget(envelope);
    if (!target) {
      this.event('message-edit-unavailable', { reason: 'inconsistent-target' });
      return;
    }
    if (this.stored.deletion(target) || this.stored.deletion(envelope.key))
      return;
    const original = this.stored.message(target);
    const secret =
      original?.message?.messageContextInfo?.messageSecret ??
      normalizeMessageContent(original?.message)?.messageContextInfo
        ?.messageSecret;
    const encrypted = !!normalizeMessageContent(envelope.message)
      ?.secretEncryptedMessage;
    if (!original?.message || (encrypted && !secret)) {
      this.stored.addPendingEdit(target, envelope.key);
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
      for (const id of this.contacts.resolveMapping(normalized).identities)
        authors.add(id);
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
        original,
        protocol.editedMessage,
        messageEditTimestamp(protocol, envelope),
      )
    ) {
      const identity = encode(this.stored.deletionKey(envelope.key));
      if (
        target.remoteJid !== envelope.key.remoteJid &&
        !this.get('resolved-message-edit', identity)
      )
        this.stored.recordJoinedChange(
          'edit',
          target,
          envelope.key.remoteJid!,
          envelope.key.id,
        );
      this.set('resolved-message-edit', identity, true);
      const row = this.stored.messageRow(envelope.key);
      if (row)
        this.statement('DELETE FROM message_text WHERE message_rowid=?').run(
          Number(row.rowid),
        );
    }
  }

  private applyMessageEdit(
    key: WAMessageKey,
    original: WAMessage,
    content: proto.IMessage,
    timestamp: number | null,
  ): boolean {
    const identity = encode(this.stored.deletionKey(key));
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
        this.stored.markDeleted(message.key, 'revoke');
      return;
    }
    const target = this.stored.revocationTarget(message);
    if (!target) {
      this.event('message-deletion-unknown', {
        reason: 'inconsistent-protocol-target',
      });
      return;
    }
    this.stored.deleteStored(target, 'revoke', Date.now(), message.key.id);
  }

  updateMessage(change: WAMessageUpdate): void {
    this.transaction(() =>
      this.writeMessageUpdate(withoutDerivedMessageEdit(change)),
    );
  }

  private writeMessageUpdate({ key, update }: WAMessageUpdate): void {
    // update.key in a REVOKE is the notification key, not the target key.
    if (update.messageStubType === proto.WebMessageInfo.StubType.REVOKE) {
      const notification = update.key
        ? this.stored.message(update.key)
        : undefined;
      const expected = notification
        ? this.stored.revocationTarget(notification)
        : undefined;
      // The SDK's derived update drops the embedded target's chat/participant. It cannot
      // override the raw notification's rejection, or establish a target without it.
      if (
        !expected ||
        encode(this.stored.deletionKey(expected)) !==
          encode(this.stored.deletionKey(key))
      ) {
        this.event('message-deletion-unknown', {
          jid: key.remoteJid ?? null,
          id: key.id ?? null,
          reason: 'unverified-revoke-notification',
        });
        if (update.status != null) this.receipt(key, update.status);
        return;
      }
      this.stored.deleteStored(key, 'revoke', Date.now(), update.key?.id);
    }
    const previous = this.stored.message(key);
    // Status/content edits do not establish a newly active conversation.
    if (previous) {
      const merged = { ...previous, ...update, key };
      // Content delivered to an undecrypted placeholder replaces it, as an upsert would.
      if (
        previous.messageStubType === proto.WebMessageInfo.StubType.CIPHERTEXT &&
        replacesPlaceholder(update)
      ) {
        delete merged.messageStubType;
        delete merged.messageStubParameters;
      }
      // Also records the status as a receipt.
      this.observeMessage(merged, false);
    } else if (update.status != null) this.receipt(key, update.status);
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
      if (!isSendOperation(request.operation)) continue;
      const destination =
        request.route?.status === 'proven'
          ? request.route.jid
          : request.operation.jid;
      if (request.route?.status === 'proven') {
        if (key.participant || receiptUserJid(key.remoteJid) !== destination)
          continue;
      } else if (destination !== key.remoteJid) continue;
      const accepted = request.acceptance === 'server-ack';
      // Monotonic evidence: late PENDING/ERROR events cannot erase an observed receipt.
      if (status === proto.WebMessageInfo.Status.ERROR)
        request.errorObserved = true;
      if (status >= proto.WebMessageInfo.Status.SERVER_ACK)
        request.acceptance = 'server-ack';
      if (status >= proto.WebMessageInfo.Status.DELIVERY_ACK)
        request.delivery = 'delivered';
      if (status >= proto.WebMessageInfo.Status.READ) request.read = 'read';
      this.saveRequest(request);
      // Only the first acknowledgment: a later receipt cannot recreate a chat
      // whose deletion was observed after the send.
      if (accepted || request.acceptance !== 'server-ack') continue;
      if (request.route?.status === 'proven')
        this.establishRouteChat(
          request.key,
          key.id,
          request.operation.jid,
          request.route,
        );
      this.unarchiveForOwnSend(request.key, destination, key.id);
      this.ownSendActivity.accepted(destination, key.id);
    }
  }

  /** Why a chat row exists without an SDK observation, if that is the case. */
  chatExistence(jid: string): ChatExistence | undefined {
    return this.get<ChatExistence>('chat-existence', jid);
  }

  /** An SDK-observed message establishes the conversation independently. */
  private observeChatExistence(jid: string): void {
    if (!this.contacts.chat(jid)) this.observeChat({ id: jid });
    else this.set('chat-existence', jid, null);
  }

  /**
   * A server-acknowledged message on a proven PN->LID route establishes that
   * the LID conversation exists, never its archive/read state. Recorded as
   * such until an SDK observation establishes it independently. Skipped when
   * the PN/LID pair is no longer the only association.
   */
  private establishRouteChat(
    key: string,
    messageId: string,
    pn: string,
    route: { jid: string; source: 'baileys.executeUSyncQuery/lid' },
  ): void {
    if (this.contacts.hasMappingConflict(pn, route.jid)) {
      this.event('route-chat-not-established', {
        key,
        jid: route.jid,
        reason: 'conflicting-identities',
      });
      return;
    }
    const establishedAt = Date.now();
    const inserted = this.statement(
      'INSERT INTO chats(jid,json,observed_at) VALUES (?,?,?) ON CONFLICT(jid) DO NOTHING',
    ).run(
      route.jid,
      encode({
        id: route.jid,
        archived: null,
        unreadCount: null,
        markedAsUnread: null,
      }),
      establishedAt,
    );
    if (Number(inserted.changes) === 0) return;
    const existence: ChatExistence = {
      source: 'send-route-server-ack',
      key,
      messageId,
      routeFrom: pn,
      routeSource: route.source,
      establishedAt,
    };
    this.set('chat-existence', route.jid, existence);
    this.event('route-chat-established', { jid: route.jid, key, messageId });
  }

  // Answered by store-contacts.ts.

  observeMapping(
    pn: unknown,
    lid: unknown,
    source: IdentitySource,
    observedAt?: number | null,
  ): void {
    return this.contacts.observeMapping(pn, lid, source, observedAt);
  }

  observeSdkMapping(id: string, value: unknown): void {
    return this.contacts.observeSdkMapping(id, value);
  }

  observeContact(contact: Partial<Contact>, source: IdentitySource): void {
    return this.contacts.observeContact(contact, source);
  }

  recipientCheck(jid: string): RecipientCheck | undefined {
    return this.contacts.recipientCheck(jid);
  }

  contactView(jid: string) {
    return this.contacts.contactView(jid);
  }

  hasMappingConflict(pn: string, lid: string): boolean {
    return this.contacts.hasMappingConflict(pn, lid);
  }

  contactSummary(jid: string): ContactSummary | null {
    return this.contacts.contactSummary(jid);
  }

  contactSearch(query: string, limit?: number, offset?: number) {
    return this.contacts.contactSearch(query, limit, offset);
  }

  chat(jid: string): Chat | undefined {
    return this.contacts.chat(jid);
  }

  joined(jid: string): Joined | undefined {
    return this.contacts.joined(jid);
  }

  // Answered by store-messages.ts.

  message(key: WAMessageKey): WAMessage | undefined {
    return this.stored.message(key);
  }

  messages(jid: string, limit?: number, offset?: number): WAMessage[] {
    return this.stored.messages(jid, limit, offset);
  }

  messagesAfter(
    jid: string,
    after: string | null,
    limit: number,
  ): { messages: WAMessage[]; truncated: boolean; afterStored: boolean } {
    return this.stored.messagesAfter(jid, after, limit);
  }

  deletion(key: WAMessageKey): Deletion | undefined {
    return this.stored.deletion(key);
  }

  // Answered by store-history.ts.

  lastMessage(jid: string) {
    return this.history.lastMessage(jid);
  }

  latestIncoming(jid: string): LatestIncoming | null {
    return this.history.latestIncoming(jid);
  }

  newerIncoming(
    jid: string,
    expected: string | null,
    limit?: number,
  ): {
    messages: LatestIncoming[];
    truncated: boolean;
    expectedStored: boolean;
  } {
    return this.history.newerIncoming(jid, expected, limit);
  }

  unavailableIncoming(
    jid: string,
    limit?: number,
  ): { messages: LatestIncoming[]; truncated: boolean } {
    return this.history.unavailableIncoming(jid, limit);
  }

  incomingView(jid: string, after: string | null, limit: number) {
    return this.history.incomingView(jid, after, limit);
  }

  chatMutationMessages(jid: string): WAMessage[] {
    return this.history.chatMutationMessages(jid);
  }

  chatArchiveRange(jid: string): proto.SyncActionValue.ISyncActionMessageRange {
    return this.history.chatArchiveRange(jid);
  }

  chatReadRange(
    jid: string,
  ): proto.SyncActionValue.ISyncActionMessageRange | null {
    return this.history.chatReadRange(jid);
  }

  search(
    query: string,
    limit: number,
    offset: number,
    jid?: string,
  ): WAMessage[] {
    return this.history.search(query, limit, offset, jid);
  }

  locateMessage(ref: {
    jid: string;
    id: string;
    fromMe?: boolean;
    participant?: string;
  }): WAMessage {
    return this.history.locateMessage(ref);
  }

  mediaMessage(ref: Parameters<MessageHistory['locateMessage']>[0]): WAMessage {
    return this.history.mediaMessage(ref);
  }

  messageViews(
    messages: readonly WAMessage[],
    options?: { mediaPreview?: boolean },
  ) {
    return this.history.messageViews(messages, options);
  }

  messageView(
    message: WAMessage,
    options?: { reactions?: boolean; mediaPreview?: boolean },
  ) {
    return this.history.messageView(message, options);
  }

  repairEnvelopeArrivals(): void {
    return this.history.repairEnvelopeArrivals();
  }

  // Answered by store-evidence.ts.
}
