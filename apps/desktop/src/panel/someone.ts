import type { Call } from '../bridge.ts';
import { isPn } from '../conversation/address.ts';
import { kindOf, readMessages } from '../conversation/message.ts';
import type { Message } from '../conversation/message.ts';
import { isPerson } from '../conversation/people.ts';
import type { People } from '../conversation/people.ts';
import { record } from '../json.ts';
import { text, throughOf } from '../list/rows.ts';
import { addressPhone } from '../list/text.ts';
import type { Savable } from '../saving/SavingContact.tsx';
import type { SavingOf } from './Who.tsx';

/** Someone as one account knows them: who wrote a message, or a member of a group. */
export type Someone = {
  /** Empty when WhatsApp did not say it. */
  jid: string;
  /** Null when `title` is only a number, or says that there is no name. */
  name: string | null;
  /** What to show. */
  title: string;
  /** Only one that WhatsApp or the runtime gave: the digits of a LID are not one. */
  phone: string | null;
  /** The evidence for the number contradicts itself. */
  conflict: boolean;
  /** Where a chat with them can be: also the number that WhatsApp gives beside a LID. */
  addresses: readonly string[];
  self: boolean;
};

/** Who wrote a message, as the runtime knows them now. */
export const someoneOf = (people: People, jid: string): Someone => ({
  jid,
  name: people.known(jid),
  title: people.name(jid),
  phone: people.phone(jid) ?? addressPhone(jid),
  conflict: people.conflict(jid),
  addresses: [jid],
  self: people.isSelf(jid),
});

/** The same person, by the name that somebody gave them when this account has none. */
export const calledBy = (someone: Someone, called: string | null): Someone =>
  called === null || someone.name !== null
    ? someone
    : { ...someone, name: called, title: called };

/** The number that a new chat can go to, as the runtime takes it, or null. */
export function numberOf({ phone, conflict, self }: Someone): string | null {
  const number = `+${(phone ?? '').replace(/\D/g, '')}`;
  return !conflict && !self && /^\+[1-9]\d{7,14}$/.test(number) ? number : null;
}

/** The same member, by a name that this account saved after the group said who they are. */
export function savedNow<One extends Someone & { saidAt: number }>(
  people: People,
  member: One,
): One {
  const { addresses, conflict, self, saidAt } = member;
  if (conflict || self) return member;
  const name = first(addresses, (jid) => people.savedSince(jid, saidAt));
  return name === null ? member : { ...member, name, title: name };
}

const first = (
  addresses: readonly string[],
  read: (jid: string) => string | null,
): string | null => {
  for (const jid of addresses) {
    const said = read(jid);
    if (said !== null) return said;
  }
  return null;
};

/**
 * Who the account can save, or change, as the window of that takes them, or null. `called` is
 * the name to begin with, of who came in the card of a shared contact.
 */
export function savableOf(
  people: People,
  someone: Someone,
  called: string | null = null,
): Savable | null {
  const { addresses } = someone;
  if (!addresses.length || !addresses.every(isPerson)) return null;
  if (!addresses.every((jid) => people.answered(jid))) return null;
  if (addresses.some((jid) => people.conflict(jid))) return null;
  const number = numberOf(someone);
  // Also before the runtime said who the account is.
  if (!number || number === `+${people.account}`) return null;
  return {
    number,
    addresses,
    name: first(addresses, people.saved),
    profile: called ?? first(addresses, people.profile),
  };
}

/** The button that opens the window for someone, or null when they cannot be saved. */
export function savingOf(
  people: People,
  someone: Someone,
  onSave: (person: Savable) => void,
  called: string | null = null,
): SavingOf | null {
  const person = savableOf(people, someone, called);
  return person && { saved: person.name !== null, open: () => onSave(person) };
}

/** WhatsApp's notices of a missed call, which also put a chat in the list. */
const missedCalls = new Set<number | null>([40, 41, 45, 46]);
const talks = (message: Message): boolean =>
  ['normal', 'waiting'].includes(kindOf(message)) ||
  missedCalls.has(message.stubType);

/** The address that takes what is written in the chat under `jid`, or null without a chat. */
async function writtenTo(
  call: Call,
  account: string,
  jid: string,
): Promise<string | null> {
  const read = async (jid: string) =>
    record(await call(account, { command: 'chat', jid }));
  let chat = await read(jid);
  const named = text(record(chat?.joined)?.jid) ?? jid;
  if (named !== jid) chat = await read(named);
  return chat && ((await throughOf(read, named, chat)) ?? named);
}

/** The address of a chat of this account with a message of a person or a missed call. */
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
      if (messages.some(talks)) {
        const place = await writtenTo(call, account, jid);
        if (place) return place;
        break;
      }
      full = messages.length === limit;
    }
  }
  return null;
}

const noAnswer = new Set<string | null>([
  'missing-or-partial-response',
  'sdk-query-failed',
]);

/**
 * The address of this number as WhatsApp writes it, once it confirms it, or null when it does not.
 * It fails when no answer came. It asks WhatsApp, so it is only for a click of the person.
 */
export async function confirmed(
  call: Call,
  account: string,
  phone: string,
): Promise<string | null> {
  const answer = record(await call(account, { command: 'resolve', phone }));
  const jid = text(answer?.jid);
  // Not a "no" of WhatsApp. A runtime from before 2026-12-30 says it of a "no" too.
  if (noAnswer.has(text(answer?.reason))) throw { code: 'NO_ANSWER' };
  return answer?.status === 'confirmed' && jid && isPn(jid) ? jid : null;
}

/** Where a first message to this number goes, or null. Nothing is sent, and no chat is made. */
export async function newChat(
  call: Call,
  account: string,
  phone: string,
): Promise<string | null> {
  const jid = await confirmed(call, account, phone);
  // WhatsApp can write the number in another way, under which there is a chat.
  return jid && ((await chatWith(call, account, [jid])) ?? jid);
}

/** Whom to reach: where a chat with them can be, and the number for a new one. */
export type Reached = {
  /** The chat, when it was already found. */
  known?: string | null;
  addresses: readonly string[];
  number: string | null;
};

/**
 * The chat with someone: the one that is there, also without a connection, or a new one. Null
 * when WhatsApp does not confirm the number. It is asked once, for a click, and not when that
 * click is no longer `wanted`.
 */
export async function reach(
  call: Call,
  account: string,
  { known, addresses, number }: Reached,
  { connected, wanted }: { connected: boolean; wanted: () => boolean },
): Promise<string | null> {
  const there = known ?? (await chatWith(call, account, addresses));
  if (there || !number || !wanted()) return there;
  if (!connected) throw { code: 'PRECONDITION_FAILED' };
  return newChat(call, account, number);
}
