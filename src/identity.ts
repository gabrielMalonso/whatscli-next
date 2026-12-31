import { CommandError } from './errors.js';
/** Accept exact, device-independent user/group identifiers; never interpret a LID as a phone. */
export function recipientJid(value: string): string {
  if (
    !/^(?:[1-9]\d{7,14}@s\.whatsapp\.net|[1-9]\d*@lid|[1-9]\d*(?:-\d+)?@g\.us)$/.test(
      value,
    )
  ) {
    throw new CommandError(
      'INVALID_ARGUMENT',
      'Use an exact JID (@s.whatsapp.net, @lid or @g.us)',
    );
  }
  return value;
}

/** WhatsApp itself writes from it, and takes no answer. */
const OFFICIAL = '0@s.whatsapp.net';

/** What can be read here and never written to: a recipient, or WhatsApp's own chat. */
export const readableJid = (value: string): string =>
  value === OFFICIAL ? value : recipientJid(value);

/** Require the caller to supply the international prefix; never guess country or area code. */
export function internationalPhone(value: string): string {
  if (!/^\+[1-9]\d{7,14}$/.test(value))
    throw new CommandError(
      'INVALID_ARGUMENT',
      'phone must be explicitly international: + followed by 8 to 15 digits',
    );
  return value;
}

// Brazilian mobiles gained a leading 9 (55 DD 9XXXXXXXX), but accounts registered
// before that keep the 8-digit JID (55 DD XXXXXXXX). WhatsApp answers a phone query
// with the account's own JID, so both spellings name one subscriber only when
// WhatsApp itself returns the other form for that exact query.
function brazilMobileKey(digits: string): string | undefined {
  const match = /^55([1-9]\d)9?([6-9]\d{7})$/.exec(digits);
  return match ? `55${match[1]}${match[2]}` : undefined;
}

export function sameBrazilMobile(phone: string, jid: string): boolean {
  if (!isPn(jid)) return false;
  const queried = brazilMobileKey(phone.replace(/^\+/, ''));
  return (
    queried !== undefined &&
    queried === brazilMobileKey(jid.slice(0, jid.indexOf('@')))
  );
}

/**
 * The whole number that a shared contact claims (`waid`) for one written without its country, or
 * null when what is written is not the end of it. A Brazilian mobile can lack the ninth digit in
 * either, and keeps the spelling that was written. It is the sender's word: it names nobody, and only `resolve` confirms it.
 */
export function claimedPhone(written: string, waid: string): string | null {
  // A leading zero is for calls inside the country. Fewer digits than a number has prove nothing.
  const digits = written.replace(/\D/g, '').replace(/^0+/, '');
  if (written.startsWith('+') || digits.length < 7) return null;
  if (!/^[1-9]\d{7,14}$/.test(waid)) return null;
  const key = brazilMobileKey(waid);
  const spellings = key
    ? [waid, key, `${key.slice(0, 4)}9${key.slice(4)}`]
    : [waid];
  const whole = spellings.find((spelling) => spelling.endsWith(digits));
  return whole ? `+${whole}` : null;
}

// Both PN spellings of a Brazilian mobile, so an inconclusive lookup can revoke
// a verification stored under either one.
export function brazilMobileJids(phone: string): string[] {
  const key = brazilMobileKey(phone.replace(/^\+/, ''));
  if (key === undefined) return [];
  return [key, `${key.slice(0, 4)}9${key.slice(4)}`].map(
    (digits) => `${digits}@s.whatsapp.net`,
  );
}

export const isPn = (value: string): boolean =>
  /^[1-9]\d{7,14}@s\.whatsapp\.net$/.test(value);
export const isLid = (value: string): boolean => /^[1-9]\d*@lid$/.test(value);

export function contactJid(value: string): string {
  if (!isPn(value) && !isLid(value))
    throw new CommandError(
      'INVALID_ARGUMENT',
      'contact requires an exact PN or LID JID',
    );
  return value;
}

export type IdentitySource =
  | 'lid-mapping.update'
  | 'messaging-history.set'
  | 'contacts.upsert'
  | 'contacts.update'
  | 'message-key'
  | 'baileys.key-store'
  // The server's answer to a send-route USync LID query, recorded as it was given.
  | 'baileys.executeUSyncQuery/lid';
export type RecipientCheck = {
  status: 'confirmed' | 'unknown';
  /** The first one is from before 2026-12-30. */
  source: 'baileys.onWhatsApp' | 'baileys.executeUSyncQuery/contact';
  observedAt: number;
};

/**
 * The phone-number user part of a linked account's own PN JID, ignoring any
 * device suffix. A LID or any other form yields null: no phone is inferred.
 */
export function accountUser(jid: string | null | undefined): string | null {
  return (
    /^([1-9]\d{7,14})(?::\d+)?@s\.whatsapp\.net$/.exec(jid ?? '')?.[1] ?? null
  );
}

/**
 * Normalize an account expectation to the PN user part. Accepts bare digits
 * (optionally with +) or the account's PN JID with or without a device
 * suffix. A LID is refused rather than compared with a phone number.
 */
export function expectedAccount(value: string): string {
  const user = /^\+?([1-9]\d{7,14})$/.exec(value)?.[1] ?? accountUser(value);
  if (!user)
    throw new CommandError(
      'INVALID_ARGUMENT',
      'expect-account must be the account phone number (international digits) or its @s.whatsapp.net JID; a LID is not accepted',
    );
  return user;
}

/** Chat kinds by exact JID form. Never inferred from names or digits. */
export const chatKinds = ['direct', 'group', 'broadcast', 'other'] as const;
export type ChatKind = (typeof chatKinds)[number];
export function chatKind(jid: string): ChatKind {
  // Only exact PN and LID user JIDs; device-suffixed or malformed ids are other.
  if (isPn(jid) || isLid(jid)) return 'direct';
  if (jid.endsWith('@g.us')) return 'group';
  // Includes status@broadcast and broadcast lists.
  if (jid.endsWith('@broadcast')) return 'broadcast';
  return 'other';
}
