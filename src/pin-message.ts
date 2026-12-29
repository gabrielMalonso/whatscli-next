import { jidNormalizedUser, proto } from 'baileys';
import type {
  AnyMessageContent,
  Contact,
  WAMessage,
  WAMessageKey,
  WASocket,
} from 'baileys';
import { bubble, deletedKey } from './delete-message.js';
import { CommandError } from './errors.js';
import type { MessageSelector, PinDuration } from './protocol.js';
import { readGroup } from './reaction.js';
import type { ReactionTarget } from './reaction.js';
import { receiptUserJid } from './send-route.js';
import type { Operation, RequestRecord, Store } from './store.js';

/** WhatsApp Web keeps this many in a chat, and asks before it replaces the oldest message. */
const PINNED_MESSAGES = 4;

type Pinning = Extract<Operation, { kind: 'pin-message' }>;

const SECONDS = { '24h': 86_400, '7d': 604_800, forever: 0 } satisfies Record<
  PinDuration,
  number
>;

function refuse(reason: string, message: string, more: object = {}): never {
  throw new CommandError('PRECONDITION_FAILED', message, {
    details: { reason, ...more },
  });
}

/** Select one stored message to pin or unpin for everyone in the chat. */
function pinTarget(
  store: Store,
  named: string,
  ref: MessageSelector,
  value: boolean,
  now: number,
): ReactionTarget {
  const { target } = bubble(store, named, ref, 'not-pinnable');
  const participant = receiptUserJid(target.participant ?? '') ?? null;
  if (named.endsWith('@g.us') && !ref.fromMe && !participant)
    refuse(
      'incomplete-message-key',
      'The author of that group message is not recorded, so no device could find the message; nothing was sent',
    );
  if (value) {
    const others = new Set(store.messagePins.taken(target.jid, now));
    others.delete(target.id);
    if (others.size >= PINNED_MESSAGES) {
      const oldest = store.messagePins.list(target.jid, now).at(-1)?.key;
      refuse(
        'too-many-pinned-messages',
        'Four messages are already pinned in this chat; unpin one first. WhatsApp would replace the oldest message, in details.oldest. Nothing was sent',
        oldest && {
          oldest: {
            id: oldest.id,
            fromMe: oldest.fromMe,
            ...(oldest.participant ? { participant: oldest.participant } : {}),
          },
        },
      );
    }
  }
  return { ...target, participant };
}

/** In a group whose settings only administrators change, only they can pin. */
async function checkPinGroup(
  socket: WASocket,
  jid: string,
  me: Contact | undefined,
): Promise<void> {
  const { restrict, participants } = await readGroup(socket, jid);
  const own = [me?.id, me?.lid].flatMap((id) =>
    id ? jidNormalizedUser(id) : [],
  );
  const admin = participants.some(
    ({ id, lid, phoneNumber, admin }) =>
      admin &&
      [id, lid, phoneNumber].some(
        (one) => one && own.includes(jidNormalizedUser(one)),
      ),
  );
  if (restrict && !admin)
    refuse(
      'only-admins-can-pin',
      'Only administrators can pin messages in this group; nothing was sent',
    );
}

/** What the runtime does with a request to pin or unpin, before it is sent. */
export function pinningOf(
  store: Store,
  command: Pick<Pinning, 'jid' | 'target' | 'value' | 'duration'>,
  now: () => number,
) {
  const { jid, target: ref, value, duration } = command;
  const operation: Pinning = {
    kind: 'pin-message',
    jid,
    target: ref,
    value,
    ...(duration ? { duration } : {}),
    at: 0,
  };
  const target = () => pinTarget(store, jid, ref, value, now());
  return {
    operation,
    target,
    async prepare(socket: () => WASocket, me: Contact | undefined) {
      if (jid.endsWith('@g.us')) await checkPinGroup(socket(), jid, me);
      return operation;
    },
    /** Right before it is recorded, or two at once would both find the last place free. */
    finish() {
      target();
      return { ...operation, at: now() };
    },
  };
}

/**
 * The message of a pin that the server accepted, from the request alone: the
 * SDK may never have returned it.
 */
export function acceptedPin(
  { operation, target, messageId }: RequestRecord,
  remoteJid: string,
): WAMessage | undefined {
  if (operation.kind !== 'pin-message' || !target) return undefined;
  const { value, duration, at } = operation;
  const { PIN_FOR_ALL, UNPIN_FOR_ALL } = proto.Message.PinInChatMessage.Type;
  return {
    key: { remoteJid, id: messageId, fromMe: true },
    messageTimestamp: Math.floor(at / 1000),
    status: proto.WebMessageInfo.Status.SERVER_ACK,
    message: {
      pinInChatMessage: {
        key: deletedKey(target),
        type: value ? PIN_FOR_ALL : UNPIN_FOR_ALL,
        senderTimestampMs: at,
      },
      messageContextInfo: {
        messageAddOnDurationInSecs: SECONDS[duration ?? 'forever'],
      },
    },
  };
}

/** The message that pins or unpins, as WhatsApp Web sends it. */
export function pinContent(
  operation: Operation,
  key: WAMessageKey,
  me: Contact | undefined,
): AnyMessageContent {
  const { value, duration } = operation as Pinning;
  const { PIN_FOR_ALL, UNPIN_FOR_ALL } = proto.PinInChat.Type;
  const own = key.remoteJid?.endsWith('@g.us') && key.fromMe && me?.lid;
  return {
    pin: own ? { ...key, participant: jidNormalizedUser(own) } : key,
    type: value ? PIN_FOR_ALL : UNPIN_FOR_ALL,
    // The SDK takes a plain 0, which is a pin without an end, for 24 hours.
    time: Object(SECONDS[duration ?? 'forever']) as 86_400,
  };
}
