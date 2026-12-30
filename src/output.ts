import {
  getContentType,
  jidNormalizedUser,
  normalizeMessageContent,
  proto,
  toNumber,
} from 'baileys';
import type { ChatUpdate, WAMessage } from 'baileys';
import { claimedPhone, isLid, isPn } from './identity.js';
import { bytesOf, messageCards, thumbnailOf } from './message-cards.js';
import type { ReceiptTimes } from './message-receipts.js';
import type { MessagePin, PinNotice } from './store-message-pins.js';

/** An own message that the server did not accept yet, or refused. */
export const isUnaccepted = ({ key, status }: WAMessage): boolean =>
  !!key.fromMe &&
  status != null &&
  status < proto.WebMessageInfo.Status.SERVER_ACK;

export type Deletion = {
  status: 'deleted' | 'unknown';
  source: 'messages.delete' | 'revoke' | 'chat-delete-boundary' | null;
  observedAt: number | null;
};
export type QuoteReference = {
  jid: string | null;
  id: string | null;
  participant: string | null;
};
/**
 * The latest observed reaction of one sender. emoji is null for an encrypted
 * reaction whose content this runtime does not read; timestamp is the sender's
 * clock in seconds.
 */
type Reaction = {
  emoji: string | null;
  fromMe: boolean | null;
  sender: string | null;
  timestamp: number | null;
};

/**
 * The message's author as WhatsApp recorded it: the key's participant or, when
 * the key has none (group history sync) or an empty one (a late placeholder
 * resend), the message's own participant field. With neither, an empty key
 * participant is kept as stored.
 * Never the key's alternate addressing, the chat or a PN/LID mapping.
 */
export function messageParticipant(
  message: Pick<WAMessage, 'key' | 'participant'>,
): string | null {
  const { participant } = message.key;
  return participant || message.participant || (participant ?? null);
}

/** A stored length is a protobuf Long, number or (after JSON) decimal string. */
export function byteCount(value: unknown): number | null {
  if (value == null) return null;
  const number =
    typeof value === 'object'
      ? toNumber(value as Parameters<typeof toNumber>[0])
      : Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
}

/**
 * WhatsApp shows this content once, on the phone only. Looks inside every wrapper, also one
 * this version does not know: missing a wrapper would hand out what must not be.
 */
export function isViewOnce(
  message: proto.IMessage | null | undefined,
): boolean {
  if (!message) return false;
  if (
    message.viewOnceMessage ||
    message.viewOnceMessageV2 ||
    message.viewOnceMessageV2Extension
  )
    return true;
  return Object.values(message).some((part: unknown) => {
    if (part === null || typeof part !== 'object') return false;
    const { viewOnce, message: inner } = part as {
      viewOnce?: unknown;
      message?: unknown;
    };
    return (
      viewOnce === true ||
      (typeof inner === 'object' && isViewOnce(inner as proto.IMessage | null))
    );
  });
}

/** The largest preview sent with a file; WhatsApp's own are a few KiB. */
const MAX_THUMBNAIL_BYTES = 32 * 1024;

/**
 * What a client needs to lay the media out before downloading it. Each field is present only
 * when the sender declared it, and none of it was checked against the file.
 */
function mediaDetails(
  media: proto.Message.IImageMessage &
    proto.Message.IVideoMessage &
    proto.Message.IAudioMessage &
    proto.Message.IStickerMessage &
    proto.Message.IDocumentMessage,
  viewOnce: boolean,
  preview: boolean,
) {
  const count = (value: unknown) => {
    const number = byteCount(value);
    return number ? number : undefined;
  };
  const details = {
    width: count(media.width),
    height: count(media.height),
    seconds: count(media.seconds),
    pages: count(media.pageCount),
    voice: media.ptt === true || undefined,
    animated:
      media.isAnimated === true || media.gifPlayback === true || undefined,
    viewOnce: viewOnce || undefined,
  };
  const shown = preview && !viewOnce;
  const waveform = shown ? bytesOf(media.waveform) : undefined;
  return Object.fromEntries(
    Object.entries({
      ...details,
      thumbnail: shown
        ? thumbnailOf(
            bytesOf(media.jpegThumbnail) ?? media.pngThumbnail,
            MAX_THUMBNAIL_BYTES,
          )
        : undefined,
      waveform:
        waveform && waveform.length <= 256
          ? waveform.toString('base64')
          : undefined,
    }).filter(([, value]) => value !== undefined),
  ) as {
    [K in keyof typeof details]?: NonNullable<(typeof details)[K]>;
  } & { thumbnail?: string; waveform?: string };
}

/** A sender clock in milliseconds; absent, malformed or nonpositive is unknown. */
const millis = (value: unknown): number | null => byteCount(value) || null;

type ReactionCandidate = {
  /** Empty means a removal. */
  emoji: string | null;
  fromMe: boolean | null;
  sender: string | null;
  millis: number | null;
};

/**
 * Each sender's latest reaction to `message`, from the reactions the SDK
 * embedded in it (history sync, buffered live events) and from stored reaction
 * envelopes that target it (`live`, in storage order). A later empty reaction
 * removes the sender's earlier one. Senders are compared by exact JID: one
 * person's PN and LID stay separate; an unattributed group reaction is never
 * merged with another. One this CLI sent counts from its server acceptance.
 */
export function latestReactions(
  message: Pick<WAMessage, 'key' | 'reactions'>,
  live: readonly WAMessage[] = [],
): Reaction[] {
  const candidates: ReactionCandidate[] = [];
  for (const reaction of message.reactions ?? [])
    candidates.push({
      emoji: reaction.text ?? '',
      fromMe: reaction.key?.fromMe ?? null,
      sender: reaction.key?.participant || null,
      millis: millis(reaction.senderTimestampMs),
    });
  for (const envelope of live) {
    // This CLI's own reaction until WhatsApp accepts it, or after it refused it.
    if (isUnaccepted(envelope)) continue;
    const content = normalizeMessageContent(envelope.message);
    const sent = millis(envelope.messageTimestamp);
    const sender = messageParticipant(envelope);
    const base = {
      fromMe: envelope.key.fromMe ?? null,
      // The SDK returns our own group sends with this device's suffix.
      sender: sender ? jidNormalizedUser(sender) : null,
    };
    if (content?.reactionMessage)
      candidates.push({
        ...base,
        emoji: content.reactionMessage.text ?? '',
        millis:
          millis(content.reactionMessage.senderTimestampMs) ??
          (sent === null ? null : sent * 1000),
      });
    else if (content?.encReactionMessage)
      candidates.push({
        ...base,
        emoji: null,
        millis: sent === null ? null : sent * 1000,
      });
  }
  const jid = message.key.remoteJid ?? '';
  const direct = isPn(jid) || isLid(jid);
  const latest = new Map<string, ReactionCandidate>();
  candidates.forEach((candidate, index) => {
    const sender = candidate.fromMe
      ? 'self'
      : candidate.sender !== null
        ? `jid:${candidate.sender}`
        : direct && candidate.fromMe === false
          ? 'peer'
          : `unattributed:${index}`;
    const current = latest.get(sender);
    if (
      !current ||
      current.millis === null ||
      candidate.millis === null ||
      candidate.millis >= current.millis
    )
      latest.set(sender, candidate);
  });
  return [...latest.values()]
    .filter((candidate) => candidate.emoji !== '')
    .sort(
      (a, b) =>
        (a.millis ?? Number.MAX_SAFE_INTEGER) -
        (b.millis ?? Number.MAX_SAFE_INTEGER),
    )
    .map(({ emoji, fromMe, sender, millis }) => ({
      emoji,
      fromMe,
      sender,
      timestamp: millis === null ? null : Math.floor(millis / 1000),
    }));
}

/** Current top-level text/caption only; quotes, cards and SDK context are excluded. */
export function messageText(content: proto.IMessage | undefined) {
  return (
    content?.conversation ??
    content?.extendedTextMessage?.text ??
    content?.imageMessage?.caption ??
    content?.videoMessage?.caption ??
    content?.documentMessage?.caption ??
    null
  );
}

/** Code points of the last message's text in a row of `chats`. */
const TEXT_START = 160;
const characters = new Intl.Segmenter();

/** How a text begins, cut between whole characters: an emoji of several code points stays or goes. */
export function textStart(text: string | null): {
  text: string | null;
  textTruncated?: true;
} {
  // No code point has more than two units.
  const start = [...(text ?? '').slice(0, 2 * TEXT_START + 2)];
  if (text === null || start.length <= TEXT_START) return { text };
  let end = 0;
  let count = 0;
  for (const { segment } of characters.segment(start.join(''))) {
    count += [...segment].length;
    if (count > TEXT_START) break;
    end += segment.length;
  }
  return {
    // One endless character is cut anyway.
    text: end ? text.slice(0, end) : start.slice(0, TEXT_START).join(''),
    textTruncated: true,
  };
}

/**
 * Parse only shared display fields. vCard parameters confer no identity authority: `waid` only
 * completes, in `wholePhones`, a number written without its country.
 */
function contactCard(card: proto.Message.IContactMessage) {
  const phones: string[] = [];
  const wholePhones: Record<string, string> = {};
  let name: string | null = null;
  let malformed = false;
  const lines =
    card.vcard
      ?.replace(/\r\n[ \t]|\n[ \t]/g, '')
      .trim()
      .split(/\r?\n/) ?? [];
  const unescape = (value: string) =>
    value.replace(/\\([nN,;\\])/g, (_escape, character: string) =>
      /[nN]/.test(character) ? '\n' : character,
    );
  for (const line of lines) {
    if (!line) continue;
    const colon = line.indexOf(':');
    if (colon < 0) {
      malformed = true;
      continue;
    }
    const header = line.slice(0, colon);
    const property = header.split(';')[0]?.split('.').at(-1)?.toUpperCase();
    if (
      (property === 'FN' || property === 'TEL') &&
      /;ENCODING=/i.test(header)
    ) {
      malformed = true;
      continue;
    }
    const value = unescape(line.slice(colon + 1));
    if (property === 'FN' && value) name = value;
    if (property === 'TEL') {
      const phone = value.replace(/^tel:/i, '');
      // Preserve the shared spelling; do not derive a PN JID or normalize local numbers.
      if (/^\+?[\d ().-]+(?:;ext=\d+)?$/.test(phone) && /\d/.test(phone)) {
        phones.push(phone);
        const waid = /;waid=(\d+)(?:;|$)/i.exec(header)?.[1];
        const whole = waid && claimedPhone(phone, waid);
        if (whole) wholePhones[phone] ??= whole;
      } else malformed = true;
    }
  }
  const framed =
    lines[0]?.toUpperCase() === 'BEGIN:VCARD' &&
    lines.at(-1)?.toUpperCase() === 'END:VCARD';
  return {
    displayName: card.displayName ?? null,
    name,
    phones: [...new Set(phones)],
    ...(Object.keys(wholePhones).length ? { wholePhones } : {}),
    state: !card.vcard
      ? 'missing'
      : !framed || malformed
        ? 'malformed'
        : !name || !phones.length
          ? 'incomplete'
          : 'available',
  };
}

function contactsOutput(content: proto.IMessage | undefined) {
  if (content?.contactMessage)
    return {
      source: 'shared-content',
      cards: [contactCard(content.contactMessage)],
      state: 'available',
    };
  if (content?.contactsArrayMessage) {
    const cards = content.contactsArrayMessage.contacts ?? [];
    return {
      source: 'shared-content',
      cards: cards.map(contactCard),
      state: cards.length ? 'available' : 'missing',
    };
  }
  return null;
}

/** The typed context field only, never a recursion through SDK objects or nested quotes. */
function contextOf(
  content: proto.IMessage | undefined,
): proto.IContextInfo | undefined {
  // The SDK does not unwrap an animated sticker.
  const parts = { ...content, ...content?.lottieStickerMessage?.message };
  return Object.values(parts).find(
    (value): value is { contextInfo: proto.IContextInfo } =>
      typeof value === 'object' &&
      value !== null &&
      'contextInfo' in value &&
      value.contextInfo != null,
  )?.contextInfo;
}

/**
 * Whether WhatsApp takes the message away some time after it was sent, and how long that is.
 * This CLI keeps it, and nothing here counts that time.
 */
function disappearingOf(
  message: WAMessage,
  content: proto.IMessage | undefined,
): { disappearing?: { seconds: number | null } } {
  if (!content || content.protocolMessage) return {};
  const seconds =
    contextOf(content)?.expiration || message.ephemeralDuration || null;
  return seconds || message.message?.ephemeralMessage
    ? { disappearing: { seconds } }
    : {};
}

/** As sent, PN or LID: each is written in the text as `@` and its user part. */
export function mentionsOf(content: proto.IMessage | undefined): {
  mentions?: string[];
} {
  const mentions = [...new Set(contextOf(content)?.mentionedJid ?? [])].filter(
    (jid) => typeof jid === 'string' && jid !== '',
  );
  return mentions.length ? { mentions } : {};
}

/** The mark that WhatsApp puts in `nonJidMentions`, a set of bits. */
export const EVERYONE = 1;
/** Whether it mentions everyone in its group, which the text has as `@all` and no JID tells. */
const everyoneOf = (
  content: proto.IMessage | undefined,
): { mentionsEveryone?: true } =>
  (contextOf(content)?.nonJidMentions ?? 0) & EVERYONE
    ? { mentionsEveryone: true }
    : {};

function quoteOutput(
  content: proto.IMessage | undefined,
  jid: string | null,
  visibility?: (ref: QuoteReference) => 'deleted' | 'unknown' | undefined,
) {
  const context = contextOf(content);
  if (
    !context ||
    (!context.stanzaId &&
      !context.quotedMessage &&
      !context.participant &&
      !context.remoteJid)
  )
    return null;
  const reference: QuoteReference = {
    jid: context.remoteJid ?? jid,
    id: context.stanzaId ?? null,
    participant: context.participant ?? null,
  };
  const hidden = visibility?.(reference);
  const quoted = hidden
    ? undefined
    : normalizeMessageContent(context.quotedMessage);
  return {
    reference,
    source: context.quotedMessage ? 'embedded' : null,
    state: hidden ?? (getContentType(quoted) ? 'available' : 'unknown'),
    text: messageText(quoted),
    ...mentionsOf(quoted),
    ...everyoneOf(quoted),
    contentType: getContentType(quoted) ?? null,
  };
}

/** SDK messages also contain sender keys and message secrets; expose an explicit projection. */
export function messageOutput(
  message: WAMessage,
  options: {
    deletion?: Deletion;
    reactions?: Reaction[];
    receipts?: { delivered: number; read: number } | ReceiptTimes | undefined;
    quoteVisibility?: (
      ref: QuoteReference,
    ) => 'deleted' | 'unknown' | undefined;
    /** Whether the account played this received voice message, when known. */
    heard?: boolean | undefined;
    /** An edit envelope whose original is not stored: project its content. */
    edit?: { content: proto.IMessage; target: QuoteReference };
    /** An edit was applied to the stored message. */
    edited?: boolean;
    /** This message pins or unpins another one. */
    pin?: PinNotice | undefined;
    /** Pinned in the chat, for everyone in it. */
    pinned?: MessagePin | undefined;
    /** The account starred it. */
    starred?: boolean;
    /** Of a sticker that can be a favorite: whether it is one, when known. */
    sticker?: { sha256: string; favorite: boolean | null } | undefined;
    /** Of a sticker with a sound: whether that file is here, and how long the sender says that it is. */
    sound?: { kept: boolean; seconds: number | null } | undefined;
    /** Also the thumbnail, the waveform and the cards, which only a screen needs. */
    mediaPreview?: boolean;
  } = {},
) {
  const deletion = options.deletion ?? {
    status: 'unknown',
    source: null,
    observedAt: null,
  };
  const content = deletion.source
    ? undefined
    : normalizeMessageContent(options.edit?.content ?? message.message);
  const viewOnce = isViewOnce(options.edit?.content ?? message.message);
  const forwarded = contextOf(content);
  const media =
    content?.documentMessage ??
    content?.imageMessage ??
    content?.videoMessage ??
    content?.ptvMessage ??
    content?.audioMessage ??
    content?.stickerMessage ??
    // The SDK does not unwrap this one.
    content?.lottieStickerMessage?.message?.stickerMessage;
  return {
    jid: message.key.remoteJid ?? null,
    id: message.key.id ?? null,
    fromMe: message.key.fromMe ?? null,
    participant: messageParticipant(message),
    timestamp:
      message.messageTimestamp == null
        ? null
        : toNumber(message.messageTimestamp),
    deletion,
    text: messageText(content),
    ...mentionsOf(content),
    ...everyoneOf(content),
    // What WhatsApp writes as "Forwarded" and "Edited"; absent when not seen.
    ...(forwarded?.isForwarded || forwarded?.forwardingScore
      ? { forwarded: true as const }
      : {}),
    ...(content && (options.edited || options.edit)
      ? { edited: true as const }
      : {}),
    ...disappearingOf(message, content),
    ...(options.pin ? { pin: options.pin } : {}),
    ...(options.pinned ? { pinned: options.pinned } : {}),
    ...(options.starred ? { starred: true as const } : {}),
    contentType: getContentType(content) ?? null,
    stubType: message.messageStubType ?? null,
    status: message.status ?? null,
    ...(options.heard === undefined ? {} : { heard: options.heard }),
    quote: quoteOutput(
      content,
      message.key.remoteJid ?? null,
      options.quoteVisibility,
    ),
    contacts: contactsOutput(content),
    media: media
      ? {
          mimetype: media.mimetype ?? null,
          fileName: 'fileName' in media ? (media.fileName ?? null) : null,
          bytes: byteCount(media.fileLength),
          ...mediaDetails(media, viewOnce, options.mediaPreview === true),
          ...(options.sticker ? { sticker: options.sticker } : {}),
          ...(options.sound && !viewOnce ? { sound: options.sound } : {}),
        }
      : null,
    // WhatsApp said only that there is one: its content went to the phone alone.
    ...(message.key.isViewOnce && !deletion.source && !getContentType(content)
      ? { viewOnce: true as const }
      : {}),
    ...(options.mediaPreview && !viewOnce ? messageCards(content) : {}),
    reactions: options.reactions ?? [],
    // Only what was observed of an own message: people in a group, times in a direct chat.
    ...(options.receipts ? { receipts: options.receipts } : {}),
    /**
     * Set when this row is an edit whose original is not stored: the content
     * above is the edited content, and `id` is the edit envelope's own ID.
     */
    editOf: options.edit?.target ?? null,
  };
}

export function isUnreadCount(value: unknown): value is number {
  return (
    typeof value === 'number' && Number.isSafeInteger(value) && value >= -1
  );
}

/** Chat history may embed full SDK messages; list only the fields the agent can use. */
export function chatOutput(chat: ChatUpdate) {
  const count = isUnreadCount(chat.unreadCount) ? chat.unreadCount : null;
  return {
    jid: chat.id ?? null,
    name: chat.name ?? null,
    archived: typeof chat.archived === 'boolean' ? chat.archived : null,
    unread:
      chat.markedAsUnread === true ? true : count !== null ? count !== 0 : null,
    // Positive SDK updates can be increments rather than complete counts.
    unreadCount: count !== null && count > 0 ? null : count,
  };
}
