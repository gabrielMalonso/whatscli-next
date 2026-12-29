import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, ReactNode, RefObject } from 'react';
import { leave } from '../motion.ts';
import { useBook } from './book.ts';
import { Drawing } from './Drawing.tsx';
import { fewestLetters, find, shortcut, toned } from './emojis.ts';
import type { Emoji } from './emojis.ts';
import { useUsed } from './used.ts';
import { write } from './write.ts';
import './emoji.css';

const most = 8;
const none: readonly Emoji[] = [];

/** What `:` and some letters find, to put over the text box. */
export function useSuggestions(
  box: RefObject<HTMLTextAreaElement | null>,
  text: string,
): {
  strip: ReactNode;
  /** For the text box, which keeps the keyboard. */
  props: object;
  /** The caret moved, or something was written. */
  look: () => void;
  close: () => void;
  /** Whether the key was for them. */
  takes: (event: KeyboardEvent) => boolean;
} {
  const [asked, setAsked] = useState<ReturnType<typeof shortcut>>(null);
  const [chosen, setChosen] = useState({ query: '', index: 0 });
  /** Where those that were closed began: more letters there do not open them again. */
  const [closed, setClosed] = useState<number | null>(null);
  const book = useBook(asked !== null);
  const { used, tones, keep } = useUsed('emojiUsed');
  // The text can change without a key, as when the message leaves.
  const query =
    asked &&
    asked.from !== closed &&
    asked.query.length >= fewestLetters &&
    text.startsWith(`:${asked.query}`, asked.from)
      ? asked.query
      : null;
  const found = useMemo(
    () => (book && query ? find(book, query, used).slice(0, most) : none),
    [book, query, used],
  );
  const now = chosen.query === query ? chosen.index : 0;
  const drawnAs = (emoji: Emoji) => toned(emoji, tones[emoji.text] ?? '');
  const look = () => {
    const { value, selectionStart, selectionEnd } = box.current!;
    const next =
      selectionStart === selectionEnd &&
      // The panel with all of them has their place.
      !document.querySelector('.menu')
        ? shortcut(value, selectionStart)
        : null;
    if (next?.from !== asked?.from || next?.query !== asked?.query)
      setAsked(next);
    if (!next) setClosed(null);
  };
  const choose = (emoji: Emoji) => {
    const { from, query } = asked!;
    const chosen = drawnAs(emoji);
    write(box.current!, chosen, [from, from + 1 + query.length]);
    setAsked(null);
    keep(chosen);
  };
  const takes = (event: KeyboardEvent): boolean => {
    const { key, shiftKey, ctrlKey, metaKey, altKey } = event;
    if (!found.length || shiftKey || ctrlKey || metaKey || altKey) return false;
    const by = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[key];
    if (by)
      setChosen({
        query: query!,
        index: (now + by + found.length) % found.length,
      });
    else if (key === 'Escape') setClosed(asked!.from);
    else if (key !== 'Enter' && key !== 'Tab') return false;
    // Holding the key is one press.
    else if (!event.repeat) choose(found[now]!);
    return true;
  };
  return {
    look,
    takes,
    close: () => setAsked(null),
    props: found.length
      ? {
          'aria-controls': 'suggested',
          'aria-activedescendant': `suggested-${now}`,
        }
      : {},
    strip: found.length > 0 && (
      <Strip>
        {found.map((emoji, index) => (
          <button
            key={emoji.text}
            type="button"
            role="option"
            id={`suggested-${index}`}
            tabIndex={-1}
            aria-label={emoji.name}
            aria-selected={index === now}
            onPointerMove={() => setChosen({ query: query!, index })}
            // The text keeps the keyboard, and its caret.
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => choose(emoji)}
          >
            <Drawing text={drawnAs(emoji)} />
          </button>
        ))}
        <span aria-hidden="true">{found[now]!.name}</span>
      </Strip>
    ),
  };
}

function Strip({ children }: { children: ReactNode }) {
  const strip = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = strip.current!;
    return () => leave(element, 'menu-box suggestions', () => true);
  }, []);
  return (
    <div
      ref={strip}
      className="menu-box suggestions"
      id="suggested"
      role="listbox"
      aria-label="Emojis"
    >
      {children}
    </div>
  );
}
