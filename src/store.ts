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
import {
  chatOutput,
  isUnreadCount,
  latestReactions,
  messageOutput,
  messageParticipant,
  messageText,
} from './output.js';
import type { Deletion, QuoteReference } from './output.js';
import { chatKind, isLid, isPn } from './identity.js';
import type { IdentitySource, RecipientCheck } from './identity.js';
import type { ChatFilters, ChatInclude } from './protocol.js';
import { decode, decodeMessage, encode } from './store-codec.js';
import { REACTION_TARGET, createSchema } from './store-schema.js';
import {
  countsAsUnread,
  activityTimestamp,
  chatUnreadSql,
  contentMissing,
  fold,
  incomingLevel,
  isIncomingUserMessage,
  isOwnRangeMessage,
  isPersonMessage,
  isReaction,
  knownLidSql,
  replacesPlaceholder,
  unreadWeight,
} from './store-classify.js';
import { isSendOperation, labelFields } from './store-types.js';
import type {
  ActivitySource,
  ArchiveBasis,
  ArchiveBasisOutput,
  ChatExistence,
  CliRead,
  ContactLabel,
  ContactMetadata,
  ContactRecord,
  ContactSummary,
  IncomingRow,
  LatestIncoming,
  Joined,
  LinkedPeer,
  Operation,
  PeerPendingKeys,
  PendingChatState,
  ReadReconciliation,
  RequestRecord,
  SdkChatState,
  StateOrder,
  CounterFrontier,
  OrphanReceipt,
  OwnReadCoverage,
  UnreadBasisOutput,
  UnreadBase,
  UnreadMarker,
  UnreadMessages,
} from './store-types.js';
import { ownRead } from './own-read.js';
import { receiptUserJid } from './send-route.js';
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

/** Unread messages counted per chat; more than that is a lower bound. */
const UNREAD_MESSAGES_LIMIT = 1000;

/** Counted messages remembered per chat until the SDK's buffer delivers them. */
const COUNTED_ARRIVALS = 1000;

/**
 * Own messages stored up to this many seconds before a read range's boundary
 * also enter it: the CLI stores its send clock, which can trail the server
 * stamp other devices see by a second.
 */
const OWN_CLOCK_MARGIN_SECONDS = 2;

/** WhatsApp Web lists at most this many messages in a message range. */
const MESSAGE_RANGE_LIMIT = 1000;

/** Joins `d`, the recorded deletion of message `m`; an own one has no participant. */
const deletionJoin = `LEFT JOIN message_deletions d ON d.jid=m.jid AND d.id=m.id AND d.from_me=m.from_me
      AND d.participant=CASE WHEN m.from_me=1 THEN '' ELSE m.participant END`;

/** Leaves out of a listing each edit envelope `m` already applied to its message. */
const notResolvedEdit = `NOT EXISTS (
        SELECT 1 FROM values_store v WHERE v.category='resolved-message-edit'
        AND v.id=json_array(m.jid,m.id,m.from_me,CASE WHEN m.from_me=1 THEN '' ELSE m.participant END)
        AND v.json='true'
      )`;

/** Every JID with a stored message that `lastMessage` would return. */
const talkedSql = `talked(jid) AS MATERIALIZED (
        SELECT stored.jid FROM (SELECT DISTINCT jid FROM messages) stored
        WHERE EXISTS (SELECT 1 FROM messages m ${deletionJoin}
          WHERE m.jid=stored.jid AND person_message(COALESCE(d.audit_json,m.json))
            AND ${notResolvedEdit})
      ),`;

/** One listing over both halves of a person: `?1` is one JID, `?2` the other or NULL. */
const eitherHalf = (select: (jid: '?1' | '?2') => string): string =>
  `${select('?1')} UNION ALL ${select('?2')}`;

/** The newest stored message of a chat, or 0. */
const newestSql = (jid: string): string =>
  `COALESCE((SELECT MAX(timestamp) FROM messages WHERE jid=${jid}),0)`;

/**
 * Whether a proven person goes by the LID: once that half has a row and a
 * stored message, unless only our own send established it, which leaves it no
 * send target. Also when the PN half has no row to show (`pnShown`).
 */
const namedByLidSql = (lid: string, lidRow: string, pnShown: string): string =>
  `(${lidRow} IS NOT NULL AND (NOT (${pnShown}) OR (
    EXISTS (SELECT 1 FROM messages WHERE jid=${lid})
    AND NOT EXISTS (SELECT 1 FROM values_store WHERE category='chat-existence' AND id=${lid}))))`;

/** A PN row whose messages all predate the deletion of the person's LID chat. */
const pnDeletedSql = (pn: string, lid: string): string =>
  `COALESCE((SELECT CAST(json AS INTEGER)>=${newestSql(pn)} FROM values_store
    WHERE category='chat-deleted-through' AND id=${lid}),0)`;

type UnreadCandidate = { id: string; timestamp: number; placeholder: boolean };

type UnstoredMessage = { id: string; timestamp: number | null };

type JournaledRead = { sequence: number; key: WAMessageKey; readAt: number };

/** The incoming messages an SDK unread increment carried. */
function incrementMessages(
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

/**
 * Receipts are cumulative: reading the newest receipted messages reads
 * everything older. Every counted message at that second needs its own
 * receipt (the order within a second is unknown), and an unavailable
 * placeholder counts as read up to the read time.
 */
function covers(coverage: OwnReadCoverage, message: UnreadCandidate): boolean {
  return (
    message.timestamp < coverage.timestamp ||
    (message.timestamp === coverage.timestamp &&
      coverage.ids.includes(message.id)) ||
    (message.placeholder && message.timestamp <= coverage.readAt)
  );
}

/** Whether a message is at or before the position of an unread base. */
function within(base: UnreadBase, id: string, timestamp: number): boolean {
  return (
    timestamp < base.timestamp ||
    (timestamp === base.timestamp && (base.ids?.includes(id) ?? true))
  );
}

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
      this.db.function('person_message', { deterministic: true }, (value) =>
        Number(isPersonMessage(decodeMessage(String(value)))),
      );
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

  private indexMessage(
    rowid: number,
    jid: string,
    timestamp: number,
    message: WAMessage,
  ): void {
    if (
      message.message == null ||
      (isMessageEdit(message) &&
        this.get<boolean>(
          'resolved-message-edit',
          encode(this.deletionKey(message.key)),
        ))
    )
      return;
    // An edit whose original is not stored is searchable by the content it carries.
    const orphan = this.orphanEdit(message);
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

  observeSdkMapping(id: string, value: unknown): void {
    // Baileys LIDMappingStore writes PN-user -> LID-user and LID-user_reverse -> PN-user.
    // Both directions are evidence, so stale/conflicting reverse entries remain visible.
    if (typeof value !== 'string') return;
    const [pn, lid] = id.endsWith('_reverse')
      ? [value, id.slice(0, -8)]
      : [id, value];
    this.observeMapping(
      `${pn}@s.whatsapp.net`,
      `${lid}@lid`,
      'baileys.key-store',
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

  private observeMessageIdentities(key: WAMessageKey): void {
    for (const [first, second] of [
      [key.remoteJid, key.remoteJidAlt],
      [key.participant, key.participantAlt],
    ]) {
      if (first && second) {
        if (isPn(first)) this.observeMapping(first, second, 'message-key');
        else if (isLid(first))
          this.observeMapping(second, first, 'message-key');
      }
    }
  }

  private resolveMapping(jid: string) {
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
      evidence.length === 0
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
      `${eitherHalf(
        (half) => `SELECT m.json,COALESCE(d.audit_json,m.json) AS original,
      m.timestamp AS timestamp,m.rowid AS position FROM messages m
      ${deletionJoin}
      WHERE m.jid=${half} AND ${notResolvedEdit}`,
      )} ORDER BY timestamp DESC,position DESC`,
    ).iterate(jid, this.knownPeer(jid))) {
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
    const rows = this.statement(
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
        -- A proven person is one candidate, under the JID that names it in chats.
        candidates(jid,observed,activity) AS (
          SELECT d.jid,c.jid IS NOT NULL,COALESCE(c.activity_timestamp,0)
          FROM direct d LEFT JOIN chats c ON c.jid=d.jid
          WHERE d.jid NOT IN (SELECT pn FROM known UNION ALL SELECT lid FROM known)
          UNION ALL
          SELECT CASE WHEN ${namedByLidSql(
            'k.lid',
            'l.jid',
            `p.jid IS NOT NULL AND NOT ${pnDeletedSql('k.pn', 'k.lid')}`,
          )} THEN k.lid ELSE k.pn END,
            p.jid IS NOT NULL OR l.jid IS NOT NULL,
            MAX(COALESCE(p.activity_timestamp,0),COALESCE(l.activity_timestamp,0))
          FROM known k LEFT JOIN chats p ON p.jid=k.pn LEFT JOIN chats l ON l.jid=k.lid
        )
        SELECT jid,observed FROM candidates
        WHERE contact_jid(jid)
        ORDER BY observed DESC,activity DESC,jid COLLATE BINARY ASC
        LIMIT $limit OFFSET $offset`,
    ).all({ text, phone, limit, offset });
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
      const joined = this.joined(jid);
      return [
        {
          jid,
          ...(joined ? { joined } : {}),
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
    this.dropCliRead(jid);
    // Announced and not stored yet: before or after the deletion, nobody knows.
    const announced = Number(
      this.statement(
        `SELECT MAX(CAST(json AS INTEGER)) AS at FROM values_store
          WHERE category='unstored-arrival' AND id>?1||' ' AND id<?1||'!'`,
      ).get(jid)?.at ?? 0,
    );
    this.statement(
      `DELETE FROM values_store WHERE category='unstored-arrival' AND id>?1||' ' AND id<?1||'!'`,
    ).run(jid);
    this.statement('DELETE FROM chats WHERE jid=?').run(jid);
    // A late receipt for a message from before the deletion reads nothing.
    // WhatsApp keeps one chat per person, under the LID: deleting it covers what
    // the PN half has by now.
    const through = Math.max(
      ...(isLid(jid) ? this.halves(jid) : [jid]).map((half) =>
        this.newestTimestamp(half),
      ),
    );
    if (through > 0) this.set('chat-deleted-through', jid, through);
    for (const [half, base] of this.unreadBases(jid)) {
      if (half !== jid && !isLid(jid)) continue;
      const timestamp = Math.max(through, announced, base?.timestamp ?? 0);
      if (timestamp > 0)
        this.set('unread-base', half, {
          total: 0,
          timestamp,
          at: timestamp * 1000 + 999,
          ...(announced > through ? { doubt: announced } : {}),
        } satisfies UnreadBase);
    }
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

  /** This JID, and the other half of the same person while that is proven. */
  private halves(jid: string): string[] {
    const peer = this.knownPeer(jid);
    return peer ? [jid, peer] : [jid];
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
    const peer = this.knownPeer(jid);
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
    const observed = chatOutput(this.chat(half)!);
    return field === 'unread'
      ? unreadView(observed, {}, this.unreadBasis(half)).unread
      : archiveView(observed.archived, {}, this.archiveBasis(half)).archived;
  }

  /** The half a mark goes to: WhatsApp gets one patch, citing that half's own keys. */
  activeHalf(jid: string): string {
    return this.conversation(jid)?.active ?? jid;
  }

  /**
   * The JID that names a proven person and both halves, when the other half has
   * a row or messages. Undefined when this JID is the whole conversation.
   */
  joined(jid: string): Joined | undefined {
    const peer = this.knownPeer(jid);
    if (!peer || !(this.chat(peer) || this.hasMessages(peer))) return undefined;
    const [lid, pn] = isLid(jid) ? [jid, peer] : [peer, jid];
    const named = this.statement(
      `SELECT ${namedByLidSql(
        '?2',
        '(SELECT jid FROM chats WHERE jid=?2)',
        `EXISTS (SELECT 1 FROM chats WHERE jid=?1) AND NOT ${pnDeletedSql('?1', '?2')}`,
      )} AS lid`,
    ).get(pn, lid);
    return { jid: Number(named?.lid) ? lid : pn, jids: [lid, pn] };
  }

  /** Where this half's last state change stands among all chats' changes; 0 before any. */
  private stateOrder(jid: string, field: keyof PendingChatState): number {
    return this.get<StateOrder>('state-order', jid)?.[field] ?? 0;
  }

  private markStateChange(jid: string, field: keyof PendingChatState): void {
    const next = (this.get<number>('state-order-last', 'all') ?? 0) + 1;
    this.set('state-order-last', 'all', next);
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
    const joined = this.joined(jid);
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
      ...this.unreadMessages(jid, conversation.unread, unread),
      latestIncoming: this.latestIncoming(jid),
      observedAt: Math.max(
        ...[...rows.values()].map((row) => Number(row.observed_at)),
      ),
      activity: {
        timestamp: activity.activity_timestamp,
        source: activity.activity_source,
      },
    };
  }

  /** `unreadMessages` of an unread chat; nothing when unknown or marked by hand. */
  private unreadMessages(
    jid: string,
    answering: string,
    {
      chat,
      output,
      pending,
    }: {
      chat: Chat;
      output: { unread: boolean | null };
      pending: PendingChatState;
    },
  ): { unreadMessages?: UnreadMessages } {
    if (
      !output.unread ||
      pending.unread ||
      chat.markedAsUnread === true ||
      chat.unreadCount === -1 ||
      this.unreadBasis(answering)
    )
      return {};
    const halves = this.halves(jid);
    const start = this.unreadBase(halves, answering);
    if (!start || this.get<UnreadMarker>('unread-marker', answering)) return {};
    const { half, base } = start;
    const later = new Set<string>();
    let atLeast = base.doubt !== undefined;
    const rows = this.statement(
      `SELECT m.id,m.timestamp,m.json,a.unavailable FROM messages m
        JOIN message_arrivals a ON a.jid=m.jid AND a.id=m.id
          AND a.participant=m.participant AND a.excluded=0
        WHERE m.jid IN (?1,?2) AND m.from_me=0 AND m.timestamp>=?3
          AND NOT EXISTS (SELECT 1 FROM message_deletions d WHERE d.jid=m.jid
            AND d.id=m.id AND d.from_me=0 AND d.participant=m.participant)`,
    ).iterate(halves[0]!, halves[1] ?? null, base.timestamp);
    for (const row of rows) {
      if (later.size === UNREAD_MESSAGES_LIMIT) {
        atLeast = true;
        break;
      }
      const id = String(row.id);
      if (within(base, id, Number(row.timestamp))) continue;
      const json = String(row.json);
      if (!row.unavailable && countsAsUnread(json)) later.add(id);
      // Whether WhatsApp Web counts these is not observed (web-parity.md).
      else if (row.unavailable || unreadWeight(decodeMessage(json)) === null)
        atLeast = true;
    }
    let count = base.total + later.size;
    if (base.total > 0) {
      const deleted = Number(
        this.statement(
          `SELECT COUNT(DISTINCT d.id) AS n FROM message_deletions d
            LEFT JOIN messages m ON m.jid=d.jid AND m.id=d.id AND m.from_me=0
              AND m.participant=d.participant
            WHERE d.jid IN (?1,?2) AND d.from_me=0 AND d.at>=?3
              AND (m.id IS NULL OR m.timestamp<=?4)`,
        ).get(halves[0]!, halves[1] ?? null, base.at, base.timestamp)?.n,
      );
      // Each may have been one of the total, or already read.
      if (deleted) atLeast = true;
      count -= deleted;
      // Whether the phone's total covers the other half is not proven.
      atLeast ||= halves.some(
        (other) => other !== half && this.unreadBefore(other, base.timestamp),
      );
    }
    // Nothing is provably left, though the chat is unread: unknown, not zero.
    if (count < 1) return {};
    atLeast ||= halves.some((one) =>
      this.missesUnread(one, one === answering ? chat : this.chat(one), base),
    );
    return {
      unreadMessages: {
        count,
        ...(atLeast ? { atLeast: true as const } : {}),
      },
    };
  }

  /** Whether this half, alone, had unread messages up to `timestamp`. */
  private unreadBefore(jid: string, timestamp: number): boolean {
    const base = this.get<UnreadBase>('unread-base', jid);
    if (!base) return chatOutput(this.chat(jid) ?? { id: jid }).unread === true;
    return (
      base.total > 0 ||
      this.statement(
        `SELECT m.id,m.timestamp FROM messages m
          JOIN message_arrivals a ON a.jid=m.jid AND a.id=m.id
            AND a.participant=m.participant AND a.excluded=0
          WHERE m.jid=? AND m.from_me=0 AND m.timestamp BETWEEN ? AND ?`,
      )
        .all(jid, base.timestamp, timestamp)
        .some((row) => !within(base, String(row.id), Number(row.timestamp)))
    );
  }

  /** Whether a message was announced or counted after `base` and never stored. */
  private missesUnread(
    jid: string,
    chat: Chat | null | undefined,
    base: UnreadBase,
  ): boolean {
    const frontier = this.get<CounterFrontier>('counter-frontier', jid);
    return (
      this.statement(
        `SELECT 1 FROM values_store WHERE category='unstored-arrival'
          AND id>?1||' ' AND id<?1||'!'
          AND (json='true' OR CAST(json AS INTEGER)>=?2) LIMIT 1`,
      ).get(jid, base.timestamp) !== undefined ||
      this.unstoredInState(jid, chat ?? {}).some(
        ({ id, timestamp }) =>
          timestamp === null || !within(base, id, timestamp),
      ) ||
      (frontier?.ids.some(
        (id) =>
          !within(base, id, frontier.timestamp) && !this.hasIncoming(jid, id),
      ) ??
        false)
    );
  }

  /** The base with the newest position in either half, else the newest learned. */
  private unreadBase(
    halves: readonly string[],
    answering = halves[0],
  ): { half: string; base: UnreadBase } | undefined {
    return halves
      .flatMap((half) => {
        const base = this.get<UnreadBase>('unread-base', half);
        return base ? [{ half, base }] : [];
      })
      .sort(
        (a, b) =>
          b.base.timestamp - a.base.timestamp ||
          b.base.at - a.base.at ||
          Number(b.half === answering) - Number(a.half === answering),
      )[0];
  }

  /** The newest counted incoming message of these chats, up to `until` (seconds). */
  private newestCounted(
    jids: readonly string[],
    until = Number.MAX_SAFE_INTEGER,
  ): { timestamp: number; ids: string[] } | null {
    const newest = { timestamp: 1, ids: [] as string[] };
    const add = (timestamp: number, ids: string[]): void => {
      if (timestamp > until || timestamp < newest.timestamp) return;
      if (timestamp > newest.timestamp) newest.ids = [];
      newest.timestamp = timestamp;
      newest.ids.push(...ids);
    };
    for (const jid of jids) {
      for (const row of this.statement(
        `SELECT m.id,m.timestamp FROM messages m
          JOIN message_arrivals a ON a.jid=m.jid AND a.id=m.id
            AND a.participant=m.participant AND a.excluded=0
          WHERE m.jid=? AND m.from_me=0 AND m.timestamp<=?
          ORDER BY m.timestamp DESC`,
      ).iterate(jid, until)) {
        if (Number(row.timestamp) < newest.timestamp) break;
        add(Number(row.timestamp), [String(row.id)]);
      }
      const frontier = this.get<CounterFrontier>('counter-frontier', jid);
      if (frontier) add(frontier.timestamp, frontier.ids);
    }
    return newest.ids.length ? newest : null;
  }

  /**
   * Restarts the number of unread messages from an observed zero, or from the
   * total of a history snapshot. An SDK `+1` is never a total.
   */
  private observeUnreadBase(
    jid: string,
    chat: ChatUpdate,
    source: 'history' | 'snapshot' | 'update' | 'buffered',
  ): void {
    if (source === 'history') this.observeUnreadTotal(jid, chat);
    if (source === 'history' || chat.unreadCount !== 0) return;
    // A read synced from another device reads up to its own time.
    const action =
      source === 'update'
        ? this.get<{ read?: boolean; timestamp?: number }>(
            'chat-read-action',
            jid,
          )
        : undefined;
    const now = Date.now();
    const synced = action?.read ? action.timestamp : undefined;
    const at = Math.min(synced ?? now, now);
    const until = Math.floor(at / 1000);
    const newest = this.newestCounted(
      this.halves(jid),
      synced === undefined ? undefined : until,
    );
    // What arrives late from before a synced read was read too.
    const read: { timestamp: number; ids?: string[] } =
      synced === undefined && newest ? newest : { timestamp: until };
    for (const [half, current] of this.unreadBases(jid)) {
      // The base already speaks for a later moment than this read.
      if (synced !== undefined && current && at <= current.at) continue;
      // A zero reads at least what was already read, or was in the total.
      const { timestamp, ids } =
        current && current.timestamp > read.timestamp ? current : read;
      // Receipts may not reach the end of a total or of an earlier doubt. A
      // message of a synced read's very second may be newer than the read.
      const from = current?.total ? current.timestamp : current?.doubt;
      const doubt =
        synced !== undefined
          ? newest?.timestamp === until
            ? until
            : undefined
          : source !== 'update' && from !== undefined && from > read.timestamp
            ? from
            : undefined;
      this.set('unread-base', half, {
        total: 0,
        timestamp,
        ...(ids ? { ids } : {}),
        // Receipts have already recorded when they read.
        at: source !== 'update' && current && !current.total ? current.at : at,
        ...(doubt === undefined ? {} : { doubt }),
      } satisfies UnreadBase);
    }
  }

  /** This half, with its base if any, then the other half if it has a base. */
  private unreadBases(jid: string): [string, UnreadBase | undefined][] {
    return this.halves(jid).flatMap((half) => {
      const base = this.get<UnreadBase>('unread-base', half);
      return base || half === jid ? [[half, base]] : [];
    });
  }

  /**
   * The phone's total in a history snapshot. A chunk does not say when it was
   * made: only its newest message proves that it is later than something else,
   * so one that is not provably later never undoes a known read.
   */
  private observeUnreadTotal(jid: string, chat: ChatUpdate): void {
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
    const newest = this.newestCounted([jid], position || undefined);
    const timestamp = position || (newest?.timestamp ?? 0);
    let at = timestamp * 1000;
    for (const [half, base] of this.unreadBases(jid)) {
      if (!base) continue;
      if (base.total === 0 && base.at >= at) {
        // Whenever it was, nothing was unread up to there.
        if (total > 0 || base.timestamp >= timestamp) return;
        at = base.at;
      }
      if (half !== jid || base.timestamp < timestamp) continue;
      // The same total again, or two for one moment: the lower one is safe.
      if (base.timestamp === timestamp && total !== base.total)
        this.set('unread-base', jid, {
          ...base,
          total: Math.min(total, base.total),
          doubt: timestamp,
        } satisfies UnreadBase);
      return;
    }
    // A message of that second the chunk may have been made without.
    const apart =
      newest?.timestamp === timestamp &&
      newest.ids.some((id) => !messages.some(({ key }) => key?.id === id));
    this.set('unread-base', jid, {
      total,
      timestamp,
      at,
      ...(position && !apart ? {} : { doubt: timestamp }),
    } satisfies UnreadBase);
    for (const { readAt } of this.get<OrphanReceipt[]>(
      'own-read-orphans',
      jid,
    ) ?? [])
      this.advanceUnknownRead(jid, readAt);
  }

  /**
   * Moves the read point of the person to a message this account read, never
   * backwards. `at` is when it was read.
   */
  private advanceReadPoint(
    jid: string,
    read: { timestamp: number; ids: string[] },
    at: number,
  ): void {
    for (const [half, current] of this.unreadBases(jid)) {
      const { timestamp } = read;
      let { ids } = read;
      // What a read must reach: the end of a total whose messages may not all
      // be stored, or of an earlier doubt.
      const from = current?.total ? current.timestamp : current?.doubt;
      if (current?.total) {
        // Read before the newest message of the total: already out of it.
        if (at < current.at) continue;
      } else if (current) {
        if (timestamp < current.timestamp) continue;
        if (timestamp === current.timestamp) {
          if (!current.ids) continue;
          ids = [...new Set([...current.ids, ...ids])];
        }
      }
      this.set('unread-base', half, {
        total: 0,
        timestamp,
        ids,
        at: Math.max(at, current?.at ?? 0),
        ...(from !== undefined && from > timestamp ? { doubt: from } : {}),
      } satisfies UnreadBase);
    }
  }

  /**
   * A receipt for a message that is not stored: only what came after the read
   * time is surely unread.
   */
  private advanceUnknownRead(jid: string, readAt: number): void {
    const at = readAt * 1000 + 999;
    for (const [half, current] of this.unreadBases(jid))
      if (
        current &&
        (current.total ? at >= current.at : readAt > current.timestamp)
      )
        this.set('unread-base', half, {
          total: 0,
          timestamp: readAt,
          at: Math.max(at, current.at),
          doubt: Math.max(
            readAt,
            current.total ? current.timestamp : (current.doubt ?? 0),
          ),
        } satisfies UnreadBase);
  }

  /**
   * A live message announced after the base was learned, yet older than it, may
   * be unread and is not counted: the number becomes a lower bound.
   */
  private doubtLateArrival(message: WAMessage): void {
    const { remoteJid: jid, id } = message.key;
    if (!jid || !id) return;
    const timestamp = activityTimestamp(message.messageTimestamp);
    const coverage = this.get<OwnReadCoverage>('own-read', jid);
    if (
      coverage &&
      timestamp !== null &&
      covers(coverage, { id, timestamp, placeholder: false })
    )
      return;
    // Either half may answer alone after a conflict.
    for (const [half, base] of this.unreadBases(jid))
      if (base && (timestamp === null || within(base, id, timestamp)))
        this.set('unread-base', half, {
          ...base,
          doubt: Math.max(
            timestamp ?? Math.floor(Date.now() / 1000),
            base.timestamp + 1,
            base.doubt ?? 0,
          ),
        } satisfies UnreadBase);
  }

  /**
   * One-off, when the runtime starts: gives chats of older builds a base from
   * what is stored. A positive count is a history total only when nothing in the
   * journal could have counted it: older builds stored sums of increments too,
   * and an increment inside a history chunk leaves a 1. Whatever cannot be put
   * in order is a lower bound.
   */
  seedUnreadBases(): void {
    const marker = 'unread-bases';
    if (this.get<unknown>('store-repair', marker) !== undefined) return;
    this.transaction(() => {
      const chunkAt = Number(
        this.statement(
          `SELECT MAX(at) AS at FROM events
            WHERE kind='history-chunk' AND json_extract(json,'$.chats')>0`,
        ).get()?.at ?? 0,
      );
      const counted = new Set<string>();
      const readAt = new Map<string, number>();
      for (const row of this.statement(
        `SELECT json_extract(c.value,'$.id') AS jid,
            json_extract(c.value,'$.unreadCount') AS count,MAX(e.at) AS at
          FROM events e,json_each(e.json) c
          WHERE e.kind IN ('chats.update','chats.upsert') AND (e.kind='chats.upsert'
            OR json_type(c.value,'$.unreadCount')='integer')
          GROUP BY 1,2`,
      ).iterate()) {
        counted.add(String(row.jid));
        if (row.count === 0) readAt.set(String(row.jid), Number(row.at));
      }
      // This CLI's own reads: a later message ends them, not what they read.
      for (const row of this.statement(
        `SELECT json_extract(json,'$.jid') AS jid,
            MAX(json_extract(json,'$.at')) AS at FROM events
          WHERE kind='chat-read-effective' GROUP BY 1`,
      ).iterate())
        readAt.set(
          String(row.jid),
          Math.max(Number(row.at), readAt.get(String(row.jid)) ?? 0),
        );
      // Older builds kept no time for these; the next read covers them.
      this.statement(
        `UPDATE values_store SET json=? WHERE category='unstored-arrival' AND json='true'`,
      ).run(String(Math.floor(Date.now() / 1000)));
      const seeded = { read: 0, total: 0, atLeast: 0 };
      for (const row of this.statement(
        'SELECT jid,json,activity_timestamp FROM chats',
      ).all()) {
        const jid = String(row.jid);
        if (this.get('unread-base', jid)) continue;
        const base = this.olderUnreadBase(
          jid,
          decode<Chat>(String(row.json)),
          Number(row.activity_timestamp ?? 0),
          { chunkAt, readAt, counted: counted.has(jid) },
        );
        if (!base) continue;
        this.set('unread-base', jid, base);
        seeded[
          base.doubt !== undefined ? 'atLeast' : base.total ? 'total' : 'read'
        ]++;
      }
      // A deleted chat has no row, and its next message starts from there.
      for (const jid of this.ids('chat-deleted-through')) {
        if (this.get('unread-base', jid)) continue;
        const timestamp = this.get<number>('chat-deleted-through', jid)!;
        this.set('unread-base', jid, {
          total: 0,
          timestamp,
          at: timestamp * 1000 + 999,
        } satisfies UnreadBase);
        seeded.read++;
      }
      this.event('unread-bases-seeded', seeded);
      this.set('store-repair', marker, { at: Date.now(), ...seeded });
    });
  }

  /**
   * How far the person was read, or their chat deleted, as an older build
   * recorded it. Only a receipt names its message; for the others, what came
   * after that time is surely unread. `at` is the latest of all of them.
   */
  private lastOlderRead(
    jid: string,
    journaled: ReadonlyMap<string, number>,
  ): Omit<UnreadBase, 'total'> | undefined {
    const reads = this.halves(jid).flatMap(
      (half): Omit<UnreadBase, 'total'>[] => {
        const coverage = this.get<OwnReadCoverage>('own-read', half);
        const times = [
          journaled.get(half) ?? 0,
          (this.get<number>('chat-deleted-through', half) ?? 0) * 1000,
          ...(this.get<OrphanReceipt[]>('own-read-orphans', half) ?? []).map(
            ({ readAt }) => readAt * 1000 + 999,
          ),
        ].filter((at) => at > 0);
        return [
          ...(coverage
            ? [
                {
                  timestamp: coverage.timestamp,
                  ids: coverage.ids,
                  at: coverage.readAt * 1000 + 999,
                },
              ]
            : []),
          ...times.map((at) => {
            const timestamp = Math.floor(at / 1000);
            return { timestamp, at, doubt: timestamp };
          }),
        ];
      },
    );
    const furthest = reads.sort((a, b) => b.timestamp - a.timestamp)[0];
    return (
      furthest && { ...furthest, at: Math.max(...reads.map(({ at }) => at)) }
    );
  }

  /** What a chat row of an older build proves about its unread messages. */
  private olderUnreadBase(
    jid: string,
    chat: Chat,
    activity: number,
    journal: {
      chunkAt: number;
      readAt: ReadonlyMap<string, number>;
      counted: boolean;
    },
  ): UnreadBase | undefined {
    const read = this.get<CliRead>('cli-read', jid);
    if (read?.accepted)
      return {
        total: 0,
        timestamp: read.timestamp,
        ids: read.ids,
        at: read.accepted.at,
      };
    const { unread } = chatOutput(chat);
    if (unread === null) return undefined;
    const newest = this.newestCounted([jid]);
    const timestamp = Math.max(newest?.timestamp ?? 0, activity);
    const at = timestamp * 1000;
    const peerUnread = this.halves(jid).some(
      (half) =>
        half !== jid && chatOutput(this.chat(half) ?? { id: half }).unread,
    );
    if (!unread)
      return timestamp > 0
        ? {
            total: 0,
            timestamp,
            ...(newest?.timestamp === timestamp ? { ids: newest.ids } : {}),
            at,
            ...(peerUnread ? { doubt: timestamp } : {}),
          }
        : undefined;
    const count =
      isUnreadCount(chat.unreadCount) && chat.unreadCount > 0
        ? chat.unreadCount
        : 0;
    const total = count > 1 && journal.chunkAt > 0 && !journal.counted;
    const last = this.lastOlderRead(jid, journal.readAt);
    // Read before the newest message of a total: already out of it.
    if (last && !(total && last.at < at)) {
      const halves = this.halves(jid);
      const left = Number(
        this.statement(
          `SELECT COUNT(*) AS n FROM messages m
            JOIN message_arrivals a ON a.jid=m.jid AND a.id=m.id
              AND a.participant=m.participant AND a.excluded=0
            WHERE m.jid IN (?,?) AND m.from_me=0 AND m.timestamp>=?`,
        ).get(halves[0]!, halves[1] ?? null, last.timestamp)?.n,
      );
      // A later chunk may have brought a smaller count than what is stored.
      if (journal.chunkAt <= last.at || !count || left <= count)
        return {
          total: 0,
          ...last,
          // The rest of a total may not be stored.
          ...(total || last.timestamp * 1000 <= journal.chunkAt
            ? { doubt: Math.max(timestamp, last.timestamp) }
            : {}),
        };
    }
    if (!count) return undefined;
    return {
      total: count,
      timestamp,
      at,
      ...(total &&
      timestamp > 0 &&
      this.unavailableIncoming(jid, 1).messages.length === 0
        ? {}
        : { doubt: timestamp }),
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

  /** The other half of a PN/LID pair while its mapping is known, else null. */
  private knownPeer(jid: string): string | null {
    if (!isPn(jid) && !isLid(jid)) return null;
    const { status, pn, lid } = this.resolveMapping(jid);
    if (status !== 'known') return null;
    return isPn(jid) ? lid : pn;
  }

  private hasMessages(jid: string): boolean {
    return (
      this.statement(
        `SELECT 1 FROM messages m WHERE m.jid=? AND ${notResolvedEdit} LIMIT 1`,
      ).get(jid) !== undefined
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
    const { status, pn, lid } = this.resolveMapping(jid);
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
      hasMessages: this.hasMessages(peer),
      activity: row
        ? { timestamp: row.activity_timestamp, source: row.activity_source }
        : null,
      unread: view?.unread ?? null,
      ...(view?.unreadBasis ? { unreadBasis: view.unreadBasis } : {}),
      archived: view?.archived ?? null,
      ...(view?.archivedBasis ? { archivedBasis: view.archivedBasis } : {}),
      latestIncoming: this.latestIncoming(peer),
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
      this.unstoredInState(jid).length > 0 ||
      this.get<CounterFrontier>('counter-frontier', jid)?.ids.some(
        (id) => !this.hasIncoming(jid, id),
      ) ||
      this.statement(
        'SELECT json FROM messages WHERE jid=? AND from_me=0 AND timestamp<=0',
      )
        .all(jid)
        .some(({ json }) =>
          unreadWeight(this.visibleMessage(decodeMessage(String(json)))),
        ) ||
      this.unstoredInPeer(jid, timestamp);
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
   * Whether the person's other half knows of an incoming message from the
   * range's boundary on that was never stored. Older ones say nothing: that
   * part of the conversation ended before this one.
   */
  private unstoredInPeer(jid: string, from: number): boolean {
    const peer = this.knownPeer(jid);
    if (!peer) return false;
    const frontier = this.get<CounterFrontier>('counter-frontier', peer);
    return (
      this.statement(
        `SELECT 1 FROM values_store WHERE category='unstored-arrival'
          AND id>?1||' ' AND id<?1||'!' LIMIT 1`,
      ).get(peer) !== undefined ||
      this.unstoredInState(peer).some(
        ({ timestamp }) => timestamp !== null && timestamp >= from,
      ) ||
      (frontier !== undefined &&
        frontier.timestamp >= from &&
        frontier.ids.some((id) => !this.hasIncoming(peer, id)))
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
    // The range names one half; the accepted read answers for the person.
    const newest = this.newestCounted(this.halves(jid));
    this.advanceReadPoint(
      jid,
      newest && newest.timestamp > read.timestamp ? newest : read,
      accepted.at,
    );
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

  /**
   * Whether a message was outside the range this CLI's `read` sent. Incoming:
   * any counted one first stored (or first readable) after it, whatever its
   * timestamp, unless the own device read it. Own: only until the response, as
   * WhatsApp Web discards a range that misses one of its own newest messages.
   */
  private outsideRead(read: CliRead, message: WAMessage): boolean {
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
    const coverage = this.get<OwnReadCoverage>('own-read', jid);
    if (
      coverage &&
      covers(coverage, { id, timestamp, placeholder: weight === 'placeholder' })
    )
      return false;
    const arrival = this.statement(
      'SELECT sequence FROM message_arrivals WHERE jid=? AND id=? AND participant=?',
    ).get(jid, id, participant ?? '')?.sequence;
    return (
      arrival === undefined ||
      Number(arrival) > read.arrival ||
      timestamp > read.timestamp ||
      (timestamp === read.timestamp && !read.ids.includes(id))
    );
  }

  private checkCliRead(message: WAMessage): void {
    const jid = message.key.remoteJid;
    if (!jid) return;
    // A read answers for the whole person, whichever half the message is in.
    for (const half of this.halves(jid)) {
      const read = this.get<CliRead>('cli-read', half);
      if (read && this.outsideRead(read, message)) this.dropCliRead(half);
    }
  }

  /**
   * Messages as the SDK announces them, before its buffer can hold them back:
   * a chat must not count as read meanwhile, or after a stop that loses them.
   */
  announceMessages(messages: readonly WAMessage[], live = false): void {
    for (const message of messages) {
      const { remoteJid: jid, id, fromMe } = message.key ?? {};
      if (!jid || !id || this.isFailedReplay(message)) continue;
      if (
        fromMe === false &&
        unreadWeight(message) &&
        !this.hasIncoming(jid, id)
      ) {
        // Kept on disk until stored: the SDK acknowledges a message before its
        // buffer delivers it, so one lost in a stop may never come again.
        this.set(
          'unstored-arrival',
          `${jid} ${id}`,
          activityTimestamp(message.messageTimestamp) ??
            Math.floor(Date.now() / 1000),
        );
        if (live) this.doubtLateArrival(message);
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
      const candidates = this.acceptedIntents('archived');
      const newest = candidates.length
        ? this.newestArchiveEvidence()
        : new Map<string, number>();
      for (const { jid, intent, response } of candidates) {
        if (
          intent.superseded ||
          !this.chat(jid) ||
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

  /** Pending intents on one field whose stored response is version-matched. */
  private acceptedIntents(field: keyof PendingChatState) {
    const kind = field === 'archived' ? 'archive' : 'mark-read';
    return this.ids('pending-chat').flatMap((jid) => {
      const intent = this.get<PendingChatState>('pending-chat', jid)?.[field];
      if (!intent) return [];
      const request = this.request(intent.key);
      const response = request?.appStateResponse;
      return request?.operation.kind === kind &&
        response?.status === 'version-matched'
        ? [{ jid, intent, response }]
        : [];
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
    return [jid, ...this.everLinked(jid)].some(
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
        this.halves(jid)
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
    const chat = this.chat(jid);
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
    if (source === 'update' && this.coveredIncrement(chat)) {
      // The own device already read these messages: not a new unread one.
      chat = { ...chat };
      delete chat.unreadCount;
    }
    const previous = this.chat(jid);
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
          ? this.knownPeer(jid)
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
        if (stateChange('unread')) this.observeUnreadBase(jid, chat, source);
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
    const newest = this.newestIncomingTimestamp(jid);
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
   * An SDK increment whose messages the own device already read: content
   * arriving late for a covered placeholder, or an out-of-order delivery.
   */
  private coveredIncrement(chat: ChatUpdate): boolean {
    if (
      !chat.id ||
      !isUnreadCount(chat.unreadCount) ||
      chat.unreadCount <= 0 ||
      chat.markedAsUnread !== undefined
    )
      return false;
    const coverage = this.get<OwnReadCoverage>('own-read', chat.id);
    const incoming = incrementMessages(chat);
    if (!coverage || !incoming.length) return false;
    return incoming.every((message) => {
      const stored = this.statement(
        'SELECT json FROM messages WHERE jid=? AND id=? AND from_me=0',
      ).all(chat.id!, message.id);
      const placeholder =
        stored.length === 1 &&
        unreadWeight(
          this.visibleMessage(decodeMessage(String(stored[0]!.json))),
        ) === 'placeholder';
      return covers(coverage, { ...message, placeholder });
    });
  }

  /**
   * Counted incoming messages at or after `from`: stored rows, and the newest
   * message an SDK increment carried even if its upsert was never stored.
   */
  private unreadCandidates(jid: string, from: number): UnreadCandidate[] {
    const found = new Map<string, UnreadCandidate>();
    for (const row of this.statement(
      'SELECT id,timestamp,json FROM messages WHERE jid=? AND from_me=0 AND timestamp>=?',
    ).all(jid, from)) {
      const weight = unreadWeight(
        this.visibleMessage(decodeMessage(String(row.json))),
      );
      if (weight)
        found.set(String(row.id), {
          id: String(row.id),
          timestamp: Number(row.timestamp),
          placeholder: weight === 'placeholder',
        });
    }
    const frontier = this.get<CounterFrontier>('counter-frontier', jid);
    if (frontier && frontier.timestamp >= from)
      for (const id of frontier.ids)
        if (!found.has(id))
          found.set(id, {
            id,
            timestamp: frontier.timestamp,
            // Its increment counted it; a deletion since makes it unavailable.
            placeholder: this.incomingDeleted(jid, id),
          });
    return [...found.values()];
  }

  private incomingDeleted(jid: string, id: string): boolean {
    return !!this.statement(
      'SELECT 1 FROM message_deletions WHERE jid=? AND id=? AND from_me=0',
    ).get(jid, id);
  }

  private newestIncomingTimestamp(jid: string): number | null {
    const frontier = this.get<CounterFrontier>('counter-frontier', jid);
    for (const row of this.statement(
      'SELECT timestamp,json FROM messages WHERE jid=? AND from_me=0 AND timestamp>? ORDER BY timestamp DESC',
    ).iterate(jid, frontier?.timestamp ?? 0))
      if (
        unreadWeight(this.visibleMessage(decodeMessage(String(row.json)))) ===
        'message'
      )
        return Number(row.timestamp);
    return frontier?.timestamp ?? null;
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
    const stored = this.storedHalf(key);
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
      this.advanceUnknownRead(jid, readAt);
      return;
    }
    // One message per ID in a chat; an ambiguous group ID proves nothing.
    if (rows.length !== 1) return;
    const row = rows[0]!;
    const timestamp = Number(row.timestamp);
    if (
      timestamp <= 0 ||
      readAt < timestamp ||
      timestamp <= (this.get<number>('chat-deleted-through', jid) ?? 0) ||
      // A deleted row no longer looks like a person's message; the increment
      // that counted it proves it was one.
      !(
        isIncomingUserMessage(decodeMessage(String(row.json))) ||
        (this.get<CounterFrontier>('counter-frontier', jid)?.ids.includes(
          key.id,
        ) &&
          this.incomingDeleted(jid, key.id))
      )
    )
      return;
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
    // To the end of that second: a receipt has no milliseconds.
    this.advanceReadPoint(jid, coverage, readAt * 1000 + 999);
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
    const message = this.message(key);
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
    if (!this.chat(jid)) return;
    // A person is read by the newest incoming message of both halves.
    for (const half of this.halves(jid)) {
      const read =
        half === jid ? undefined : this.get<OwnReadCoverage>('own-read', half);
      if (
        this.unreadCandidates(half, coverage.timestamp).some(
          (candidate) =>
            !covers(coverage, candidate) && !(read && covers(read, candidate)),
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
      chatOutput(this.chat(answering)!).unread &&
      Number(
        this.statement('SELECT activity_timestamp FROM chats WHERE jid=?').get(
          answering,
        )?.activity_timestamp ?? 0,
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
          chatOutput(this.chat(half)!).unread === false &&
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
      const receipts = this.journaledOwnReads(me);
      const doubts = this.unreadDoubts(receipts);
      const counts = { read: 0, skipped: 0 };
      for (const [jid, reads] of receipts) {
        const after = doubts.get(jid);
        for (const { sequence, key, readAt } of reads)
          if (after !== undefined && sequence > after)
            this.observeOwnReadReceipt(key, readAt);
        if (chatOutput(this.chat(jid)!).unread === false) counts.read++;
        else counts.skipped++;
      }
      if (receipts.size) this.event('own-read-receipts-repaired', counts);
      this.set('store-repair', marker, { at: Date.now(), ...counts });
    });
  }

  /**
   * Journaled own read receipts, in order, for stored messages of the chats that
   * are unread now, without a pending `read`/`unread`. A history chunk can carry
   * a newer unread count and journals no JIDs, so a receipt from before the last
   * one counts only if the chat was not observed since the receipt.
   */
  private journaledOwnReads(
    me: Pick<Contact, 'id' | 'lid'>,
  ): Map<string, JournaledRead[]> {
    const unread = new Map(
      this.statement(
        `SELECT jid,observed_at FROM chats WHERE ${chatUnreadSql('json')}=1`,
      )
        .all()
        .map((row) => [String(row.jid), Number(row.observed_at)] as const)
        .filter(
          ([jid]) => !this.get<PendingChatState>('pending-chat', jid)?.unread,
        ),
    );
    const reads = new Map<string, JournaledRead[]>();
    if (!unread.size) return reads;
    const chunk = Number(
      this.statement(
        `SELECT MAX(sequence) AS sequence FROM events
          WHERE kind='history-chunk' AND json_extract(json,'$.chats')>0`,
      ).get()?.sequence ?? 0,
    );
    for (const row of this.statement(
      `SELECT e.sequence,e.at,r.value AS json FROM events e,json_each(e.json) r
        WHERE e.kind='participant-receipts'
        AND json_extract(r.value,'$.receipt.readTimestamp') IS NOT NULL
        AND json_extract(r.value,'$.key.remoteJid') IN (SELECT value FROM json_each(?))
        ORDER BY e.sequence`,
    ).iterate(JSON.stringify([...unread.keys()]))) {
      const read = ownRead(me, decode(String(row.json)));
      const jid = read?.key.remoteJid;
      if (!read || !jid || !read.key.id || !this.hasIncoming(jid, read.key.id))
        continue;
      const list = reads.get(jid) ?? [];
      const sequence = Number(row.sequence);
      if (sequence > chunk || unread.get(jid)! < Number(row.at))
        list.push({ sequence, ...read });
      reads.set(jid, list);
    }
    return reads;
  }

  private hasIncoming(jid: string, id: string): boolean {
    return (
      this.statement(
        'SELECT 1 FROM messages WHERE jid=? AND id=? AND from_me=0 LIMIT 1',
      ).get(jid, id) !== undefined
    );
  }

  /** The incoming messages an SDK increment carried that were never stored. */
  private unstoredMessages(
    jid: string,
    { messages }: ChatUpdate,
  ): UnstoredMessage[] {
    return (messages ?? []).flatMap(({ message }) =>
      message?.key?.id &&
      message.key.fromMe === false &&
      !this.hasIncoming(jid, message.key.id)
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
  private unstoredInState(
    jid: string,
    chat: ChatUpdate = this.chat(jid) ?? {},
  ): UnstoredMessage[] {
    const unpaired = this.get<UnstoredMessage[]>('unpaired-upserts', jid) ?? [];
    return [
      ...unpaired.filter(({ id }) => !this.hasIncoming(jid, id)),
      ...this.unstoredMessages(jid, chat),
    ];
  }

  /**
   * For each chat, the last journal sequence of anything that made it unread:
   * only a later own receipt can have read it. No entry when the chat must stay
   * unread whatever its receipts say. Markers and deletions also count on a JID
   * ever mapped to the chat, which can be the same conversation.
   */
  private unreadDoubts(
    receipts: ReadonlyMap<string, readonly JournaledRead[]>,
  ): Map<string, number> {
    if (!receipts.size) return new Map();
    const chunkAt = Number(
      this.statement(
        `SELECT MAX(at) AS at FROM events
          WHERE kind='history-chunk' AND json_extract(json,'$.chats')>0`,
      ).get()?.at ?? 0,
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
      const state = this.chat(jid);
      if (
        state?.markedAsUnread === true ||
        state?.unreadCount === -1 ||
        this.get<unknown>('unread-marker', jid) ||
        this.get<unknown>('manual-unread-marker', jid)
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

    for (const row of this.statement(
      `SELECT e.sequence,e.at,e.kind,c.value AS json FROM events e,json_each(e.json) c
        WHERE e.kind IN ('chats.update','chats.upsert')
        AND json_extract(c.value,'$.id') IN (SELECT value FROM json_each(?))`,
    ).iterate(watched)) {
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
    for (const row of this.statement(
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
    ).all(watched))
      reset(String(row.jid), Number(row.sequence), Number(row.at));
    // This CLI's own `unread`: dated by the server's response, as its marker is.
    for (const row of this.statement(
      `SELECT json_extract(json,'$.operation.jid') AS jid,
        json_extract(json,'$.appStateResponse.receivedAt') AS at FROM requests
        WHERE json_extract(json,'$.operation.kind')='mark-read'
        AND json_extract(json,'$.operation.value')=0
        AND json_extract(json,'$.operation.jid') IN (SELECT value FROM json_each(?))`,
    ).all(watched))
      reset(String(row.jid), 0, row.at === null ? null : Number(row.at));
    return new Map(
      chats
        .filter(({ blocked }) => !blocked)
        .map(({ jid, after }) => [jid, after]),
    );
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
      const candidates = this.acceptedIntents('unread').filter(
        ({ intent }) => !intent.value,
      );
      const ranges = this.journaledReadRanges(candidates);
      const doubts = this.acceptedReadDoubts(candidates, ranges);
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

  /** The range each `read` sent, from the SDK's local echo of its patch. */
  private journaledReadRanges(
    candidates: readonly { intent: { key: string } }[],
  ): Map<string, { lastMessageTimestamp: number; ids: string[] }> {
    if (!candidates.length) return new Map();
    return new Map(
      this.statement(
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
  private acceptedReadDoubts(
    candidates: ReturnType<Store['acceptedIntents']>,
    ranges: ReadonlyMap<
      string,
      { lastMessageTimestamp: number; ids: string[] }
    >,
  ): Map<string, string> {
    const doubts = new Map<string, string>();
    if (!candidates.length) return doubts;
    const attempts = new Map(
      this.statement(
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
      if (intent.superseded || !this.chat(jid) || !attempt || !range) {
        doubts.set(
          jid,
          intent.superseded
            ? 'linked-chat-observed'
            : !this.chat(jid)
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
    for (const row of this.statement(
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
    ).all(first, watched))
      after(String(row.jid), Number(row.sequence), String(row.reason));
    for (const row of this.statement(
      `SELECT e.sequence,c.value AS json FROM events e,json_each(e.json) c
        WHERE e.kind='chats.update'
        AND json_extract(c.value,'$.id') IN (SELECT value FROM json_each(?))`,
    ).iterate(watched)) {
      const update = decode<ChatUpdate>(String(row.json));
      const jid = update.id!;
      if (chatOutput(update).unread)
        after(jid, Number(row.sequence), 'unread-count');
      if (own.has(jid) && this.unstoredMessages(jid, update).length)
        doubt(jid, 'unknown-message');
    }

    // Incoming messages delivered after the intent, or given content after it
    // (an update without a status), whatever their timestamp.
    for (const row of this.statement(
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
    ).all(first, watched)) {
      const jid = String(row.jid);
      const stored = this.statement(
        'SELECT json FROM messages WHERE jid=? AND id=? AND from_me=0',
      ).all(jid, String(row.id));
      if (
        !stored.length ||
        stored.some(({ json }) =>
          unreadWeight(this.visibleMessage(decodeMessage(String(json)))),
        )
      )
        after(jid, Number(row.sequence), 'message-after');
    }

    // History sync journals no message keys: once a chunk came after an intent,
    // only a message journaled before that intent was certainly stored by then.
    const chunk = Number(
      this.statement(
        `SELECT MAX(sequence) AS sequence FROM events
          WHERE kind='history-chunk' AND json_extract(json,'$.messages')>0`,
      ).get()?.sequence ?? 0,
    );
    const known = new Map<string, number>();
    if (chunk > first)
      for (const row of this.statement(
        `SELECT json_extract(k.value,'$.remoteJid') AS jid,json_extract(k.value,'$.id') AS id,
          MIN(sequence) AS sequence FROM events e,json_each(e.json,'$.keys') k
          WHERE kind='messages.upsert'
          AND json_extract(k.value,'$.remoteJid') IN (SELECT value FROM json_each(?))
          GROUP BY 1,2`,
      ).all(JSON.stringify([...own.keys()])))
        known.set(`${row.jid} ${row.id}`, Number(row.sequence));

    for (const { jid, attempt, range, response, linked } of reads) {
      if (doubts.has(jid)) continue;
      for (const id of [jid, ...linked])
        if (
          this.get<unknown>('unread-marker', id) ||
          this.get<unknown>('manual-unread-marker', id)
        )
          doubt(jid, 'unread-marker');
      // The linked chat's own messages are outside this chat's range.
      for (const id of linked) {
        const state = this.chat(id);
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
        this.statement(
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
      this.statement('SELECT observed_at FROM chats WHERE jid=?').get(jid)
        ?.observed_at ?? 0,
    );
  }

  /** Every JID ever mapped to this one, also after a conflict. */
  private everLinked(jid: string): string[] {
    return this.statement(
      'SELECT lid AS jid FROM identity_mappings WHERE pn=?1 UNION SELECT pn FROM identity_mappings WHERE lid=?1',
    )
      .all(jid)
      .map((row) => String(row.jid));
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
          ? { contact: this.contactSummary(jid) }
          : {}),
        ...(include.includes('last-message')
          ? { lastMessage: this.lastMessage(jid) }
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
          ? this.message(message.key)
          : undefined;
      const arrival =
        source !== undefined &&
        (!stored ||
          !unreadWeight(stored) ||
          activityTimestamp(stored.messageTimestamp) !==
            activityTimestamp(message.messageTimestamp));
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

  private isFailedReplay(message: proto.IWebMessageInfo): boolean {
    if (
      !message.key ||
      message.messageStubType !== proto.WebMessageInfo.StubType.CIPHERTEXT ||
      getContentType(normalizeMessageContent(message.message))
    )
      return false;
    const previous = this.message(message.key);
    return (
      // UNKNOWN (0) is no stub, as in the classification.
      !previous?.messageStubType &&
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
      this.get('message-edit-version', encode(this.deletionKey(message.key)))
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
      !this.deletion(message.key)
    ) {
      // The all:true event carries no server time/range. A late old/undated arrival is uncertain.
      this.markDeleted(message.key, 'chat-delete-boundary', barrier);
    }
    // A deletion names the author; this history copy carries it only on the message.
    const author = fromMe || participant ? null : messageParticipant(message);
    const authored =
      author && !this.deletion(message.key)
        ? this.deletion({ ...message.key, participant: author })
        : undefined;
    if (authored?.source)
      this.redactStored(
        message.key,
        authored.source,
        authored.observedAt ?? Date.now(),
      );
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
    if (!fromMe) {
      this.recordArrival(jid, id, participantSlot, level);
      this.set('unstored-arrival', `${jid} ${id}`, null);
    }
    this.checkCliRead(merged);
    if (previousRow)
      this.statement('DELETE FROM message_text WHERE message_rowid=?').run(
        Number(previousRow.rowid),
      );
    this.indexMessage(Number(inserted.lastInsertRowid), jid, timestamp, merged);
    // Seeing a message proves the conversation exists, not its archive/read state.
    if (chatObserved) this.observeChatExistence(jid);
    if (chatObserved)
      this.observeActivity(
        jid,
        message.messageTimestamp,
        'message.messageTimestamp',
      );
    // Rewriting an edited body re-reads the original's stored key: no new identity evidence.
    if (!applyingEdit) this.observeMessageIdentities(message.key);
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
    // After the receipt, which may establish the chat.
    if (fromMe && !chatObserved) this.observeOwnSendActivity(message.key);
  }

  /** The send requests, reactions aside, whose message this is. */
  private sendRequests(jid: string, id: string): RequestRecord[] {
    return this.statement(
      "SELECT json FROM requests WHERE json_extract(json,'$.messageId')=?",
    )
      .all(id)
      .map((row) => decode<RequestRecord>(String(row.json)))
      .filter(
        ({ operation, route }) =>
          isSendOperation(operation) &&
          operation.kind !== 'react' &&
          (route?.status === 'proven' ? route.jid : operation.jid) === jid,
      );
  }

  /**
   * A message this CLI sent moves its chat, as in WhatsApp, once there is
   * evidence that the server accepted it: to the message's own time, never
   * backwards. The SDK's return is not evidence. Needs the stored message and an
   * existing chat, and returns whether the chat moved.
   */
  private observeOwnSendActivity(key: WAMessageKey, proven = false): boolean {
    const { remoteJid: jid, id, fromMe } = key;
    if (!jid || !id || fromMe !== true) return false;
    const waiting = `${jid} ${id}`;
    const accepted =
      proven ||
      this.get('group-send-receipt', waiting) === true ||
      this.sendRequests(jid, id).some(
        ({ acceptance }) => acceptance === 'server-ack',
      );
    if (!accepted) return false;
    const row = this.statement(
      `SELECT m.timestamp,COALESCE(d.audit_json,m.json) AS original FROM messages m
        ${deletionJoin} WHERE m.jid=? AND m.id=? AND m.from_me=1`,
    ).get(jid, id);
    if (!row || !isPersonMessage(decodeMessage(String(row.original))))
      return false;
    this.set('group-send-receipt', waiting, null);
    return this.observeActivity(jid, Number(row.timestamp), 'own-send');
  }

  /**
   * One-off, when the runtime starts: older builds left a chat's activity as it
   * was after a send. Only sends with recorded acceptance count, and activity
   * only grows. A group send has no acceptance of its own: a participant's
   * journaled receipt is its evidence.
   */
  fillOwnSendActivity(): void {
    const marker = 'own-send-activity';
    if (this.get<unknown>('store-repair', marker) !== undefined) return;
    this.transaction(() => {
      const received = new Set(
        this.statement(
          `SELECT DISTINCT json_extract(r.value,'$.key.remoteJid')||' '||
              json_extract(r.value,'$.key.id') AS message
            FROM events e,json_each(e.json) r WHERE e.kind='participant-receipts'
              AND json_extract(r.value,'$.key.fromMe')=1`,
        )
          .all()
          .map((row) => String(row.message)),
      );
      const filled = { sends: 0, chats: 0 };
      const moved = new Set<string>();
      for (const row of this.statement('SELECT json FROM requests').all()) {
        const { operation, route, messageId, acceptance } =
          decode<RequestRecord>(String(row.json));
        if (
          !messageId ||
          !isSendOperation(operation) ||
          operation.kind === 'react'
        )
          continue;
        const jid = route?.status === 'proven' ? route.jid : operation.jid;
        const proven =
          acceptance === 'server-ack' ||
          (chatKind(jid) === 'group' && received.has(`${jid} ${messageId}`));
        if (!proven) continue;
        filled.sends++;
        const key = { remoteJid: jid, id: messageId, fromMe: true };
        if (this.observeOwnSendActivity(key, true)) moved.add(jid);
      }
      filled.chats = moved.size;
      this.event('own-send-activity-filled', filled);
      this.set('store-repair', marker, { at: Date.now(), ...filled });
    });
  }

  private messageRow(key: WAMessageKey) {
    if (!key.remoteJid || !key.id || typeof key.fromMe !== 'boolean')
      return undefined;
    return key.fromMe
      ? this.statement(
          'SELECT rowid,participant,json FROM messages WHERE jid=? AND id=? AND from_me=1 ORDER BY rowid LIMIT 1',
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
      `${eitherHalf(
        (
          half,
        ) => `SELECT m.json,d.id IS NOT NULL AS deleted,m.timestamp AS timestamp,m.rowid AS position
      FROM messages m ${deletionJoin}
      WHERE m.jid=${half} AND ${notResolvedEdit}`,
      )} ORDER BY timestamp DESC,position DESC LIMIT ?3 OFFSET ?4`,
    )
      .all(jid, this.knownPeer(jid), limit, offset)
      .map((row) =>
        this.redactDeleted(
          decodeMessage(String(row.json)),
          Number(row.deleted) === 1,
        ),
      );
  }

  /**
   * Messages of the conversation (both halves of a proven person) after the named one, oldest first, bounded;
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
    const peer = this.knownPeer(jid);
    const anchor =
      after === null
        ? undefined
        : this.statement(
            'SELECT timestamp,id,from_me,participant FROM messages WHERE jid IN (?,?) AND id=? ORDER BY timestamp,id,from_me,participant LIMIT 1',
          ).get(jid, peer, after);
    const rows = this.statement(
      `${eitherHalf(
        (half) => `SELECT m.json,d.id IS NOT NULL AS deleted,
      m.timestamp AS timestamp,m.id AS id,m.from_me AS from_me,m.participant AS participant
      FROM messages m ${deletionJoin}
      WHERE m.jid=${half}
      AND (m.timestamp,m.id,m.from_me,m.participant)>(?3,?4,?5,?6)
      AND ${notResolvedEdit}`,
      )} ORDER BY timestamp,id,from_me,participant LIMIT ?7`,
    ).all(
      jid,
      peer,
      anchor ? Number(anchor.timestamp) : -1,
      anchor ? String(anchor.id) : '',
      anchor ? Number(anchor.from_me) : 0,
      anchor ? String(anchor.participant) : '',
      limit + 1,
    );
    return {
      messages: rows
        .slice(0, limit)
        .map((row) =>
          this.redactDeleted(
            decodeMessage(String(row.json)),
            Number(row.deleted) === 1,
          ),
        ),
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
    // A moved row keeps its first position, where listings anchor on its ID;
    // NULL means it never moved.
    this.statement(
      'INSERT INTO message_arrivals(jid,id,participant,excluded,unavailable,first_sequence) VALUES (?,?,?,?,?,?)',
    ).run(
      jid,
      id,
      participant,
      Number(level === 0),
      Number(level === 1),
      arrival ? Number(arrival.first_sequence ?? arrival.sequence) : null,
    );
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
    const rows = this.statement(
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
    ).iterate(jid, this.knownPeer(jid), after);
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
    const rows = this.statement(
      `SELECT COALESCE(d.audit_json,m.json) AS original
      FROM messages m JOIN message_arrivals a ON a.jid=m.jid AND a.id=m.id
      AND a.participant=m.participant
      LEFT JOIN message_deletions d ON d.jid=m.jid AND d.id=m.id
      AND d.from_me=0 AND d.participant=m.participant
      WHERE m.jid IN (?,?) AND m.from_me=0 AND m.timestamp>? AND a.excluded=0`,
    ).iterate(jid, this.knownPeer(jid), timestamp);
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
        : this.statement(
            'SELECT MIN(COALESCE(first_sequence,sequence)) AS sequence FROM message_arrivals WHERE jid IN (?,?) AND id=?',
          ).get(jid, this.knownPeer(jid), after)?.sequence;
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
    for (const row of this.statement(
      'SELECT timestamp,json FROM messages WHERE jid=? AND from_me=0 AND timestamp>0 ORDER BY timestamp DESC',
    ).iterate(jid))
      if (unreadWeight(this.visibleMessage(decodeMessage(String(row.json))))) {
        last = Number(row.timestamp);
        break;
      }
    if (last === null)
      for (const row of this.statement(
        'SELECT timestamp,json FROM messages WHERE jid=? AND from_me=1 AND timestamp>0 ORDER BY timestamp DESC',
      ).iterate(jid))
        if (isOwnRangeMessage(decodeMessage(String(row.json)))) {
          last = Number(row.timestamp);
          break;
        }
    if (last === null) return null;
    const incoming: proto.SyncActionValue.ISyncActionMessage[] = [];
    const own: proto.SyncActionValue.ISyncActionMessage[] = [];
    for (const row of this.statement(
      'SELECT id,timestamp,from_me,json FROM messages WHERE jid=? AND timestamp>=? ORDER BY timestamp DESC,rowid DESC',
    ).all(jid, last - OWN_CLOCK_MARGIN_SECONDS)) {
      const timestamp = Number(row.timestamp);
      // Deletion redacts content; an own message keeps its kind for the range.
      const stored = decodeMessage(String(row.json));
      const fromMe = Number(row.from_me) === 1;
      if (
        fromMe
          ? !isOwnRangeMessage(stored)
          : timestamp !== last || !unreadWeight(this.visibleMessage(stored))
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
        ? this.statement(
            'SELECT message_rowid FROM message_text WHERE instr(text,?)>0 ORDER BY timestamp DESC,message_rowid DESC LIMIT ? OFFSET ?',
          ).all(text, limit, offset)
        : this.statement(
            `${eitherHalf(
              (half) =>
                `SELECT message_rowid,timestamp FROM message_text WHERE jid=${half} AND instr(text,?3)>0`,
            )} ORDER BY timestamp DESC,message_rowid DESC LIMIT ?4 OFFSET ?5`,
          ).all(jid, this.knownPeer(jid), text, limit, offset);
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
      // The same author as messageParticipant: group history sync and a late
      // placeholder resend can carry it only on the message, not in its key.
      clauses.push(
        "COALESCE(NULLIF(json_extract(json,'$.key.participant'),''),NULLIF(json_extract(json,'$.participant'),''),json_extract(json,'$.key.participant'))=?",
      );
      args.push(ref.participant);
    }
    const rows = this.statement(
      `SELECT json FROM messages WHERE ${clauses.join(' AND ')} LIMIT 2`,
    ).all(...args);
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
      const storedIn = edits.length ? undefined : this.otherHalfOf(ref);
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
    if (this.deletion(message.key))
      throw new CommandError(
        'PRECONDITION_FAILED',
        'Message content is unavailable after deletion or an uncertain chat deletion boundary',
      );
    return message;
  }

  /** The person's other JID, when a message with this ID is stored only there. */
  private otherHalfOf({ jid, id }: { jid: string; id: string }) {
    const peer = this.knownPeer(jid);
    return peer && !this.storesId(jid, id) && this.storesId(peer, id)
      ? peer
      : undefined;
  }

  private storesId(jid: string, id: string): boolean {
    return (
      this.statement('SELECT 1 FROM messages WHERE jid=? AND id=? LIMIT 1').get(
        jid,
        id,
      ) !== undefined
    );
  }

  /**
   * The key a late change names, in the half that stores that message: the
   * person's other JID when exactly one message of the known pair has this ID,
   * direction and author, and it is there. Otherwise the key as given.
   */
  private storedHalf(key: WAMessageKey): WAMessageKey {
    const { remoteJid: jid, id, fromMe } = key;
    const peer = jid ? this.knownPeer(jid) : null;
    if (!peer || !id || typeof fromMe !== 'boolean') return key;
    const rows = this.statement(
      'SELECT jid,participant FROM messages WHERE jid IN (?,?) AND id=? AND from_me=?',
    ).all(jid!, peer, id, Number(fromMe));
    const participant = key.participant ?? '';
    return rows.length === 1 &&
      rows[0]!.jid === peer &&
      (fromMe || rows[0]!.participant === participant)
      ? { remoteJid: peer, id, fromMe, participant }
      : key;
  }

  /** Traces a change applied to a message stored under the person's other JID. */
  private recordJoinedChange(
    change: 'deletion' | 'edit',
    stored: WAMessageKey,
    arrivedJid: string,
    envelopeId?: string | null,
  ): void {
    this.event('message-joined-change', {
      change,
      jid: stored.remoteJid,
      id: stored.id,
      arrivedJid,
      ...(envelopeId ? { envelopeId } : {}),
    });
  }

  /** Marks a message deleted in the half that stores it. */
  private deleteStored(
    key: WAMessageKey,
    source: 'revoke' | 'messages.delete',
    at = Date.now(),
    envelopeId?: string | null,
  ): void {
    const stored = this.storedHalf(key);
    if (stored !== key && this.deletion(stored)?.status !== 'deleted')
      this.recordJoinedChange('deletion', stored, key.remoteJid!, envelopeId);
    this.markDeleted(stored, source, at);
    // Also where it arrived, for the edits and quotes kept there.
    if (stored !== key) this.markDeleted(key, source, at);
  }

  /**
   * The stored message whose media `download` reads, in either half of a proven
   * person. An edit envelope whose
   * original is not stored carries the edited media itself; other protocol
   * envelopes have none.
   */
  mediaMessage(ref: Parameters<Store['locateMessage']>[0]): WAMessage {
    const message = this.locateMessage({
      ...ref,
      jid: this.otherHalfOf(ref) ?? ref.jid,
    });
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

  messageViews(
    messages: readonly WAMessage[],
    options: { mediaPreview?: boolean } = {},
  ) {
    return messages.map((message) => this.messageView(message, options));
  }

  messageView(
    message: WAMessage,
    options: { reactions?: boolean; mediaPreview?: boolean } = {},
  ) {
    const orphan = this.orphanEdit(message);
    // The envelope stands in for its missing original: the original's deletion
    // and reactions are this content's too.
    const deletion =
      this.deletion(message.key) ??
      (orphan ? this.deletion(orphan.target) : undefined);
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
      // Reactions follow the body: deletion evidence withholds them too.
      ...(options.reactions === false || deletion
        ? {}
        : {
            reactions: latestReactions(message, [
              ...this.reactionEnvelopes(message),
              ...(orphan ? this.reactionEnvelopes({ key: orphan.target }) : []),
            ]),
          }),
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
    const peer = this.knownPeer(jid);
    const envelopes = this.statement(
      `SELECT json FROM messages WHERE jid IN (?,?) AND ${REACTION_TARGET}=?
      AND ${REACTION_TARGET} IS NOT NULL ORDER BY rowid`,
    )
      .all(jid, peer && !this.storesId(peer, id) ? peer : null, id)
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

  private redactDeleted(message: WAMessage, deleted: boolean): WAMessage {
    if (!deleted) return message;
    const visible = { ...message, message: null };
    delete visible.messageStubParameters;
    return visible;
  }

  private visibleMessage(message: WAMessage): WAMessage {
    return this.redactDeleted(message, Boolean(this.deletion(message.key)));
  }

  /**
   * The stored copy of an incoming group message whose author is only on the
   * message, not its key (group history sync): it lives in the empty slot.
   */
  private historySlot(key: WAMessageKey): WAMessageKey | undefined {
    if (key.fromMe !== false || !key.participant) return undefined;
    const slot = { ...key, participant: '' };
    const row = this.messageRow(slot);
    return row &&
      messageParticipant(decodeMessage(String(row.json))) === key.participant
      ? slot
      : undefined;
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
    this.redactStored(key, source, at);
    const slot = this.historySlot(key);
    if (slot) this.redactStored(slot, source, at);
    const [jid, id] = identity;
    // An edit standing in for this missing original loses its searchable text too.
    // A whole-chat deletion already reaches every envelope row itself.
    if (!entireChat)
      for (const orphan of this.orphanEditRows(jid, id))
        if (encode(this.deletionKey(orphan.target)) === encode(identity))
          this.statement('DELETE FROM message_text WHERE message_rowid=?').run(
            orphan.rowid,
          );
  }

  /** Records the deletion of one exact slot and clears the content stored in it. */
  private redactStored(
    key: WAMessageKey,
    source: Exclude<Deletion['source'], null>,
    at: number,
  ): void {
    const identity = this.deletionKey(key);
    if (!identity) return;
    this.statement(
      `INSERT INTO message_deletions VALUES (?,?,?,?,?,?,NULL) ON CONFLICT(jid,id,from_me,participant)
      DO UPDATE SET at=CASE WHEN source='chat-delete-boundary' THEN excluded.at ELSE at END,
      source=CASE WHEN source='chat-delete-boundary' THEN excluded.source ELSE source END`,
    ).run(...identity, at, source);
    const [jid, id, fromMe, participant] = identity;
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
  ): void {
    if ('keys' in event) {
      for (const key of event.keys)
        this.deleteStored(key, 'messages.delete', at);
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
      this.markDeleted(message.key, 'messages.delete', at, true);
    }
  }

  private revocationTarget(message: WAMessage): WAMessageKey | undefined {
    const protocol = normalizeMessageContent(message.message)?.protocolMessage;
    if (
      protocol?.type !== proto.Message.ProtocolMessage.Type.REVOKE ||
      !protocol.key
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
    if (
      target.remoteJid &&
      !this.halves(jid).includes(target.remoteJid) &&
      !addressedToSelf
    )
      return undefined;
    // Embedded fromMe is relative to the notification's sender. Only true identifies
    // that same author; another sender's false cannot establish our account's direction.
    if (target.fromMe === true) {
      if (
        target.participant &&
        target.participant !== message.key.participant &&
        !(message.key.fromMe && self.includes(target.participant)) &&
        !(
          !message.key.fromMe &&
          direct &&
          this.halves(jid).includes(target.participant)
        )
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

  /** Retries the edits that waited for this message, under either JID of a person. */
  private retryMessageEdits(key: WAMessageKey): void {
    if (!key.remoteJid) return;
    for (const remoteJid of this.halves(key.remoteJid)) {
      const target = this.deletionKey({ ...key, remoteJid });
      if (!target) return;
      const identity = encode(target);
      const pending = this.get<WAMessageKey[]>(
        'message-edit-pending',
        identity,
      );
      if (!pending?.length) continue;
      this.set('message-edit-pending', identity, null);
      for (const envelopeKey of pending) {
        const envelope = this.message(envelopeKey);
        if (envelope?.message) this.observeMessageEdit(envelope);
      }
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
   * An edit recorded from this account's perspective: our own phone's history
   * sync stores another person's plain edit this way, and since Baileys 7.2 the
   * socket rewrites every inbound encrypted edit's target into it too. The
   * embedded key says fromMe false and, in a group, names the author. Authors
   * edit only their own messages, so the target must be the envelope author's
   * message in this exact chat.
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
      !isMessageEdit(envelope) ||
      (target.remoteJid && !this.halves(jid).includes(target.remoteJid))
    )
      return undefined;
    const author = messageParticipant(envelope);
    const direct = isPn(jid) || isLid(jid);
    if (
      direct
        ? target.participant && !this.halves(jid).includes(target.participant)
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
    return this.historySlot(exact) ?? exact;
  }

  /**
   * The local key an edit names, stored in either half or not; undefined when it names none or itself.
   * Authors may edit only their own messages. Embedded fromMe is sender-relative;
   * retain the authenticated envelope's exact local chat/direction/participant.
   */
  private localEditTarget(envelope: WAMessage): WAMessageKey | undefined {
    const raw = messageEditTarget(envelope);
    const target =
      raw?.fromMe === true
        ? this.senderRelativeTarget(envelope, raw)
        : raw?.fromMe === false
          ? this.receiverRelativeTarget(envelope, raw)
          : undefined;
    if (!target?.id || target.id === envelope.key.id) return undefined;
    // A deletion recorded where the edit arrived keeps withholding it.
    return this.deletion(target) ? target : this.storedHalf(target);
  }

  /**
   * The local target of a plain edit whose original is not stored, so its own
   * envelope is the only evidence of the current content.
   */
  private orphanEdit(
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
    const target = this.localEditTarget(message);
    return target && { target, content };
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
    if (this.get<unknown>('store-repair', marker) !== undefined) return;
    this.transaction(() => {
      let excluded = 0;
      const rows = this.statement(
        `SELECT m.jid,m.id,m.participant,m.json
          FROM message_arrivals a JOIN messages m ON m.jid=a.jid AND m.id=a.id
          AND m.from_me=0 AND m.participant=a.participant
          WHERE a.unavailable=1`,
      ).all();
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
      if (excluded) this.event('envelope-arrivals-repaired', { excluded });
      this.set('store-repair', marker, { at: Date.now(), excluded });
    });
  }

  private observeMessageEdit(envelope: WAMessage): void {
    if (!envelope.key.id) return;
    const target = this.localEditTarget(envelope);
    if (!target) {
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
      for (const id of this.resolveMapping(normalized).identities)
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
      const identity = encode(this.deletionKey(envelope.key));
      if (
        target.remoteJid !== envelope.key.remoteJid &&
        !this.get('resolved-message-edit', identity)
      )
        this.recordJoinedChange(
          'edit',
          target,
          envelope.key.remoteJid!,
          envelope.key.id,
        );
      this.set('resolved-message-edit', identity, true);
      const row = this.messageRow(envelope.key);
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
    this.deleteStored(target, 'revoke', Date.now(), message.key.id);
  }

  updateMessage(change: WAMessageUpdate): void {
    this.transaction(() =>
      this.writeMessageUpdate(withoutDerivedMessageEdit(change)),
    );
  }

  private writeMessageUpdate({ key, update }: WAMessageUpdate): void {
    // update.key in a REVOKE is the notification key, not the target key.
    if (update.messageStubType === proto.WebMessageInfo.StubType.REVOKE) {
      const notification = update.key ? this.message(update.key) : undefined;
      const expected = notification
        ? this.revocationTarget(notification)
        : undefined;
      // The SDK's derived update drops the embedded target's chat/participant. It cannot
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
      this.deleteStored(key, 'revoke', Date.now(), update.key?.id);
    }
    const previous = this.message(key);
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

  /** Also hides a quote of a message deleted under the person's other JID. */
  private quoteVisibility(
    ref: QuoteReference,
  ): 'deleted' | 'unknown' | undefined {
    const own = this.quoteVisibilityIn(ref);
    if (own || !ref.jid || !ref.id) return own;
    const peer = this.otherHalfOf({ jid: ref.jid, id: ref.id });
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
    }
  }

  /**
   * A group reports only per-participant receipts, never a message status. Any
   * device's receipt for a message this CLI sent proves the server accepted
   * it, and says nothing about the other members. A reaction may then show. A
   * message moves the chat's activity; the request's `acceptance` stays unknown.
   */
  observeGroupSendReceipt(key: WAMessageKey): void {
    const { remoteJid, id, fromMe } = key;
    if (fromMe !== true || !id || !remoteJid?.endsWith('@g.us')) return;
    const reaction = this.statement(
      "SELECT json FROM requests WHERE json_extract(json,'$.messageId')=?",
    )
      .all(id)
      .map((row) => decode<RequestRecord>(String(row.json)))
      .some(
        ({ operation, acceptance }) =>
          operation.kind === 'react' &&
          operation.jid === remoteJid &&
          acceptance === 'unknown',
      );
    if (reaction)
      this.updateMessage({
        key: { remoteJid, id, fromMe },
        update: { status: proto.WebMessageInfo.Status.SERVER_ACK },
      });
    if (!this.sendRequests(remoteJid, id).length) return;
    // Kept while the receipt is ahead of the SDK's return.
    if (!this.message({ remoteJid, id, fromMe }))
      this.set('group-send-receipt', `${remoteJid} ${id}`, true);
    else this.observeOwnSendActivity({ remoteJid, id, fromMe }, true);
  }

  /** Why a chat row exists without an SDK observation, if that is the case. */
  chatExistence(jid: string): ChatExistence | undefined {
    return this.get<ChatExistence>('chat-existence', jid);
  }

  /** An SDK-observed message establishes the conversation independently. */
  private observeChatExistence(jid: string): void {
    if (!this.chat(jid)) this.observeChat({ id: jid });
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
    if (this.hasMappingConflict(pn, route.jid)) {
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
}
