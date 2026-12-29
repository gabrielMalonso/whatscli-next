import { isLidUser, isPnUser, jidNormalizedUser } from 'baileys';
import type { GroupParticipant, WASocket } from 'baileys';
import { ownJids } from './own-jids.js';
import type { Account } from './own-jids.js';
import type { Command } from './protocol.js';
import type { Store } from './store.js';
import type { ContactSummary } from './store-types.js';

const jidsOf = ({ id, lid, phoneNumber }: GroupParticipant): string[] =>
  [id, lid, phoneNumber].flatMap(
    (jid) => (jid && jidNormalizedUser(jid)) || [],
  );

/** What the account knows of a member, also under the number that WhatsApp gave beside the LID. */
function contactOf(
  store: Store,
  jid: string,
  pn: string | undefined,
): ContactSummary | null {
  const contact = store.contactSummary(jid);
  // A proven mapping has the labels of both already, and a conflict stays one.
  if (!contact || !pn || contact.mapping !== 'unknown') return contact;
  const labels = store.contactSummary(pn)?.labels ?? [];
  return {
    ...contact,
    labels: [...contact.labels, ...labels.filter(({ jid }) => jid === pn)],
  };
}

/**
 * The group as WhatsApp tells it now. Who is in it is told only when asked, and
 * nothing of it is kept, journaled or taken as proof of who is who.
 */
export async function groupView(
  socket: WASocket,
  store: Store,
  me: Account,
  { jid, members }: Extract<Command, { command: 'group' }>,
) {
  const { id, subject, desc, participants } = await socket.groupMetadata(jid);
  const own = ownJids(me);
  const isSelf = (participant: GroupParticipant) =>
    jidsOf(participant).some((jid) => own.includes(jid));
  return {
    jid: id,
    subject,
    description: desc || null,
    participantCount: participants.length,
    onlyThisAccount: participants.length ? participants.every(isSelf) : null,
    ...(members && {
      members: participants.map((participant) => {
        const member = jidNormalizedUser(participant.id);
        const pn =
          isLidUser(member) && isPnUser(participant.phoneNumber)
            ? jidNormalizedUser(participant.phoneNumber)
            : undefined;
        return {
          jid: member,
          ...(pn && { pn }),
          ...(participant.admin && {
            admin: participant.admin === 'superadmin' ? 'creator' : 'admin',
          }),
          ...(isSelf(participant) && { self: true }),
          contact: contactOf(store, member, pn),
        };
      }),
    }),
  };
}
