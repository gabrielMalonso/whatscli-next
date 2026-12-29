import type { Item } from './message.ts';

/** Rows in the document at first, added at once, and at most. */
const initial = 120;
const step = 60;
export const most = 300;

/**
 * The rows in the document, by key, since rows load before and arrive after them. A null
 * `last` is the newest row; a null `first` is as many before it as there are at first.
 */
export type Window = { first: string | null; last: string | null };
type Items = readonly Item[];

const positionOf = (items: Items, key: string | null): number =>
  key === null ? -1 : items.findIndex((item) => item.key === key);

/** Start and end positions, the end not included. A row that is gone counts as null. */
export function rangeOf(items: Items, window: Window): [number, number] {
  const last = positionOf(items, window.last);
  const end = last < 0 ? items.length : last + 1;
  const first = positionOf(items, window.first);
  return [first < 0 || first >= end ? Math.max(0, end - initial) : first, end];
}

/** The row itself, or, when it is gone, the nearest one that is not. */
export function survivor(
  before: Items,
  now: Items,
  key: string | null,
): string | null {
  // Nothing at all is a chat being read again, which can still have it.
  if (key === null || !now.length || positionOf(now, key) >= 0) return key;
  const at = positionOf(before, key);
  // Long gone: it counts as null, as in `rangeOf`.
  if (at < 0) return key;
  const kept = new Set(now.map((item) => item.key));
  const isKept = (item: Item) => kept.has(item.key);
  const near =
    before.slice(0, at).findLast(isKept) ?? before.slice(at + 1).find(isKept);
  return near?.key ?? key;
}

const between = (items: Items, start: number, end: number): Window => ({
  first: items[Math.max(0, start)]?.key ?? null,
  last: end >= items.length ? null : items[end - 1]!.key,
});

export const windowAround = (items: Items, index: number): Window =>
  between(items, index - step, index + step);

/** More rows before, and fewer after when there are too many, unless `keep`. */
export function extendUp(items: Items, window: Window, keep: boolean): Window {
  const [start, end] = rangeOf(items, window);
  const from = Math.max(0, start - step);
  return between(items, from, keep ? end : Math.min(end, from + most));
}

export function extendDown(
  items: Items,
  window: Window,
  keep: boolean,
): Window {
  const [start, end] = rangeOf(items, window);
  const to = Math.min(items.length, end + step);
  return between(items, keep ? start : Math.max(start, to - most), to);
}
