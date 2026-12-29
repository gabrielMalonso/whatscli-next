import { getContentType, normalizeMessageContent } from 'baileys';
import type { Contact, proto, WAMessage } from 'baileys';
import { CommandError } from './errors.js';
import { isLid, isPn } from './identity.js';
import { isViewOnce, messageParticipant } from './output.js';
import type { MessageSelector } from './protocol.js';
import { receiptUserJid } from './send-route.js';
import type { Store } from './store.js';

/** What a quote says about a message that has no text: enough for its preview, never its file. */
type QuoteDetails = Readonly<{
  seconds?: number;
  /** A voice message, not a sound file. */
  ptt?: true;
  fileName?: string;
  displayName?: string;
  viewOnce?: true;
}>;
type QuoteContentType =
  | 'conversation'
  | 'extendedTextMessage'
  | 'imageMessage'
  | 'videoMessage'
  | 'ptvMessage'
  | 'audioMessage'
  | 'documentMessage'
  | 'stickerMessage'
  | 'contactMessage'
  | 'contactsArrayMessage';
export type QuoteSnapshot = Readonly<{
  reference: {
    jid: string;
    id: string;
    fromMe: boolean;
    participant: string | null;
  };
  author: string;
  contentType: QuoteContentType;
  /** Null for a message that is not text and has no caption. */
  text: string | null;
  details?: QuoteDetails;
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

const MAX_TEXT = 65536;

/** The SDK selects one field. Never combine that type with another field's text/caption. */
function quotedContent(
  message: proto.IMessage | null | undefined,
): Pick<QuoteSnapshot, 'contentType' | 'text' | 'details'> {
  const content = normalizeMessageContent(message);
  const type = getContentType(content);
  const viewOnce = isViewOnce(message) ? { viewOnce: true as const } : {};
  const media = (
    contentType: QuoteContentType,
    caption: string | null | undefined,
    found: { [K in keyof QuoteDetails]: QuoteDetails[K] | null } = {},
  ) => {
    const details = Object.fromEntries(
      Object.entries({ ...found, ...viewOnce }).filter(([, value]) => value),
    );
    return {
      contentType,
      text: caption || null,
      ...(Object.keys(details).length ? { details } : {}),
    };
  };
  const select = () => {
    switch (type) {
      case 'conversation':
        return { contentType: type, text: content?.conversation || undefined };
      case 'extendedTextMessage':
        return {
          contentType: type,
          text: content?.extendedTextMessage?.text || undefined,
        };
      case 'imageMessage':
        return media(type, content?.imageMessage?.caption);
      case 'videoMessage':
      case 'ptvMessage':
        return media(type, content?.[type]?.caption, {
          seconds: content?.[type]?.seconds ?? null,
        });
      case 'audioMessage':
        return media(type, null, {
          seconds: content?.audioMessage?.seconds ?? null,
          ptt: content?.audioMessage?.ptt ? true : null,
        });
      case 'documentMessage': {
        const { caption, fileName } = content?.documentMessage ?? {};
        return media(type, caption, {
          // As the caption, it is what a preview shows.
          fileName: caption ? null : (fileName ?? null),
        });
      }
      case 'stickerMessage':
      case 'lottieStickerMessage':
        return media('stickerMessage', null);
      case 'contactMessage':
      case 'contactsArrayMessage':
        return media(type, null, {
          displayName: content?.[type]?.displayName ?? null,
        });
      default:
        return undefined;
    }
  };
  const quoted = select();
  if (
    !quoted ||
    quoted.text === undefined ||
    [
      quoted.text,
      ...Object.values(('details' in quoted && quoted.details) || {}),
    ].some(
      (value) =>
        typeof value === 'string' && Buffer.byteLength(value) > MAX_TEXT,
    )
  )
    throw new CommandError(
      'PRECONDITION_FAILED',
      'Quote requires stored text up to 64 KiB, a photo, video, audio, document, sticker or contact',
    );
  return { ...quoted, text: quoted.text };
}

/** Select current visible content only. Never read deletion audit, nested quotes or identity aliases. */
export function prepareQuote(
  store: Store,
  named: string,
  ref: MessageSelector,
  me: Pick<Contact, 'id' | 'lid'> | undefined,
  /** The group names its people by LID. */
  groupByLid = false,
): QuoteSnapshot {
  const jid = store.citedChat(named, ref.id);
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
    // As WhatsApp does: the account's LID in a group that names people so, else its number.
    const byLid = group && groupByLid;
    const self = byLid ? lid : pn;
    // The message can be stored with either identity.
    const own = (author: string | null | undefined) =>
      author == null || author === pn || author === lid;
    if (
      !self ||
      !(byLid ? isLid(self) : isPn(self)) ||
      !own(authorParticipant) ||
      !own(ref.participant)
    ) {
      throw new CommandError(
        'PRECONDITION_FAILED',
        "Own-message quote requires the account's own identity, matching the stored author",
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
  const quoted = quotedContent(target.message);
  return {
    reference: { jid, id: ref.id, fromMe: ref.fromMe, participant },
    author,
    ...quoted,
  };
}

/** Reconstruct only the minimum SDK quote; cryptographic/media fields and quoted chains never enter it. */
export function quotedMessage(snapshot: QuoteSnapshot): WAMessage {
  const { reference, author, text, contentType, details } = snapshot;
  // The SDK names the account's number as the author of every own message. As a participant,
  // it takes the author it is given.
  const ownLid = reference.fromMe && isLid(author);
  const message: proto.IMessage =
    contentType === 'conversation'
      ? { conversation: text }
      : contentType === 'extendedTextMessage'
        ? { extendedTextMessage: { text } }
        : { [contentType]: { ...(text ? { caption: text } : {}), ...details } };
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
