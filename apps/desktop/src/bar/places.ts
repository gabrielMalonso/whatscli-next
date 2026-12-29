/** The place of an account in the bar, whatever is drawn elsewhere for a moment. */
export type Slot = { top: number; height: number };

const middleOf = ({ top, height }: Slot): number => top + height / 2;

/** How far one goes from a place to another. The first can be smaller, in the strip. */
export const between = (
  slots: readonly Slot[],
  from: number,
  to: number,
): number => middleOf(slots[to]!) - middleOf(slots[from]!);

/** What is dragged by so much stays between the first account and the last. */
export const within = (
  slots: readonly Slot[],
  from: number,
  by: number,
): number =>
  Math.min(
    between(slots, from, slots.length - 1),
    Math.max(between(slots, from, 0), by),
  );

/** The place that the one at `from` is over, once it was dragged by so much. */
export function placeAt(
  slots: readonly Slot[],
  from: number,
  by: number,
): number {
  const far = (to: number) => Math.abs(between(slots, from, to) - by);
  return slots.reduce((best, _, to) => (far(to) < far(best) ? to : best), from);
}

/** Where the one at `index` goes, while the one at `from` is over `to`. */
export function makesRoom(index: number, from: number, to: number): number {
  if (index > from && index <= to) return index - 1;
  if (index < from && index >= to) return index + 1;
  return index;
}

export function moved<Item>(
  items: readonly Item[],
  from: number,
  to: number,
): Item[] {
  const all = [...items];
  all.splice(to, 0, ...all.splice(from, 1));
  return all;
}

/** The part of the bar that is seen, and the pointer in it. */
export type View = { top: number; bottom: number; pointer: number };

/**
 * How fast the bar scrolls while something is dragged near its end, from -1 to 1. It does not once
 * the last account in that direction is seen. All are measured from the same point.
 */
export function pull(
  { top, bottom, pointer }: View,
  slots: readonly Slot[],
  edge: number,
): number {
  const [first, last] = [slots[0]!, slots.at(-1)!];
  const up = (top + edge - pointer) / edge;
  if (up > 0) return first.top < top ? -Math.min(1, up) : 0;
  const down = (pointer - bottom + edge) / edge;
  if (down > 0) return last.top + last.height > bottom ? Math.min(1, down) : 0;
  return 0;
}
