import {
  getContentType,
  jidNormalizedUser,
  normalizeMessageContent,
  proto,
} from 'baileys';
import type { WAMessage, WAMessageKey } from 'baileys';
import { CommandError } from './errors.js';
import { storedOwnJids } from './own-jids.js';
import { isLid, isPn } from './identity.js';
import { HAS_FILE, HAS_LINK, hasContent } from './message-has.js';
import {
  isMessageEdit,
  messageEditTarget,
  plainEditedContent,
} from './message-edits.js';
import { messageParticipant, messageText } from './output.js';
import type { Deletion } from './output.js';
import type { MessageHas } from './protocol.js';
import { decodeMessage, encode } from './store-codec.js';
import type { Contacts } from './store-contacts.js';
import { deletionJoin, eitherHalf, notResolvedEdit } from './store-sql.js';
import type { StoreRecords } from './store-types.js';

/** What it needs from the store. */
type Source = Pick<StoreRecords, 'statement' | 'get' | 'set' | 'event'> &
  Pick<Contacts, 'knownPeer' | 'halves'>;

/** Whether a stored message can be a plain edit, by the name of its type. */
const NAMED_EDIT = `instr(json,'"MESSAGE_EDIT"')>0`;

/**
 * The same, also for a row that was read and written again, which has the number
 * of the type in the place of its name. The first search alone leaves out nearly
 * every row, so most bodies are still searched only once.
 */
const PLAIN_EDIT = `instr(json,'"protocolMessage"')>0
  AND (${NAMED_EDIT} OR instr(json,'"type":${proto.Message.ProtocolMessage.Type.MESSAGE_EDIT}')>0)`;

/** Whether the key of another person's group message leaves out who wrote it. */
const lacksAuthor = ({ remoteJid, fromMe, participant }: WAMessageKey) =>
  !fromMe && !participant && /@(g\.us|broadcast)$/.test(remoteJid ?? '');

type StoredRow = { rowid: number; json: string };

/** The most stored messages that one page reads to find those it was asked for. */
const PAGE_READS = 1000;

/** Stored messages: the pages of a chat, what is visible, deleted or edited, and which message another one points to. */
export class StoredMessages {
  /** What `editRows` read, by author. A deletion only takes edits away, which does no harm here. */
  private readonly edits = new Map<string, StoredRow[]>();

  constructor(private readonly store: Source) {}

  /** After an edit is stored, or a transaction that took one away is undone. */
  forgetEdits(): void {
    this.edits.clear();
  }

  indexMessage(
    rowid: number,
    jid: string,
    timestamp: number,
    message: WAMessage,
  ): void {
    const edit = isMessageEdit(message);
    if (edit) this.forgetEdits();
    if (
      message.message == null ||
      (edit &&
        this.store.get<boolean>(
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
    this.store
      .statement('INSERT INTO message_text VALUES (?,?,?,?)')
      .run(rowid, jid, timestamp, text);
  }

  isFailedReplay(message: proto.IWebMessageInfo): boolean {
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

  messageRow(key: WAMessageKey) {
    if (!key.remoteJid || !key.id || typeof key.fromMe !== 'boolean')
      return undefined;
    return key.fromMe
      ? this.store
          .statement(
            'SELECT rowid,participant,json FROM messages WHERE jid=? AND id=? AND from_me=1 ORDER BY rowid LIMIT 1',
          )
          .get(key.remoteJid, key.id)
      : this.store
          .statement(
            'SELECT rowid,json FROM messages WHERE jid=? AND id=? AND from_me=0 AND participant=?',
          )
          .get(key.remoteJid, key.id, key.participant ?? '');
  }

  message(key: WAMessageKey): WAMessage | undefined {
    const row = this.messageRow(key);
    return row
      ? this.visibleMessage(decodeMessage(String(row.json)))
      : undefined;
  }

  messages(jid: string, limit = 20, offset = 0): WAMessage[] {
    return this.store
      .statement(
        `${eitherHalf(
          (
            half,
          ) => `SELECT m.json,d.id IS NOT NULL AS deleted,m.timestamp AS timestamp,m.rowid AS position
      FROM messages m ${deletionJoin}
      WHERE m.jid=${half} AND ${notResolvedEdit}`,
        )} ORDER BY timestamp DESC,position DESC LIMIT ?3 OFFSET ?4`,
      )
      .all(jid, this.store.knownPeer(jid), limit, offset)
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
    const peer = this.store.knownPeer(jid);
    const anchor =
      after === null
        ? undefined
        : this.store
            .statement(
              'SELECT timestamp,id,from_me,participant FROM messages WHERE jid IN (?,?) AND id=? ORDER BY timestamp,id,from_me,participant LIMIT 1',
            )
            .get(jid, peer, after);
    const rows = this.store
      .statement(
        `${eitherHalf(
          (half) => `SELECT m.json,d.id IS NOT NULL AS deleted,
      m.timestamp AS timestamp,m.id AS id,m.from_me AS from_me,m.participant AS participant
      FROM messages m ${deletionJoin}
      WHERE m.jid=${half}
      AND (m.timestamp,m.id,m.from_me,m.participant)>(?3,?4,?5,?6)
      AND ${notResolvedEdit}`,
        )} ORDER BY timestamp,id,from_me,participant LIMIT ?7`,
      )
      .all(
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
   * The conversation before a message (from the newest when it is null),
   * newest first in the order of messages(), and with `has` only the messages
   * that have it. `next` is where the next page starts, null at the end: a
   * place in that order, not an ID, because an ID can be of several rows and a
   * row can get another timestamp between two pages. A page reads at most
   * PAGE_READS messages, so with `has` it can hold less than `limit`, even
   * nothing, and not be the last.
   */
  messagesBefore(
    jid: string,
    before: string | null,
    limit: number,
    has?: MessageHas,
  ): { messages: WAMessage[]; next: string | null } {
    const peer = this.store.knownPeer(jid);
    const from =
      before === null
        ? { timestamp: Number.MAX_SAFE_INTEGER, position: 0 }
        : this.placeOf(jid, peer, before);
    const [source, filter] =
      has === undefined
        ? ['messages m', '']
        : has === 'links'
          ? [
              'message_text t JOIN messages m ON m.rowid=t.message_rowid',
              `AND ${HAS_LINK('t.text')}`,
            ]
          : ['messages m', `AND ${HAS_FILE('m.json')}`];
    const [table, rowid] =
      has === 'links' ? ['t', 't.message_rowid'] : ['m', 'm.rowid'];
    const rows = this.store
      .statement(
        `${eitherHalf(
          (half) => `SELECT m.json,d.id IS NOT NULL AS deleted,
      ${table}.timestamp AS timestamp,${rowid} AS position
      FROM ${source} ${deletionJoin}
      WHERE ${table}.jid=${half} AND (${table}.timestamp,${rowid})<(?3,?4) ${filter}
      AND ${notResolvedEdit}`,
        )} ORDER BY timestamp DESC,position DESC`,
      )
      .iterate(jid, peer, from.timestamp, from.position);
    const messages: WAMessage[] = [];
    let next = '';
    let read = 0;
    for (const row of rows) {
      if (read === PAGE_READS) return { messages, next };
      const message = decodeMessage(String(row.json));
      const deleted = Number(row.deleted) === 1;
      if (has === undefined || (!deleted && this.has(message, has))) {
        if (messages.length === limit) return { messages, next };
        messages.push(this.redactDeleted(message, deleted));
      }
      read++;
      next = `@${Number(row.timestamp)}.${Number(row.position)}`;
    }
    return { messages, next: null };
  }

  /** The place that a `next` names, or that of the newest message with an ID. */
  private placeOf(jid: string, peer: string | null, before: string) {
    const place = /^@(\d{1,16})\.(\d{1,16})$/.exec(before);
    if (place)
      return { timestamp: Number(place[1]), position: Number(place[2]) };
    const row = this.store
      .statement(
        'SELECT timestamp,rowid FROM messages WHERE jid IN (?,?) AND id=? ORDER BY timestamp DESC,rowid DESC LIMIT 1',
      )
      .get(jid, peer, before);
    if (!row)
      throw new CommandError(
        'PRECONDITION_FAILED',
        'The message to list before is not stored in this conversation',
      );
    return { timestamp: Number(row.timestamp), position: Number(row.rowid) };
  }

  /** An edit whose original is not stored has what it carries, until that original is deleted. */
  private has(message: WAMessage, has: MessageHas): boolean {
    const orphan = this.orphanEdit(message);
    return (
      !(orphan && this.deletion(orphan.target)) &&
      hasContent(orphan?.content ?? message.message, has)
    );
  }

  /** The person's other JID, when a message with this ID is stored only there. */
  otherHalfOf({ jid, id }: { jid: string; id: string }) {
    const peer = this.store.knownPeer(jid);
    return peer && !this.storesId(jid, id) && this.storesId(peer, id)
      ? peer
      : undefined;
  }

  storesId(jid: string, id: string): boolean {
    return (
      this.store
        .statement('SELECT 1 FROM messages WHERE jid=? AND id=? LIMIT 1')
        .get(jid, id) !== undefined
    );
  }

  /**
   * The key a late change names, in the half that stores that message: the
   * person's other JID when exactly one message of the known pair has this ID,
   * direction and author, and it is there. Otherwise the key as given.
   */
  storedHalf(key: WAMessageKey): WAMessageKey {
    const { remoteJid: jid, id, fromMe } = key;
    const peer = jid ? this.store.knownPeer(jid) : null;
    if (!peer || !id || typeof fromMe !== 'boolean') return key;
    const rows = this.store
      .statement(
        'SELECT jid,participant FROM messages WHERE jid IN (?,?) AND id=? AND from_me=?',
      )
      .all(jid!, peer, id, Number(fromMe));
    const participant = key.participant ?? '';
    return rows.length === 1 &&
      rows[0]!.jid === peer &&
      (fromMe || rows[0]!.participant === participant)
      ? { remoteJid: peer, id, fromMe, participant }
      : key;
  }

  /** Traces a change applied to a message stored under the person's other JID. */
  recordJoinedChange(
    change: 'deletion' | 'edit',
    stored: WAMessageKey,
    arrivedJid: string,
    envelopeId?: string | null,
  ): void {
    this.store.event('message-joined-change', {
      change,
      jid: stored.remoteJid,
      id: stored.id,
      arrivedJid,
      ...(envelopeId ? { envelopeId } : {}),
    });
  }

  /**
   * The keys under which a group message of this author is stored: the row can
   * name the same person with a device or by the number. The key given stays
   * among them, for a later copy. When only other authors wrote the stored
   * ones, a key without author, which deletes nothing.
   */
  private asStored(key: WAMessageKey): WAMessageKey[] {
    const { remoteJid, id, fromMe, participant } = key;
    if (
      fromMe !== false ||
      !participant ||
      !id ||
      !remoteJid?.endsWith('@g.us')
    )
      return [key];
    const rows = this.store
      .statement('SELECT json FROM messages WHERE jid=? AND id=? AND from_me=0')
      .all(remoteJid, id);
    if (!rows.length) return [key];
    const authors = rows
      .map((row) => messageParticipant(decodeMessage(String(row.json))) ?? '')
      .filter((author) =>
        this.store.halves(jidNormalizedUser(author)).includes(participant),
      );
    return authors.length
      ? [...new Set([...authors, participant])].map((author) => ({
          ...key,
          participant: author,
        }))
      : [{ remoteJid, id, fromMe }];
  }

  /** Marks the messages that one event names deleted. */
  deleteNamed(keys: readonly WAMessageKey[], at: number): void {
    for (const named of keys)
      for (const key of this.asStored(named))
        this.deleteStored(key, 'messages.delete', at);
  }

  /** Marks a message deleted in the half that stores it. */
  deleteStored(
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

  deletionKey(key: WAMessageKey): [string, string, number, string] | undefined {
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
    const row = this.store
      .statement(
        'SELECT at,source FROM message_deletions WHERE jid=? AND id=? AND from_me=? AND participant=?',
      )
      .get(...identity);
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

  visibleMessage(message: WAMessage): WAMessage {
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

  retainAudit(key: WAMessageKey, message: WAMessage): void {
    const identity = this.deletionKey(key);
    if (!identity || !message.message) return;
    this.store
      .statement(
        'UPDATE message_deletions SET audit_json=COALESCE(audit_json,?) WHERE jid=? AND id=? AND from_me=? AND participant=?',
      )
      .run(encode(message), ...identity);
  }

  markDeleted(
    key: WAMessageKey,
    source: Exclude<Deletion['source'], null>,
    at = Date.now(),
    entireChat = false,
  ): void {
    const identity = this.deletionKey(key);
    if (
      !identity ||
      (lacksAuthor(key) && source !== 'chat-delete-boundary' && !entireChat)
    ) {
      this.store.event('message-deletion-unknown', {
        jid: key.remoteJid ?? null,
        id: key.id ?? null,
        reason: 'incomplete-target-identity',
      });
      return;
    }
    this.redactStored(key, source, at);
    const slot = this.historySlot(key);
    if (slot) this.redactStored(slot, source, at);
    // An edit standing in for this original loses its searchable text too. Also
    // when the original is stored: an edit that could not be applied keeps its own.
    // It can be in the person's other chat: `localEditTarget` names the message in
    // the half that stores it, and a history copy by its slot, which has no author.
    // The deletion of a whole chat reaches each row of that chat by itself.
    const [jid, id, fromMe, participant] = identity;
    const rows = this.store
      .halves(jid)
      .filter((half) => !entireChat || half !== jid)
      .flatMap((half) => this.editRows(half, fromMe, participant));
    const inSlot = slot && encode(this.deletionKey(slot));
    for (const orphan of this.orphansOf(id, rows)) {
      const target = encode(this.deletionKey(orphan.target));
      if (
        target === encode(identity) ||
        (target === inSlot &&
          messageParticipant(orphan.message) === participant)
      )
        this.store
          .statement(
            // Another message can be stored in the place of an edit read before.
            `DELETE FROM message_text WHERE message_rowid=
            (SELECT rowid FROM messages WHERE rowid=? AND ${PLAIN_EDIT})`,
          )
          .run(orphan.rowid);
    }
  }

  /**
   * The stored edits that can name a message of this author. An edit names only
   * its own author's message (`localEditTarget`), so its row has the direction
   * and the participant of the target, or no participant when only the message
   * says who wrote it. A target without participant can be of any author.
   * The primary key has those columns: the other bodies, nearly all of the
   * chat, are not read.
   */
  private editRows(
    jid: string,
    fromMe: number,
    participant: string,
  ): StoredRow[] {
    const author = encode([jid, fromMe, participant]);
    const known = this.edits.get(author);
    if (known) return known;
    const rows = this.store
      .statement(
        `SELECT rowid,json FROM messages INDEXED BY sqlite_autoindex_messages_1
        WHERE jid=?1 AND from_me=?2 AND (?3='' OR participant IN ('',?3))
        AND ${PLAIN_EDIT}`,
      )
      .all(jid, fromMe, participant)
      .map((row) => ({ rowid: Number(row.rowid), json: String(row.json) }));
    this.edits.set(author, rows);
    return rows;
  }

  /** Records the deletion of one exact slot and clears the content stored in it. */
  redactStored(
    key: WAMessageKey,
    source: Exclude<Deletion['source'], null>,
    at: number,
  ): void {
    const identity = this.deletionKey(key);
    if (!identity) return;
    this.store
      .statement(
        `INSERT INTO message_deletions VALUES (?,?,?,?,?,?,NULL) ON CONFLICT(jid,id,from_me,participant)
      DO UPDATE SET at=CASE WHEN source='chat-delete-boundary' THEN excluded.at ELSE at END,
      source=CASE WHEN source='chat-delete-boundary' THEN excluded.source ELSE source END`,
      )
      .run(...identity, at, source);
    const [jid, id, fromMe, participant] = identity;
    const rows = fromMe
      ? this.store
          .statement(
            'SELECT rowid,json FROM messages WHERE jid=? AND id=? AND from_me=1',
          )
          .all(jid, id)
      : this.store
          .statement(
            'SELECT rowid,json FROM messages WHERE jid=? AND id=? AND from_me=0 AND participant=?',
          )
          .all(jid, id, participant);
    for (const row of rows) {
      const message = decodeMessage(String(row.json));
      this.retainAudit(key, message);
      message.message = null;
      delete message.messageStubParameters;
      this.store
        .statement('UPDATE messages SET json=? WHERE rowid=?')
        .run(encode(message), Number(row.rowid));
      this.store
        .statement('DELETE FROM message_text WHERE message_rowid=?')
        .run(Number(row.rowid));
    }
  }

  revocationTarget(message: WAMessage): WAMessageKey | undefined {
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
    const self = storedOwnJids(this.store);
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
      !this.store.halves(jid).includes(target.remoteJid) &&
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
          this.store.halves(jid).includes(target.participant)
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

  addPendingEdit(target: WAMessageKey, envelope: WAMessageKey): void {
    const identity = encode(this.deletionKey(target));
    const pending =
      this.store.get<WAMessageKey[]>('message-edit-pending', identity) ?? [];
    if (!pending.some((key) => encode(key) === encode(envelope)))
      this.store.set('message-edit-pending', identity, [...pending, envelope]);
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
      (target.remoteJid && !this.store.halves(jid).includes(target.remoteJid))
    )
      return undefined;
    const author = messageParticipant(envelope);
    const direct = isPn(jid) || isLid(jid);
    if (
      direct
        ? target.participant &&
          !this.store.halves(jid).includes(target.participant)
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
  localEditTarget(envelope: WAMessage): WAMessageKey | undefined {
    const raw = messageEditTarget(envelope);
    const target =
      raw?.fromMe === true
        ? this.senderRelativeTarget(envelope, raw)
        : raw?.fromMe === false
          ? this.receiverRelativeTarget(envelope, raw)
          : undefined;
    if (!target?.id || target.id === envelope.key.id) return undefined;
    // A deletion recorded where the edit arrived keeps withholding it.
    if (this.deletion(target)) return target;
    const row = lacksAuthor(target) && this.messageRow(target);
    if (!row) return this.storedHalf(target);
    // Messages of any author share this slot: another's is not the one it names.
    const author = messageParticipant(envelope);
    const writer = messageParticipant(decodeMessage(String(row.json))) ?? '';
    if (!author) return undefined;
    const names = this.store.halves(jidNormalizedUser(author));
    if (names.includes(jidNormalizedUser(writer))) return target;
    return { ...target, participant: author };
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
      this.store.get<boolean>(
        'resolved-message-edit',
        encode(this.deletionKey(message.key)),
      )
    )
      return undefined;
    const target = this.localEditTarget(message);
    return target && { target, content };
  }

  /** Leaves an edit envelope out of the listings and the search. */
  hideEdit(key: WAMessageKey): void {
    const identity = encode(this.deletionKey(key));
    this.store.set('resolved-message-edit', identity, true);
    const row = this.messageRow(key);
    if (row)
      this.store
        .statement('DELETE FROM message_text WHERE message_rowid=?')
        .run(Number(row.rowid));
  }

  /** Whether an edit replaced the content of this stored message. */
  isEdited(key: WAMessageKey): boolean {
    return (
      this.store.get('message-edit-version', encode(this.deletionKey(key))) !==
      undefined
    );
  }

  /** Stored plain edits in this chat standing in for the missing original `id`. */
  orphanEditRows(jid: string, id: string) {
    return this.orphansOf(
      id,
      this.store
        .statement(
          `SELECT rowid,json FROM messages WHERE jid=? AND ${NAMED_EDIT} AND instr(json,?)>0`,
        )
        .all(jid, JSON.stringify(id))
        .map((row) => ({ rowid: Number(row.rowid), json: String(row.json) })),
    );
  }

  private orphansOf(id: string, rows: StoredRow[]) {
    const named = JSON.stringify(id);
    return rows.flatMap(({ rowid, json }) => {
      if (!json.includes(named)) return [];
      const message = decodeMessage(json);
      const target = this.orphanEdit(message)?.target;
      return target?.id === id ? [{ rowid, message, target }] : [];
    });
  }
}
