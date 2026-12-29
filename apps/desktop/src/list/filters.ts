import type { Filter } from './model.ts';

/** What each one asks for, with the terminal interface's rule: unknown stays in the main list. */
export const queries = {
  all: { archived: 'not-true' },
  unread: { archived: 'not-true', unread: true },
  // Which of them an agent answered is found out here.
  agent: { archived: 'not-true' },
  archived: { archived: true },
} as const;

/** Where the pinned chats stand at the top. */
export const withPins = (filter: Filter): boolean =>
  filter === 'all' || filter === 'unread';
