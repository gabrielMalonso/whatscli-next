import type { Act } from './journal.ts';
import { isMessage } from './told.ts';

/** What agents did in one conversation, without a pause of more than an hour. */
export type Field = {
  key: string;
  account: string;
  /** The address of the last act, as the agent named it. Empty for no conversation: see `Act`. */
  jid: string;
  /** The oldest first. */
  acts: readonly Act[];
  messages: readonly Act[];
  /** Of the last act, in milliseconds. */
  at: number;
};
export type Reason = 'unconfirmed' | 'answered';
export type Filter = 'all' | 'messages' | 'needs';
export type Hour = { day: number; hour: number };

const pauseMs = 60 * 60_000;

/** A day as a number that grows, such as 20261229. */
export function dayOf(at: number): number {
  const date = new Date(at);
  return (
    date.getFullYear() * 10_000 + (date.getMonth() + 1) * 100 + date.getDate()
  );
}
export const isIn = ({ day, hour }: Hour, at: number): boolean =>
  dayOf(at) === day && new Date(at).getHours() === hour;

/** The fields of one account, the newest first. `same` gives one address for each conversation. */
export function fieldsOf(
  account: string,
  acts: readonly Act[],
  same: (jid: string) => string,
): Field[] {
  type Open = { acts: Act[]; at: number };
  const open = new Map<string, Open>();
  const all: Open[] = [];
  for (const act of acts) {
    const jid = same(act.jid);
    let field = open.get(jid);
    if (!field || act.at - field.at > pauseMs) {
      field = { acts: [], at: act.at };
      open.set(jid, field);
      all.push(field);
    }
    field.acts.push(act);
    field.at = act.at;
  }
  return all
    .map(({ acts, at }) => ({
      key: `${account} ${acts[0]!.sequence}`,
      account,
      jid: acts.at(-1)!.jid,
      acts,
      messages: acts.filter(isMessage),
      at,
    }))
    .sort(newest);
}
export const newest = (one: Field, other: Field): number => other.at - one.at;

/** What agents did in one day, by hour. */
export type Tally = {
  hours: number[];
  messages: number[];
  kinds: Map<string, number>;
};
export function tally(acts: Iterable<Act>, into: Map<number, Tally>): void {
  for (const act of acts) {
    const day = dayOf(act.at);
    let found = into.get(day);
    if (!found) {
      const none = () => Array.from({ length: 24 }, () => 0);
      found = { hours: none(), messages: none(), kinds: new Map() };
      into.set(day, found);
    }
    const hour = new Date(act.at).getHours();
    found.hours[hour]!++;
    if (isMessage(act)) found.messages[hour]!++;
    const kind = isMessage(act) ? 'send' : act.kind;
    found.kinds.set(kind, (found.kinds.get(kind) ?? 0) + 1);
  }
}

/** The hours with a bar: those of a day of work, and further when something was done. */
export function hoursOf(counts: readonly number[]): number[] {
  const busy = counts.flatMap((count, hour) => (count ? [hour] : []));
  const first = Math.min(7, ...busy);
  const last = Math.max(20, ...busy);
  return Array.from({ length: last - first + 1 }, (_, at) => first + at);
}

export type Row =
  | { type: 'title'; key: string; day: number | null }
  | { type: 'field'; field: Field; day: number; reasons: readonly Reason[] };

/**
 * The rows of the page. The fields that need the person come first, and the others by day.
 * `onTop` says which stand first: one that is being read stays where it is.
 */
export function rowsOf(
  fields: readonly Field[],
  {
    filter,
    hour,
    today,
    reasons,
    onTop,
  }: {
    filter: Filter;
    /** Already only the acts of that hour. */
    hour: Hour | null;
    today: number;
    reasons: (field: Field) => readonly Reason[];
    onTop: (field: Field) => boolean;
  },
): Row[] {
  const shown = fields.filter(
    (field) =>
      filter === 'all' ||
      (filter === 'messages' ? field.messages.length : onTop(field)),
  );
  const first = hour ? [] : shown.filter(onTop);
  const row = (field: Field, day: number): Row => ({
    type: 'field',
    field,
    day,
    reasons: reasons(field),
  });
  const rows: Row[] = first.length
    ? [
        { type: 'title', key: 'needs', day: null },
        ...first.map((field) => row(field, today)),
      ]
    : [];
  const above = new Set(first);
  let last: number | null = null;
  for (const field of shown) {
    if (above.has(field)) continue;
    const day = dayOf(field.at);
    if (day !== last) rows.push({ type: 'title', key: `${day}`, day });
    last = day;
    rows.push(row(field, day));
  }
  return rows;
}

export const keyOf = (row: Row): string =>
  row.type === 'title' ? row.key : row.field.key;

/** How many rows are drawn: always the one being read and some below, however many came above. */
export function reachOf(
  rows: readonly Row[],
  reach: number,
  read: string | undefined,
  more: number,
): number {
  const at = read ? rows.findIndex((row) => keyOf(row) === read) : -1;
  return at < 0 || at + more / 2 <= reach ? reach : at + more;
}
