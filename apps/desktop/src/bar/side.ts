import { useState } from 'react';
import type { AnimationEvent } from 'react';

type Side = 'left' | 'right';

/** Which side another account is at, over the list. Null when the bar does not have both. */
export function sideOf(
  places: readonly string[],
  from: string | null,
  to: string | null,
): Side | null {
  const [before, after] = [from, to].map((one) => places.indexOf(one ?? ''));
  if (before! < 0 || after! < 0 || before === after) return null;
  return after! > before! ? 'right' : 'left';
}

/**
 * For the chats of another account, to come from the side that it is at: once, when they are first
 * drawn. A list that only comes back, as after a lost connection, does not move.
 */
export function useSide(places: readonly string[], shown: string | null) {
  const [seen, setSeen] = useState<{ shown: string | null; from: Side | null }>(
    {
      shown,
      from: null,
    },
  );
  if (seen.shown !== shown)
    setSeen({ shown, from: sideOf(places, seen.shown, shown) });
  return {
    from: seen.from,
    onEnd: ({ target }: AnimationEvent) => {
      if ((target as HTMLElement).classList.contains('all'))
        setSeen({ shown, from: null });
    },
  };
}
