import { normalizeMessageContent, toNumber } from 'baileys';
import type { proto } from 'baileys';
import { CommandError } from './errors.js';
import { mentionsOf, messageOutput } from './output.js';
import type { MessageSelector } from './protocol.js';
import type { ReactionTarget } from './reaction.js';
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
    refuse('not-editable', 'Only a text can be edited; nothing was sent');
  if (messageOutput(message).forwarded)
    refuse(
      'forwarded-message',
      'WhatsApp does not let a forwarded message be edited; nothing was sent',
    );
  if (current === text)
    refuse('same-text', 'The message already has that text; nothing was sent');
  if (now - toNumber(message.messageTimestamp ?? 0) * 1000 > EDIT_WINDOW_MS)
    refuse(
      'too-old-to-edit',
      'The message is more than 15 minutes old, and WhatsApp no longer accepts an edit; nothing was sent',
    );
  // A mention goes on while its words are in the text.
  const mentions = mentionsOf(content).mentions?.filter((mentioned) =>
    new RegExp(`@${mentioned.split('@')[0]}(?!\\d)`).test(text),
  );
  const last = store.get<{ timestamp: number | null }>(
    'message-edit-version',
    encode([jid, id, 1, '']),
  );
  return {
    target: { jid, id, fromMe, participant: null },
    // After the text it replaces, also when the clock of the phone is ahead.
    at: Math.max(now, (last?.timestamp ?? 0) + 1),
    ...(mentions?.length ? { mentions } : {}),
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
