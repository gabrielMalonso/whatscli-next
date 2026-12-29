import { getContentType, normalizeMessageContent } from 'baileys';
import type { Contact, WAMessage } from 'baileys';
import { CommandError } from './errors.js';
import { isLid, isPn } from './identity.js';
import { messageParticipant } from './output.js';
import type { MessageSelector } from './protocol.js';
import { receiptUserJid } from './send-route.js';
import type { Store } from './store.js';

type QuoteContentType =
  | 'conversation'
  | 'extendedTextMessage'
  | 'imageMessage'
  | 'videoMessage'
  | 'documentMessage';
export type QuoteSnapshot = Readonly<{
  reference: {
    jid: string;
    id: string;
    fromMe: boolean;
    participant: string | null;
  };
  author: string;
  contentType: QuoteContentType;
  text: string;
}>;

/** The same message as named by the caller, for idempotency. */
export function sameSelector(
  a: MessageSelector | undefined,
  b: MessageSelector | undefined,
): boolean {
  return a === undefined
    ? b === undefined
    : b !== undefined &&
        a.id === b.id &&
        a.fromMe === b.fromMe &&
        a.participant === b.participant;
}

const withoutDevice = (jid: string) => receiptUserJid(jid) ?? jid;

/** Select current visible content only. Never read deletion audit, nested quotes or identity aliases. */
export function prepareQuote(
  store: Store,
  jid: string,
  ref: MessageSelector,
  me: Pick<Contact, 'id' | 'lid'> | undefined,
  /** The group names its people by LID. */
  groupByLid = false,
): QuoteSnapshot {
  const group = jid.endsWith('@g.us');
  if (group && !ref.fromMe && !ref.participant)
    throw new CommandError(
      'PRECONDITION_FAILED',
      'A quote in a group requires the exact stored participant',
    );
  const { id, fromMe } = ref;
  // An own message needs no author: there is only one.
  const target = store.locateMessage({
    jid,
    id,
    fromMe,
    ...(!fromMe && ref.participant ? { participant: ref.participant } : {}),
  });
  // Group history sync can carry the author only on the message, not its key.
  const stored = messageParticipant(target);
  // The SDK stores our own group sends with this device's suffix.
  const participant = fromMe && stored ? withoutDevice(stored) : stored;
  // Only direct chats can lack a separate author. Preserve the stored participant as evidence.
  const authorParticipant =
    participant === '' && (fromMe || !group) ? null : participant;
  const pn = me?.id ? receiptUserJid(me.id) : undefined;
  const lid = me?.lid ? receiptUserJid(me.lid) : undefined;
  let author: string;
  if (ref.fromMe) {
    // As WhatsApp does: the account's LID in a LID chat or group, else its number.
    const byLid = isLid(jid) || (group && groupByLid);
    const self = byLid ? lid : pn;
    // In a group the message can be stored with the other identity.
    const own = (author: string | null | undefined) =>
      author == null ||
      author === self ||
      (group && [pn, lid].includes(author));
    if (
      !self ||
      !(byLid ? isLid(self) : isPn(self)) ||
      !own(authorParticipant) ||
      !own(ref.participant)
    ) {
      throw new CommandError(
        'PRECONDITION_FAILED',
        "Own-message quote requires the account's own identity in this conversation, matching the stored author",
      );
    }
    author = self;
  } else {
    author = authorParticipant ?? jid;
    if (
      (!isPn(author) && !isLid(author)) ||
      (!jid.endsWith('@g.us') && author !== jid)
    ) {
      throw new CommandError(
        'PRECONDITION_FAILED',
        'Quote author is unavailable or inconsistent with the exact stored conversation',
      );
    }
  }
  const content = normalizeMessageContent(target.message);
  const contentType = getContentType(content);
  // The SDK selects one field. Never combine that type with another field's text/caption.
  let text: string | null | undefined;
  switch (contentType) {
    case 'conversation':
      text = content?.conversation;
      break;
    case 'extendedTextMessage':
      text = content?.extendedTextMessage?.text;
      break;
    case 'imageMessage':
      text = content?.imageMessage?.caption;
      break;
    case 'videoMessage':
      text = content?.videoMessage?.caption;
      break;
    case 'documentMessage':
      text = content?.documentMessage?.caption;
      break;
    default:
      throw new CommandError(
        'PRECONDITION_FAILED',
        'Quote requires stored text or an image/video/document caption up to 64 KiB',
      );
  }
  if (
    typeof text !== 'string' ||
    !text.length ||
    Buffer.byteLength(text) > 65536
  ) {
    throw new CommandError(
      'PRECONDITION_FAILED',
      'Quote requires stored text or an image/video/document caption up to 64 KiB',
    );
  }
  return {
    reference: { jid, id: ref.id, fromMe: ref.fromMe, participant },
    author,
    contentType,
    text,
  };
}

/** Reconstruct only the minimum SDK quote; cryptographic/media fields and quoted chains never enter it. */
export function quotedMessage(snapshot: QuoteSnapshot): WAMessage {
  const { reference, author, text, contentType } = snapshot;
  // The SDK names the account's number as the author of every own message. As a participant,
  // it takes the author it is given.
  const ownLid = reference.fromMe && isLid(author);
  const message =
    contentType === 'conversation'
      ? { conversation: text }
      : contentType === 'extendedTextMessage'
        ? { extendedTextMessage: { text } }
        : contentType === 'imageMessage'
          ? { imageMessage: { caption: text } }
          : contentType === 'videoMessage'
            ? { videoMessage: { caption: text } }
            : { documentMessage: { caption: text } };
  return {
    key: {
      remoteJid: reference.jid,
      id: reference.id,
      fromMe: reference.fromMe && !ownLid,
      ...(ownLid
        ? { participant: author }
        : reference.participant === null
          ? {}
          : { participant: reference.participant }),
    },
    message,
  };
}
