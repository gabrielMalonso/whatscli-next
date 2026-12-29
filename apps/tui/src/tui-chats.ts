import { isLid, isPn } from '../../../src/identity.js';
import type { Joined, PendingChatState } from '../../../src/store-types.js';
import { safeText } from './tui-screen.js';
import type { ChatRow } from './tui-types.js';

/** Grouped as WhatsApp writes it, for display only: identifiers keep their digits. */
export function formatPhone(phone: string): string {
  return phone
    .replace(/^\+55(\d\d)(\d{4,5})(\d{4})$/, '+55 $1 $2-$3')
    .replace(/^\+1(\d{3})(\d{3})(\d{4})$/, '+1 $1 $2-$3');
}

type Conversation = Pick<ChatRow, 'jid' | 'joined'>;

/** The JIDs a chat answers for: only the runtime says that two are one person. */
export const jidsOf = ({ jid, joined }: Conversation): readonly string[] =>
  joined?.jids ?? [jid];

/** Whether this chat has what is stored under that JID. */
export const covers = (chat: Conversation, jid: string): boolean =>
  jidsOf(chat).includes(jid);

/** Whether sends to this JID go on to the person's LID. */
export const movedOn = (chat: ChatRow, jid: string): boolean =>
  isPn(jid) && (!!chat.joined || chat.contact?.mapping === 'known');

/** WhatsApp Web lists no chat that holds only system notices, and no status posts. */
export const isListed = (chat: ChatRow): boolean =>
  chat.lastMessage !== null && chat.jid !== 'status@broadcast';

/** The rows to show, newest first. A row that moved between two pages shows once. */
export function listed(rows: readonly ChatRow[]): ChatRow[] {
  const result: ChatRow[] = [];
  const jids = new Set<string>();
  for (const row of rows) {
    if (!isListed(row) || jidsOf(row).some((jid) => jids.has(jid))) continue;
    for (const jid of jidsOf(row)) jids.add(jid);
    result.push(row);
  }
  return result;
}

export const previewKey = (chat: ChatRow): string =>
  // The type goes when the message is deleted, and with it the text to show.
  `${chat.lastMessage?.id} ${chat.lastMessage?.contentType} ${chat.timestamp}`;

/** The chats WhatsApp lets this account write to, archive or mark. */
export const writable = (jid: string): boolean =>
  isPn(jid) || isLid(jid) || jid.endsWith('@g.us');

export type ChatState = Pick<
  ChatRow,
  'name' | 'unread' | 'unreadCount' | 'archived'
> & {
  joined?: Joined;
  pending: PendingChatState;
  latestIncoming: { id: string } | null;
  activity: { timestamp: number | null };
};

/** A pending intent is what was last asked for, unless a newer state retired it. */
export function chatState(row: ChatState) {
  const { unread, archived } = row.pending;
  const asked = unread && !unread.superseded ? unread.value : undefined;
  const filed = archived && !archived.superseded ? archived.value : undefined;
  return {
    name: row.name,
    joined: row.joined,
    unread: asked ?? row.unread,
    unreadCount: row.unreadCount,
    archived: filed ?? row.archived,
    latestIncoming: row.latestIncoming?.id ?? null,
    timestamp: row.activity.timestamp,
  };
}

/** The account's saved name wins; a name people gave themselves is marked "~" as in WhatsApp. */
export function labelName(
  labels: readonly { field: string; value: string; jid: string }[],
  jid: string,
  conflict: boolean,
  title: string | null = null,
): string | null {
  const value = (field: string) =>
    labels
      .find(
        (label) =>
          label.field === field &&
          label.value.trim() &&
          (!conflict || label.jid === jid),
      )
      ?.value.trim();
  const notify = value('notify');
  const name =
    value('name') ??
    (title?.trim() || undefined) ??
    value('verifiedName') ??
    (notify ? `~${notify}` : null);
  return name === null ? null : safeText(name).replace(/\n/g, ' ');
}
