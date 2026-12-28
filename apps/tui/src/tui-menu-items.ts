import type { MessageSelector } from '../../../src/protocol.js';
import { writable } from './tui-chats.js';
import {
  ownReaction,
  quoteSelector,
  reactionTarget,
  sameEmoji,
} from './tui-messages.js';
import { isEmojiItem } from './tui-types.js';
import type { ChatRow, Menu, MenuItem, Message } from './tui-types.js';

/** The emoji WhatsApp offers first, in the form phones send. */
export const quickEmoji = ['👍', '❤️', '😂', '😮', '😢', '🙏'] as const;

/** What the items of a menu do. */
type Doing = {
  change(chat: ChatRow, command: 'archive' | 'mark-read', value: boolean): void;
  react(
    jid: string,
    message: Message,
    target: MessageSelector,
    emoji: string | null,
  ): void;
  reply(message: Message): void;
  copy(text: string): void;
};

export function chatItems(chat: ChatRow, doing: Doing): MenuItem[] {
  const items: MenuItem[] = [];
  // Without the newest incoming message there is nothing to guard with.
  if (writable(chat.jid) && chat.latestIncoming !== undefined) {
    const read = chat.unread !== false;
    const archive = chat.archived !== true;
    items.push(
      {
        icon: read ? 'opened' : 'unopened',
        label: read ? 'Marcar como lida' : 'Marcar como não lida',
        run: () => doing.change(chat, 'mark-read', read),
      },
      {
        icon: archive ? 'archive' : 'unarchive',
        label: archive ? 'Arquivar' : 'Desarquivar',
        run: () => doing.change(chat, 'archive', archive),
      },
    );
  }
  const phone = chat.contact?.phone;
  if (phone && chat.contact?.mapping !== 'conflict')
    items.push({
      icon: 'copy',
      label: 'Copiar número',
      run: () => doing.copy(phone),
    });
  return items;
}

/** The items for one message of the open chat, given the account's own number. */
export function messageItems(
  message: Message,
  chat: ChatRow | null,
  phone: string | null,
  doing: Doing,
): MenuItem[] {
  const items: MenuItem[] = [];
  const target = reactionTarget(message, chat);
  if (chat && target) {
    const jid = message.jid ?? chat.jid;
    const own = ownReaction(message);
    for (const emoji of quickEmoji) {
      const mine = sameEmoji(emoji, own);
      items.push({
        icon: null,
        mine,
        label: emoji,
        // What was drawn is what is done, also if the reaction changed since.
        run: () => doing.react(jid, message, target, mine ? null : emoji),
      });
    }
  }
  if (quoteSelector(message, chat, phone))
    items.push({
      icon: 'reply',
      label: 'Responder',
      run: () => doing.reply(message),
    });
  const { text } = message;
  if (text)
    items.push({
      icon: 'copy',
      label: 'Copiar texto',
      run: () => doing.copy(text),
    });
  return items;
}

/** The item to highlight after a key other than Enter and Escape; null when none changes. */
export function pointed(
  { items, selected }: Menu,
  name: string,
): number | null {
  // The emoji are one row: Up and Down pass it whole, Left and Right move in it.
  const emoji = items.filter(isEmojiItem).length;
  const stops = items.flatMap((item, index) =>
    index && isEmojiItem(item) ? [] : [index],
  );
  const inRow = selected < emoji;
  const at = inRow && selected > 0 ? 0 : stops.indexOf(selected);
  const go = (stop: number) => (stop === at ? null : stops[stop]!);
  switch (name) {
    case 'down':
      return go((at + 1) % stops.length);
    case 'up':
      return go(at > 0 ? at - 1 : stops.length - 1);
    case 'right':
      return emoji && inRow ? (selected + 1) % emoji : null;
    case 'left':
      if (!emoji || !inRow) return null;
      return selected > 0 ? selected - 1 : emoji - 1;
    default:
      return -1;
  }
}
