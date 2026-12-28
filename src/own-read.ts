import { jidNormalizedUser, toNumber } from 'baileys';
import type { BaileysEventMap, Contact, WAMessageKey } from 'baileys';

type ReadReceipt = BaileysEventMap['message-receipt.update'][number];

/**
 * The message a receipt from this account's own device read, and when; null for
 * anyone else's receipt or one without a read time.
 */
export function ownRead(
  me: Pick<Contact, 'id' | 'lid'> | undefined,
  { key, receipt }: ReadReceipt,
): { key: WAMessageKey; readAt: number } | null {
  if (!receipt.userJid || receipt.readTimestamp == null) return null;
  const isSelf = (jid: string): boolean =>
    [me?.id, me?.lid].some(
      (self) => self && jidNormalizedUser(self) === jidNormalizedUser(jid),
    );
  if (!isSelf(receipt.userJid)) return null;
  // In a group the SDK puts the reading device in participant; only
  // another author's JID there narrows which message was read.
  const { participant, ...target } = key;
  return {
    key: participant && !isSelf(participant) ? key : target,
    readAt: toNumber(receipt.readTimestamp),
  };
}
