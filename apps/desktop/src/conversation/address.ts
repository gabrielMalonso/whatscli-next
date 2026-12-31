import type { Message } from './message.ts';

/** WhatsApp itself writes from it, and takes no answer. The runtime only reads it. */
export const whatsApp = '0@s.whatsapp.net';
/** Whether it is of a person, by number. */
export const isPn = (jid: string): boolean =>
  jid.endsWith('@s.whatsapp.net') && jid !== whatsApp;
export const isLid = (jid: string): boolean => jid.endsWith('@lid');

/** The chats WhatsApp lets this account write to, archive or mark. */
export const writable = (jid: string): boolean =>
  isPn(jid) || isLid(jid) || jid.endsWith('@g.us');

/** The open chat: every address of the person, and which ones go on to a LID. */
export type ChatAddress = {
  account: string;
  jids: readonly string[];
  movedOn: (jid: string) => boolean;
};

/** One exact message, as the runtime names it. */
export type Selector = { id: string; fromMe: boolean; participant?: string };

/** Names a stored message of this chat, or null when an action on it could not reach it. */
export function selectorIn(
  { id, jid, fromMe, participant, deletion, stubType, edit }: Message,
  { jids, movedOn }: ChatAddress,
  withAuthor: boolean,
): Selector | null {
  if (
    !id ||
    !jids.includes(jid) ||
    !writable(jid) ||
    (isPn(jid) && (jids.length > 1 || movedOn(jid))) ||
    deletion ||
    stubType ||
    edit
  )
    return null;
  return { id, fromMe, ...(withAuthor && participant ? { participant } : {}) };
}
