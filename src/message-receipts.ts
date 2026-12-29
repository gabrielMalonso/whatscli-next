import { isJidGroup, jidNormalizedUser, toNumber } from 'baileys';
import type { BaileysEventMap, WAMessageKey } from 'baileys';
import { chatKind, isLid } from './identity.js';
import { ownJids } from './own-jids.js';
import type { Account } from './own-jids.js';
import type { StoreRecords } from './store-types.js';

type Source = Pick<StoreRecords, 'statement'> & {
  /** The other JID of a proven person. */
  knownPeer(jid: string): string | null;
};

type Receipt = Pick<
  BaileysEventMap['message-receipt.update'][number]['receipt'],
  'userJid' | 'receiptTimestamp' | 'readTimestamp' | 'playedTimestamp'
>;

/** The name of each time, and its column. */
const TIMES = [
  ['deliveredAt', 'delivered_at'],
  ['readAt', 'read_at'],
  ['playedAt', 'played_at'],
] as const;

/** When the other person received, read and played a message, in milliseconds. Only what was seen. */
export type ReceiptTimes = Partial<Record<(typeof TIMES)[number][0], number>>;

/** In milliseconds; null for what is no time. */
function timeOf(value: Receipt['readTimestamp']): number | null {
  const seconds = value == null ? 0 : toNumber(value);
  return Number.isSafeInteger(seconds) && seconds > 0 ? seconds * 1000 : null;
}

/**
 * Who received and who read an own message, as far as this runtime saw: how many people in a
 * group, whose size is not known, so the numbers never say that everyone did; and when, in a
 * direct chat.
 */
export class MessageReceipts {
  constructor(private readonly store: Source) {}

  observe(
    { remoteJid: jid, id, fromMe }: WAMessageKey,
    receipt: Receipt,
    me: Account,
  ): void {
    if (!jid || !id || !fromMe || !receipt.userJid) return;
    const person = jidNormalizedUser(receipt.userJid);
    const own = ownJids(me);
    // Without both own JIDs, another device of the account could pass for a member.
    if (!person || own.length < 2 || own.includes(person)) return;
    // A receipt can name one device of the person.
    const chat = jidNormalizedUser(jid);
    if (chatKind(chat) === 'direct') {
      this.observeTimes(chat, id, receipt);
      return;
    }
    if (!isJidGroup(jid)) return;
    const read = receipt.readTimestamp ?? receipt.playedTimestamp;
    if (read == null && receipt.receiptTimestamp == null) return;
    this.store
      .statement(
        `INSERT INTO group_receipts VALUES (?,?,?,?)
          ON CONFLICT DO UPDATE SET read=1 WHERE excluded.read=1 AND read=0`,
      )
      .run(jid, id, person, read == null ? 0 : 1);
  }

  /** Each device of the person answers, in any order: the first time of each kind stays. */
  private observeTimes(jid: string, id: string, receipt: Receipt): void {
    const times = [
      timeOf(receipt.receiptTimestamp),
      timeOf(receipt.readTimestamp),
      timeOf(receipt.playedTimestamp),
    ];
    if (times.every((time) => time === null)) return;
    const first = TIMES.map(
      ([, column]) =>
        `${column}=MIN(COALESCE(${column},excluded.${column}),COALESCE(excluded.${column},${column}))`,
    );
    this.store
      .statement(
        `INSERT INTO direct_receipts VALUES (?,?,?,?,?)
          ON CONFLICT DO UPDATE SET ${first.join(',')}`,
      )
      .run(jid, id, ...times);
  }

  /** Undefined when nothing was observed. */
  of(key: WAMessageKey) {
    const { remoteJid: jid, id, fromMe } = key;
    if (!jid || !id || !fromMe) return undefined;
    if (isJidGroup(jid)) return this.people(jid, id);
    return chatKind(jid) === 'direct' ? this.times(jid, id) : undefined;
  }

  /** A receipt can come under the person's other JID. */
  private times(jid: string, id: string): ReceiptTimes | undefined {
    const row = this.store
      .statement(
        `SELECT ${TIMES.map(([, column]) => `MIN(${column}) AS ${column}`).join(',')}
          FROM direct_receipts WHERE jid IN (?,?) AND id=?`,
      )
      .get(jid, this.store.knownPeer(jid), id);
    const seen = TIMES.flatMap(([name, column]) =>
      row?.[column] == null ? [] : [[name, Number(row[column])] as const],
    );
    return seen.length ? Object.fromEntries(seen) : undefined;
  }

  /** Whether each person read it, or was only seen to receive it. */
  private seenBy(jid: string, id: string): Map<string, boolean> {
    const people = new Map(
      this.store
        .statement(
          'SELECT person,read FROM group_receipts WHERE jid=? AND id=?',
        )
        .all(jid, id)
        .map((row) => [String(row.person), row.read === 1]),
    );
    // One person can answer under the number and under the LID, which stays. The smaller side
    // is enough to find the pairs, and most groups have only one.
    const lids = [...people.keys()].filter(isLid);
    const numbers = [...people.keys()].filter((person) => !isLid(person));
    for (const person of lids.length < numbers.length ? lids : numbers) {
      const peer = this.store.knownPeer(person);
      if (!peer || !people.has(peer)) continue;
      const [lid, number] = isLid(person) ? [person, peer] : [peer, person];
      if (people.get(number)) people.set(lid, true);
      people.delete(number);
    }
    return people;
  }

  private people(jid: string, id: string) {
    const people = this.seenBy(jid, id);
    if (!people.size) return undefined;
    return {
      delivered: people.size,
      read: [...people.values()].filter(Boolean).length,
    };
  }

  /** The same messages, and who the numbers of each own message in a group are. */
  withPeople<
    View extends { jid: string | null; id: string | null; receipts?: unknown },
  >(views: readonly View[]) {
    return views.map((view) => {
      const { jid, id, receipts } = view;
      // Without the numbers, as after a deletion, nobody is named either.
      if (!receipts || !jid || !id || !isJidGroup(jid)) return view;
      const people = [...this.seenBy(jid, id)].map(([person, read]) => ({
        jid: person,
        read,
      }));
      return { ...view, receipts: { ...receipts, people } };
    });
  }
}
