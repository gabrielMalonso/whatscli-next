import { normalizeMessageContent, toNumber } from 'baileys';
import type { proto } from 'baileys';
import { CommandError } from './errors.js';
import { mentionsOf, messageOutput } from './output.js';
import type { MessageSelector } from './protocol.js';
import type { ReactionTarget } from './reaction.js';
import { receiptUserJid } from './send-route.js';
import type { Store } from './store.js';
import { isReactable } from './store-classify.js';
import { encode } from './store-codec.js';

/** WhatsApp stops offering "Edit" by then, and other devices ignore a later one. */
const EDIT_WINDOW_MS = 15 * 60 * 1000;

function refuse(reason: string, message: string): never {
  throw new CommandError('PRECONDITION_FAILED', message, {
    details: { reason },
  });
}

/** Select one stored text of the account that WhatsApp would still let a person edit. */
export function editTarget(
  store: Store,
  named: string,
  { id, fromMe }: MessageSelector,
  text: string,
  now: number,
): { target: ReactionTarget; at: number; mentions?: string[] } {
  if (!fromMe)
    refuse(
      'not-own-message',
      "Only the account's own messages can be edited; nothing was sent",
    );
  const jid = store.citedChat(named, id);
  const message = store.locateMessage({ jid, id, fromMe });
  const content = normalizeMessageContent(message.message);
  const current = content?.conversation || content?.extendedTextMessage?.text;
  if (!isReactable(message) || !current)
    refuse(
      'not-editable',
      'Only a text that WhatsApp did not refuse can be edited; nothing was sent',
    );
  if (messageOutput(message).forwarded)
    refuse(
      'forwarded-message',
      'WhatsApp does not let a forwarded message be edited; nothing was sent',
    );
  // Others may already see an edit that this CLI does not know to be accepted.
  const waiting = store.ownSendActivity.waitingEdits(jid, id);
  if (current === text && !waiting.length)
    refuse('same-text', 'The message already has that text; nothing was sent');
  if (now - toNumber(message.messageTimestamp ?? 0) * 1000 > EDIT_WINDOW_MS)
    refuse(
      'too-old-to-edit',
      'The message is more than 15 minutes old, and WhatsApp no longer accepts an edit; nothing was sent',
    );
  const last = store.get<{ timestamp: number | null }>(
    'message-edit-version',
    encode([jid, id, 1, '']),
  );
  // Every device shows the edit with the latest time, so this one would not show.
  if ((last?.timestamp ?? 0) >= now)
    refuse(
      'edited-later',
      'The last edit of the message has a later time than the clock here, so this one would not replace it; nothing was sent. Try again after that time',
    );
  // A mention goes on while its words are in the text.
  const mentions = (mentionsOf(content).mentions ?? [])
    .flatMap((mentioned) => receiptUserJid(mentioned) ?? [])
    .filter((jid) =>
      new RegExp(`@${jid.slice(0, jid.indexOf('@'))}(?!\\d)`).test(text),
    );
  return {
    target: { jid, id, fromMe, participant: null },
    at: Math.max(now, ...waiting.map((at) => at + 1)),
    ...(mentions.length ? { mentions } : {}),
  };
}

/** The new content, as WhatsApp sends it: without the quote, which every device keeps. */
export const newText = ({
  text,
  mentions,
}: {
  text: string;
  mentions?: string[];
}): proto.IMessage =>
  mentions
    ? { extendedTextMessage: { text, contextInfo: { mentionedJid: mentions } } }
    : { conversation: text };
