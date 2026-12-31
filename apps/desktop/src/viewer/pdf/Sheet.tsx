import { useEffect, useRef } from 'react';
import { release } from './book.ts';
import type { Book } from './book.ts';
import type { Size } from './layout.ts';

/** A page that only passes is not drawn, and one that changes its size only once it is still: in ms. */
const passingMs = 40;
const settlingMs = 150;

/** The paper of one page. Its canvas is here only while this is, and stretches until the next one. */
export function Sheet({
  book,
  page,
  turns,
  size: { width, height },
  onLost,
}: {
  book: Book;
  page: number;
  turns: number;
  size: Size;
  /** It could not be drawn. */
  onLost: () => void;
}) {
  const paper = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const place = paper.current!;
    const stopping = new AbortController();
    const { signal } = stopping;
    const swap = (canvas?: HTMLCanvasElement) => {
      place.querySelectorAll('canvas').forEach(release);
      place.replaceChildren(...(canvas ? [canvas] : []));
    };
    const draw = async () => {
      try {
        const canvas = await book.draw(page, width, turns, signal);
        if (canvas && signal.aborted) release(canvas);
        else if (canvas) swap(canvas);
      } catch {
        if (!signal.aborted) onLost();
      }
    };
    const timer = setTimeout(
      () => void draw(),
      place.firstChild ? settlingMs : passingMs,
    );
    return () => {
      clearTimeout(timer);
      stopping.abort();
      // Gone, and not only of another size.
      if (!place.isConnected) swap();
    };
  }, [book, page, turns, width, onLost]);
  return <div ref={paper} className="paper-sheet" style={{ width, height }} />;
}
