import { normalizeMessageContent, proto, toNumber } from 'baileys';
import type { Chat, WAMessage } from 'baileys';
import { isMessageEdit } from './message-edits.js';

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
  // rc14's toNumber alone reads only low from a plain object; restore the full value.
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

/**
 * Incoming protocol envelopes (edits, revokes, ephemeral settings, key
 * shares and the stubs a server emits after own sends) and reactions.
 */
function isIncomingNoise(message: WAMessage): boolean {
  if (message.key.fromMe !== false || hasStubType(message)) return false;
  const content = normalizeMessageContent(message.message);
  return (
    !!content &&
    (isMessageEdit(message) ||
      !!content.protocolMessage ||
      !!content.reactionMessage ||
      !!content.encReactionMessage)
  );
}

/**
 * A message the other side of the chat may expect an answer to, for the
 * mutation guard. Fails closed on unrecognized content, missed calls, and
 * undecryptable/missing content.
 */
export function isIncomingUserMessage(message: WAMessage): boolean {
  if (message.key.fromMe !== false || isIncomingNoise(message)) return false;
  if (hasStubType(message))
    return (
      message.messageStubType === proto.WebMessageInfo.StubType.CIPHERTEXT ||
      missedCalls.has(message.messageStubType!)
    );
  if (!message.key.remoteJid?.endsWith('@g.us')) return true;
  const keys = contentKeys(message);
  // The SDK emits {call} for group call offers.
  return keys.length > 0 && !(keys.length === 1 && keys[0] === 'call');
}

/**
 * A message a person wrote: an incoming user message as the guard counts it,
 * or an own message with content that is not a reaction, protocol or edit
 * envelope, system stub or group call offer.
 */
export function isPersonMessage(message: WAMessage): boolean {
  if (message.key.fromMe === false) return isIncomingUserMessage(message);
  if (message.key.fromMe !== true || hasStubType(message)) return false;
  const content = normalizeMessageContent(message.message);
  if (
    !content ||
    isMessageEdit(message) ||
    content.protocolMessage ||
    content.reactionMessage ||
    content.encReactionMessage
  )
    return false;
  const keys = contentKeys(message);
  return keys.length > 0 && !(keys.length === 1 && keys[0] === 'call');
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
 * An own message as WhatsApp Web lists it in a read message range: any own
 * message except system stubs and reaction, protocol or edit envelopes, which
 * are not chat messages there. Deleted, failed and automated sends, and own
 * messages from another device that arrived undecryptable, still enter: the
 * CLI cannot always tell them apart, and an extra own message never stops
 * WhatsApp Web from accepting the range, while a missing one can.
 */
export function isOwnRangeMessage(message: WAMessage): boolean {
  if (message.key.fromMe !== true) return false;
  if (hasStubType(message))
    return message.messageStubType === proto.WebMessageInfo.StubType.CIPHERTEXT;
  const content = normalizeMessageContent(message.message);
  return !(
    content &&
    (isMessageEdit(message) ||
      content.protocolMessage ||
      content.reactionMessage ||
      content.encReactionMessage)
  );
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

/** Case-, width- and accent-insensitive comparison form for contact lookup. */
export const fold = (value: string): string =>
  value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
