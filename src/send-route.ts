import { jidDecode, jidEncode, jidNormalizedUser } from 'baileys';
import type { WAMessageKey } from 'baileys';
import { isLid, isPn } from './identity.js';

type RouteObservation = {
  jid: string;
  source: 'baileys.executeUSyncQuery/lid';
  observedAt: number;
};

/** A per-attempt server association, never a claim of permanent phone ownership. */
export type SendRoute = Readonly<
  RouteObservation &
    (
      | { status: 'proven'; limit: 'server-association-at-query-time' }
      | {
          status: 'unproven';
          limit: 'exact-original-destination-only';
          reason:
            'query-failed' | 'invalid-response' | 'conflicting-identities';
        }
    )
>;

export function unprovenRoute(
  jid: string,
  observedAt: number,
  reason: Extract<SendRoute, { status: 'unproven' }>['reason'],
): SendRoute {
  return {
    status: 'unproven',
    jid,
    source: 'baileys.executeUSyncQuery/lid',
    observedAt,
    limit: 'exact-original-destination-only',
    reason,
  };
}

/**
 * The stanza attributes that tell the account's other devices which phone number
 * a proven-route send went to, as WhatsApp Web does with `peer_recipient_pn` on a
 * 1:1 send to a LID (docs/decisions.md). The phone number is the exact PN the
 * operator named, read from the persisted intent; never one from the SDK's cache,
 * LID digits or an unproven route. A conflicting pair never reaches here: it
 * leaves the route `unproven`, on the PN.
 */
export function peerRecipientAttributes(
  operationJid: string | undefined,
  route: SendRoute | undefined,
): { additionalAttributes: { peer_recipient_pn: string } } | undefined {
  if (
    route?.status !== 'proven' ||
    !operationJid ||
    !isPn(operationJid) ||
    !isLid(route.jid)
  )
    return;
  return { additionalAttributes: { peer_recipient_pn: operationJid } };
}

/** The chat of an own message, when a receipt names one device of the person instead. */
export function receiptChat(key: WAMessageKey): WAMessageKey {
  const jid =
    key.fromMe && !key.participant && key.remoteJid
      ? receiptUserJid(key.remoteJid)
      : undefined;
  return jid && jid !== key.remoteJid ? { ...key, remoteJid: jid } : key;
}

/** Accept only a canonical user/device JID in its own domain, using SDK normalization. */
export function receiptUserJid(jid: string): string | undefined {
  const decoded = jidDecode(jid);
  if (
    !decoded ||
    (decoded.server !== 'lid' && decoded.server !== 's.whatsapp.net')
  )
    return;
  // The SDK's Signal address conversion rejects device 99 outside hosted domains.
  if (
    decoded.device !== undefined &&
    (!Number.isSafeInteger(decoded.device) ||
      decoded.device <= 0 ||
      decoded.device === 99)
  )
    return;
  if (jidEncode(decoded.user, decoded.server, decoded.device) !== jid) return;
  const normalized = jidNormalizedUser(jid);
  return isLid(normalized) || isPn(normalized) ? normalized : undefined;
}
