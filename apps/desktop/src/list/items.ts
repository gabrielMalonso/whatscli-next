import type { Unread } from '../unread.ts';
import { nothing } from './empty.ts';
import type { Note } from './empty.ts';
import { chatKey } from './moving.ts';
import { isOpen } from './opened.ts';
import type { Opened } from './opened.ts';
import type { Saying } from './previews.ts';
import type { Found } from './results.ts';
import type { ChatRow } from './rows.ts';

/** `account` is only in a list of several accounts, and says whose the row is. */
export type Item =
  /**
   * `pinned` when it stands at the top for being pinned, and `waiting` when it stands after those
   * because the person waits for an answer. `back` when its time to come back came, and which: it
   * stands before those until it is opened. `left` when something was written there and did not go,
   * and when the person left it: it stands first among the ones that wait. `snoozed` when it is
   * among the ones that are away, and until when.
   */
  | {
      type: 'chat';
      key: string;
      chat: ChatRow;
      pinned?: true;
      back?: number;
      left?: number;
      waiting?: true;
      snoozed?: number;
      /** What decides its height, or null while it is not known. */
      says?: Saying | null;
      account?: string;
    }
  | { type: 'found'; key: string; found: Found; account?: string }
  /** `waiting`: how many wait for the person, in their block. */
  | { type: 'heading'; key: string; text: string; waiting?: Unread }
  /** The heading of the ones that are away. Everything after it stands at the end of the list. */
  | { type: 'away'; key: string; count: number; open: boolean }
  | Note;

/** Why a chat stands above the days. */
export type Place =
  | { pinned: true }
  | { back: number }
  | { left: number; waiting?: true }
  | { waiting: true };

/** Whether a chat is one of these, under any of its addresses. */
export function among(chats: readonly ChatRow[]): (chat: ChatRow) => boolean {
  const all = new Set(chats.flatMap(({ jids }) => jids));
  return ({ jids }) => jids.some((jid) => all.has(jid));
}

export const note = (key: string, text: string, waiting = false): Note => ({
  type: 'note',
  key: `note:${key}`,
  text,
  waiting,
});
/** Says that a list has nothing. */
export const none = (key: string, list: keyof typeof nothing): Item => ({
  ...note(key, nothing[list][1]),
  icon: nothing[list][0],
});

/**
 * The heading of the chats that are away, and below it the chats themselves when it is open. When
 * it is not, the chat on screen is there all the same: the list always shows where the person is.
 */
export const awayItems = (
  snoozed: readonly { chat: ChatRow; until: number }[],
  open: boolean,
  opened: Opened | null,
  says: (chat: ChatRow) => Saying | null,
): Item[] =>
  snoozed.length
    ? [
        { type: 'away', key: 'away', count: snoozed.length, open },
        ...snoozed
          .filter(({ chat }) => open || isOpen(chat, opened))
          .map(({ chat, until }) => ({
            type: 'chat' as const,
            key: chatKey(chat.jid),
            chat,
            snoozed: until,
            says: says(chat),
          })),
      ]
    : [];
