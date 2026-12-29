import type { Part } from '../account.tsx';
import { copyText } from '../actions/copy.ts';
import type { Mark } from '../actions/doing.ts';
import type { MenuItem } from '../actions/Menu.tsx';
import { writable } from '../conversation/address.ts';
import type { ChatRow } from './rows.ts';

/** What can be done to a chat, wherever it is offered. */
export function chatItems(
  chat: ChatRow,
  { account, model, doing, mutes }: Part,
  /** Asks for how long. */
  onMute: () => void,
): MenuItem[] {
  const online = account.status === 'connected' && !!account.online;
  const items: MenuItem[] = [];
  const { phone } = chat;
  const mark = (command: Mark, value: boolean) => () =>
    // The row also shows what became of it when nothing changed.
    void doing.mark(chat, command, value, online).then(() => model.change());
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
  // Without the newest incoming message there is nothing to guard with.
  if (writable(chat.jid) && chat.latestIncoming !== undefined) {
    const read = chat.unread !== false;
    const archive = chat.archived !== true;
    items.push(
      {
        icon: archive ? 'archive' : 'unarchive',
        label: archive ? 'Arquivar' : 'Desarquivar',
        run: mark('archive', archive),
      },
      ...pins,
      ...sounds,
      {
        icon: read ? 'opened' : 'unopened',
        label: read ? 'Marcar como lida' : 'Marcar como não lida',
        run: mark('mark-read', read),
      },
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
