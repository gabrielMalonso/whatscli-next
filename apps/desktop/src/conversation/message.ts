import type { ReadCommand } from '../bridge.ts';

/** The most messages the runtime gives at once. */
export const pageSize = 100;

export const messagesQuery = (jid: string, offset: number): ReadCommand => ({
  command: 'messages',
  jid,
  limit: pageSize,
  offset,
});

export type Quote = {
  jid: string | null;
  id: string | null;
  participant: string | null;
  deleted: boolean;
  text: string | null;
  contentType: string | null;
};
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
  contentType: string | null;
  stubType: number | null;
  status: number | null;
  /** The runtime has this edit but not the original message. */
  edit: boolean;
  quote: Quote | null;
  /** Names in shared contact cards. They prove nobody's identity. */
  cards: string[];
  media: { fileName: string | null; bytes: number | null } | null;
  reactions: { emoji: string; count: number }[];
};

export type Fields = Record<string, unknown>;
export const fields = (value: unknown): Fields | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Fields)
    : null;
export const string = (value: unknown): string | null =>
  typeof value === 'string' ? value : null;
const number = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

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
  const reference = fields(quote.reference);
  return {
    jid: string(reference?.jid),
    id: string(reference?.id),
    participant: string(reference?.participant) || null,
    deleted: quote.state === 'deleted',
    text: string(quote.text),
    contentType: string(quote.contentType),
  };
}

function reactionsOf(value: unknown): Message['reactions'] {
  const counts = new Map<string, number>();
  for (const item of list(value)) {
    const emoji = safeText(string(fields(item)?.emoji) ?? '');
    if (emoji) counts.set(emoji, (counts.get(emoji) ?? 0) + 1);
  }
  return [...counts].map(([emoji, count]) => ({ emoji, count }));
}

/** Reads one page as the runtime gives it, newest first. `chat` is the chat asked for. */
export const readMessages = (answer: unknown, chat: string): Message[] =>
  rows(answer).map((row) => {
    const jid = string(row.jid) ?? chat;
    const id = string(row.id);
    const fromMe = row.fromMe === true;
    const participant = string(row.participant) || null;
    const media = fields(row.media);
    return {
      key: [jid, fromMe, participant, id ?? row.timestamp].join(' '),
      jid,
      id,
      fromMe,
      participant,
      timestamp: number(row.timestamp),
      deletion: string(fields(row.deletion)?.source),
      text: string(row.text),
      contentType: string(row.contentType),
      stubType: number(row.stubType),
      status: number(row.status),
      edit: fields(row.editOf) !== null,
      quote: quoteOf(row.quote),
      cards: list(fields(row.contacts)?.cards).flatMap(
        (card) =>
          string(fields(card)?.displayName) ?? string(fields(card)?.name) ?? [],
      ),
      media: media && {
        fileName: string(media.fileName),
        bytes: number(media.bytes),
      },
      reactions: reactionsOf(row.reactions),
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
  return reuse(known, [
    ...(newest ? [] : known.slice(0, first)),
    ...page,
    ...known.slice(last + 1),
  ]);
}

// The rules and words below come from the CLI's terminal interface: src/tui-view.ts,
// src/tui-model.ts and src/tui-screen.ts in pull request #119.

/** Without control characters, nor invisible ones that reorder text. Emoji keep theirs. */
export const safeText = (value: string): string =>
  value
    .replace(/\r\n?/g, '\n')
    .replace(/[\p{Cc}\p{Cf}]/gu, (character) =>
      '\n\t\u200c\u200d'.includes(character) ? character : '',
    );
export const oneLine = (value: string): string =>
  safeText(value).replace(/\s+/g, ' ').trim();

const hiddenTypes = new Set([
  'reactionMessage',
  'encReactionMessage',
  'protocolMessage',
  'senderKeyDistributionMessage',
  'pollUpdateMessage',
]);

/** Content the runtime could not read yet, a system event, or a normal message. */
export function kindOf(
  message: Message,
): 'hidden' | 'system' | 'waiting' | 'normal' {
  if (message.deletion) return 'normal';
  // 2 is CIPHERTEXT, the only system stub that stands for a person's message.
  if (message.stubType === 2) return 'waiting';
  if (message.stubType) return 'system';
  if (message.contentType === null) return 'waiting';
  return hiddenTypes.has(message.contentType) ? 'hidden' : 'normal';
}

export type MediaIcon =
  'image' | 'video' | 'audio' | 'file' | 'contact' | 'place' | 'poll';
const mediaKinds: Record<string, [MediaIcon, string]> = {
  imageMessage: ['image', 'Foto'],
  videoMessage: ['video', 'Vídeo'],
  ptvMessage: ['video', 'Recado de vídeo'],
  audioMessage: ['audio', 'Áudio'],
  documentMessage: ['file', 'Documento'],
  stickerMessage: ['image', 'Figurinha'],
  lottieStickerMessage: ['image', 'Figurinha'],
  contactMessage: ['contact', 'Contato'],
  contactsArrayMessage: ['contact', 'Contatos'],
  locationMessage: ['place', 'Localização'],
  liveLocationMessage: ['place', 'Localização em tempo real'],
  pollCreationMessage: ['poll', 'Enquete'],
  pollCreationMessageV3: ['poll', 'Enquete'],
};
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

const dayNumber = (date: Date): number =>
  Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000;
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

/** A row of the conversation. System events in a row become one. */
export type Item = {
  key: string;
  /** The day that starts at this row. */
  day: string | null;
  /** Follows a message of the same person. */
  joined: boolean;
  /** Null for a system notice. */
  message: Message | null;
};
export type Sender = 'other' | 'own' | 'agent';

/** The rows to show, oldest first, from messages newest first. */
export function itemsOf(
  messages: readonly Message[],
  sender: (message: Message) => Sender,
  now: Date,
): Item[] {
  const items: Item[] = [];
  let day = -1;
  let run = '';
  for (const message of messages.toReversed()) {
    const kind = kindOf(message);
    if (kind === 'hidden') continue;
    let label: string | null = null;
    if (message.timestamp) {
      const date = new Date(message.timestamp * 1000);
      if (dayNumber(date) !== day) {
        day = dayNumber(date);
        label = dayLabel(date, now);
        run = '';
      }
    }
    const next =
      kind === 'system'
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
      });
  }
  return items;
}
