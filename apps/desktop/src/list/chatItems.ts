import type { Part } from '../account.tsx';
import { copyText } from '../actions/copy.ts';
import type { Mark } from '../actions/doing.ts';
import type { MenuItem } from '../actions/Menu.tsx';
import { writable } from '../conversation/address.ts';
import { backAt, timesFrom } from '../snoozing/times.ts';
import type { IconName } from './icons.tsx';
import type { ChatRow } from './rows.ts';

export type MarkItem = Extract<MenuItem, { icon: IconName }>;

/** What archives the chat and marks it read, or the reverse, in its menu and on its row. */
export function marksOf(
  chat: ChatRow,
  { account, model, doing }: Part,
): { archive: MarkItem; read: MarkItem } | null {
  // Without the newest incoming message there is nothing to guard with.
  if (!writable(chat.jid) || chat.latestIncoming === undefined) return null;
  const online = account.status === 'connected' && !!account.online;
  const mark = (command: Mark, value: boolean) => () =>
    // The row also shows what became of it when nothing changed.
    void doing.mark(chat, command, value, online, () => model.change());
  const read = chat.unread !== false;
  const archive = chat.archived !== true;
  return {
    archive: {
      icon: archive ? 'archive' : 'unarchive',
      label: archive ? 'Arquivar' : 'Desarquivar',
      run: mark('archive', archive),
    },
    read: {
      icon: read ? 'read' : 'unread',
      label: read ? 'Marcar como lida' : 'Marcar como não lida',
      run: mark('mark-read', read),
    },
  };
}

/** What brings back a chat that is away. */
export const returnOf = (
  chat: ChatRow,
  { account, doing, snoozes }: Part,
): MarkItem | null =>
  snoozes.until(account.account, chat) === null
    ? null
    : {
        icon: 'undo',
        label: 'Trazer de volta',
        run: () => void snoozes.set(account.account, chat, null, doing),
      };

/** Until when a chat can be put off. */
export function snoozeItems(
  chat: ChatRow,
  { account, doing, snoozes }: Part,
  /** Out of the menu of the times, each one says it all. */
  alone = false,
): MenuItem[] {
  const now = new Date();
  return timesFrom(now).map(({ label, at, detail }) => ({
    icon: 'clock',
    label: alone ? `Adiar: ${backAt(at, now)}` : label,
    ...(!alone && { detail }),
    run: () => void snoozes.set(account.account, chat, at.getTime(), doing),
  }));
}

/** What can be done to a chat, wherever it is offered. */
export function chatItems(
  chat: ChatRow,
  part: Part,
  /** Asks for how long. */
  onMute: () => void,
  /** What puts it off: the times, or what asks for one. */
  later: readonly MenuItem[],
): MenuItem[] {
  const { account, model, doing, mutes } = part;
  const online = account.status === 'connected' && !!account.online;
  const items: MenuItem[] = [];
  const { phone } = chat;
  const pinned = chat.pinnedAt !== null;
  // An archived chat takes none.
  const pins: MenuItem[] =
    writable(chat.jid) && chat.archived !== true
      ? [
          {
            icon: pinned ? 'unpin' : 'pin',
            label: pinned ? 'Desafixar conversa' : 'Fixar conversa',
            run: () =>
              void doing.pin(chat, !pinned, online, () => model.change()),
          },
        ]
      : [];
  const muted = mutes.has(account.account, chat.jids);
  // Of this app alone, so it needs no connection.
  const sounds: MenuItem[] = writable(chat.jid)
    ? [
        {
          icon: muted ? 'bell' : 'muted',
          label: muted
            ? 'Reativar som das notificações'
            : 'Silenciar notificações',
          run: muted
            ? () => void mutes.set(account.account, chat.jids, null, doing)
            : onMute,
        },
      ]
    : [];
  const back = returnOf(chat, part);
  const marks = marksOf(chat, part);
  if (marks) {
    items.push(
      marks.archive,
      // An archived chat is not in the list.
      ...(chat.archived === true ? [] : back ? [back] : later),
      ...pins,
      ...sounds,
      marks.read,
    );
  } else items.push(...pins, ...sounds);
  if (phone && !chat.conflict)
    items.push({
      icon: 'copy',
      label: 'Copiar número',
      run: () => void copyText(phone, doing),
    });
  return items;
}
