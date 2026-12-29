/** What a grid of emoji measures, in px. */
export type Shape = {
  columns: number;
  /** Each emoji is a square. */
  cell: number;
  /** The words over a section. An empty section has none. */
  heading: number;
};
export type Cursor = { section: number; index: number };

const rowsOf = (count: number, { columns }: Shape): number =>
  Math.ceil(count / columns);

/** Where each section begins, and at the end where the last one ends. */
export function topsOf(counts: readonly number[], shape: Shape): number[] {
  const tops = [0];
  for (const count of counts)
    tops.push(
      tops.at(-1)! +
        (count ? shape.heading + rowsOf(count, shape) * shape.cell : 0),
    );
  return tops;
}

/** The emoji of a section to draw, whole rows, for what is seen from `from` to `to`. */
export function drawnIn(
  count: number,
  top: number,
  [from, to]: readonly [number, number],
  shape: Shape,
): [first: number, end: number] {
  const row = (at: number) =>
    Math.min(
      rowsOf(count, shape),
      Math.max(0, (at - top - shape.heading) / shape.cell),
    ) * shape.columns;
  const first = Math.floor(row(from) / shape.columns) * shape.columns;
  const end = Math.ceil(row(to) / shape.columns) * shape.columns;
  return [first, Math.min(count, end)];
}

/** The section on screen: the one that its first line is of. */
export function sectionAt(tops: readonly number[], at: number): number {
  const next = tops.findIndex((top) => top > at);
  return next < 0 ? tops.length - 2 : next - 1;
}

/** Where an arrow goes, over the sections as if they were one. */
export function step(
  counts: readonly number[],
  columns: number,
  from: Cursor,
  key: string,
): Cursor {
  const { section, index } = from;
  const count = counts[section]!;
  const other = (by: 1 | -1): number => {
    let at = section + by;
    while (counts[at] === 0) at += by;
    return at;
  };
  const column = index % columns;
  const lastRow = (count: number) => count - 1 - ((count - 1) % columns);
  if (key === 'ArrowRight' && index + 1 < count)
    return { section, index: index + 1 };
  if (key === 'ArrowLeft' && index > 0) return { section, index: index - 1 };
  if (key === 'ArrowDown' && index < lastRow(count))
    return { section, index: Math.min(index + columns, count - 1) };
  if (key === 'ArrowUp' && index >= columns)
    return { section, index: index - columns };
  const forward = key === 'ArrowRight' || key === 'ArrowDown';
  const to = other(forward ? 1 : -1);
  const there = counts[to];
  if (there === undefined) return from;
  if (key === 'ArrowRight') return { section: to, index: 0 };
  if (key === 'ArrowLeft') return { section: to, index: there - 1 };
  return {
    section: to,
    index: Math.min((forward ? 0 : lastRow(there)) + column, there - 1),
  };
}
