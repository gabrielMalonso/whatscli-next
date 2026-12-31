import type { ChatUpdate } from 'baileys';
import { activityTimestamp } from './store-classify.js';
import type { ChatViews } from './store-chats.js';
import type { StoreRecords } from './store-types.js';

type Records = Pick<StoreRecords, 'get' | 'set' | 'event' | 'statement'>;

/** Where the changes of state stood when the account was linked again. */
type Relinked = { at: number; order: number };

/** The account was linked again: from here on, the phone sends its history once more. */
export function noteRelinked(store: Records): void {
  const order = store.get<number>('state-order-last', 'all') ?? 0;
  store.set('runtime', 'relinked', {
    at: Date.now(),
    order,
  } satisfies Relinked);
  store.event('relinked', {});
}

/**
 * A chat of the history, without the state that is older than what is known here since the account
 * was linked again: there is a message after it, or the state changed after that link.
 */
export function withoutOldState(
  views: Pick<ChatViews, 'stateOrder'>,
  store: Records,
  chat: ChatUpdate,
): ChatUpdate {
  const jid = chat.id!;
  const relinked = store.get<Relinked>('runtime', 'relinked');
  const row =
    relinked &&
    store
      .statement('SELECT activity_timestamp AS at FROM chats WHERE jid=?')
      .get(jid);
  if (!row) return chat;
  const at = Math.max(
    ...[
      chat.conversationTimestamp,
      chat.lastMsgTimestamp,
      ...(chat.messages ?? []).map(({ message }) => message?.messageTimestamp),
    ].map((value) => activityTimestamp(value) ?? 0),
  );
  const isOld = (field: 'unread' | 'archived') =>
    at < Number(row.at ?? 0) || views.stateOrder(jid, field) > relinked.order;
  const kept = { ...chat };
  if (isOld('unread')) {
    delete kept.unreadCount;
    delete kept.markedAsUnread;
  }
  if (isOld('archived')) delete kept.archived;
  return kept;
}
