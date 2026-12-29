import type { proto } from 'baileys';

/**
 * What a client draws of a message besides its text, only as the message carries it: nothing is
 * downloaded, and nothing was checked by WhatsApp. The sender wrote all of it.
 */
export type MessageCards = {
  linkPreview?: {
    /**
     * A whole address of the message's own text, so that the card cannot open another site than
     * the one that is read there. It can lack its scheme, as people write them.
     */
    url: string;
    title?: string;
    description?: string;
    thumbnail?: string;
  };
  location?: {
    latitude: number;
    longitude: number;
    name?: string;
    address?: string;
    caption?: string;
    /** Where the person was when the message was stored, not where they are. */
    live?: true;
    thumbnail?: string;
  };
  poll?: {
    question: string;
    options: string[];
    multiple?: true;
    /** It has more options than these. */
    truncated?: true;
  };
};

const MAX_CARD_THUMBNAIL_BYTES = 16 * 1024;
/** An answer of the socket has at most 8 MiB, envelope included. */
const MAX_PAGE_BYTES = 7 * 1024 * 1024;
/** WhatsApp takes 12. */
const MAX_OPTIONS = 20;

/** Bytes as the SDK gives them, or as its protobufs store them in JSON. */
export function bytesOf(value: unknown): Buffer | undefined {
  if (value instanceof Uint8Array && value.length) return Buffer.from(value);
  return typeof value === 'string' && value
    ? Buffer.from(value, 'base64')
    : undefined;
}

/** In base64; one over the limit is left out, because half an image is none. */
export function thumbnailOf(value: unknown, limit: number): string | undefined {
  const bytes = bytesOf(value);
  return bytes && bytes.length <= limit ? bytes.toString('base64') : undefined;
}

/** Whole characters, at most so many; nothing when none of them can be seen. */
function words(value: unknown, limit: number): string | undefined {
  if (typeof value !== 'string' || !/[^\p{C}\p{Z}]/u.test(value))
    return undefined;
  const text = value.trim();
  // No character takes more than two units.
  return [...text.slice(0, limit * 2)].slice(0, limit).join('') || undefined;
}

/** Without the fields that the message does not have. */
const present = <T extends object>(fields: T) =>
  Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined),
  ) as { [K in keyof T]: Exclude<T[K], undefined> };

/** Of the web, with nothing in it that hides how it reads. A name of a site needs a dot. */
function isWebAddress(address: string): boolean {
  if (address.length > 2048 || /[\p{C}\p{Z}]/u.test(address)) return false;
  const whole = /^https?:\/\//i.test(address);
  const url = URL.parse(whole ? address : `https://${address}`);
  // What stands before an @ reads as the site, and is not.
  if (!url || url.username || url.password) return false;
  // Without a scheme, a number is not a site.
  return whole || /\.\p{L}[^.]*$/u.test(url.hostname);
}

/**
 * Whether the text has this address between spaces, but for the marks around it. A part of a
 * longer one can be another site: `banco.example.co` of `banco.example.com`. It is the
 * first address too: the text must not show another site before the one that opens.
 */
function isWritten(text: string, address: string): boolean {
  // These change the order in which the text around them reads.
  if (/[\u202a-\u202e\u2066-\u2069]/.test(text)) return false;
  // Only what is seen as a space: \s also has an invisible character.
  for (const word of text.split(/[ \t\r\n]+/)) {
    const start = word.replace(/^[("'`“‘<[{*_~]+/, '');
    if (start.startsWith(address)) {
      const after = start.slice(address.length);
      if (/^[.,;:!?)\]}'"`>”’»…*_~]*$/.test(after)) return true;
    }
    if (/^https?:\/\//i.test(start)) return false;
  }
  return false;
}

function linkPreview(
  message: proto.Message.IExtendedTextMessage,
): MessageCards['linkPreview'] {
  const { text, matchedText: url } = message;
  if (typeof url !== 'string' || typeof text !== 'string') return undefined;
  if (!isWebAddress(url) || !isWritten(text, url)) return undefined;
  const shown = present({
    title: words(message.title, 300),
    description: words(message.description, 500),
    thumbnail: thumbnailOf(message.jpegThumbnail, MAX_CARD_THUMBNAIL_BYTES),
  });
  return Object.keys(shown).length ? { url, ...shown } : undefined;
}

function location(content: proto.IMessage): MessageCards['location'] {
  const { locationMessage: still, liveLocationMessage: live } = content;
  const place = still ?? live;
  if (!place) return undefined;
  const { degreesLatitude: latitude, degreesLongitude: longitude } = place;
  // Neither an absent one nor one that is not on Earth.
  if (typeof latitude !== 'number' || !(Math.abs(latitude) <= 90))
    return undefined;
  if (typeof longitude !== 'number' || !(Math.abs(longitude) <= 180))
    return undefined;
  return {
    latitude,
    longitude,
    ...present({
      name: words(still?.name, 200),
      address: words(still?.address, 500),
      caption: words(still?.comment ?? live?.caption, 500),
      live: live || still?.isLive ? (true as const) : undefined,
      thumbnail: thumbnailOf(place.jpegThumbnail, MAX_CARD_THUMBNAIL_BYTES),
    }),
  };
}

/** Never its key, which reads the votes, nor the right answer of a quiz. */
function poll(content: proto.IMessage): MessageCards['poll'] {
  const created =
    content.pollCreationMessage ??
    content.pollCreationMessageV2 ??
    content.pollCreationMessageV3 ??
    content.pollCreationMessageV5 ??
    content.pollCreationMessageV6;
  const question = words(created?.name, 300);
  if (!created || !question) return undefined;
  const options = (created.options ?? []).flatMap(
    (option) => words(option?.optionName, 200) ?? [],
  );
  return {
    question,
    options: options.slice(0, MAX_OPTIONS),
    // Zero, also when absent, is any number of them.
    ...(created.selectableOptionsCount === 1 ? {} : { multiple: true }),
    ...(options.length > MAX_OPTIONS ? { truncated: true } : {}),
  };
}

/** The cards of a readable message. Whoever calls it leaves out a view-once one. */
export function messageCards(
  content: proto.IMessage | undefined,
): MessageCards {
  if (!content) return {};
  const { extendedTextMessage: text } = content;
  const cards = {
    linkPreview: text ? linkPreview(text) : undefined,
    location: location(content),
    poll: poll(content),
  };
  return present(cards);
}

/**
 * The rows of one answer, without any card when they would take it over its limit: the text has
 * no limit of its own, and a page that fails to load is worse than one without cards.
 */
export function withinAnswer<T extends MessageCards>(rows: T[]): T[] {
  if (Buffer.byteLength(JSON.stringify(rows)) <= MAX_PAGE_BYTES) return rows;
  return rows.map(
    ({ linkPreview: _link, location: _place, poll: _poll, ...row }) => row as T,
  );
}
