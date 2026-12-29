import type { StatementSync } from 'node:sqlite';
import { proto } from 'baileys';
import type { WAMessageKey, WAMessageUpdate } from 'baileys';
import { chatKind } from './identity.js';
import { isPersonMessage } from './store-classify.js';
import { decode, decodeMessage } from './store-codec.js';
import { actsOnMessage, isSendOperation } from './store-types.js';
import type { RequestRecord } from './store-types.js';

/** What the activity of this CLI's own sends needs from the store. */
type Source = {
  transaction(work: () => void): void;
  statement(sql: string): StatementSync;
  get<T>(category: string, id: string): T | undefined;
  set(category: string, id: string, value: unknown): void;
  event(kind: string, data: unknown): void;
  updateMessage(change: WAMessageUpdate): void;
  /** Raises the chat's activity, never lowers it; whether it moved. */
  observeActivity(jid: string, timestamp: number): boolean;
};

const destination = ({ operation, route }: RequestRecord): string =>
  route?.status === 'proven' ? route.jid : (operation.jid ?? '');

const isMessage = ({ operation }: RequestRecord): boolean =>
  isSendOperation(operation) && !actsOnMessage(operation);

/**
 * A message this CLI sent moves its chat, as in WhatsApp, once there is evidence
 * that the server accepted it: to the message's own time, never backwards. The
 * SDK's return is not evidence. See docs/decisions.md.
 */
export class OwnSendActivity {
  constructor(private readonly store: Source) {}

  /** The message was just stored; the evidence may have come before it. */
  stored(jid: string, id: string): void {
    const waiting = `${jid} ${id}`;
    const received = this.store.get('group-send-receipt', waiting) === true;
    if (received) this.store.set('group-send-receipt', waiting, null);
    if (
      received ||
      this.requests(id).some(
        (request) =>
          isMessage(request) &&
          destination(request) === jid &&
          request.acceptance === 'server-ack',
      )
    )
      this.accepted(jid, id);
  }

  /**
   * A group reports only per-participant receipts, never a message status. Any
   * device's receipt for a message this CLI sent proves the server accepted
   * it, and says nothing about the other members. It counts when the server's own
   * answer was missed: a reaction may then show, a deletion or an edit take effect,
   * and a message move the chat's activity, while the request's `acceptance` of a
   * message still waits for that answer.
   */
  groupReceipt({ remoteJid: jid, id, fromMe }: WAMessageKey): void {
    if (fromMe !== true || !id || !jid?.endsWith('@g.us')) return;
    const requests = this.requests(id).filter(
      (request) => destination(request) === jid,
    );
    if (
      requests.some(
        ({ operation, acceptance }) =>
          actsOnMessage(operation) && acceptance === 'unknown',
      )
    )
      this.store.updateMessage({
        key: { remoteJid: jid, id, fromMe },
        update: { status: proto.WebMessageInfo.Status.SERVER_ACK },
      });
    if (!requests.some(isMessage)) return;
    // Kept while the receipt is ahead of the SDK's return.
    if (!this.row(jid, id))
      this.store.set('group-send-receipt', `${jid} ${id}`, true);
    else this.accepted(jid, id);
  }

  /**
   * One-off, when the runtime starts: older builds left a chat's activity as it
   * was after a send. Only sends with recorded acceptance count, and activity
   * only grows. A group send has no acceptance of its own: a participant's
   * journaled receipt is its evidence. A failure rolls back whole, and the next
   * start tries again.
   */
  fill(): void {
    try {
      this.store.transaction(() => this.fillAll());
    } catch {
      this.store.event('own-send-activity-fill-failed', {});
    }
  }

  private fillAll(): void {
    const { store } = this;
    const marker = 'own-send-activity';
    if (store.get<unknown>('store-repair', marker) !== undefined) return;
    const received = new Set(
      store
        .statement(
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
    for (const row of store.statement('SELECT json FROM requests').all()) {
      const request = decode<RequestRecord>(String(row.json));
      const { messageId, acceptance } = request;
      if (!messageId || !isMessage(request)) continue;
      const jid = destination(request);
      if (
        acceptance !== 'server-ack' &&
        !(chatKind(jid) === 'group' && received.has(`${jid} ${messageId}`))
      )
        continue;
      filled.sends++;
      if (this.accepted(jid, messageId)) moved.add(jid);
    }
    filled.chats = moved.size;
    store.event('own-send-activity-filled', filled);
    store.set('store-repair', marker, { at: Date.now(), ...filled });
  }

  /** The request of a deletion or an edit this CLI sent. */
  change(
    { id, fromMe }: WAMessageKey,
    kind: 'delete' | 'edit',
  ): RequestRecord | undefined {
    return fromMe && id
      ? this.requests(id).find(({ operation }) => operation.kind === kind)
      : undefined;
  }

  /** When each edit of this message was asked for, of those not known to be accepted. */
  waitingEdits(jid: string, id: string): number[] {
    return this.store
      .statement(
        `SELECT json FROM requests WHERE json_extract(json,'$.operation.kind')='edit'
          AND json_extract(json,'$.target.jid')=? AND json_extract(json,'$.target.id')=?
          AND json_extract(json,'$.acceptance')='unknown'`,
      )
      .all(jid, id)
      .flatMap((row) => {
        const { operation } = decode<RequestRecord>(String(row.json));
        return operation.kind === 'edit' ? operation.at : [];
      });
  }

  private requests(id: string): RequestRecord[] {
    return this.store
      .statement(
        "SELECT json FROM requests WHERE json_extract(json,'$.messageId')=?",
      )
      .all(id)
      .map((row) => decode<RequestRecord>(String(row.json)));
  }

  /** The stored message, with its content from before a deletion. */
  private row(jid: string, id: string) {
    return this.store
      .statement(
        `SELECT m.timestamp,COALESCE(d.audit_json,m.json) AS original FROM messages m
          LEFT JOIN message_deletions d ON d.jid=m.jid AND d.id=m.id AND d.from_me=1
          WHERE m.jid=? AND m.id=? AND m.from_me=1`,
      )
      .get(jid, id);
  }

  /**
   * The server accepted the message. Needs it stored (`stored` tries again) and
   * an existing chat, and returns whether the chat moved.
   */
  accepted(jid: string, id: string): boolean {
    const row = this.row(jid, id);
    if (!row || !isPersonMessage(decodeMessage(String(row.original))))
      return false;
    const timestamp = Number(row.timestamp);
    // A late receipt says nothing about a chat deleted since, and started again.
    if (timestamp <= (this.store.get<number>('chat-deleted-through', jid) ?? 0))
      return false;
    return this.store.observeActivity(jid, timestamp);
  }
}
