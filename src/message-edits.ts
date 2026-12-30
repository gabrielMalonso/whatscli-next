import {
  getContentType,
  messageSecretCrypto,
  normalizeMessageContent,
  proto,
  toNumber,
} from 'baileys';
import type { WAMessage, WAMessageUpdate } from 'baileys';
import { isViewOnce } from './output.js';

const isEncryptedMessageEdit = (
  content: proto.IMessage | null | undefined,
): content is proto.IMessage & {
  secretEncryptedMessage: proto.Message.ISecretEncryptedMessage;
} =>
  content?.secretEncryptedMessage?.secretEncType ===
  proto.Message.SecretEncryptedMessage.SecretEncType.MESSAGE_EDIT;

/** Legacy envelopes are validated/projected locally; their lossy SDK update
 * must not replace originals inside the SDK buffer before persistence. */
export function withoutDerivedMessageEdit({
  key,
  update,
}: WAMessageUpdate): WAMessageUpdate {
  if (!update.message?.editedMessage) return { key, update };
  const remaining = { ...update };
  delete remaining.message;
  delete remaining.messageTimestamp;
  return { key, update: remaining };
}

export function isMessageEdit(message: proto.IWebMessageInfo): boolean {
  const content = normalizeMessageContent(message.message);
  return (
    content?.protocolMessage?.type ===
      proto.Message.ProtocolMessage.Type.MESSAGE_EDIT ||
    isEncryptedMessageEdit(content)
  );
}

export function messageEditTarget(message: WAMessage) {
  const content = normalizeMessageContent(message.message);
  return isEncryptedMessageEdit(content)
    ? content.secretEncryptedMessage.targetMessageKey
    : content?.protocolMessage?.key;
}

/** What decodes the encrypted edits of a stored message. */
export const messageSecretOf = (content: proto.IMessage | null | undefined) =>
  content?.messageContextInfo?.messageSecret ??
  normalizeMessageContent(content)?.messageContextInfo?.messageSecret;

/** Only the private projection uses originals; SDK retry/resend lookups stay unchanged. */
export function decodeMessageEdit(
  envelope: WAMessage,
  original: WAMessage,
  authors: string[],
): proto.Message.IProtocolMessage | undefined {
  const content = normalizeMessageContent(envelope.message);
  if (!isEncryptedMessageEdit(content))
    return content?.protocolMessage ?? undefined;
  const secret = messageSecretOf(original.message);
  if (!secret) return undefined;
  const originalMsgId = original.key.id;
  const { encPayload, encIv } = content.secretEncryptedMessage;
  if (!originalMsgId || !encPayload || !encIv) return undefined;
  for (const originalSender of authors)
    for (const addonSender of authors) {
      try {
        // Rejects a secret, IV or payload of the wrong length.
        const { plaintext } = messageSecretCrypto.decryptAddon(
          encPayload,
          encIv,
          secret,
          originalMsgId,
          [{ originalSender, addonSender }],
          'Message Edit',
        );
        const protocol = proto.Message.decode(plaintext).protocolMessage;
        if (
          protocol?.type === proto.Message.ProtocolMessage.Type.MESSAGE_EDIT &&
          protocol.key?.id === original.key.id &&
          protocol.editedMessage
        )
          return protocol;
      } catch {
        // Authentication failure is unavailable content, never diagnostic key material.
      }
    }
  return undefined;
}

export function messageEditTimestamp(
  protocol: proto.Message.IProtocolMessage,
  envelope: WAMessage,
): number | null {
  const value =
    protocol.timestampMs == null
      ? toNumber(envelope.messageTimestamp ?? 0) * 1000
      : toNumber(
          proto.Message.ProtocolMessage.fromObject(protocol).timestampMs ?? 0,
        );
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

type Part = {
  contextInfo?: proto.IContextInfo | null;
  mediaKey?: Uint8Array | string | null;
  caption?: string | null;
  text?: string | null;
};

/** The one content field of a message. */
function contentPart(message: proto.IMessage) {
  const content = normalizeMessageContent(message);
  const type = getContentType(content);
  const value = type && content?.[type];
  if (!type || value == null) return undefined;
  const part = (typeof value === 'string' ? { text: value } : value) as Part;
  return { type, part };
}

/** `message` with `next` in the place of its innermost content: a wrapper such as view-once stays. */
function inWrappers(
  message: proto.IMessage,
  next: proto.IMessage,
  inner = normalizeMessageContent(message),
): proto.IMessage | undefined {
  if (message === inner) return next;
  for (const [key, value] of Object.entries(message) as [
    string,
    proto.Message.IFutureProofMessage | null | undefined,
  ][]) {
    const found = value?.message && inWrappers(value.message, next, inner);
    if (found) return { [key]: { ...value, message: found } };
  }
  return undefined;
}

/** What an edit does not take from the message: its quote, its forwarded mark and its time to last. */
function keptContext(
  before: proto.IContextInfo | null | undefined,
  now: proto.IContextInfo | null | undefined,
): proto.IContextInfo | undefined {
  const { stanzaId, participant, remoteJid, quotedMessage } = before ?? {};
  const { forwardingScore, isForwarded, expiration } = before ?? {};
  // An edit can also name the quoted message without its content.
  const quoteMissing =
    stanzaId &&
    (!now?.stanzaId || (now.stanzaId === stanzaId && !now.quotedMessage));
  const markMissing =
    (forwardingScore || isForwarded) &&
    !(now?.forwardingScore || now?.isForwarded);
  const timeMissing = expiration && !now?.expiration;
  if (!quoteMissing && !markMissing && !timeMissing) return undefined;
  return {
    ...(timeMissing ? { expiration } : {}),
    ...(quoteMissing
      ? {
          stanzaId,
          participant: participant ?? null,
          remoteJid: remoteJid ?? null,
          quotedMessage: quotedMessage ?? null,
        }
      : {}),
    ...(markMissing
      ? {
          forwardingScore: forwardingScore ?? null,
          isForwarded: isForwarded ?? null,
        }
      : {}),
  };
}

/** Kinds of file that show a caption. A text also has a `mediaKey`: that of its link preview. */
const captioned = new Set(['imageMessage', 'videoMessage', 'documentMessage']);

/**
 * The content after an edit. The text and the mentions are those of the edit. It
 * can leave out the quote and the file of the message, which WhatsApp keeps
 * showing, so they stay.
 */
export function editedContent(
  edited: proto.IMessage,
  previous: proto.IMessage,
): proto.IMessage {
  const now = contentPart(edited);
  const before = contentPart(previous);
  if (!now || !before) return edited;
  const words =
    now.type === 'conversation' || now.type === 'extendedTextMessage'
      ? (now.part.text ?? '')
      : undefined;
  const file =
    captioned.has(before.type) &&
    (words !== undefined || now.type === before.type);
  const kept = keptContext(before.part.contextInfo, now.part.contextInfo);
  if (!kept && !file) return edited;
  const contextInfo = { ...now.part.contextInfo, ...kept };
  const info =
    edited.messageContextInfo ??
    normalizeMessageContent(edited)?.messageContextInfo;
  const next = (type: string, part: Part): proto.IMessage => ({
    [type]: { ...part, contextInfo },
    ...(info ? { messageContextInfo: info } : {}),
  });
  let content: proto.IMessage;
  if (file) {
    const merged = next(before.type, {
      ...(now.part.mediaKey ? now.part : before.part),
      caption: words ?? now.part.caption ?? '',
    });
    content = inWrappers(previous, merged) ?? merged;
  } else
    content = next(
      now.type === 'conversation' ? 'extendedTextMessage' : now.type,
      now.part,
    );
  // The merge can leave out the mark of either one, and neither may be handed out.
  return (isViewOnce(edited) || (file && isViewOnce(previous))) &&
    !isViewOnce(content)
    ? { viewOnceMessageV2: { message: content } }
    : content;
}

export function retainMessageSecret(
  content: proto.IMessage,
  previous: proto.IMessage | null | undefined,
): proto.IMessage {
  const secret = messageSecretOf(previous);
  return secret
    ? {
        ...content,
        messageContextInfo: {
          ...content.messageContextInfo,
          messageSecret: secret,
        },
      }
    : content;
}

/**
 * The replacement content a plain (unencrypted) edit envelope carries itself.
 * Encrypted edits stay opaque until the original's secret decrypts them.
 */
export function plainEditedContent(
  message: Pick<WAMessage, 'message'>,
): proto.IMessage | undefined {
  const protocol = normalizeMessageContent(message.message)?.protocolMessage;
  return protocol?.type === proto.Message.ProtocolMessage.Type.MESSAGE_EDIT
    ? (protocol.editedMessage ?? undefined)
    : undefined;
}
