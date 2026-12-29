/** The hours of a silence, from 0 to 23. It can go past midnight. */
export type Hours = { from: number; to: number };
/** What of it is moved: one end, or the whole of it. */
export type Grip = 'from' | 'to' | 'both';

export const day = 24;
/** The hour at which the drawing begins, so that a night is in one piece. */
const start = 12;

const round = (hour: number): number => ((hour % day) + day) % day;
const lengthOf = ({ from, to }: Hours): number => round(to - from);

/**
 * With its grip some hours further. What goes out at one side of the drawing comes in at the
 * other, so every silence can be reached. An end stops an hour from the other one: a silence that
 * ends as it starts would be none.
 */
export function moved(hours: Hours, grip: Grip, by: number): Hours {
  const { from, to } = hours;
  if (grip === 'both') return { from: round(from + by), to: round(to + by) };
  const wanted = lengthOf(hours) + (grip === 'to' ? by : -by);
  const length = Math.min(day - 1, Math.max(1, wanted));
  return grip === 'to'
    ? { from, to: round(from + length) }
    : { from: round(to - length), to };
}

/** Where it is in the drawing, in hours from its beginning: in two pieces when it goes past its end. */
export function piecesOf(hours: Hours): [begin: number, end: number][] {
  const begin = round(hours.from - start);
  const end = begin + lengthOf(hours);
  if (end <= day) return [[begin, end]];
  return [
    [begin, day],
    [0, end - day],
  ];
}
