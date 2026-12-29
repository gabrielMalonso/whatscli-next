import { useEffect, useState } from 'react';
import { read } from './emojis.ts';
import type { Book } from './emojis.ts';

let held: Book | null = null;

/** All of the emoji, or null until they are read, the first time that they are `wanted`. */
export function useBook(wanted: boolean): Book | null {
  const [book, setBook] = useState(held);
  useEffect(() => {
    if (!wanted || book) return;
    let here = true;
    // In a file of its own: most openings of the app never need it.
    void import('./emoji.txt?raw').then(({ default: text }) => {
      held ??= read(text);
      if (here) setBook(held);
    });
    return () => {
      here = false;
    };
  }, [wanted, book]);
  return book;
}
