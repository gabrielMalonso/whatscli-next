import type { messageOutput } from '../../../src/output.js';
import type { Command } from '../../../src/protocol.js';
import type {
  ContactSummary,
  Joined,
  RequestRecord,
} from '../../../src/store-types.js';

export type TuiCommand =
  | { command: 'status' }
  | Extract<
      Command,
      {
        command:
          | 'chats'
          | 'chat'
          | 'contact'
          | 'messages'
          | 'search'
          | 'events'
          | 'request'
          | 'send'
          | 'react'
          | 'archive'
          | 'mark-read';
      }
    >;
export type TuiCall = (command: TuiCommand) => Promise<Record<string, unknown>>;
/** The data of the runtime's answer; it throws when the runtime refuses. */
export type Ask = <T>(command: TuiCommand) => Promise<T>;
export type Message = ReturnType<typeof messageOutput>;
export type ChatRow = {
  /** The row's name; for the open chat, the exact JID it was opened under. */
  jid: string;
  /** Both JIDs of a proven person, while the runtime answers for them as one. */
  joined: Joined | undefined;
  name: string | null;
  contact: ContactSummary | null;
  /** Read and archive state as last asked for here or by an agent, else as observed. */
  unread: boolean | null;
  unreadCount: number | null;
  archived: boolean | null;
  /** The newest incoming message ID, null without one; undefined while not read. */
  latestIncoming: string | null | undefined;
  timestamp: number | null;
  lastMessage: {
    id: string;
    fromMe: boolean;
    contentType: string | null;
  } | null;
};
/** What a list row shows under the name. */
export type Preview = {
  /** The last message and activity it was read for. */
  key: string;
  message: Message | undefined;
  reaction: LatestReaction | undefined;
};
/** `target` is null when no loaded message proves what the reaction was for. */
export type LatestReaction = {
  row: Message;
  emoji: string | null;
  target: Message | null;
};
/** One mutation the runtime recorded before invoking WhatsApp. */
export type Attempt = {
  sequence: number;
  at: number;
  key: string;
  kind: RequestRecord['operation']['kind'];
  /** None of a sticker that was named by its hash. */
  jid?: string;
  messageId: string | null;
};
/** Text left unsent, and whether both JIDs of a person were one chat then. */
export type Draft = { text: string; quote: Message | null; joined: boolean };
/** A message typed here, shown until the runtime lists it in this chat. */
export type Outgoing = {
  key: string;
  jid: string;
  /** The JID its text was written for; an answer can go to the other one. */
  writtenFor: string;
  joined: boolean;
  text: string;
  quote: Message | null;
  at: number;
  state: 'sending' | 'sent' | 'uncertain';
  request: RequestRecord | null;
};
/** A message the runtime found, with the matched text apart when it can be located. */
export type FoundMessage = {
  jid: string;
  message: Message;
  excerpt: { before: string; match: string; after: string } | null;
};
export type Filter = 'all' | 'unread' | 'archived';
export type Action =
  | { do: 'open'; jid: string }
  | { do: 'open-found'; found: FoundMessage }
  | { do: 'filter'; filter: Filter }
  | { do: 'choose'; index: number }
  | {
      do:
        | 'search'
        | 'compose'
        | 'bottom'
        | 'agents'
        | 'send'
        | 'unquote'
        | 'close-menu';
    };
/** What a right click is about: a chat, or one message of the open chat. */
export type MenuTarget = { chat: ChatRow; message?: Message };
export type Point = { x: number; y: number };
export type MenuItem = { label: string; run: () => void } & (
  | {
      icon: 'opened' | 'unopened' | 'archive' | 'unarchive' | 'copy' | 'reply';
    }
  /** An emoji of the first row; `mine` is the account's reaction now. */
  | { icon: null; mine: boolean }
);
export const isEmojiItem = (
  item: MenuItem,
): item is Extract<MenuItem, { icon: null }> => item.icon === null;
export type Menu = MenuTarget & {
  at: Point;
  items: MenuItem[];
  /** -1 while nothing is highlighted. */
  selected: number;
};
