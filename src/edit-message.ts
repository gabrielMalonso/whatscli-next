import { normalizeMessageContent, toNumber } from 'baileys';
import type { AnyMessageContent, WAMessageKey, proto } from 'baileys';
import { CommandError } from './errors.js';
import { isViewOnce, mentionsOf, messageOutput } from './output.js';
import type { MessageSelector } from './protocol.js';
import type { ReactionTarget } from './reaction.js';
import { receiptUserJid } from './send-route.js';
import type { Operation, Store } from './store.js';
import { isReactable } from './store-classify.js';
import { encode } from './store-codec.js';

/** WhatsApp stops offering "Edit" by then, and other devices ignore a later one. */
const EDIT_WINDOW_MS = 15 * 60 * 1000;

type Edit = Extract<Operation, { kind: 'edit' }>;

function refuse(reason: string, message: string): never {
  throw new CommandError('PRECONDITION_FAILED', message, {
    details: { reason },
  });
}

/** Select one stored text or caption of the account that WhatsApp would still let a person edit. */
export function editTarget(
  store: Store,
  named: string,
  { id, fromMe }: MessageSelector,
  text: string,
  now: number,
): { target: ReactionTarget } & Pick<Edit, 'at' | 'media' | 'mentions'> {
  if (!fromMe)
    refuse(
      'not-own-message',
      "Only the account's own messages can be edited; nothing was sent",
    );
  const jid = store.citedChat(named, id);
  const message = store.locateMessage({ jid, id, fromMe });
  const content = normalizeMessageContent(message.message);
  const media = content?.imageMessage
    ? ('image' as const)
    : content?.videoMessage
      ? ('video' as const)
      : undefined;
  const current = media
    ? content?.[`${media}Message`]?.caption
    : content?.conversation || content?.extendedTextMessage?.text;
  if (!isReactable(message) || !current || isViewOnce(message.message))
    refuse(
      'not-editable',
      'Only a text, or the caption of a photo or video, that WhatsApp did not refuse can be edited; nothing was sent',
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
  const mentioned = (mentionsOf(content).mentions ?? []).flatMap(
    (one) => receiptUserJid(one) ?? [],
  );
  const mentions = [...new Set(mentioned)].filter((jid) =>
    new RegExp(`@${jid.slice(0, jid.indexOf('@'))}(?!\\d)`).test(text),
  );
  return {
    target: { jid, id, fromMe, participant: null },
    at: Math.max(now, ...waiting.map((at) => at + 1)),
    ...(media ? { media } : {}),
    ...(mentions.length ? { mentions } : {}),
  };
}

/** The new words. `editedContent` puts them in the message, with its file and quote. */
export const newText = ({
  text,
  mentions,
}: Pick<Edit, 'text' | 'mentions'>): proto.IMessage =>
  mentions
    ? { extendedTextMessage: { text, contextInfo: { mentionedJid: mentions } } }
    : { conversation: text };

/**
 * As WhatsApp Web sends it: the text or the caption alone, with the mentions.
 * Every device keeps the quote and the file.
 */
export function editContent(
  operation: Operation,
  edit: WAMessageKey,
): AnyMessageContent {
  const { text, media, mentions } = operation as Edit;
  const context = mentions ? { mentions } : {};
  if (!media) return { text, linkPreview: null, ...context, edit };
  // The SDK takes a caption only with its file. The content of an own message goes as it is.
  const caption = {
    forward: { key: edit, message: { [`${media}Message`]: { caption: text } } },
    ...context,
    edit,
  };
  return caption;
}
