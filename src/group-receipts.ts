import { isJidGroup, jidNormalizedUser } from 'baileys';
import type { BaileysEventMap, Contact, WAMessageKey } from 'baileys';
import { isLid } from './identity.js';
import type { StoreRecords } from './store-types.js';

type Source = Pick<StoreRecords, 'statement'> & {
  /** The other JID of a proven person. */
  knownPeer(jid: string): string | null;
};

type Receipt = Pick<
  BaileysEventMap['message-receipt.update'][number]['receipt'],
  'userJid' | 'receiptTimestamp' | 'readTimestamp' | 'playedTimestamp'
>;

/**
 * Who received and who read an own message in a group, as far as this runtime saw. How many
 * members the group had is not known, so the numbers never say that everyone did.
 */
export class GroupReceipts {
  constructor(private readonly store: Source) {}

  observe(
    { remoteJid: jid, id, fromMe }: WAMessageKey,
    receipt: Receipt,
    me: Pick<Contact, 'id' | 'lid'> | undefined,
  ): void {
    if (!jid || !isJidGroup(jid) || !id || !fromMe || !receipt.userJid) return;
    const person = jidNormalizedUser(receipt.userJid);
    const own = [me?.id, me?.lid].map(
      (self) => self && jidNormalizedUser(self),
    );
    // Without both own JIDs, another device of the account could pass for a member.
    if (!person || !own.every(Boolean) || own.includes(person)) return;
    const read = receipt.readTimestamp ?? receipt.playedTimestamp;
    if (read == null && receipt.receiptTimestamp == null) return;
    this.store
      .statement(
        `INSERT INTO group_receipts VALUES (?,?,?,?)
          ON CONFLICT DO UPDATE SET read=1 WHERE excluded.read=1 AND read=0`,
      )
      .run(jid, id, person, read == null ? 0 : 1);
  }

  /** Undefined when nobody was observed. */
  of({ remoteJid: jid, id, fromMe }: WAMessageKey) {
    if (!jid || !isJidGroup(jid) || !id || !fromMe) return undefined;
    const people = new Map(
      this.store
        .statement(
          'SELECT person,read FROM group_receipts WHERE jid=? AND id=?',
        )
        .all(jid, id)
        .map((row) => [String(row.person), row.read === 1]),
    );
    if (!people.size) return undefined;
    // One person can answer under the number and under the LID. The smaller side is enough
    // to find the pairs, and most groups have only one.
    const lids = [...people.keys()].filter(isLid);
    const numbers = [...people.keys()].filter((person) => !isLid(person));
    for (const person of lids.length < numbers.length ? lids : numbers) {
      const peer = this.store.knownPeer(person);
      if (!peer || !people.has(peer)) continue;
      if (people.get(person)) people.set(peer, true);
      people.delete(person);
    }
    return {
      delivered: people.size,
      read: [...people.values()].filter(Boolean).length,
    };
  }
}
