import type { WAMessageKey, WASocket } from 'baileys';
import { refuse } from './errors.js';
import { readForSend } from './group-for-send.js';
import { neverWritten } from './not-sent.js';
import { messageParticipant } from './output.js';
import type { MessageSelector } from './protocol.js';
import { receiptUserJid } from './send-route.js';
import { isReactable } from './store-classify.js';
import type { Store } from './store.js';

/** The reacted message. `participant` is its author, only for another person's group message. */
export type ReactionTarget = Readonly<{
  jid: string;
  id: string;
  fromMe: boolean;
  participant: string | null;
}>;

/** Select one stored message a person can see in this chat, never by guess. */
export function reactionTarget(
  store: Store,
  named: string,
  ref: MessageSelector,
): ReactionTarget {
  const jid = store.citedChat(named, ref.id);
  const message = store.locateMessage({ jid, ...ref });
  if (!isReactable(message))
    refuse(
      'target-not-reactable',
      'That ID is not a message a person can react to (a system notice, reaction, edit or other envelope, content not readable yet, or an own message WhatsApp refused); nothing was sent',
    );
  let participant: string | null = null;
  if (jid.endsWith('@g.us') && !ref.fromMe) {
    participant = receiptUserJid(messageParticipant(message) ?? '') ?? null;
    if (!participant)
      refuse(
        'incomplete-message-key',
        'The author of that group message is not recorded, so no device could match the reaction; nothing was sent',
      );
  }
  return { jid, id: ref.id, fromMe: ref.fromMe, participant };
}

/**
 * The target key from the account's perspective, as receiving devices expect
 * it: they turn `fromMe` around, and in a group find the author in
 * `participant`. Own and direct messages name no participant.
 */
export function reactionKey(target: ReactionTarget): WAMessageKey {
  return {
    remoteJid: target.jid,
    id: target.id,
    fromMe: target.fromMe,
    ...(target.participant === null ? {} : { participant: target.participant }),
  };
}

/** What a send must know about the group first. */
export async function readGroup(socket: WASocket, jid: string) {
  try {
    return await readForSend(socket, jid);
  } catch (error) {
    if (neverWritten(error))
      refuse(
        'connection-not-open',
        'WhatsApp connection was lost while the group was read; nothing was sent. Check status for recovery and retry once connection is open',
        { next: 'status' },
      );
    return refuse(
      'group-not-verified',
      'The group could not be read from WhatsApp; nothing was sent',
    );
  }
}

/**
 * WhatsApp encrypts reactions in a community's announcement group with the
 * target's secret; the SDK only sends plain ones, which nobody would see there.
 */
export async function checkReactionGroup(
  socket: WASocket,
  jid: string,
): Promise<void> {
  const metadata = await readGroup(socket, jid);
  if (metadata.isCommunityAnnounce)
    refuse(
      'community-announcement-group',
      'Reactions in a community announcement group need an encryption the SDK does not send; nothing was sent',
    );
}
