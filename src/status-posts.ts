import { isJidStatusBroadcast, normalizeMessageContent, proto } from 'baileys';
import type { BaileysEventMap, WAMessage, WAMessageKey } from 'baileys';

/**
 * An event of the SDK without the statuses of `status@broadcast`, which are not
 * stored (docs/decisions.md): the same object when it has none, and undefined
 * when it has nothing else. `posts` gets the keys of the messages left out.
 * Receipts are not touched, and neither is any other broadcast list.
 */
export function withoutStatuses<Event extends keyof BaileysEventMap>(
  event: Event,
  value: BaileysEventMap[Event],
  posts: (keys: WAMessageKey[]) => void,
): BaileysEventMap[Event] | undefined;
export function withoutStatuses(
  event: keyof BaileysEventMap,
  value: unknown,
  posts: (keys: WAMessageKey[]) => void,
): unknown {
  const withoutPosts = <Message extends { key: WAMessageKey }>(
    messages: Message[],
  ): Message[] => {
    const kept = without(messages, ({ key }) => key.remoteJid);
    if (kept !== messages)
      posts(
        messages.flatMap(({ key }) => (isStatus(key.remoteJid) ? [key] : [])),
      );
    return kept;
  };
  switch (event) {
    case 'messages.upsert': {
      const upsert = value as BaileysEventMap['messages.upsert'];
      const messages = withoutPosts(upsert.messages).filter(
        (message) => !mayCarryStatus(message),
      );
      if (messages.length === upsert.messages.length) return upsert;
      return messages.length ? { ...upsert, messages } : undefined;
    }
    case 'messaging-history.set': {
      const history = value as BaileysEventMap['messaging-history.set'];
      const chats = without(history.chats, ({ id }) => id);
      const messages = withoutPosts(history.messages);
      // Never undefined: it also has contacts, and says how far the history came.
      return chats === history.chats && messages === history.messages
        ? history
        : { ...history, chats, messages };
    }
    case 'chats.update':
    case 'chats.upsert': {
      const chats = value as BaileysEventMap['chats.update' | 'chats.upsert'];
      return orNothing(chats, ({ id }) => id);
    }
    case 'chats.delete':
      return orNothing(value as BaileysEventMap['chats.delete'], (jid) => jid);
    case 'messages.update': {
      const updates = value as BaileysEventMap['messages.update'];
      return orNothing(updates, ({ key }) => key.remoteJid);
    }
    case 'messages.delete': {
      const deletion = value as BaileysEventMap['messages.delete'];
      if (!('keys' in deletion))
        return isStatus(deletion.jid) ? undefined : deletion;
      const keys = orNothing(deletion.keys, ({ remoteJid }) => remoteJid);
      return keys && { keys };
    }
    default:
      return value;
  }
}

type JidOf<Item> = (item: Item) => string | null | undefined;

const isStatus = (jid: string | null | undefined): boolean =>
  !!jid && isJidStatusBroadcast(jid);

/** The id of the secret of a message starts with its chat. */
export const isStatusSecret = (category: string, id: string): boolean =>
  category === 'message-secret' && id.startsWith('status@broadcast_');

/**
 * What the phone of the account sends to this device with messages packed inside:
 * a status sent again, or a part of the history, whose bytes are not opened here.
 * The SDK opens both after this event, and announces each message by itself.
 */
function mayCarryStatus({ message }: WAMessage): boolean {
  const protocol = normalizeMessageContent(message)?.protocolMessage;
  if (protocol?.historySyncNotification?.initialHistBootstrapInlinePayload)
    return true;
  const results =
    protocol?.peerDataOperationRequestResponseMessage?.peerDataOperationResult;
  return !!results?.some(({ placeholderMessageResendResponse: again }) => {
    if (!again?.webMessageInfoBytes) return false;
    try {
      const { key } = proto.WebMessageInfo.decode(again.webMessageInfoBytes);
      return isStatus(key?.remoteJid);
    } catch {
      return true; // No one can open it, the SDK included, so nothing is lost.
    }
  });
}

/** The same list when nothing was taken out of it. */
function without<Item>(items: Item[], jid: JidOf<Item>): Item[] {
  const kept = items.filter((item) => !isStatus(jid(item)));
  return kept.length === items.length ? items : kept;
}

/** Undefined when it had only statuses. */
function orNothing<Item>(items: Item[], jid: JidOf<Item>): Item[] | undefined {
  const kept = without(items, jid);
  return kept.length || kept === items ? kept : undefined;
}
