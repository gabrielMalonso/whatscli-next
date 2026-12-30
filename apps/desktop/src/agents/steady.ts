import type { Anchor } from './agents.ts';

/** This close to the top, the person is at the top: what is new shows there. */
const topPx = 4;

/** How large the box is drawn: its window grows a little as it opens, and what is in it with it. */
const scaleOf = (box: HTMLElement): number =>
  box.getBoundingClientRect().width / box.offsetWidth;

/** How far a row is from the top of the box, in the pixels of the box. */
const topOf = (row: Element, box: HTMLElement): number =>
  (row.getBoundingClientRect().top - box.getBoundingClientRect().top) /
  scaleOf(box);

/** The first row that is on screen, among rows from top to bottom. */
function firstOf(rows: HTMLCollection, top: number): HTMLElement | null {
  let [from, to] = [0, rows.length];
  while (from < to) {
    const middle = (from + to) >> 1;
    if (rows[middle]!.getBoundingClientRect().bottom > top + 1) to = middle;
    else from = middle + 1;
  }
  return (rows[from] as HTMLElement | undefined) ?? null;
}

/** Where the person is reading, or null at the top. */
export function anchorIn(box: HTMLElement, list: HTMLElement): Anchor | null {
  if (box.scrollTop <= topPx) return null;
  const { top } = box.getBoundingClientRect();
  const row = firstOf(list.children, top);
  return row?.dataset.key
    ? { key: row.dataset.key, top: topOf(row, box) }
    : null;
}

/** Puts that row back where it was, whatever came or grew above it. Says whether it is there now. */
export function restore(
  box: HTMLElement,
  list: HTMLElement,
  anchor: Anchor | null,
): boolean {
  if (!anchor) return false;
  const row = list.querySelector(`[data-key="${CSS.escape(anchor.key)}"]`);
  if (!row) return false;
  const off = () => topOf(row, box) - anchor.top;
  if (Math.abs(off()) >= 1) box.scrollTop += off();
  // With another zoom WebKit rounds where it scrolls to, by up to 3 pixels.
  return Math.abs(off()) < 4;
}
