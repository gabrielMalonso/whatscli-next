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
  const said = (word: string) =>
    (list ?? []).filter(({ contact }) => contact === word).map(({ id }) => id);
  // Exact PN, or the Brazilian ninth-digit spelling WhatsApp returned for this exact query.
  const accepted = (id: string) => id === jid || sameBrazilMobile(phone, id);
  const yes = said('in');
  const no = said('out');
  // As the SDK does, only who is `in` counts first: the other spelling can come beside it as
  // `out`. Missing, other alternate, ambiguous or malformed responses confer no authority.
  const [id] = yes;
  if (id === undefined)
    return unknown(
      no.some(accepted)
        ? 'whatsapp-answered-out'
        : 'missing-or-partial-response',
    );
  if (yes.length > 1 || no.includes(id))
    return unknown('missing-or-partial-response');
  if (!accepted(id)) return unknown('alternate-jid-not-accepted');
  return {
    jid: id,
    status: 'confirmed',
    reason:
      id === jid
        ? 'whatsapp-confirmed'
        : 'whatsapp-confirmed-brazil-ninth-digit',
  };
}
