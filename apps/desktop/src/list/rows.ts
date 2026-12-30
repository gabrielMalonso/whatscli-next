import { isLid, isPn } from '../conversation/address.ts';
import { record } from '../json.ts';
import type { Unread } from '../unread.ts';
import {
  addressPhone,
  everyone,
  formatPhone,
  labelName,
  oneLine,
  pinType,
  unnamed,
} from './text.ts';
import type { Label } from './text.ts';

/** What the list keeps of a chat. */
export type ChatRow = {
  jid: string;
  /**
   * Every address of the person, when the runtime joined two chats into this row. `jid` can
   * later change from one to the other, and a found message keeps the one it is stored under.
   */
  jids: readonly string[];
  title: string;
  /** False when `title` only says that there is no name or number. */
  named: boolean;
  phone: string | null;
  /** The evidence for that number contradicts itself. */
  conflict: boolean;
  /** Read and archive state as last asked for, by a person or an agent, else as observed. */
  unread: boolean | null;
  archived: boolean | null;
  /** How many messages are unread, when the runtime knows. */
  unreadMessages: Unread | null;
  /** When it was pinned, or null when it is not or nobody said. */
  pinnedAt: number | null;
  /** What orders the chats. */
  timestamp: number | null;
  /** When the last message came: a reaction moves the chat, and says nothing. */
  saidAt: number | null;
  /** The time to show: that one, or of a later pin of a message, which does not move the chat. */
  shownAt: number | null;
  /** The newest incoming message, null for none, or undefined when the runtime did not say. */
  latestIncoming: string | null | undefined;
  /** It is the last one stored, and others are newer by their time. */
  incomingIsOld?: boolean;
  /**
   * The newest incoming message that a read asked for here knew, while the row waits for the
   * runtime to say it. The row can already have a newer one, which nobody read.
   */
  readUpTo?: string | null | undefined;
  last: {
    id: string;
    fromMe: boolean;
    contentType: string | null;
    /** The message with the start of its text, or null when the runtime does not say it. */
    said: Record<string, unknown> | null;
  };
};

/** What tells two chats of the same name apart. */
export const underName = ({ jid, phone, title }: ChatRow): string => {
  if (jid.endsWith('@g.us')) return 'Grupo';
  const number = phone && formatPhone(phone);
  return number && number !== title ? number : '';
};

/** One page as the runtime sent it: also what the list hides takes room in it. */
export type RawPage = {
  rows: ChatRow[];
  size: number;
  /** The last chat of the page, hidden or not, and its activity. */
  edge: string | null;
  until: number | null;
};

export const text = (value: unknown): string | null =>
  typeof value === 'string' ? value : null;
export const number = (value: unknown): number | null =>
  typeof value === 'number' ? value : null;
const flag = (value: unknown): boolean | null =>
  typeof value === 'boolean' ? value : null;
export const list = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : [];

const strings = (value: unknown): string[] =>
  list(value).filter((item) => typeof item === 'string');

/** The runtime's answer is not a page: another version, or something else. */
export const strange = 'O runtime respondeu algo que o aplicativo não entende.';

/** What the bridge or the runtime said, and not an error of this page. */
export function reasonOf(error: unknown): string {
  const said = text(record(error)?.code) && record(error)?.message;
  return text(said) ?? strange;
}

export function readPage(data: unknown): RawPage {
  if (!Array.isArray(data)) throw new Error(strange);
  const rows: ChatRow[] = [];
  let edge: string | null = null;
  let until: number | null = null;
  for (const item of data) {
    const row = record(item);
    edge = text(row?.jid);
    if (!row || edge === null) throw new Error(strange);
    until = number(record(row.activity)?.timestamp);
    const chat = readRow(row, edge);
    if (chat) rows.push(chat);
  }
  return { rows, size: data.length, edge, until };
}

export const readLabels = (value: unknown): Label[] =>
  list(value).flatMap((item) => {
    const label = record(item);
    const [field, name, jid] = [label?.field, label?.value, label?.jid];
    return typeof field === 'string' && typeof name === 'string'
      ? [{ field, value: name, jid: text(jid) ?? '' }]
      : [];
  });

/** A pending intent is what was last asked for, unless a newer state retired it. */
function asked(value: unknown): boolean | null {
  const pending = record(value);
  return pending && !pending.superseded ? flag(pending.value) : null;
}

/** Only of an unread chat. One that a person marked has no number. */
function unreadOf(value: unknown): Unread | null {
  const count = number(record(value)?.count);
  return count !== null && count > 0
    ? { count, more: record(value)?.atLeast === true }
    : null;
}

/**
 * The number to write to, while the LID of a chat is only known because what was sent to that
 * number went there. The runtime takes nothing to such a LID until the person answers.
 */
const sentThrough = (chat: Record<string, unknown>): string | null =>
  text(record(chat.existence)?.routeFrom);

export const joinedOf = (chat: Record<string, unknown>): string[] =>
  strings(record(chat.joined)?.jids);

/**
 * The number that takes what is for the LID half of a chat, given what the runtime says of the
 * chat under `jid`, or null when the LID takes it. Asked for under the number, only the other half
 * says it; and a number that is not proven to be of that LID any more can be someone else's.
 */
export async function throughOf(
  read: (jid: string) => Promise<Record<string, unknown> | null>,
  jid: string,
  chat: Record<string, unknown>,
): Promise<string | null> {
  const lid = isLid(jid) ? jid : isPn(jid) && joinedOf(chat).find(isLid);
  const half = lid && (lid === jid ? chat : await read(lid));
  const number = half ? sentThrough(half) : null;
  if (!number || !lid) return null;
  const other = number === jid ? chat : await read(number);
  return other && joinedOf(other).includes(lid) ? number : null;
}

/** The address of the number that the runtime gives beside a LID, only while it is sure of it. */
export const numberOfLid = (
  jid: string,
  sure: boolean,
  phone: string | null,
): string | null =>
  isLid(jid) && sure && phone
    ? `${phone.replace(/\D/g, '')}@s.whatsapp.net`
    : null;

/** Null for what WhatsApp Web does not list: chats with only system notices, status posts. */
function readRow(row: Record<string, unknown>, jid: string): ChatRow | null {
  const last = record(row.lastMessage);
  const id = text(last?.id);
  if (!last || id === null || jid === 'status@broadcast') return null;
  const contact = record(row.contact);
  const phone = text(contact?.phone);
  const pending = record(row.pending);
  const name = labelName(
    readLabels(contact?.labels),
    jid,
    contact?.mapping === 'conflict',
    text(row.name),
  );
  const known =
    name ?? (phone ? formatPhone(oneLine(phone)) : addressPhone(jid));
  const unread = asked(pending?.unread) ?? flag(row.unread);
  const timestamp = number(record(row.activity)?.timestamp);
  const contentType = text(last.contentType);
  const pinned = contentType === pinType ? number(last.timestamp) : null;
  const phoneJid = numberOfLid(jid, contact?.mapping === 'known', phone);
  const named = phoneJid && sentThrough(row) === phoneJid ? phoneJid : jid;
  return {
    jid: named,
    jids: [
      ...new Set([
        named,
        jid,
        ...joinedOf(row),
        ...(phoneJid ? [phoneJid] : []),
      ]),
    ],
    title: known ?? unnamed(jid),
    named: known !== null,
    phone,
    conflict: contact?.mapping === 'conflict',
    unread,
    unreadMessages: unread ? unreadOf(row.unreadMessages) : null,
    archived: asked(pending?.archived) ?? flag(row.archived),
    pinnedAt: number(row.pinnedAt),
    timestamp,
    // The time of a pin is of no message, but it does not move the chat either.
    saidAt:
      contentType === pinType
        ? timestamp
        : (number(last.timestamp) ?? timestamp),
    shownAt: Math.max(timestamp ?? 0, pinned ?? 0) || null,
    latestIncoming:
      row.latestIncoming === null
        ? null
        : (text(record(row.latestIncoming)?.id) ?? undefined),
    incomingIsOld: record(row.latestIncoming)?.notNewestByTimestamp === true,
    last: {
      id,
      fromMe: last.fromMe === true,
      contentType,
      said: last.text === undefined ? null : last,
    },
  };
}

/**
 * Who a message or quote mentions. The runtime says it only when there is someone, and an older
 * one never does, so then a number as long as a LID, longer than any telephone, is taken for one:
 * it must not show as it is. In a link it is part of the address.
 */
export const mentionsOf = (row: Record<string, unknown>): string[] => [
  ...peopleIn(row),
  ...(row.mentionsEveryone === true ? [everyone] : []),
];
const peopleIn = (row: Record<string, unknown>): string[] =>
  Array.isArray(row.mentions)
    ? // Without the device that some have: a name is the person's.
      strings(row.mentions).map((jid) => jid.replace(/:\d+@/, '@'))
    : [
        ...(text(row.text) ?? '').matchAll(/https?:\/\/\S+|@(\d{14,})/g),
      ].flatMap(([, user]) => (user ? [`${user}@lid`] : []));
