import { BufferJSON, normalizeMessageContent, proto } from 'baileys';
import type { WAMessage } from 'baileys';

export const encode = (value: unknown): string =>
  JSON.stringify(value, BufferJSON.replacer);

/**
 * What any JSON text with bytes to restore has: the reviver of the SDK takes only an object whose
 * `type` is "Buffer", or one whose first key is "0". JSON can write both in another way only with
 * a `\u` escape. Any other text has nothing to restore.
 */
const MAY_HAVE_BYTES = /"Buffer"|"0"\s*:|\\u/;

/** `JSON.parse(value, BufferJSON.reviver)`, without its calls for texts, numbers and the like. */
export function decode<T>(value: string): T {
  const parsed: unknown = JSON.parse(value);
  return (MAY_HAVE_BYTES.test(value) ? restore('', parsed) : parsed) as T;
}

/**
 * For the login credentials and the Signal keys, which `Store.getMany` reads: `JSON.parse` calls
 * the reviver of the SDK itself. Speed does not matter there, and an error unlinks the account.
 */
export const decodeAuth = <T>(value: string): T =>
  JSON.parse(value, BufferJSON.reviver) as T;

/** Children first, as `JSON.parse` does. The reviver returns anything but an object as it came. */
function restore(key: string, value: unknown): unknown {
  if (typeof value !== 'object' || value === null) return value;
  const holder = value as Record<string, unknown>;
  for (const child in holder) {
    const before = holder[child];
    if (typeof before !== 'object' || before === null) continue;
    const after = restore(child, before);
    if (after !== before) holder[child] = after;
  }
  return BufferJSON.reviver(key, value);
}

/** Nested protobufs serialize through toJSON, which writes enum names. Restore the values read here. */
export function decodeMessage(value: string): WAMessage {
  const message = decode<WAMessage>(value);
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
