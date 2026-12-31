import { useLayoutEffect, useRef } from 'react';
import type { RefObject } from 'react';
import type { Part } from '../account.tsx';
import { below, opens } from '../actions/Floating.tsx';
import type { MenuPlace } from '../actions/Floating.tsx';
import { whatsApp } from '../conversation/address.ts';
import { marksOf, returnOf } from './chatItems.ts';
import { Icon } from './icons.tsx';
import type { IconName } from './icons.tsx';
import type { ChatRow } from './rows.ts';

type Props = {
  chat: ChatRow;
  part: Part;
  /** The arrows are on the row, so Tab goes on to its buttons. */
  reached: boolean;
  /** The rows, which take the keyboard back: the chat can leave the list. */
  box: RefObject<HTMLElement | null>;
  /** Asks until when. */
  onSnooze: (at: MenuPlace) => void;
  onMenu: (at: MenuPlace) => void;
};

/** The buttons of a row, in place of its time: they do what the menu of the chat does, and the last one opens it. */
export const RowActions = (props: Props) =>
  // Nothing can be done to WhatsApp's own.
  props.chat.jid === whatsApp ? null : <Buttons {...props} />;

function Buttons({ chat, part, reached, box, onSnooze, onMenu }: Props) {
  const marks = marksOf(chat, part);
  const back = returnOf(chat, part);
  const acts = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const [own, list] = [acts.current!, box];
    return () => {
      if (own.contains(document.activeElement)) list.current?.focus();
    };
  }, [box]);
  const button = (
    icon: IconName,
    label: string,
    run: (at: MenuPlace) => void,
    menu = false,
  ) => (
    <button
      type="button"
      className="only-icon"
      title={label}
      aria-label={label}
      {...(menu && opens('menu'))}
      tabIndex={reached ? 0 : -1}
      // The mouse takes the keyboard from nothing, such as a text being written.
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event) => {
        event.stopPropagation();
        // The second one of a double click can fall on the next chat.
        if (event.detail > 1) return;
        // The keyboard comes back to one that opens a menu.
        if (!menu && event.currentTarget === document.activeElement)
          box.current?.focus();
        run(below(event.currentTarget));
      }}
    >
      <Icon name={icon} />
    </button>
  );
  return (
    // For the mouse only, unless the keyboard is here: they would join the name of the row.
    <span ref={acts} className="acts" aria-hidden={!reached}>
      {marks && (
        <>
          {/* An archived chat cannot be put off. */}
          {chat.archived !== true &&
            (back
              ? button(back.icon, back.label, back.run)
              : button('clock', 'Adiar', onSnooze, true))}
          {button(marks.read.icon, marks.read.label, marks.read.run)}
          {button(marks.archive.icon, marks.archive.label, marks.archive.run)}
        </>
      )}
      {button('menu', 'Abrir menu da conversa', onMenu, true)}
    </span>
  );
}
