import type { RefObject } from 'react';
import type { Part } from '../account.tsx';
import type { Mark } from '../actions/doing.ts';
import type { MenuItem } from '../actions/Menu.tsx';
import { writable } from '../conversation/address.ts';
import { Icon } from './icons.tsx';
import type { IconName } from './icons.tsx';
import type { ChatRow } from './rows.ts';

type MarkItem = Extract<MenuItem, { icon: IconName }>;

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
      icon: read ? 'opened' : 'unopened',
      label: read ? 'Marcar como lida' : 'Marcar como não lida',
      run: mark('mark-read', read),
    },
  };
}

/** The buttons of a row, in place of its time: one click does what the menu of the chat does. */
export function RowActions({
  chat,
  part,
  reached,
  box,
}: {
  chat: ChatRow;
  part: Part;
  /** The arrows are on the row, so Tab goes on to its buttons. */
  reached: boolean;
  /** The rows, which take the keyboard back: the chat can leave the list. */
  box: RefObject<HTMLElement | null>;
}) {
  const marks = marksOf(chat, part);
  if (!marks) return null;
  const button = ({ icon, label, run }: MarkItem, word: boolean) => (
    <button
      type="button"
      title={label}
      aria-label={label}
      tabIndex={reached ? 0 : -1}
      // The mouse takes the keyboard from nothing, such as a text being written.
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event) => {
        event.stopPropagation();
        // The second one of a double click can fall on the next chat.
        if (event.detail > 1) return;
        if (event.currentTarget === document.activeElement)
          box.current?.focus();
        run();
      }}
    >
      <Icon name={icon} />
      {word && label}
    </button>
  );
  return (
    // For the mouse only, unless the keyboard is here: they would join the name of the row.
    <span className="acts" aria-hidden={!reached}>
      {button(marks.read, false)}
      {button(marks.archive, true)}
    </span>
  );
}
