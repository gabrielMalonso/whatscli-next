import type { ReadCommand } from '../bridge.ts';
import { record as fields } from '../json.ts';
import { mediaKinds } from '../list/kinds.ts';
import type { MediaIcon } from '../list/kinds.ts';
import { list, mentionsOf, number, text as string } from '../list/rows.ts';
import { dayNumber, pinType, safeText } from '../list/text.ts';
import { cardOf } from './card.ts';
import type { Card } from './card.ts';
import { contactsOf } from './contacts.ts';
import type { SharedContact } from './contacts.ts';

export type Fields = Record<string, unknown>;

/** The most messages the runtime gives at once. */
export const pageSize = 100;

export const messagesQuery = (jid: string, offset: number) =>
  ({
    command: 'messages',
    jid,
    limit: pageSize,
    offset,
    include: ['media-preview'],
  }) satisfies ReadCommand;

/** What the sender declared about a file. An older runtime tells only the first two. */
export type MediaInfo = {
  mimetype: string | null;
  fileName: string | null;
  bytes: number | null;
  width: number | null;
  height: number | null;
  seconds: number | null;
  pages: number | null;
  /** A voice message, not an audio file. */
  voice: boolean;
  /** A video sent as a GIF: short, silent, over and over. */
  animated: boolean;
  viewOnce: boolean;
  /** Base64: a tiny JPEG, and one level per byte. */
  thumbnail: string | null;
  waveform: string | null;
  /**
   * Of a sticker that can be a favorite in WhatsApp: null is that nobody knows whether it is.
   * Without it, there is nothing to offer, also with an older runtime.
   */
  sticker: { sha256: string; favorite: boolean | null } | null;
  /** Whether it is a sticker that came with a sound, in another file. */
  sound: boolean;
};
export type Quote = {
  /** The chat it is in, which can be another one. Null when nobody said. */
  jid: string | null;
  id: string | null;
  participant: string | null;
  deleted: boolean;
  text: string | null;
  mentions: readonly string[];
  contentType: string | null;
};
type Times = Record<'delivered' | 'read' | 'played', number | null>;
/** What the runtime tells about a message, reduced to what the interface uses. */
export type Message = {
  /** One per message, in every chat of the account. */
  key: string;
  /** The chat it is stored in, which can differ from the chat that was asked for. */
  jid: string;
  id: string | null;
  fromMe: boolean;
  participant: string | null;
  timestamp: number | null;
  /** Why the content is gone, or null. */
  deletion: string | null;
  text: string | null;
  /** Who the text mentions, as `@` and the digits of each address. */
  mentions: readonly string[];
  contentType: string | null;
  stubType: number | null;
  /** Null for a deleted one, which has no ticks in WhatsApp. */
  status: number | null;
  /** Whether this account listened to a received voice message. Null is unknown. */
  heard: boolean | null;
  /**
   * How many people of the group were seen to receive and to read an own message. Not how many
   * did, nor how many there are.
   */
  receipts: { delivered: number; read: number } | null;
  /**
   * When the person of a direct chat was seen to receive, read and play an own message, in
   * milliseconds. Null is unknown, not that it did not happen.
   */
  times: Times;
  forwarded: boolean;
  starred: boolean;
  /** The text came from an edit. Without the mark, nobody knows. */
  edited: boolean;
  /** The runtime has this edit but not the original message. */
  edit: boolean;
  quote: Quote | null;
  contacts: SharedContact[];
  card: Card | null;
  media: MediaInfo | null;
  /** To be seen once, on the phone. Its content may not have come, and then neither did its type. */
  viewOnce: boolean;
  /** WhatsApp takes it away that long after it was sent; null when nobody said how long. */
  disappearing: { seconds: number | null } | null;
  /** The last reaction of each person, as the runtime knows them. */
  reactions: {
    emoji: string;
    /** Null when the runtime does not know. */
    fromMe: boolean | null;
    sender: string | null;
  }[];
  /** The emoji this account reacted with. */
  reaction: string | null;
  /** Whether it pins another message or unpins it, or null when nobody said. */
  pins: boolean | null;
};

/**
 * Names a message inside its chat. It can be stored twice, under two addresses of a person or of
 * its author, and the runtime lists one of them as pinned.
 */
export const pinKey = ({ id, fromMe }: Message): string => `${fromMe} ${id}`;

/** A list from the runtime, or an error when the answer is something else. */
export function rows(answer: unknown): Fields[] {
  const result = list(answer)
    .map(fields)
    .filter((row) => row !== null);
  if (!Array.isArray(answer) || result.length !== answer.length)
    throw new Error('unexpected answer');
  return result;
}

function quoteOf(value: unknown): Quote | null {
  const quote = fields(value);
  if (!quote) return null;
  return {
    jid: string(fields(quote.reference)?.jid) || null,
    id: string(fields(quote.reference)?.id),
    participant: string(fields(quote.reference)?.participant) || null,
    deleted: quote.state === 'deleted',
    text: string(quote.text),
    mentions: mentionsOf(quote),
    contentType: string(quote.contentType),
  };
}

function reactionsOf(value: unknown): Message['reactions'] {
  return list(value).flatMap((item) => {
    const reaction = fields(item);
    const emoji = safeText(string(reaction?.emoji) ?? '');
    const known = reaction?.fromMe;
    const fromMe = typeof known === 'boolean' ? known : null;
    const sender = string(reaction?.sender) || null;
    return emoji ? [{ emoji, fromMe, sender }] : [];
  });
}

/** How many reacted with each emoji. */
export function countsOf(
  reactions: Message['reactions'],
): (readonly [emoji: string, count: number])[] {
  const counts = new Map<string, number>();
  for (const { emoji } of reactions)
    counts.set(emoji, (counts.get(emoji) ?? 0) + 1);
  return [...counts];
}

function stickerOf(value: unknown): MediaInfo['sticker'] {
  const sticker = fields(value);
  const sha256 = string(sticker?.sha256);
  if (!sha256) return null;
  const { favorite } = sticker!;
  return { sha256, favorite: typeof favorite === 'boolean' ? favorite : null };
}

function timesOf(value: unknown): Times {
  const receipts = fields(value);
  return {
    delivered: number(receipts?.deliveredAt),
    read: number(receipts?.readAt),
    played: number(receipts?.playedAt),
  };
}

function receiptsOf(value: unknown): Message['receipts'] {
  const receipts = fields(value);
  const [delivered, read] = [receipts?.delivered, receipts?.read].map(number);
  return delivered ? { delivered, read: read ?? 0 } : null;
}

/** What a message to be seen once says, everywhere. A notification has the same (`wording.rs`). */
export const onceNotice = 'Visualização única · abra no celular';
const units = [
  ['day', 86400],
  ['hour', 3600],
  ['minute', 60],
  ['second', 1],
] as const;
/** The app keeps the message, so this says how long it lasts and not that it goes. */
export function disappearingNotice(seconds: number | null): string {
  const notice = 'Mensagem temporária';
  if (!seconds || seconds < 0) return notice;
  // The whole number of the largest one, but 24 hours and not one day, as WhatsApp says.
  const [unit, size] = units.find(
    ([unit, size]) =>
      seconds % size === 0 && !(unit === 'day' && seconds === size),
  )!;
  const time = new Intl.NumberFormat('pt-BR', {
    style: 'unit',
    unit,
    unitDisplay: 'long',
  }).format(seconds / size);
  return `${notice} · ${time}`;
}
/** Only when the runtime says so, never because the content is missing. */
export const isOnce = (row: Fields): boolean =>
  !fields(row.deletion)?.source &&
  (row.viewOnce === true || fields(row.media)?.viewOnce === true);

/** Reads one page as the runtime gives it, newest first. `chat` is the chat asked for. */
export const readMessages = (answer: unknown, chat: string): Message[] =>
  rows(answer).map((row) => {
    const reactions = reactionsOf(row.reactions);
    const jid = string(row.jid) ?? chat;
    const id = string(row.id);
    const fromMe = row.fromMe === true;
    const participant = string(row.participant) || null;
    const media = fields(row.media);
    const viewOnce = isOnce(row);
    const pin = fields(row.pin);
    const deletion = string(fields(row.deletion)?.source);
    return {
      key: [jid, fromMe, participant, id ?? row.timestamp].join(' '),
      jid,
      id,
      fromMe,
      participant,
      timestamp: number(row.timestamp),
      deletion,
      // As the runtime does in the list of chats: its caption belongs on the phone too.
      text: viewOnce ? null : string(row.text),
      mentions: mentionsOf(row),
      contentType: string(row.contentType),
      stubType: number(row.stubType),
      status: deletion === null ? number(row.status) : null,
      heard: typeof row.heard === 'boolean' ? row.heard : null,
      receipts: receiptsOf(row.receipts),
      times: timesOf(row.receipts),
      forwarded: row.forwarded === true,
      starred: row.starred === true,
      // Deleted, it says only that, as in WhatsApp.
      edited: !deletion && (row.edited === true || fields(row.editOf) !== null),
      edit: fields(row.editOf) !== null,
      quote: quoteOf(row.quote),
      contacts: contactsOf(row),
      card: deletion === null ? cardOf(row) : null,
      media: media && {
        mimetype: string(media.mimetype),
        fileName: string(media.fileName),
        bytes: number(media.bytes),
        width: number(media.width),
        height: number(media.height),
        seconds: number(media.seconds),
        pages: number(media.pages),
        voice: media.voice === true,
        animated: media.animated === true,
        viewOnce: media.viewOnce === true,
        thumbnail: string(media.thumbnail),
        waveform: string(media.waveform),
        sticker: stickerOf(media.sticker),
        sound: fields(media.sound) !== null,
      },
      viewOnce,
      disappearing: fields(row.disappearing) && {
        seconds: number(fields(row.disappearing)!.seconds),
      },
      reactions,
      reaction: reactions.find(({ fromMe }) => fromMe)?.emoji ?? null,
      pins: typeof pin?.value === 'boolean' ? pin.value : null,
    };
  });

/** `page` with the messages that did not change as the objects already known. */
export function reuse(
  known: readonly Message[],
  page: readonly Message[],
): readonly Message[] {
  const before = new Map(known.map((message) => [message.key, message]));
  const result = page.map((message) => {
    const old = before.get(message.key);
    return old &&
      old !== message &&
      JSON.stringify(old) === JSON.stringify(message)
      ? old
      : message;
  });
  const unchanged =
    result.length === known.length &&
    result.every((message, index) => message === known[index]);
  return unchanged ? known : result;
}

/**
 * Puts a page the runtime just gave over what is known, both newest first, and drops what
 * the runtime no longer lists between the page's ends. Null when they have no message in
 * common, so nobody knows what is between them.
 */
export function place(
  known: readonly Message[],
  page: readonly Message[],
  newest = false,
): readonly Message[] | null {
  const keys = new Set(page.map(({ key }) => key));
  const first = known.findIndex(({ key }) => keys.has(key));
  if (first < 0) return null;
  const last = known.findLastIndex(({ key }) => keys.has(key));
  const end = page.at(-1)!.timestamp ?? 0;
  return reuse(known, [
    ...(newest ? [] : known.slice(0, first)),
    ...page,
    // One that is gone, and was just before the end, is not after it.
    ...known.slice(last + 1).filter(({ timestamp }) => (timestamp ?? 0) <= end),
  ]);
}

/** The `deletion.source` of a message that was deleted only on the account's devices. */
export const deletedHere = 'messages.delete';

const hiddenTypes = new Set([
  'reactionMessage',
  'encReactionMessage',
  'protocolMessage',
  'senderKeyDistributionMessage',
  'pollUpdateMessage',
]);

/** What a message without its content says, by `deletion`. */
export const goneText = (deletion: string): string =>
  deletion === 'chat-delete-boundary'
    ? 'Conteúdo indisponível'
    : 'Mensagem apagada';

/** Content the runtime could not read yet, a system event, or a normal message. */
export function kindOf(
  message: Message,
): 'hidden' | 'system' | 'waiting' | 'normal' {
  // Deleted only for the account: it is gone, as in WhatsApp.
  if (message.deletion === deletedHere) return 'hidden';
  if (message.deletion || message.viewOnce) return 'normal';
  // 2 is CIPHERTEXT, the only system stub that stands for a person's message.
  if (message.stubType === 2) return 'waiting';
  if (message.stubType) return 'system';
  if (message.contentType === null) return 'waiting';
  // An unpin leaves no notice, nor does a pin of the account before WhatsApp accepts it.
  if (message.contentType === pinType)
    return message.pins === false ||
      (message.fromMe && message.status !== null && message.status < 2)
      ? 'hidden'
      : 'system';
  return hiddenTypes.has(message.contentType) ? 'hidden' : 'normal';
}

/** Icon and name of what a message carries besides text; null for text. */
export const mediaKind = (type: string | null): [MediaIcon, string] | null =>
  type !== null && Object.hasOwn(mediaKinds, type) ? mediaKinds[type]! : null;

export function size(bytes: number | null): string {
  if (bytes === null) return '';
  return bytes < 1e6
    ? `${Math.max(1, Math.round(bytes / 1000))} kB`
    : `${(bytes / 1e6).toFixed(1).replace('.', ',')} MB`;
}

const two = (value: number) => String(value).padStart(2, '0');
export function clock(timestamp: number | null): string {
  if (timestamp === null) return '--:--';
  const date = new Date(timestamp * 1000);
  return `${two(date.getHours())}:${two(date.getMinutes())}`;
}

export function dayLabel(date: Date, now: Date): string {
  const days = dayNumber(now) - dayNumber(date);
  if (days === 0) return 'Hoje';
  if (days === 1) return 'Ontem';
  if (days > 1 && days < 7) {
    const name = date.toLocaleDateString('pt-BR', { weekday: 'long' });
    return name[0]!.toUpperCase() + name.slice(1);
  }
  return date.toLocaleDateString('pt-BR');
}

export const today = 'Hoje';

/** Over the messages of a day. The year is there only when it is not this one. */
export function dayTitle(date: Date, now: Date): string {
  const days = dayNumber(now) - dayNumber(date);
  if (days === 0) return today;
  const whole = date.toLocaleDateString('pt-BR', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    ...(date.getFullYear() !== now.getFullYear() && { year: 'numeric' }),
  });
  if (days === 1) return whole.replace(/^[^,]+/, 'Ontem');
  return whole[0]!.toUpperCase() + whole.slice(1).replace('-feira', '');
}

/** As in "Dados da mensagem" of WhatsApp Web. */
export const whenLabel = (milliseconds: number, now: Date): string =>
  `${dayLabel(new Date(milliseconds), now)} às ${clock(milliseconds / 1000)}`;

/** A call of the chat, reduced to what the interface uses. */
export type ChatCall = {
  /** Of its row. */
  key: string;
  /** Also that of the message that the SDK makes up for some of them. */
  id: string;
  /** Whether the account called. Null is unknown. */
  outgoing: boolean | null;
  /** Null is unknown too. */
  video: boolean | null;
  /** Who started it. */
  caller: string | null;
  /** How it ended; `offered` and `answered` are before that. */
  end:
    | 'offered'
    | 'answered'
    | 'not-answered'
    | 'answered-elsewhere'
    | 'declined-elsewhere'
    | 'declined'
    | 'completed'
    | 'unknown';
  /** The second when it began, or null when nobody knows. */
  at: number | null;
};

/** A row of the conversation. System events in a row become one. */
export type Item = {
  key: string;
  /** The day that starts at this row. */
  day: string | null;
  /** Follows a message of the same person. */
  joined: boolean;
  /** Null for a system notice, and for a call. */
  message: Message | null;
  /** The notice that someone pinned a message, which says who. */
  pin?: Message;
  call?: ChatCall;
};
export type Sender = 'other' | 'own' | 'agent';

/**
 * The rows to show, oldest first, from messages and calls newest first. A message made up for a
 * call that is among these has no row of its own.
 */
export function itemsOf(
  messages: readonly Message[],
  sender: (message: Message) => Sender,
  now: Date,
  calls: readonly ChatCall[] = [],
): Item[] {
  const items: Item[] = [];
  const called = new Set(calls.map(({ id }) => id));
  const waiting = [...calls];
  let day = -1;
  let run = '';
  /** The title of the day that starts at this second. */
  const startOf = (second: number | null): string | null => {
    const date = second ? new Date(second * 1000) : null;
    if (!date || dayNumber(date) === day) return null;
    day = dayNumber(date);
    run = '';
    return dayTitle(date, now);
  };
  /** The calls up to a second, before what was written in it. */
  const putCalls = (until: number): void => {
    while (waiting.length && (waiting.at(-1)!.at ?? 0) <= until) {
      const call = waiting.pop()!;
      const label = startOf(call.at);
      const next = `call ${call.outgoing}`;
      const joined = next === run;
      run = next;
      items.push({ key: call.key, day: label, joined, message: null, call });
    }
  };
  for (const message of messages.toReversed()) {
    const kind = kindOf(message);
    if (kind === 'hidden' || (message.id !== null && called.has(message.id)))
      continue;
    if (message.timestamp) putCalls(message.timestamp);
    const label = startOf(message.timestamp);
    const pin = kind === 'system' && message.pins === true;
    const next = pin
      ? message.key
      : kind === 'system'
        ? 'system'
        : `${sender(message)} ${message.fromMe ? '' : message.participant}`;
    const joined = next === run;
    run = next;
    // The newest event names the row, so older ones that load later do not rename it.
    if (kind === 'system' && joined) items.at(-1)!.key = message.key;
    else
      items.push({
        key: message.key,
        day: label,
        joined,
        message: kind === 'system' ? null : message,
        ...(pin && { pin: message }),
      });
  }
  putCalls(Infinity);
  return items;
}
