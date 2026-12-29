import { jidNormalizedUser, toNumber } from 'baileys';
import type { BaileysEventMap, WAMessageKey } from 'baileys';
import { ownJids } from './own-jids.js';
import type { Account } from './own-jids.js';

type ReadReceipt = BaileysEventMap['message-receipt.update'][number];

/**
 * The message a receipt from this account's own device read, and when; null for
 * anyone else's receipt or one without a read time.
 */
export function ownRead(
  me: Account,
  { key, receipt }: ReadReceipt,
): { key: WAMessageKey; readAt: number } | null {
  if (!receipt.userJid || receipt.readTimestamp == null) return null;
  const isSelf = (jid: string): boolean =>
    ownJids(me).includes(jidNormalizedUser(jid));
  if (!isSelf(receipt.userJid)) return null;
  // In a group the SDK puts the reading device in participant; only
  // another author's JID there narrows which message was read.
  const { participant, ...target } = key;
  return {
    key: participant && !isSelf(participant) ? key : target,
    readAt: toNumber(receipt.readTimestamp),
  };
}
