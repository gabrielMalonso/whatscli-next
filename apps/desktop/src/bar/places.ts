/** The place of an account in the bar, whatever is drawn elsewhere for a moment. */
export type Slot = { left: number; width: number };

const endOf = ({ left, width }: Slot): number => left + width;

/**
 * How far one goes from its place to another. The chosen one is wider than the others, so it ends
 * where the last of those that it passes ended, and begins where the first of them began.
 */
export const between = (
  slots: readonly Slot[],
  from: number,
  to: number,
): number =>
  to > from
    ? endOf(slots[to]!) - endOf(slots[from]!)
    : slots[to]!.left - slots[from]!.left;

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

/** How far the one at `index` goes, to make room while the one at `from` is over `to`. */
export function makesRoom(
  slots: readonly Slot[],
  index: number,
  from: number,
  to: number,
): number {
  const gap = slots.length > 1 ? slots[1]!.left - endOf(slots[0]!) : 0;
  const room = slots[from]!.width + gap;
  if (index > from && index <= to) return -room;
  if (index < from && index >= to) return room;
  return 0;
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
export type View = { left: number; right: number; pointer: number };

/**
 * How fast the bar scrolls while something is dragged near its end, from -1 to 1. It does not once
 * the last account in that direction is seen. All are measured from the same point.
 */
export function pull(
  { left, right, pointer }: View,
  slots: readonly Slot[],
  edge: number,
): number {
  const [first, last] = [slots[0]!, slots.at(-1)!];
  const back = (left + edge - pointer) / edge;
  if (back > 0) return first.left < left ? -Math.min(1, back) : 0;
  const on = (pointer - right + edge) / edge;
  if (on > 0) return endOf(last) > right ? Math.min(1, on) : 0;
  return 0;
}
