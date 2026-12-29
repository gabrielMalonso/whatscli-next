import type { Call } from '../bridge.ts';
import { kindOf, readMessages } from '../conversation/message.ts';
import type { Message } from '../conversation/message.ts';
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

export type Member = {
  /** Empty when WhatsApp did not say it. */
  jid: string;
  /** Null when `title` is only a number, or says that there is no name. */
  name: string | null;
  /** What to show. */
  title: string;
  phone: string | null;
  /** The evidence for the number contradicts itself. */
  conflict: boolean;
  /** Where a chat with them can be: also the number that WhatsApp gives beside a LID. */
  addresses: readonly string[];
  admin: boolean;
  self: boolean;
};

export type Group = {
  count: number;
  description: string | null;
  /** The account first, then the administrators. Null when an older runtime does not say. */
  members: Member[] | null;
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
    self,
    order: (self ? 0 : 8) + (admin ? 0 : 4) + (name ? 0 : phone ? 1 : 2),
  };
}

const { compare } = new Intl.Collator('pt-BR', { numeric: true });
/** The "~" does not count in the order. */
const word = ({ title }: Member): string => title.replace(/^~/, '');

/** WhatsApp's notices of a missed call, which also put a chat in the list. */
const missedCalls = new Set<number | null>([40, 41, 45, 46]);
const talks = (message: Message): boolean =>
  ['normal', 'waiting'].includes(kindOf(message)) ||
  missedCalls.has(message.stubType);

/** The address of a chat of this account with a message of a person, never only a notice. */
export async function chatWith(
  call: Call,
  account: string,
  addresses: readonly string[],
): Promise<string | null> {
  const limit = 100;
  for (const jid of addresses) {
    // Reactions and notices take rows too.
    for (let offset = 0, full = true; full; offset += limit) {
      const page = { command: 'messages', jid, limit, offset } as const;
      const messages = readMessages(await call(account, page), jid);
      if (messages.some(talks)) return jid;
      full = messages.length === limit;
    }
  }
  return null;
}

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
  };
}
