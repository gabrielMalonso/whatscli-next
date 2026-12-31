/** Cells that are drawn at most, and columns: with more of them, it is not a table for a person. */
export const mostCells = 20_000;
const mostColumns = 1000;
/** Rows that tell what separates the columns. */
const sampled = 100;
/** The first one wins a draw: `1,5;2,5` has as many commas as columns. */
const separators = ['\t', ';', ','];

type Parsed = {
  rows: string[][];
  /** Rows are left out after these. */
  more: boolean;
  /** The last cell has quotes that never close. */
  open: boolean;
};

/**
 * The rows of a CSV whose lines end in `\n`. Quotes at the start of a cell hold separators and
 * lines, and two of them are one. Anywhere else they are letters.
 */
function parse(text: string, separator: string, most: number): Parsed {
  const rows: string[][] = [];
  let row: string[] = [];
  let at = 0;
  while (at <= text.length) {
    if (rows.length === most) return { rows, more: true, open: false };
    let cell = '';
    if (text[at] === '"') {
      for (;;) {
        const close = text.indexOf('"', at + 1);
        if (close < 0) {
          row.push(cell + text.slice(at + 1));
          return { rows: [...rows, row], more: false, open: true };
        }
        cell += text.slice(at + 1, close);
        at = close + 1;
        if (text[at] !== '"') break;
        cell += '"';
      }
    }
    const from = at;
    while (at < text.length && text[at] !== separator && text[at] !== '\n')
      at++;
    row.push(cell + text.slice(from, at));
    if (text[at] !== separator) {
      rows.push(row);
      row = [];
      // What ends in a line has no row after it.
      if (at === text.length - 1) break;
    }
    at++;
  }
  return { rows, more: false, open: false };
}

/** How many of the rows have as many cells as most of them, from 0 to 1. None when that is one. */
function evenness({ rows, open }: Parsed): number {
  const counts = new Map<number, number>();
  const filled = rows.filter((row) => row.length > 1 || row[0] !== '');
  for (const { length } of filled)
    counts.set(length, (counts.get(length) ?? 0) + 1);
  const [usual, count] = [...counts].reduce(
    (one, other) => (other[1] > one[1] ? other : one),
    [1, 0],
  );
  return open || usual === 1 ? 0 : count / filled.length;
}

/** What is drawn of a CSV, or null when it does not read as a table. */
export function tableOf(
  text: string,
  /** Its end is missing. */
  cut: boolean,
  most = mostCells,
): { rows: string[][]; columns: number; more: boolean } | null {
  const [best] = separators
    .map((separator) => ({
      separator,
      even: evenness(parse(text, separator, sampled)),
    }))
    .sort((one, other) => other.even - one.even);
  if (best!.even <= 0.5) return null;
  const { rows, more, open } = parse(text, best!.separator, most);
  if (open && !cut) return null;
  // The end that is missing can have the quotes that close it.
  if (open) rows.pop();
  const columns = rows.reduce((most, { length }) => Math.max(most, length), 0);
  if (!rows.length || columns > mostColumns) return null;
  const shown = rows.slice(0, Math.floor(most / columns));
  return {
    rows: shown,
    columns,
    more: cut || more || shown.length < rows.length,
  };
}
