import {
  messageSecretCrypto,
  normalizeMessageContent,
  proto,
  toNumber,
} from 'baileys';
import type { WAMessage, WAMessageUpdate } from 'baileys';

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

/** Only the private projection uses originals; SDK retry/resend lookups stay unchanged. */
export function decodeMessageEdit(
  envelope: WAMessage,
  original: WAMessage,
  authors: string[],
): proto.Message.IProtocolMessage | undefined {
  const content = normalizeMessageContent(envelope.message);
  if (!isEncryptedMessageEdit(content))
    return content?.protocolMessage ?? undefined;
  const secret =
    original.message?.messageContextInfo?.messageSecret ??
    normalizeMessageContent(original.message)?.messageContextInfo
      ?.messageSecret;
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

export function retainMessageSecret(
  content: proto.IMessage,
  previous: proto.IMessage | null | undefined,
): proto.IMessage {
  const secret =
    previous?.messageContextInfo?.messageSecret ??
    normalizeMessageContent(previous)?.messageContextInfo?.messageSecret;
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
