/** Where each item of the list is, so only those on screen are drawn. */
export type Layout = {
  readonly keys: readonly string[];
  /** The top of each item, and the end of the last one. */
  readonly tops: readonly number[];
};

export function layOut(
  items: readonly { key: string; height: number }[],
): Layout {
  const tops = [0];
  for (const { height } of items) tops.push(tops.at(-1)! + height);
  return { keys: items.map(({ key }) => key), tops };
}

/** The first item that ends after `y`. */
function at({ tops }: Layout, y: number): number {
  let low = 0;
  let high = tops.length - 1;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (tops[middle + 1]! > y) high = middle;
    else low = middle + 1;
  }
  return low;
}

/** The items between two heights: from the first, up to but not including the second. */
export function between(
  layout: Layout,
  top: number,
  bottom: number,
): [number, number] {
  const count = layout.keys.length;
  const first = Math.min(at(layout, Math.max(0, top)), count);
  let end = first;
  while (end < count && layout.tops[end]! < bottom) end++;
  return [first, end];
}

/**
 * How far most of the items on screen moved. Scrolling by it keeps them still when chats
 * come and go above, even if one of those on screen is what moved. At the top the list
 * stays at the top, where new messages arrive.
 */
export function shift(
  before: Layout,
  after: Layout,
  top: number,
  height: number,
): number {
  if (top <= 0) return 0;
  const [first, end] = between(before, top, top + height);
  const wanted = new Map<string, number>();
  for (let index = first; index < end; index++)
    wanted.set(before.keys[index]!, before.tops[index]!);
  const moves: number[] = [];
  for (const [index, key] of after.keys.entries()) {
    const old = wanted.get(key);
    if (old !== undefined) moves.push(after.tops[index]! - old);
  }
  moves.sort((a, b) => a - b);
  return moves[moves.length >> 1] ?? 0;
}
