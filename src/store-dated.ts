import type { WAMessage } from 'baileys';
import { decodeMessage } from './store-codec.js';
import type { Contacts } from './store-contacts.js';
import type { StoredMessages } from './store-messages.js';
import { eitherHalf, notResolvedEdit, placeText } from './store-sql.js';
import type { Place } from './store-sql.js';
import type { StoreRecords } from './store-types.js';

type Source = Pick<StoreRecords, 'statement'> &
  Pick<Contacts, 'knownPeer'> &
  Pick<StoredMessages, 'visibleMessage'>;

/** Reads a conversation by time. The same rows as `messages()`, over both halves of a proven person. */
export class DatedMessages {
  constructor(private readonly store: Source) {}

  /** Whether there is a message from one second until before another. */
  has(jid: string, from: number, until: number): boolean {
    return (
      this.store
        .statement(
          `${eitherHalf(
            (half) => `SELECT 1 FROM messages m
        WHERE m.jid=${half} AND m.timestamp>=?3 AND m.timestamp<?4 AND ${notResolvedEdit}`,
          )} LIMIT 1`,
        )
        .get(jid, this.store.knownPeer(jid), from, until) !== undefined
    );
  }

  /** The messages after a place, oldest first: exactly the order of `messages()` backwards. */
  after(
    jid: string,
    place: Place,
    limit: number,
  ): { messages: WAMessage[]; next: string | null } {
    const rows = this.store
      .statement(
        `${eitherHalf(
          (
            half,
          ) => `SELECT m.json,m.timestamp AS timestamp,m.rowid AS position FROM messages m
        WHERE m.jid=${half} AND (m.timestamp,m.rowid)>(?3,?4) AND ${notResolvedEdit}`,
        )} ORDER BY timestamp,position LIMIT ?5`,
      )
      .all(
        jid,
        this.store.knownPeer(jid),
        place.timestamp,
        place.position,
        limit + 1,
      );
    const last = rows[limit - 1];
    return {
      messages: rows
        .slice(0, limit)
        .map(({ json }) =>
          this.store.visibleMessage(decodeMessage(String(json))),
        ),
      next:
        last && rows.length > limit
          ? placeText({
              timestamp: Number(last.timestamp),
              position: Number(last.position),
            })
          : null,
    };
  }
}
