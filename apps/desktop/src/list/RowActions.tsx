import type { RefObject } from 'react';
import type { Part } from '../account.tsx';
import { marksOf } from './chatItems.ts';
import type { MarkItem } from './chatItems.ts';
import { Icon } from './icons.tsx';
import type { ChatRow } from './rows.ts';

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
