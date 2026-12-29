import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { RefCallback } from 'react';

/** Of a longer text, this much is already more than one line. */
export const lineAtMost = 1000;

/**
 * Whether a text needs more than the room it has beside its buttons, and so gets the whole
 * width of their row. The row has the text on one line too, unseen, in `.measure`: what it says
 * does not depend on the shape of the row now, which would go back and forth.
 */
export function useTall(
  text: string,
): [tall: boolean, row: RefCallback<HTMLElement>] {
  const [over, setOver] = useState(false);
  const row = useRef<HTMLElement>(null);
  const look = useCallback(() => {
    // The voice message is in its place.
    if (!row.current) return;
    const parts = row.current.querySelectorAll<HTMLElement>(
      ':scope > :is(.measure, .add, .answers, .send)',
    );
    const wanted = [...parts].reduce((sum, part) => sum + part.offsetWidth, 0);
    setOver(wanted > row.current.clientWidth);
  }, []);
  // Before it is drawn, so that no letter is seen in the wrong place.
  useLayoutEffect(look);
  const watch = useCallback(
    (element: HTMLElement | null) => {
      if (!element) return;
      row.current = element;
      const sizes = new ResizeObserver(look);
      sizes.observe(element);
      return () => {
        sizes.disconnect();
        row.current = null;
      };
    },
    [look],
  );
  return [over || text.includes('\n'), watch];
}
