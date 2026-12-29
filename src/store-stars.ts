import { jidNormalizedUser } from 'baileys';
import type { WAMessage, WAMessageKey, WAMessageUpdate } from 'baileys';
import type { StarAction } from './app-state.js';
import { isLid } from './identity.js';
import { messageParticipant } from './output.js';
import { receiptUserJid } from './send-route.js';
import { decode, decodeMessage, encode } from './store-codec.js';
import type { Contacts } from './store-contacts.js';
import type { StoredMessages } from './store-messages.js';
import { STARRED } from './store-schema.js';
import type { RequestRecord, StoreRecords } from './store-types.js';

type Star = {
  starred: boolean;
  /** The version of the app state that brought the change. */
  version: number;
  /** When the change was made, in milliseconds. */
  time: number;
};

/** The author only for another person's group message, and empty otherwise. */
type StarKey = [jid: string, id: string, fromMe: boolean, author: string];

type Source = Pick<StoreRecords, 'statement' | 'get' | 'set'> &
  Pick<Contacts, 'halves'> &
  Pick<StoredMessages, 'visibleMessage' | 'deletion'>;

/** Whether `a` is the last of two changes, in the order of the server. */
const newer = (a: Star, b: Star) =>
  (a.version - b.version || a.time - b.time) >= 0;

/**
 * The SDK's event of a star leaves out the author of a group message, so it
 * could mark the message of someone else. The app-state notice says it all.
 */
export function withoutStar({ key, update }: WAMessageUpdate): WAMessageUpdate {
  const { starred: _starred, ...rest } = update;
  return { key, update: rest };
}

/**
 * Which messages the account starred. A star can arrive before its message, so
 * it is kept apart. The server gives each change a version, also to those of
 * this CLI, so the order in which they arrive does not matter.
 */
export class Stars {
  constructor(private readonly store: Source) {}

  /** A change of the app state: of another device, or of this CLI once accepted. */
  changed(action: StarAction, version: number): void {
    const { jid, id, fromMe, author = '', starred, time } = action;
    const key = encode([jid, id, fromMe, author] satisfies StarKey);
    const star = { starred, version, time };
    const last = this.store.get<Star>('star', key);
    if (!last || newer(star, last)) this.store.set('star', key, star);
  }

  /** A star of this CLI whose record the server took. */
  accepted({
    operation,
    target,
    patchJid,
    appStateResponse,
  }: RequestRecord): void {
    if (operation.kind !== 'star' || !target || !appStateResponse) return;
    const { id, fromMe, participant } = target;
    this.changed(
      {
        jid: patchJid ?? operation.jid,
        id,
        fromMe,
        author: receiptUserJid(participant ?? '') ?? '',
        starred: operation.value,
        time: appStateResponse.receivedAt,
      },
      appStateResponse.version,
    );
  }

  /** `key` is that of the original when the message is an edit that stands in for it. */
  isStarred(message: WAMessage, key: WAMessageKey = message.key): boolean {
    const { remoteJid: jid, id, fromMe } = key;
    if (!jid || !id || typeof fromMe !== 'boolean') return false;
    const last = this.authors(key === message.key ? message : { key })
      .flatMap((author) =>
        this.store
          .halves(jid)
          .map((half) =>
            this.store.get<Star>(
              'star',
              encode([half, id, fromMe, author] satisfies StarKey),
            ),
          ),
      )
      .reduce(
        (last, star) => (star && !(last && newer(last, star)) ? star : last),
        undefined,
      );
    // The history says it in the message.
    return last ? last.starred : message.starred === true;
  }

  /** The names under which a record can have the author of the message. */
  private authors(message: Pick<WAMessage, 'key' | 'participant'>): string[] {
    const { remoteJid: jid, id, fromMe } = message.key;
    if (fromMe || !jid!.endsWith('@g.us')) return [''];
    const author = jidNormalizedUser(messageParticipant(message) ?? '');
    const names = author ? this.store.halves(author) : [];
    if (names.some(isLid)) return names;
    // Without the LID, the record of that ID is of this message only if the
    // group has no other with it.
    const rows = this.store
      .statement(
        'SELECT 1 FROM messages WHERE jid=? AND id=? AND from_me=0 LIMIT 2',
      )
      .all(jid!, id!);
    if (rows.length > 1) return names;
    const prefix = encode([jid, id, false]).slice(0, -1);
    const records = this.store
      .statement(
        "SELECT id FROM values_store WHERE category='star' AND id>? AND id<?",
      )
      .all(`${prefix},`, `${prefix}-`)
      .map((row) => decode<StarKey>(String(row.id))[3]);
    return records.length === 1 ? records : names;
  }

  /** The starred messages stored here and not deleted, the newest message first. */
  list(limit: number, offset: number, jid?: string): WAMessage[] {
    const chats = jid === undefined ? undefined : this.store.halves(jid);
    const found = new Map<number, number>();
    const add = (rows: Record<string, unknown>[]) => {
      for (const { rowid, jid, timestamp } of rows)
        if (!chats || chats.includes(String(jid)))
          found.set(Number(rowid), Number(timestamp));
    };
    add(
      this.store
        .statement(`SELECT rowid,jid,timestamp FROM messages WHERE ${STARRED}`)
        .all(),
    );
    const stored = this.store.statement(
      'SELECT rowid,jid,timestamp FROM messages WHERE jid=? AND id=? AND from_me=?',
    );
    for (const row of this.store
      .statement(
        "SELECT id FROM values_store WHERE category='star' AND json_extract(json,'$.starred')",
      )
      .all()) {
      const [chat, id, fromMe] = decode<StarKey>(String(row.id));
      if (chats && !chats.includes(chat)) continue;
      for (const half of this.store.halves(chat))
        add(stored.all(half, id, Number(fromMe)));
    }
    const body = this.store.statement(
      'SELECT json FROM messages WHERE rowid=?',
    );
    const page: WAMessage[] = [];
    let skipped = 0;
    for (const [rowid, timestamp] of [...found].sort(
      ([a, one], [b, other]) => other - one || b - a,
    )) {
      if (page.length === limit) break;
      const message = decodeMessage(String(body.get(rowid)!.json));
      if (!this.isStarred(message) || this.gone(message, timestamp)) continue;
      if (skipped < offset) skipped++;
      else page.push(this.store.visibleMessage(message));
    }
    return page;
  }

  /** Deleted, or in a chat that was deleted since. Deleting that of a LID covers the number, and not the reverse. */
  private gone({ key }: WAMessage, timestamp: number): boolean {
    return (
      this.store.deletion(key) !== undefined ||
      this.store
        .halves(key.remoteJid!)
        .filter((half) => half === key.remoteJid || isLid(half))
        .some(
          (half) =>
            timestamp <=
            (this.store.get<number>('chat-deleted-through', half) ?? -1),
        )
    );
  }
}
