import { toNumber } from 'baileys';
import type { WAMessageKey } from 'baileys';
import { CommandError } from './errors.js';
import type { MessageSelector } from './protocol.js';
import type { ReactionTarget } from './reaction.js';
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

/** Select one stored message of a direct chat to delete on the account's own devices. */
export function ownDevicesTarget(
  store: Store,
  named: string,
  ref: MessageSelector,
): { target: ReactionTarget; timestamp: number } {
  // The record WhatsApp syncs names the author in a group, in a form not seen yet.
  if (named.endsWith('@g.us'))
    refuse(
      'group-not-supported',
      'Deleting only for the account does not work in a group yet; nothing was sent',
    );
  const found = visibleTarget(store, named, ref);
  if (!found.timestamp)
    refuse(
      'no-timestamped-message',
      'The message has no stored time, which WhatsApp needs to find it; nothing was sent',
    );
  return found;
}

/** The same messages that show as a bubble. */
function visibleTarget(
  store: Store,
  named: string,
  { id, fromMe }: MessageSelector,
) {
  const jid = store.citedChat(named, id);
  const message = store.locateMessage({ jid, id, fromMe });
  if (!isReactable(message))
    refuse(
      'not-deletable',
      'That ID is not a message a person can see (a system notice, reaction, edit or other envelope, or a message WhatsApp refused); nothing was sent',
    );
  const target: ReactionTarget = { jid, id, fromMe, participant: null };
  return { target, timestamp: toNumber(message.messageTimestamp ?? 0) };
}

export const deletedKey = ({
  jid,
  id,
  fromMe,
}: ReactionTarget): WAMessageKey => ({ remoteJid: jid, id, fromMe });
