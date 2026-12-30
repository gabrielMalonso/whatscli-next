import { decodeMessage } from './store-codec.js';
import { normalizeMessageContent, proto, toNumber } from 'baileys';
import type { Chat, ChatUpdate, WAMessage } from 'baileys';
import { isMessageEdit } from './message-edits.js';
import { isUnaccepted } from './output.js';

/**
 * SQL for the LID of chat `c` when its PN/LID mapping is known (each endpoint
 * has exactly that one partner), as in contactView. NULL otherwise.
 */
export const knownLidSql = `(SELECT m.lid FROM identity_mappings m WHERE m.pn=c.jid
  AND NOT EXISTS (SELECT 1 FROM identity_mappings o WHERE o.pn=m.pn AND o.lid<>m.lid)
  AND NOT EXISTS (SELECT 1 FROM identity_mappings o WHERE o.lid=m.lid AND o.pn<>m.pn) LIMIT 1)`;

/** Pure-SQL equivalent of chatOutput(chat).unread, avoiding JS FFI + JSON.parse per row. */
export const chatUnreadSql = (col: string): string =>
  `(CASE WHEN json_type(${col},'$.markedAsUnread')='true' THEN 1
    WHEN json_type(${col},'$.unreadCount')='integer'
      AND json_extract(${col},'$.unreadCount') BETWEEN -1 AND 9007199254740991
      THEN json_extract(${col},'$.unreadCount')<>0
    ELSE NULL END)`;

export function activityTimestamp(
  value: Chat['conversationTimestamp'],
): number | null {
  if (value == null) return null;
  // Persisted protobuf Longs can be decimal text or plain {low,high,unsigned} objects.
  // The SDK's toNumber alone reads only low from a plain object; restore the full value.
  const timestamp = toNumber(
    proto.Conversation.fromObject({ conversationTimestamp: value })
      .conversationTimestamp ?? 0,
  );
  return Number.isSafeInteger(timestamp) && timestamp > 0 ? timestamp : null;
}

/** A decoded reaction never contributes an unread message in the pinned SDK. */
export function isReaction(message: WAMessage): boolean {
  return (
    message.messageStubType == null &&
    !!normalizeMessageContent(message.message)?.reactionMessage
  );
}

const missedCalls = new Set<number>([
  proto.WebMessageInfo.StubType.CALL_MISSED_VOICE,
  proto.WebMessageInfo.StubType.CALL_MISSED_VIDEO,
  proto.WebMessageInfo.StubType.CALL_MISSED_GROUP_VOICE,
  proto.WebMessageInfo.StubType.CALL_MISSED_GROUP_VIDEO,
]);

/** Message keys that carry no content of their own. */
const envelopeKeys = new Set([
  'messageContextInfo',
  'senderKeyDistributionMessage',
]);

function hasStubType(message: Pick<WAMessage, 'messageStubType'>): boolean {
  // UNKNOWN (0) is not a system stub; treat it like an absent stub type.
  return message.messageStubType != null && message.messageStubType !== 0;
}

/** Content fields of a message, without envelope-only fields. */
function contentKeys(message: Pick<WAMessage, 'message'>): string[] {
  return Object.entries(normalizeMessageContent(message.message) ?? {})
    .filter(([key, value]) => value != null && !envelopeKeys.has(key))
    .map(([key]) => key);
}

/** Deletes another message for everyone. */
export function isRevocation(
  message: Pick<proto.IWebMessageInfo, 'message'>,
): boolean {
  return (
    normalizeMessageContent(message.message)?.protocolMessage?.type ===
    proto.Message.ProtocolMessage.Type.REVOKE
  );
}

/** Edits, reactions, pins and protocol content (revokes, ephemeral settings, key shares). */
function isEnvelope(message: WAMessage): boolean {
  const content = normalizeMessageContent(message.message);
  return (
    !!content &&
    (isMessageEdit(message) ||
      !!content.protocolMessage ||
      !!content.reactionMessage ||
      !!content.encReactionMessage ||
      !!content.pinInChatMessage)
  );
}

/**
 * Only an edit, reaction, pin or protocol envelope, which never counts as an
 * incoming user message, so a CIPHERTEXT stub left on it hides nothing a
 * person wrote. Any other content beside the stub keeps waiting.
 */
function isOnlyEnvelope(message: WAMessage): boolean {
  return isEnvelope(message) && contentKeys(message).length === 1;
}

/** Content other than a group call offer, which the SDK emits as {call}. */
function hasPersonContent(message: WAMessage): boolean {
  const keys = contentKeys(message);
  return keys.length > 0 && !(keys.length === 1 && keys[0] === 'call');
}

/**
 * A message to be seen once, of which WhatsApp sent only the notice: a person wrote it, and its
 * content stays on the phone.
 */
const isOnceNotice = ({ key }: WAMessage): boolean => key.isViewOnce === true;

/**
 * A message the other side of the chat may expect an answer to, for the
 * mutation guard. Fails closed on unrecognized content, missed calls, and
 * undecryptable/missing content, unless what did arrive is only an envelope.
 */
export function isIncomingUserMessage(message: WAMessage): boolean {
  if (message.key.fromMe !== false) return false;
  if (hasStubType(message))
    return (
      (message.messageStubType === proto.WebMessageInfo.StubType.CIPHERTEXT &&
        !isOnlyEnvelope(message)) ||
      missedCalls.has(message.messageStubType!)
    );
  if (isEnvelope(message)) return false;
  // In a group, a row without content can be only a key of its sender.
  return (
    !message.key.remoteJid?.endsWith('@g.us') ||
    hasPersonContent(message) ||
    isOnceNotice(message)
  );
}

/** Pins or unpins another message of the chat. */
export const isPin = (
  message: Pick<proto.IWebMessageInfo, 'message'>,
): boolean => !!normalizeMessageContent(message.message)?.pinInChatMessage;

/** WhatsApp keeps the chat where it was: a deletion for everyone, a pin or an unpin. */
export const movesNoChat = (message: proto.IWebMessageInfo): boolean =>
  isRevocation(message) || isPin(message);

/**
 * The SDK counts a pin as a new message of the chat. WhatsApp shows it in the
 * list, but the chat stays in its place and gets nothing unread.
 */
export function withoutPinArrival(chat: ChatUpdate): ChatUpdate {
  const { messages } = chat;
  if (messages?.length !== 1 || !messages[0]?.message) return chat;
  if (!isPin(messages[0].message)) return chat;
  const { conversationTimestamp: _time, unreadCount: _count, ...rest } = chat;
  return rest;
}

/**
 * A message a person wrote: an incoming user message as the guard counts it,
 * or an own message with content that is not a reaction, protocol or edit
 * envelope, pin, system stub or group call offer.
 */
export function isPersonMessage(message: WAMessage): boolean {
  if (message.key.fromMe === false) return isIncomingUserMessage(message);
  return (
    message.key.fromMe === true &&
    !hasStubType(message) &&
    !isEnvelope(message) &&
    (hasPersonContent(message) || isOnceNotice(message))
  );
}

/**
 * What the chat shows in the list as its last message: one a person wrote, or
 * the notice that someone pinned one, of the account only once accepted. An
 * unpin leaves no notice.
 */
export function isLastMessage(message: WAMessage): boolean {
  const pin = normalizeMessageContent(message.message)?.pinInChatMessage;
  if (!pin) return isPersonMessage(message);
  const { PinInChatMessage } = proto.Message;
  return (
    // A stored one can have the name of the kind.
    PinInChatMessage.fromObject(pin).type ===
      PinInChatMessage.Type.PIN_FOR_ALL && !isUnaccepted(message)
  );
}

/** Content that acts on another message and has no bubble of its own. */
const addonKeys = new Set([
  'pollUpdateMessage',
  'encEventResponseMessage',
  'encCommentMessage',
  'pinInChatMessage',
  'keepInChatMessage',
  'secretEncryptedMessage',
]);

/**
 * A message people see as a bubble and can react to: readable person content
 * without a system stub, and not an own send WhatsApp refused.
 */
export function isReactable(message: WAMessage): boolean {
  return (
    isPersonMessage(message) &&
    !hasStubType(message) &&
    hasPersonContent(message) &&
    !contentKeys(message).some((key) => addonKeys.has(key)) &&
    !(
      message.key.fromMe && message.status === proto.WebMessageInfo.Status.ERROR
    )
  );
}

/**
 * Content that replaces an undecrypted (CIPHERTEXT) placeholder: readable
 * content and no system stub of its own. Decoded protobufs (placeholder
 * resend, history sync) report an absent stub type as null on the
 * prototype, not undefined, so this must not test for undefined.
 */
export function replacesPlaceholder(
  message: Pick<WAMessage, 'message' | 'messageStubType'>,
): boolean {
  return !hasStubType(message) && contentKeys(message).length > 0;
}

/** Undecrypted, or missing without a stub; the content could still arrive. */
export function contentMissing(message: WAMessage): boolean {
  if (message.messageStubType === proto.WebMessageInfo.StubType.CIPHERTEXT)
    return true;
  return !hasStubType(message) && contentKeys(message).length === 0;
}

/**
 * Guard visibility of an incoming row: 0 does not count, 1 counts without
 * readable content yet, 2 counts with content (or deleted, which is final).
 */
export function incomingLevel(message: WAMessage, deleted: boolean): 0 | 1 | 2 {
  if (!isIncomingUserMessage(message)) return 0;
  return !deleted && contentMissing(message) ? 1 : 2;
}

/**
 * An own message that keeps a `read` pending when it did not cover it: any but
 * system stubs and reaction, protocol or edit envelopes. What the patch cites
 * is `isChatRow`.
 */
export function isOwnRangeMessage(message: WAMessage): boolean {
  if (message.key.fromMe !== true) return false;
  if (hasStubType(message))
    return message.messageStubType === proto.WebMessageInfo.StubType.CIPHERTEXT;
  return isPin(message) || !isEnvelope(message);
}

/**
 * A message as WhatsApp Web lists it in the range that it sends: chat content
 * or one that cannot be decrypted, and an own encrypted edit. Not a system
 * notice (a pin, a call, a stub), a reaction, a vote or other add-on, a plain
 * edit, an own send that failed, or a row with keys only. The range handles
 * deletions itself.
 */
export function isChatRow(message: WAMessage): boolean {
  const isAddon = contentKeys(message).some((key) => addonKeys.has(key));
  if (message.key.fromMe !== true) {
    const weight = unreadWeight(message);
    return (
      weight === 'placeholder' ||
      (weight === 'message' && hasPersonContent(message) && !isAddon)
    );
  }
  if (message.status === proto.WebMessageInfo.Status.ERROR) return false;
  if (hasStubType(message))
    return message.messageStubType === proto.WebMessageInfo.StubType.CIPHERTEXT;
  if (isEnvelope(message))
    return !!normalizeMessageContent(message.message)?.secretEncryptedMessage;
  return !message.message || (hasPersonContent(message) && !isAddon);
}

/** A system notice of the chat: a pin that took effect, or a stub that stands for no message. */
export function isSystemNotice(message: WAMessage): boolean {
  const { CIPHERTEXT, REVOKE } = proto.WebMessageInfo.StubType;
  return hasStubType(message)
    ? ![CIPHERTEXT, REVOKE].includes(message.messageStubType!)
    : isPin(message) && isLastMessage(message);
}

/**
 * How an incoming message counts toward unread: a message (as the SDK counts
 * it), an unavailable placeholder, or not at all (reactions, envelopes,
 * system stubs).
 */
export function unreadWeight(
  message: WAMessage,
): 'message' | 'placeholder' | null {
  if (!isIncomingUserMessage(message)) return null;
  if (contentMissing(message)) return 'placeholder';
  return hasStubType(message) ? null : 'message';
}

/**
 * An incoming message that a `read` covers here. A pin is in it, though never
 * unread. What the patch cites is `isChatRow`.
 */
export const inReadRange = (message: WAMessage): boolean =>
  unreadWeight(message) !== null || isPin(message);

const unusualContent = new RegExp(
  `"(?:messageStubType|${[...addonKeys].join('|')})"`,
);

/**
 * Whether an unread message has its own bubble, as WhatsApp Web's number counts.
 * `json` is a stored row that `incomingLevel` rated 2: without a stub or an
 * add-on key anywhere, it needs no decoding.
 */
export function countsAsUnread(json: string): boolean {
  if (!unusualContent.test(json)) return true;
  const message = decodeMessage(json);
  return (
    unreadWeight(message) === 'message' &&
    !contentKeys(message).some((key) => addonKeys.has(key))
  );
}

/** Case-, width- and accent-insensitive comparison form for contact lookup. */
export const fold = (value: string): string =>
  value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
