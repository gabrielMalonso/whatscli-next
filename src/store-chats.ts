import type { Chat, ChatUpdate } from 'baileys';
import { isLid, isPn } from './identity.js';
import { chatOutput } from './output.js';
import type { ChatFilters, ChatInclude } from './protocol.js';
import { chatUnreadSql, knownLidSql } from './store-classify.js';
import { decode } from './store-codec.js';
import type { Contacts } from './store-contacts.js';
import type { MessageHistory } from './store-history.js';
import {
  namedByLidSql,
  newestSql,
  pnDeletedSql,
  talkedSql,
} from './store-sql.js';
import type {
  ArchiveBasis,
  ArchiveBasisOutput,
  ChatExistence,
  CliRead,
  LinkedPeer,
  PeerPendingKeys,
  PendingChatState,
  ReadReconciliation,
  SdkChatState,
  StateOrder,
  StoreRecords,
  UnreadBasisOutput,
} from './store-types.js';
import type { ChatPins } from './store-chat-pins.js';
import type { UnreadNumber } from './store-unread.js';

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

/** What it needs from the store. */
type Source = Pick<StoreRecords, 'statement' | 'get' | 'inTransaction'> &
  Pick<
    Contacts,
    | 'knownPeer'
    | 'chat'
    | 'joined'
    | 'resolveMapping'
    | 'hasMessages'
    | 'contactSummary'
  > & { unreadNumber: Pick<UnreadNumber, 'output'> } & Pick<
    MessageHistory,
    'latestIncoming' | 'lastMessage'
  > & { chatPins: Pick<ChatPins, 'at' | 'all'> };

/** Orders of the list kept at most, about 3 MB in all with 6,000 chats. */
const KEPT_ORDERS = 8;

/** The chats that some filters keep, and those with messages among the first `looked`. */
type ChatOrder = { jids: string[]; talked: string[]; looked: number };

/** What is answered about a chat. It changes nothing. */
export class ChatViews {
  /**
   * The orders asked for since the last write, by their conditions, for the
   * next pages. As with `knownPeer`, only what is committed gets here.
   */
  private readonly orders = new Map<string, ChatOrder>();
  private changes = -1;

  constructor(private readonly store: Source) {}

  newestTimestamp(jid: string): number {
    return Number(
      this.store.statement(`SELECT ${newestSql('?')} AS newest`).get(jid)
        ?.newest,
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
  conversation(jid: string) {
    const peer = this.store.knownPeer(jid);
    const pn = isPn(jid) ? jid : peer;
    const lid = isLid(jid) ? jid : peer;
    const rowOf = (half: string) =>
      this.store
        .statement(
          'SELECT json,observed_at,activity_timestamp,activity_source FROM chats WHERE jid=?',
        )
        .get(half);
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
        this.store
          .statement(`SELECT ${pnDeletedSql('?1', '?2')} AS deleted`)
          .get(pn, lid)?.deleted,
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
    const observed = chatOutput(this.store.chat(half)!);
    return field === 'unread'
      ? unreadView(observed, {}, this.unreadBasis(half)).unread
      : archiveView(observed.archived, {}, this.archiveBasis(half)).archived;
  }

  /** The half a mark goes to: WhatsApp gets one patch, citing that half's own keys. */
  activeHalf(jid: string): string {
    return this.conversation(jid)?.active ?? jid;
  }

  /** Where this half's last state change stands among all chats' changes; 0 before any. */
  stateOrder(jid: string, field: keyof PendingChatState): number {
    return this.store.get<StateOrder>('state-order', jid)?.[field] ?? 0;
  }

  /**
   * Whether an observation on this JID may answer for the person. Not one on a
   * PN whose conversation already moved to the LID, unless a message there
   * caused it: an app-state resync replays old PN records.
   */
  observationCounts(chat: ChatUpdate, source: string): boolean {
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
      const sdkReported =
        this.store.get<SdkChatState>('sdk-chat-state', half) ?? {};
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
    const readObservation = this.store.get(
      'chat-read-observation',
      conversation.unread,
    );
    const readReconciliation = this.store.get<ReadReconciliation>(
      'read-reconciliation',
      conversation.unread,
    );
    const pinnedAt = this.store.chatPins.at(jid);
    const archive = archiveView(
      archived.output.archived,
      pending,
      this.archiveBasis(conversation.archived),
    );
    const existence = this.chatExistence(jid);
    const joined = this.store.joined(jid);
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
      ...archive,
      ...unreadView(
        unread.output,
        pending,
        this.unreadBasis(conversation.unread),
      ),
      pending,
      ...(readObservation ? { readObservation } : {}),
      ...(readReconciliation ? { readReconciliation } : {}),
      ...(Object.keys(sdkReported).length ? { sdkReported } : {}),
      ...this.store.unreadNumber.output(jid, conversation.unread, unread),
      // WhatsApp shows no pin in an archived chat.
      ...(pinnedAt && !archive.archived ? { pinnedAt } : {}),
      latestIncoming: this.store.latestIncoming(jid),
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
  effectivePending(jid: string): PendingChatState {
    const pending = this.store.get<PendingChatState>('pending-chat', jid) ?? {};
    if (!pending.unread?.superseded && !pending.archived?.superseded)
      return pending;
    const peer = this.store.knownPeer(jid);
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
    return this.store.get<ArchiveBasis>('archive-basis', jid);
  }

  /**
   * The archive state an observation captured now would be newer than: the
   * pending intent, else the accepted/derived state in effect.
   */
  archiveIntentKey(jid: string): string | null {
    return (
      this.store.get<PendingChatState>('pending-chat', jid)?.archived?.key ??
      this.archiveBasis(jid)?.key ??
      null
    );
  }

  /** The accepted `read` in effect, if the chat's read state is not observed. */
  unreadBasis(jid: string): UnreadBasisOutput | undefined {
    const read = this.store.get<CliRead>('cli-read', jid);
    return read?.accepted
      ? { source: 'server-accepted', key: read.key, ...read.accepted }
      : undefined;
  }

  /** As `archiveIntentKey`, for an observation of the read state. */
  readIntentKey(jid: string): string | null {
    return (
      this.store.get<PendingChatState>('pending-chat', jid)?.unread?.key ??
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
    const { status, pn, lid } = this.store.resolveMapping(jid);
    const peer = status === 'known' ? (isPn(jid) ? lid : pn) : null;
    if (!peer)
      return {
        mapping: status === 'conflict' ? 'conflict' : 'unknown',
        jid: null,
      };
    const row = this.store
      .statement(
        'SELECT activity_timestamp,activity_source FROM chats WHERE jid=?',
      )
      .get(peer);
    const view = this.chatView(peer);
    const existence = this.chatExistence(peer);
    return {
      mapping: 'known',
      jid: peer,
      observedChat: row !== undefined,
      ...(existence ? { existence } : {}),
      hasMessages: this.store.hasMessages(peer),
      activity: row
        ? { timestamp: row.activity_timestamp, source: row.activity_source }
        : null,
      unread: view?.unread ?? null,
      ...(view?.unreadBasis ? { unreadBasis: view.unreadBasis } : {}),
      archived: view?.archived ?? null,
      ...(view?.archivedBasis ? { archivedBasis: view.archivedBasis } : {}),
      latestIncoming: this.store.latestIncoming(peer),
    };
  }

  /**
   * Pending keys of a LID's known PN peer, captured with a chat observation;
   * null when there is no known PN peer at capture time.
   */
  peerPendingKeys(jid: string): PeerPendingKeys | null {
    if (!isLid(jid)) return null;
    const pn = this.store.knownPeer(jid);
    if (!pn) return null;
    return {
      jid: pn,
      unread: this.readIntentKey(pn),
      archived: this.archiveIntentKey(pn),
    };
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
    if (filters.pinned) {
      const pinned = this.store.chatPins.all();
      if (!pinned.length) return [];
      clauses.push(`jid IN (SELECT value FROM json_each(?))`);
      values.push(JSON.stringify(pinned));
    }
    if (filters.withMessages) clauses.push(`jid<>'status@broadcast'`);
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
    // The page of the pinned ones is of the order by pin, at the end.
    const [most, skip] = filters.pinned ? [Infinity, 0] : [limit, offset];
    const rows = () =>
      this.store
        .statement(
          `WITH known(pn,lid) AS MATERIALIZED (
        -- Only of the numbers with a chat, but a conflict may be with any other.
        SELECT a.pn,a.lid FROM
          (SELECT c.jid AS pn,MIN(m.lid) AS lid FROM chats c JOIN identity_mappings m ON m.pn=c.jid
            GROUP BY c.jid HAVING MIN(m.lid)=MAX(m.lid)) a
          WHERE NOT EXISTS (SELECT 1 FROM identity_mappings o WHERE o.lid=a.lid AND o.pn<>a.pn)
      ),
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
        )
        .all(
          ...values,
          ...(filters.pinned || filters.withMessages
            ? [-1, 0]
            : [limit, offset]),
        )
        .map((row) => String(row.jid));
    const page = filters.withMessages
      ? this.talked(
          this.order(JSON.stringify([clauses, values]), rows),
          most,
          skip,
        )
      : rows();
    const views = page.flatMap((jid) => {
      const chat = this.chatView(jid);
      if (!chat) return [];
      const enrichment = {
        ...(include.includes('contact')
          ? { contact: this.store.contactSummary(jid) }
          : {}),
        ...(include.includes('last-message-text')
          ? { lastMessage: this.store.lastMessage(jid, { text: true }) }
          : include.includes('last-message')
            ? { lastMessage: this.store.lastMessage(jid) }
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
    if (!filters.pinned) return views;
    return views
      .filter(({ pinnedAt }) => pinnedAt)
      .sort((a, b) => b.pinnedAt! - a.pinnedAt!)
      .slice(offset, offset + limit);
  }

  /** The order kept under `key`, or a new one if anything was written since. */
  private order(key: string, read: () => string[]): ChatOrder {
    const make = () => ({ jids: read(), talked: [], looked: 0 });
    if (this.store.inTransaction()) return make();
    // Not `changes()`, which two writes of one row each leave the same.
    const changes = Number(
      this.store.statement('SELECT total_changes() AS n').get()!.n,
    );
    if (changes !== this.changes) this.orders.clear();
    this.changes = changes;
    const kept = this.orders.get(key);
    if (kept) return kept;
    const order = make();
    if (this.orders.size >= KEPT_ORDERS) this.orders.clear();
    this.orders.set(key, order);
    return order;
  }

  /**
   * A page of the order, only of the chats with a message to show as the last
   * one under either JID of the person. It reads no chat after the page, nor
   * again one that an earlier page read.
   */
  private talked(order: ChatOrder, limit: number, offset: number): string[] {
    const statement = this.store.statement(talkedSql);
    const has = (jid: string | null) =>
      jid !== null && statement.get(jid) !== undefined;
    const { jids, talked } = order;
    // `looked` moves only after both reads: one that fails skips no chat.
    for (; order.looked < jids.length; order.looked++) {
      if (talked.length >= offset + limit) break;
      const jid = jids[order.looked]!;
      if (has(jid) || has(this.store.knownPeer(jid))) talked.push(jid);
    }
    return talked.slice(offset, offset + limit);
  }

  /** Why a chat row exists without an SDK observation, if that is the case. */
  chatExistence(jid: string): ChatExistence | undefined {
    return this.store.get<ChatExistence>('chat-existence', jid);
  }
}
