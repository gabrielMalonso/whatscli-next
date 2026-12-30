import { USyncContactProtocol, USyncQuery, USyncUser } from 'baileys';
import type { USyncQueryResult, WASocket } from 'baileys';
import { sameBrazilMobile } from './identity.js';
import type { RecipientCheck } from './identity.js';

type Answer = {
  /** What WhatsApp vouched for, or the queried JID. */
  jid: string;
  status: RecipientCheck['status'];
  reason: string;
};

/**
 * The query of the SDK's own `onWhatsApp`, which gives back only who has WhatsApp: there a
 * "no" and an answer that never came are the same empty list. This one keeps WhatsApp's word.
 */
function contactQuery(phone: string): USyncQuery {
  const contact = new USyncContactProtocol();
  const query = new USyncQuery().withUser(new USyncUser().withPhone(phone));
  query.protocols.push({
    name: contact.name,
    getQueryElement: () => contact.getQueryElement(),
    getUserElement: (user) => contact.getUserElement(user),
    parser(node) {
      // Throws when WhatsApp answers with an error.
      contact.parser(node);
      return node.attrs.type;
    },
  });
  return query;
}

/** Asks WhatsApp about one number. Only its plain "in" confirms anything. */
export async function askPhone(
  socket: Pick<WASocket, 'executeUSyncQuery'>,
  phone: string,
): Promise<Answer> {
  const jid = `${phone.slice(1)}@s.whatsapp.net`;
  const unknown = (reason: string): Answer => ({
    jid,
    status: 'unknown',
    reason,
  });
  let list: USyncQueryResult['list'] | undefined;
  try {
    list = (await socket.executeUSyncQuery(contactQuery(phone)))?.list;
  } catch {
    return unknown('sdk-query-failed');
  }
  const entry = list?.length === 1 ? list[0] : undefined;
  // Exact PN, or the Brazilian ninth-digit spelling WhatsApp returned for this exact query.
  // Missing, other alternate, ambiguous or malformed responses confer no authority.
  if (!entry) return unknown('missing-or-partial-response');
  if (entry.id !== jid && !sameBrazilMobile(phone, entry.id))
    return unknown('alternate-jid-not-accepted');
  if (entry.contact === 'out') return unknown('whatsapp-answered-out');
  if (entry.contact !== 'in') return unknown('missing-or-partial-response');
  return {
    jid: entry.id,
    status: 'confirmed',
    reason:
      entry.id === jid
        ? 'whatsapp-confirmed'
        : 'whatsapp-confirmed-brazil-ninth-digit',
  };
}
