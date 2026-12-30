import { useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent, ReactNode, RefObject } from 'react';
import { leave } from '../motion.ts';

/** A sign and the letters after it, up to the caret, which ask for a list. */
export type Typed = { readonly from: number; readonly query: string };

/** What is being typed in a text box to be found in a list, such as `:sor` or `@an`. */
export function useTyped(
  box: RefObject<HTMLTextAreaElement | null>,
  text: string,
  sign: string,
  read: (text: string, caret: number) => Typed | null,
  /** Another one began. */
  onBegin?: () => void,
): {
  typed: Typed | null;
  /** The caret moved, or something was written. */
  look: () => void;
  close: () => void;
  /** Until another one begins: more letters in this one do not open the list again. */
  dismiss: () => void;
} {
  const [asked, setAsked] = useState<Typed | null>(null);
  /** Where the one that was dismissed began. */
  const [closed, setClosed] = useState<number | null>(null);
  // The text can change without a key, as when the message leaves.
  const typed =
    asked &&
    asked.from !== closed &&
    text.startsWith(sign + asked.query, asked.from)
      ? asked
      : null;
  return {
    typed,
    look: () => {
      const { value, selectionStart, selectionEnd } = box.current!;
      const next =
        selectionStart === selectionEnd &&
        // The panel with all the emoji has the place of the list.
        !document.querySelector('.menu')
          ? read(value, selectionStart)
          : null;
      if (next && next.from !== asked?.from) onBegin?.();
      if (!next || next.from !== typed?.from || next.query !== typed.query)
        setAsked(next);
      if (!next) setClosed(null);
    },
    close: () => setAsked(null),
    dismiss: () => setClosed(asked?.from ?? null),
  };
}

const vertical = { ArrowDown: 1, ArrowUp: -1 };
const both = { ...vertical, ArrowRight: 1, ArrowLeft: -1 };

/** The list over a text box, which keeps the keyboard and hands its keys to `takes`. */
export function useSuggested<Item>({
  typed,
  found,
  first = 0,
  id,
  label,
  className,
  row = false,
  keyOf,
  nameOf,
  draw,
  after,
  choose,
  dismiss,
}: {
  typed: Typed | null;
  found: readonly Item[];
  /** The one that is chosen as the list opens. */
  first?: number;
  id: string;
  label: string;
  className: string;
  /** Side by side, so the other two arrows move in it too. */
  row?: boolean;
  keyOf: (item: Item) => string;
  /** When what is drawn does not say it. */
  nameOf?: (item: Item) => string;
  draw: (item: Item) => ReactNode;
  after?: (now: Item) => ReactNode;
  choose: (item: Item, place: [from: number, to: number]) => void;
  dismiss: () => void;
}) {
  // Of what is typed now: the next list begins at its own first one again, also for the same letters.
  // By what it is, and not by its place: the list can be read again while it is open.
  const [chosen, setChosen] = useState<{ typed: Typed | null; key?: string }>({
    typed,
  });
  const place =
    chosen.typed === typed
      ? found.findIndex((item) => keyOf(item) === chosen.key)
      : -1;
  const now = place < 0 ? first : place;
  const take = (item: Item) =>
    choose(item, [typed!.from, typed!.from + 1 + typed!.query.length]);
  const takes = (event: KeyboardEvent): boolean => {
    const { key, shiftKey, ctrlKey, metaKey, altKey } = event;
    if (!found.length || shiftKey || ctrlKey || metaKey || altKey) return false;
    const by = (row ? both : vertical)[key as keyof typeof vertical];
    if (by) {
      const index = (now + by + found.length) % found.length;
      setChosen({ typed, key: keyOf(found[index]!) });
      document
        .getElementById(`${id}-${index}`)
        ?.scrollIntoView({ block: 'nearest' });
    } else if (key === 'Escape') dismiss();
    else if (key !== 'Enter' && key !== 'Tab') return false;
    // Holding the key is one press.
    else if (!event.repeat) take(found[now]!);
    return true;
  };
  return {
    /** Whether the key was for the list. */
    takes,
    /** For the text box. */
    props: found.length
      ? { 'aria-controls': id, 'aria-activedescendant': `${id}-${now}` }
      : {},
    list: found.length > 0 && (
      <List id={id} label={label} className={className}>
        {found.map((item, index) => (
          <button
            key={keyOf(item)}
            type="button"
            role="option"
            id={`${id}-${index}`}
            tabIndex={-1}
            aria-label={nameOf?.(item)}
            aria-selected={index === now}
            onPointerMove={({ movementX, movementY }) => {
              // What scrolls under a mouse that stands still moves nothing.
              if (movementX || movementY)
                setChosen({ typed, key: keyOf(item) });
            }}
            // The text keeps the keyboard, and its caret.
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => take(item)}
          >
            {draw(item)}
          </button>
        ))}
        {after?.(found[now]!)}
      </List>
    ),
  };
}

function List({
  id,
  label,
  className,
  children,
}: {
  id: string;
  label: string;
  className: string;
  children: ReactNode;
}) {
  const list = useRef<HTMLDivElement>(null);
  const style = `menu-box ${className}`;
  useLayoutEffect(() => {
    const element = list.current!;
    // Over a window, it fades over it too.
    const window = element.closest('dialog') ?? undefined;
    return () => leave(element, style, () => true, window);
  }, [style]);
  return (
    <div ref={list} className={style} id={id} role="listbox" aria-label={label}>
      {children}
    </div>
  );
}
