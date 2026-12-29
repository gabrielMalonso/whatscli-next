import { chatModificationToAppPatch, toNumber } from 'baileys';
import type { WAMessageKey, WAPatchCreate } from 'baileys';
import { CommandError } from './errors.js';
import { isLid } from './identity.js';
import { messageParticipant } from './output.js';
import type { MessageSelector } from './protocol.js';
import type { ReactionTarget } from './reaction.js';
import { receiptUserJid } from './send-route.js';
import { isReactable } from './store-classify.js';
import type { Store } from './store.js';

/** Later, the other people's devices can ignore a deletion that the server accepted. */
const DELETE_WINDOW_MS = 2 * 24 * 60 * 60 * 1000;

function refuse(reason: string, message: string): never {
  throw new CommandError('PRECONDITION_FAILED', message, {
    details: { reason },
  });
}

/** Select one stored message of the account that can still be deleted for everyone. */
export function deletionTarget(
  store: Store,
  named: string,
  { id, fromMe }: MessageSelector,
  now: number,
): ReactionTarget {
  if (!fromMe)
    refuse(
      'not-own-message',
      "Only the account's own messages can be deleted for everyone; nothing was sent",
    );
  const { target, timestamp } = visibleTarget(store, named, { id, fromMe });
  if (now - timestamp * 1000 > DELETE_WINDOW_MS)
    refuse(
      'too-old-to-delete',
      'The message is more than 2 days old, and WhatsApp may no longer delete it for the others; nothing was sent',
    );
  return target;
}

/** Select one stored message to delete on the account's own devices. */
export function ownDevicesTarget(
  store: Store,
  named: string,
  ref: MessageSelector,
): { target: ReactionTarget; timestamp: number } {
  const found = visibleTarget(store, named, ref);
  if (!found.timestamp)
    refuse(
      'no-timestamped-message',
      'The message has no stored time, which WhatsApp needs to find it; nothing was sent',
    );
  const { participant } = found.target;
  if (
    named.endsWith('@g.us') &&
    !ref.fromMe &&
    !isLid(withoutDevice(participant))
  )
    refuse(
      'incomplete-message-key',
      'The LID of the author of that group message is not recorded, so no device could find the message; nothing was sent',
    );
  return found;
}

/**
 * The app-state record of that deletion. Its last position names the author of
 * another person's group message, which the SDK always leaves as "0".
 */
export function ownDevicesPatch(
  { target, timestamp }: ReturnType<typeof ownDevicesTarget>,
  jid: string,
): WAPatchCreate {
  const patch = chatModificationToAppPatch(
    {
      deleteForMe: {
        key: deletedKey(target),
        timestamp,
        // Never the file a phone saved in its gallery.
        deleteMedia: false,
      },
    },
    jid,
  );
  return {
    ...patch,
    index: [
      ...patch.index.slice(0, 4),
      withoutDevice(target.participant) || '0',
    ],
  };
}

const withoutDevice = (jid: string | null) => receiptUserJid(jid ?? '') ?? '';

/** The same messages that show as a bubble. An author stays as stored, which is how its row is found. */
function visibleTarget(store: Store, named: string, ref: MessageSelector) {
  const { id, fromMe } = ref;
  const jid = store.citedChat(named, id);
  const message = store.locateMessage({ jid, ...ref });
  if (!isReactable(message))
    refuse(
      'not-deletable',
      'That ID is not a message a person can see (a system notice, reaction, edit or other envelope, or a message WhatsApp refused); nothing was sent',
    );
  const participant =
    jid.endsWith('@g.us') && !fromMe ? messageParticipant(message) : null;
  const target: ReactionTarget = { jid, id, fromMe, participant };
  return { target, timestamp: toNumber(message.messageTimestamp ?? 0) };
}

export const deletedKey = ({
  jid,
  id,
  fromMe,
  participant,
}: ReactionTarget): WAMessageKey => ({
  remoteJid: jid,
  id,
  fromMe,
  ...(participant === null ? {} : { participant }),
});
