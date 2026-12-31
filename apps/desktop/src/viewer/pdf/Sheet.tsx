import { useEffect, useLayoutEffect, useRef } from 'react';
import { release } from './book.ts';
import type { Book } from './book.ts';
import { still } from './glide.ts';
import type { Size } from './layout.ts';

/** A page that only passes is not drawn, and one that changes its size only once it is still: in ms. */
const passingMs = 40;
const settlingMs = 150;

/**
 * The paper of one page. Its canvas is here only while this is, and stretches, or lies on its side,
 * until the next one.
 */
export function Sheet({
  book,
  page,
  turns,
  size: { width, height },
  waits = false,
  onDrawn,
  onLost,
}: {
  book: Book;
  page: number;
  turns: number;
  size: Size;
  /** Others are drawn before it. */
  waits?: boolean;
  /** Also when it could not be. */
  onDrawn?: () => void;
  /** It could not be drawn. */
  onLost: () => void;
}) {
  const paper = useRef<HTMLDivElement>(null);
  /** How the canvas that is here was drawn. */
  const drawnTurns = useRef(turns);
  useLayoutEffect(() => {
    const canvas = paper.current!.querySelector('canvas');
    if (!canvas) return;
    const quarters = (turns - drawnTurns.current + 4) % 4;
    const isAcross = quarters % 2 === 1;
    Object.assign(canvas.style, {
      width: isAcross ? `${height}px` : '',
      height: isAcross ? `${width}px` : '',
      transform: isAcross
        ? `translate(${(width - height) / 2}px, ${(height - width) / 2}px) rotate(${quarters * 90}deg)`
        : quarters
          ? 'rotate(180deg)'
          : '',
    });
  }, [turns, width, height]);
  useEffect(() => {
    if (waits) return;
    const place = paper.current!;
    const stopping = new AbortController();
    const { signal } = stopping;
    const swap = (canvas?: HTMLCanvasElement) => {
      place.querySelectorAll('canvas').forEach(release);
      place.replaceChildren(...(canvas ? [canvas] : []));
    };
    const draw = async () => {
      // Once, where it stops.
      await still(place.parentElement!);
      if (signal.aborted) return;
      try {
        const canvas = await book.draw(page, width, turns, signal);
        if (canvas && signal.aborted) release(canvas);
        else if (canvas) {
          drawnTurns.current = turns;
          swap(canvas);
        }
      } catch {
        if (!signal.aborted) onLost();
      }
      if (!signal.aborted) onDrawn?.();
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
  }, [book, page, turns, width, waits, onDrawn, onLost]);
  return <div ref={paper} className="paper-sheet" style={{ width, height }} />;
}
