import { AsyncLocalStorage } from 'node:async_hooks';
import { jidNormalizedUser } from 'baileys';
import type { Contact, GroupMetadata, WASocket } from 'baileys';
import { refuse } from './errors.js';
import { ownJids } from './own-jids.js';

/** Ample for the work between the two, some milliseconds; after the upload of a file it is read again. */
const FRESH_MS = 50;

type Read = {
  socket: WASocket;
  jid: string;
  metadata: GroupMetadata;
  changes: number;
  until: number;
};
const sending = new AsyncLocalStorage<{ read?: Read }>();
/** How many changes of any group each socket told of. */
const changes = new WeakMap<WASocket, number>();

/** What `send` reads of its group is for it alone, and only until it ends. */
export function oneSend<T>(send: () => Promise<T>): Promise<T> {
  const own: { read?: Read } = {};
  return sending.run(own, send).finally(() => delete own.read);
}

export async function readForSend(socket: WASocket, jid: string) {
  if (!changes.has(socket) && typeof socket.ws?.on === 'function')
    socket.ws.on('CB:notification,type:w:gp2', () => {
      changes.set(socket, changes.get(socket)! + 1);
    });
  const before = changes.get(socket) ?? 0;
  changes.set(socket, before);
  const metadata = await socket.groupMetadata(jid);
  const own = sending.getStore();
  const until = Date.now() + FRESH_MS;
  if (own) own.read = { socket, jid, metadata, changes: before, until };
  return metadata;
}

/**
 * The members for the SDK, which asks WhatsApp when it gets none. Only the send that read them
 * may use them, and only while they still hold: a member that a send misses can never read the
 * message, as the runtime sends nothing again.
 */
export function groupForSend(socket: WASocket | undefined, jid: string) {
  const read = sending.getStore()?.read;
  return read?.socket === socket &&
    read?.jid === jid &&
    read.changes === changes.get(read.socket) &&
    Date.now() < read.until
    ? read.metadata
    : undefined;
}

function checkMentions(isCommunityAnnounce: boolean | undefined): void {
  if (isCommunityAnnounce)
    refuse(
      'community-announcement-group',
      'WhatsApp does not mention people in a community announcement group; nothing was sent',
    );
}

/** From this many people on, only administrators mention everyone, as in WhatsApp Web. */
const LARGE_GROUP = 33;

/** Refuses a mention of everyone when WhatsApp does not offer it to the account. */
export function checkEveryone(
  { participants, isCommunityAnnounce }: GroupMetadata,
  me: Contact | undefined,
): void {
  checkMentions(isCommunityAnnounce);
  if (participants.length < LARGE_GROUP) return;
  const own = ownJids(me);
  const self = participants.find(({ id, lid, phoneNumber }) =>
    [id, lid, phoneNumber].some(
      (jid) => jid && own.includes(jidNormalizedUser(jid)),
    ),
  );
  if (!self)
    refuse(
      'administrator-unknown',
      `In a group of ${LARGE_GROUP} people or more only administrators mention everyone, and it is not known whether this account is one; nothing was sent`,
    );
  if (!self.admin)
    refuse(
      'only-admins-mention-everyone',
      `In a group of ${LARGE_GROUP} people or more only administrators mention everyone; nothing was sent`,
    );
}

/** Refuses a mention of who is not in the group, under the JID by which the group names its people. */
export function checkMentioned(
  { participants, isCommunityAnnounce }: GroupMetadata,
  mentions: string[],
): void {
  checkMentions(isCommunityAnnounce);
  const members = new Set(participants.map(({ id }) => jidNormalizedUser(id)));
  const missing = mentions.filter((jid) => !members.has(jid));
  if (missing.length)
    refuse(
      'mentioned-not-in-group',
      'Someone mentioned is not in the group, or is there under another JID; nothing was sent',
      { mentions: missing },
    );
}
