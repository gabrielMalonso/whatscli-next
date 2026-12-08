import { BufferJSON, normalizeMessageContent, proto } from 'baileys';
import type { WAMessage } from 'baileys';

export const encode = (value: unknown): string =>
  JSON.stringify(value, BufferJSON.replacer);
// SQLite contains objects written by this process using the SDK's binary serializer.
export const decode = <T>(value: string): T =>
  JSON.parse(value, BufferJSON.reviver) as T;

/** Protobuf toJSON writes enum names. Restore the enum values without dropping extended SDK keys. */
export function decodeMessage(value: string): WAMessage {
  const message = decode<WAMessage>(value);
  if (
    typeof message.messageStubType === 'string' ||
    typeof message.status === 'string'
  ) {
    const enums = proto.WebMessageInfo.fromObject({
      messageStubType: message.messageStubType,
      status: message.status,
    });
    if (message.messageStubType != null)
      message.messageStubType = enums.messageStubType ?? null;
    if (message.status != null) message.status = enums.status ?? null;
  }
  const normalized = normalizeMessageContent(message.message);
  const protocol = normalized?.protocolMessage;
  if (protocol && typeof protocol.type === 'string')
    protocol.type =
      proto.Message.ProtocolMessage.fromObject(protocol).type ?? null;
  // Protobuf toJSON also encodes bytes as base64. Restore only the fields needed
  // by edit decryption, preserving extended SDK message/key properties.
  const contents =
    normalized && normalized !== message.message
      ? [message.message, normalized]
      : [message.message];
  for (const content of contents) {
    if (content?.messageContextInfo)
      content.messageContextInfo = proto.MessageContextInfo.fromObject(
        content.messageContextInfo,
      );
    if (content?.secretEncryptedMessage)
      content.secretEncryptedMessage =
        proto.Message.SecretEncryptedMessage.fromObject(
          content.secretEncryptedMessage,
        );
  }
  return message;
}
