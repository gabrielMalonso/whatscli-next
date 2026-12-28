import type { ReadCommand } from './bridge.ts';

const page = 100;

/** `more` when there are others the count does not include. */
export type Unread = { count: number; more: boolean };

/** One page of the unread chats of the main list, as in the CLI's terminal interface. */
export const unreadQuery: ReadCommand = {
  command: 'chats',
  limit: page,
  offset: 0,
  include: ['contact', 'last-message'],
  unread: true,
  archived: 'not-true',
};

const object = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

/**
 * Counts what the list would show: not chats with only system notices, nor status posts,
 * and one row for a person's two chats only while the runtime calls their mapping known.
 * Null when the answer is not a page of chats.
 */
export function countUnread(data: unknown): Unread | null {
  if (!Array.isArray(data)) return null;
  const shown = new Set<string>();
  for (const item of data) {
    const row = object(item);
    if (typeof row?.jid !== 'string') return null;
    if (!object(row.lastMessage) || row.jid === 'status@broadcast') continue;
    const contact = object(row.contact);
    shown.add(
      contact?.mapping === 'known' && typeof contact.phone === 'string'
        ? contact.phone
        : row.jid,
    );
  }
  return { count: shown.size, more: data.length >= page };
}
