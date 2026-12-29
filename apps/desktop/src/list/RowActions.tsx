import type { RefObject } from 'react';
import type { Part } from '../account.tsx';
import type { MenuPlace } from '../actions/Floating.tsx';
import { marksOf, returnOf } from './chatItems.ts';
import { Icon } from './icons.tsx';
import type { IconName } from './icons.tsx';
import type { ChatRow } from './rows.ts';

/** The buttons of a row, in place of its time: they do what the menu of the chat does, and the last one opens it. */
export function RowActions({
  chat,
  part,
  reached,
  box,
  onSnooze,
  onMenu,
}: {
  chat: ChatRow;
  part: Part;
  /** The arrows are on the row, so Tab goes on to its buttons. */
  reached: boolean;
  /** The rows, which take the keyboard back: the chat can leave the list. */
  box: RefObject<HTMLElement | null>;
  /** Asks until when. */
  onSnooze: (at: MenuPlace) => void;
  onMenu: (at: MenuPlace) => void;
}) {
  const marks = marksOf(chat, part);
  const back = returnOf(chat, part);
  const button = (
    icon: IconName,
    label: string,
    run: (at: MenuPlace) => void,
  ) => (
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
        const { left, bottom } = event.currentTarget.getBoundingClientRect();
        run({ x: left, y: bottom });
      }}
    >
      <Icon name={icon} />
    </button>
  );
  return (
    // For the mouse only, unless the keyboard is here: they would join the name of the row.
    <span className="acts" aria-hidden={!reached}>
      {marks && (
        <>
          {/* An archived chat is not in the list. */}
          {chat.archived !== true &&
            (back
              ? button(back.icon, back.label, back.run)
              : button('clock', 'Adiar', onSnooze))}
          {button(marks.read.icon, marks.read.label, marks.read.run)}
          {button(marks.archive.icon, marks.archive.label, marks.archive.run)}
        </>
      )}
      {button('menu', 'Abrir menu da conversa', onMenu)}
    </span>
  );
}
