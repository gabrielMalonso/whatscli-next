import { isLid, isPn } from '../../../src/identity.js';
import type { MessageSelector } from '../../../src/protocol.js';
import { covers, movedOn, writable } from './tui-chats.js';
import { graphemes, safeText } from './tui-screen.js';
import type {
  ChatRow,
  FoundMessage,
  LatestReaction,
  Message,
} from './tui-types.js';

export const plainSearch = (value: string): string =>
  value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/**
 * Where the runtime's search, which compares NFKC lowercase text, matched.
 * Null when that place cannot be mapped back to the text as shown.
 */
export function excerpt(text: string, query: string): FoundMessage['excerpt'] {
  const plain = (value: string) => value.normalize('NFKC').toLowerCase();
  const safe = safeText(text);
  const wanted = plain(query);
  const from = plain(safe).indexOf(wanted);
  if (from < 0) return null;
  const to = from + wanted.length;
  let before = '';
  let match = '';
  let after = '';
  let at = 0;
  for (const grapheme of graphemes(safe)) {
    const end = at + plain(grapheme).length;
    if (end <= from) before += grapheme;
    else if (at < to) match += grapheme;
    else after += grapheme;
    at = end;
    if (after.length > 300) break;
  }
  if (!plain(match).includes(wanted)) return null;
  const line = (value: string) => value.replace(/\s+/g, ' ');
  return {
    // More than the widest list shows, so what is cut here is cut there.
    before: line(before).trimStart().slice(-300),
    match: line(match),
    after: line(after).trimEnd(),
  };
}

const isReaction = ({ contentType }: Message): boolean =>
  contentType === 'reactionMessage' || contentType === 'encReactionMessage';

/**
 * The reaction newer than the chat's last message. Its row names no emoji and
 * no target, so both come from the one loaded message that lists a reaction by
 * the same person at the same time. Anything ambiguous stays unknown.
 */
export function latestReaction(
  rows: readonly Message[],
  lastId: string,
  activity: number | null,
): LatestReaction | undefined {
  const last = rows.findIndex(({ id }) => id === lastId);
  const row = rows.slice(0, last < 0 ? undefined : last).find(
    (item) =>
      isReaction(item) &&
      // One the runtime sent is no activity, and may not be accepted yet.
      !(item.fromMe && (item.timestamp ?? 0) > (activity ?? Infinity)),
  );
  if (!row) return undefined;
  const group = row.jid?.endsWith('@g.us');
  const matches = (
    fromMe: boolean | null,
    sender: string | null,
    timestamp: number | null,
  ) =>
    fromMe === row.fromMe &&
    (fromMe || !group || (!!sender && sender === row.participant)) &&
    timestamp !== null &&
    row.timestamp !== null &&
    // One clock is the sender's and the other is the server's.
    Math.abs(timestamp - row.timestamp) <= 5;
  const found = rows.flatMap((target) =>
    target.reactions
      .filter((item) => matches(item.fromMe, item.sender, item.timestamp))
      .map(({ emoji }) => ({ emoji, target })),
  );
  const events = rows.filter(
    (item) =>
      isReaction(item) &&
      matches(item.fromMe, item.participant, item.timestamp),
  );
  return found.length === 1 && events.length === 1
    ? { row, ...found[0]! }
    : { row, emoji: null, target: null };
}

/** Both halves of a person can store a message with the same ID. */
export const messageKey = (message: Message): string =>
  `${message.jid} ${message.fromMe} ${message.participant} ${message.id}`;

/** The emoji this account reacted to a message with, as the runtime reports it. */
export const ownReaction = (message: Message): string | null =>
  message.reactions.find(({ fromMe }) => fromMe)?.emoji ?? null;

/** The same emoji with or without its presentation selector. */
export const sameEmoji = (a: string | null, b: string | null): boolean =>
  a?.replaceAll('\ufe0f', '') === b?.replaceAll('\ufe0f', '');

export const sameFound = (a: FoundMessage, b: FoundMessage): boolean =>
  messageKey(a.message) === messageKey(b.message);

const words = new Set(['conversation', 'extendedTextMessage']);
const quotable = new Set([
  ...words,
  'imageMessage',
  'videoMessage',
  'ptvMessage',
  'audioMessage',
  'documentMessage',
  'stickerMessage',
  'lottieStickerMessage',
  'contactMessage',
  'contactsArrayMessage',
]);

/** Content that acts on another message, or that nobody reads as one. */
const unreactable = new Set([
  'reactionMessage',
  'encReactionMessage',
  'protocolMessage',
  'pollUpdateMessage',
  'encEventResponseMessage',
  'encCommentMessage',
  'pinInChatMessage',
  'keepInChatMessage',
  'secretEncryptedMessage',
]);

/**
 * The exact selector of a message the runtime can quote, else null. It quotes
 * text, media and contacts; an own message needs no author. A message stored under a number known to continue in a LID
 * cannot be quoted: the answer would go to the LID, which does not have it.
 */
export function quoteSelector(
  message: Message,
  chat: ChatRow | null,
): MessageSelector | null {
  const { id, fromMe, text } = message;
  const jid = message.jid ?? chat?.jid ?? '';
  if (
    !chat ||
    !covers(chat, jid) ||
    !writable(chat.jid) ||
    movedOn(chat, jid) ||
    !id ||
    fromMe === null ||
    message.deletion.source ||
    message.stubType ||
    message.editOf ||
    !quotable.has(message.contentType ?? '') ||
    (!text && words.has(message.contentType ?? '')) ||
    Buffer.byteLength(text ?? '') > 65536
  )
    return null;
  if (fromMe) return { id, fromMe };
  const participant = message.participant || null;
  const group = jid.endsWith('@g.us');
  const author = participant ?? (group ? null : jid);
  if (!author || (group ? !isPn(author) && !isLid(author) : author !== jid))
    return null;
  return { id, fromMe, ...(participant ? { participant } : {}) };
}

/**
 * The exact selector of a message the runtime could react to, else null, as
 * far as it is known here. A message stored under a number known to continue
 * in a LID takes no reaction: devices would look for it under the LID.
 */
export function reactionTarget(
  message: Message,
  chat: ChatRow | null,
): MessageSelector | null {
  const { id, fromMe, participant, status, contentType } = message;
  if (!chat || !writable(chat.jid) || !id || fromMe === null) return null;
  const jid = message.jid ?? chat.jid;
  const group = jid.endsWith('@g.us');
  if (
    !covers(chat, jid) ||
    movedOn(chat, jid) ||
    message.deletion.source ||
    message.stubType ||
    message.editOf ||
    contentType === null ||
    unreactable.has(contentType) ||
    // Refused by WhatsApp, or on its way. A group never reports that it left.
    (fromMe && (status === 0 || (status === 1 && !group))) ||
    (group && !fromMe && !participant)
  )
    return null;
  const author =
    group && !fromMe && participant && (isPn(participant) || isLid(participant))
      ? participant
      : null;
  return { id, fromMe, ...(author ? { participant: author } : {}) };
}
