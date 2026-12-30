import { record } from '../json.ts';
import { list, number, readLabels, strange, text } from '../list/rows.ts';
import {
  addressPhone,
  formatPhone,
  labelName,
  oneLine,
  safeText,
  unnamed,
} from '../list/text.ts';
import type { Someone } from './someone.ts';

export type Member = Someone & {
  admin: boolean;
  /** When the group said who they are. */
  saidAt: number;
};

export type Group = {
  count: number;
  description: string | null;
  /** The account first, then the administrators. Null when an older runtime does not say. */
  members: Member[] | null;
  /** The one where a community only tells things. False also when nobody knows. */
  announcements: boolean;
};

function readMember(value: unknown): (Member & { order: number }) | [] {
  const row = record(value);
  if (!row) return [];
  // Empty when WhatsApp did not say who it is.
  const jid = text(row.jid) ?? '';
  const contact = record(row.contact);
  const labels = readLabels(contact?.labels);
  const conflict = contact?.mapping === 'conflict';
  const name = labelName(labels, jid, conflict);
  // Only a number that WhatsApp or the runtime gave: the digits of a LID are not one.
  const given = text(row.pn);
  const known = text(contact?.phone);
  const phone =
    addressPhone(jid) ??
    (conflict
      ? null
      : ((given && addressPhone(given)) ??
        (known && formatPhone(oneLine(known)))));
  const self = row.self === true;
  const admin = text(row.admin) !== null;
  return {
    jid,
    name,
    title: self ? 'Você' : (name ?? (phone || unnamed(jid))),
    phone: phone || null,
    conflict,
    addresses: [jid, conflict ? null : given].filter(
      (jid) => !!jid,
    ) as string[],
    admin,
    saidAt: Date.now(),
    self,
    order: (self ? 0 : 8) + (admin ? 0 : 4) + (name ? 0 : phone ? 1 : 2),
  };
}

const { compare } = new Intl.Collator('pt-BR', { numeric: true });
/** The "~" does not count in the order. */
const word = ({ title }: Member): string => title.replace(/^~/, '');

export function readGroup(answer: unknown): Group {
  const group = record(answer);
  const count = number(group?.participantCount);
  if (!group || !count) throw new Error(strange);
  const description = safeText(text(group.description) ?? '').trim();
  return {
    count,
    description: description || null,
    members: Array.isArray(group.members)
      ? list(group.members)
          .flatMap(readMember)
          .sort((a, b) => a.order - b.order || compare(word(a), word(b)))
      : null,
    announcements: group.communityAnnouncements === true,
  };
}
