import { useMemo } from 'react';
import type { KeyboardEvent, ReactNode, RefObject } from 'react';
import { useSuggested, useTyped } from '../conversation/suggesting.tsx';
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
  const { typed, look, close, dismiss } = useTyped(box, text, ':', shortcut);
  const book = useBook(typed !== null);
  const { used, tones, keep } = useUsed('emojiUsed');
  const query =
    typed && typed.query.length >= fewestLetters ? typed.query : null;
  const found = useMemo(
    () => (book && query ? find(book, query, used).slice(0, most) : none),
    [book, query, used],
  );
  const drawnAs = (emoji: Emoji) => toned(emoji, tones[emoji.text] ?? '');
  const { list, ...suggested } = useSuggested({
    typed,
    found,
    id: 'suggested',
    label: 'Emojis',
    className: 'suggestions',
    row: true,
    keyOf: ({ text }) => text,
    nameOf: ({ name }) => name,
    draw: (emoji) => <Drawing text={drawnAs(emoji)} />,
    after: ({ name }) => <span aria-hidden="true">{name}</span>,
    choose: (emoji, place) => {
      const chosen = drawnAs(emoji);
      write(box.current!, chosen, place);
      close();
      keep(chosen);
    },
    dismiss,
  });
  return { ...suggested, strip: list, look, close };
}
