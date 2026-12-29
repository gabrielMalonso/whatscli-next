import type { ReadCommand } from './bridge.ts';
import { Pending } from './list/pending.ts';
import { readPage } from './list/rows.ts';
import type { ChatRow } from './list/rows.ts';

const page = 100;

/** `more` when there are, or can be, others that the count does not include. */
export type Unread = { count: number; more: boolean };
export const unreadText = ({ count, more }: Unread): string =>
  `${count}${more ? '+' : ''}`;

export function unreadInWords(unread: Unread): string {
  const count = unreadText(unread);
  return count === '1' ? '1 conversa não lida' : `${count} conversas não lidas`;
}

/** Of several accounts. Those that do not say theirs can have others. */
export const unreadIn = (
  accounts: readonly { unread: Unread | null }[],
): Unread => ({
  count: accounts.reduce((sum, { unread }) => sum + (unread?.count ?? 0), 0),
  more: accounts.some(({ unread }) => !unread || unread.more),
});

/** One page of the unread chats of the main list, as the list's filter reads it. */
export const unreadQuery: Extract<ReadCommand, { command: 'chats' }> = {
  command: 'chats',
  limit: page,
  offset: 0,
  // The telephone of a LID also tells whether an agent wrote to them.
  include: ['contact', 'last-message'],
  unread: true,
  archived: 'not-true',
  withMessages: true,
};

/**
 * What the list would show: not chats with only system notices, nor status posts. Null when the
 * answer is not a page of chats.
 */
export function unreadChats(
  data: unknown,
  /** Out of the list for now, so it does not count. */
  isAway: (chat: ChatRow) => boolean = () => false,
  /** What was asked for since that turn, when the page was. */
  pending = new Pending(),
  turn = 0,
): { chats: readonly ChatRow[]; more: boolean } | null {
  try {
    const read = readPage(data);
    const more = read.size >= page;
    const rows = pending.over([{ ...read, turn }], unreadQuery, !more);
    return { chats: rows.filter((chat) => !isAway(chat)), more };
  } catch {
    return null;
  }
}
