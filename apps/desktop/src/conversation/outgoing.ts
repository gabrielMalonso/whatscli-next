import { mediaOf } from '../sending/attached.ts';
import { asSent } from './mentions.ts';
import type { Message } from './message.ts';
import { isListed, sentNames } from './writing.ts';
import type { KeyOf, Outgoing } from './writing.ts';

/** As the runtime will list it. */
const asWritten = (item: Outgoing) => {
  const { text, mentions } = asSent(item);
  return { text: text || null, mentions };
};
/** A message on its way, drawn as the others are. */
export const asMessage = (item: Outgoing, account: string): Message => ({
  key: item.key,
  jid: item.jid,
  id: null,
  receipts: null,
  times: { delivered: null, read: null, played: null },
  fromMe: true,
  participant: null,
  timestamp: item.at,
  deletion: null,
  ...asWritten(item),
  contentType: item.file ? `${item.file.kind}Message` : 'conversation',
  stubType: null,
  // A clock until there is evidence, and nothing at all when nobody knows.
  status: {
    waiting: 1,
    sending: 1,
    sent: 1,
    accepted: 2,
    uncertain: null,
    refused: 0,
  }[item.state],
  heard: null,
  forwarded: false,
  starred: false,
  edited: false,
  edit: false,
  quote: item.quote && {
    jid: item.quote.jid,
    id: item.quote.id,
    participant: item.quote.fromMe
      ? `${account}@s.whatsapp.net`
      : (item.quote.participant ?? item.quote.jid),
    deleted: false,
    text: item.quote.text,
    mentions: item.quote.mentions,
    contentType: item.quote.contentType,
  },
  contacts: [],
  card: null,
  media: item.file ? mediaOf(item.file) : null,
  viewOnce: false,
  disappearing: null,
  reactions: [],
  reaction: null,
  pins: null,
});
const drawn = new WeakMap<Outgoing, Message>();
/** The key of what each listed message was on its way, for its row to go on from that one. */
export const wereSent = new Map<string, string>();

/**
 * The messages of a chat with those on their way, newest first. One without a known end, or
 * refused, stays at its time; the others are the newest.
 */
export function withOutgoing(
  messages: readonly Message[],
  outgoing: readonly Outgoing[],
  account: string,
  hasOlder: boolean,
  keyOf: KeyOf,
): readonly Message[] {
  if (!outgoing.length) return messages;
  const known = sentNames(messages, keyOf);
  const result = [...messages];
  for (const item of outgoing) {
    if (isListed(item, known)) {
      const listed = messages.find(
        ({ id }) =>
          id !== null && (id === item.messageId || keyOf(id) === item.key),
      );
      if (item.file && listed) wereSent.set(listed.key, item.key);
      continue;
    }
    let message = drawn.get(item);
    if (!message) drawn.set(item, (message = asMessage(item, account)));
    const at =
      item.state === 'uncertain' || item.state === 'refused'
        ? result.findIndex(({ timestamp }) => (timestamp ?? 0) <= item.at)
        : 0;
    if (at >= 0) result.splice(at, 0, message);
    // Before everything loaded: it shows once its time loads.
    else if (!hasOlder) result.push(message);
  }
  return result;
}
