import { CommandError } from './errors.js';
import { recipientJid } from './identity.js';
import { integer, list, string } from './request-fields.js';

/** Opt-in enrichment of messages rows, for a client that draws them. */
export const messageIncludes = ['media-preview', 'receipt-people'] as const;
export type MessageInclude = (typeof messageIncludes)[number];

/**
 * `messages --since` and `messages --days`. Over the socket each is a command of
 * its own: a runtime from before them ignores a field of `messages` that it does
 * not know, and would answer with the newest ones, but refuses an unknown command.
 */
export type DatedCommand =
  | {
      command: 'messages-since';
      jid: string;
      /** A day (`YYYY-MM-DD`) of the time zone, or an instant with its offset. */
      since: string;
      timeZone: string;
      limit: number;
      include?: MessageInclude[];
    }
  | {
      command: 'message-days';
      jid: string;
      /** `YYYY-MM` */
      month: string;
      timeZone: string;
    };

const DAY = 86400;
const instant =
  /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d{1,9})?)?(Z|[+-]\d\d:\d\d)$/;

/** When a day would begin in UTC, in seconds; undefined when there is no such day, or it is before 1970. */
function utcDay(day: string): number | undefined {
  const at = /^\d{4}-\d\d-\d\d$/.test(day) ? Date.parse(day) : NaN;
  return at >= 0 && new Date(at).toISOString().startsWith(day)
    ? at / 1000
    : undefined;
}

/** The day that a clock of this time zone shows at an instant, as `utcDay` gives it. */
function clockOf(timeZone: string): (seconds: number) => number {
  const format = new Intl.DateTimeFormat('en-US', {
    timeZone,
    calendar: 'gregory',
    numberingSystem: 'latn',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
  });
  return (seconds) => {
    const parts = format.formatToParts(seconds * 1000);
    const part = (name: string) =>
      Number(parts.find(({ type }) => type === name)!.value);
    return Date.UTC(part('year'), part('month') - 1, part('day')) / 1000;
  };
}

/**
 * The first second of a day. It is searched for, not computed from an offset: a
 * day can begin at 01:00, last 23 or 25 hours, or not exist where the zone changed
 * sides of the date line, and then it begins, empty, with the next one.
 */
function startOf(day: number, clock: (seconds: number) => number): number {
  // No time zone is a whole day away from UTC.
  let earlier = day - DAY;
  let start = day + DAY;
  while (start - earlier > 1) {
    const middle = Math.floor((earlier + start) / 2);
    if (clock(middle) >= day) start = middle;
    else earlier = middle;
  }
  return start;
}

/** The instant that `since` names, in whole seconds, as messages have it. */
export function sinceSeconds(since: string, timeZone: string): number {
  const day = utcDay(since);
  return day === undefined
    ? Math.floor(Date.parse(since) / 1000)
    : startOf(day, clockOf(timeZone));
}

/** Each day of a month, by its number, with its first second and that of the next day. */
export function daysOf(
  month: string,
  timeZone: string,
): { day: number; from: number; until: number }[] {
  const clock = clockOf(timeZone);
  const first = utcDay(`${month}-01`)!;
  const days: { day: number; from: number; until: number }[] = [];
  let from = startOf(first, clock);
  for (let at = first; ; at += DAY) {
    const date = new Date(at * 1000);
    if (!date.toISOString().startsWith(month)) return days;
    const until = startOf(at + DAY, clock);
    days.push({ day: date.getUTCDate(), from, until });
    from = until;
  }
}

function timeZoneOf(value: unknown): string {
  const timeZone = string(value, 'timeZone');
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
  } catch {
    throw new CommandError(
      'INVALID_ARGUMENT',
      'The time zone must be an IANA name such as America/Sao_Paulo',
      // Tells it from an older runtime, which refuses the whole command without a reason.
      { details: { reason: 'unknown-time-zone' } },
    );
  }
  return timeZone;
}

export function datedCommand(value: Record<string, unknown>): DatedCommand {
  const jid = recipientJid(string(value.jid, 'jid'));
  if (value.command === 'message-days') {
    const month = string(value.month, 'month');
    if (utcDay(`${month}-01`) === undefined)
      throw new CommandError(
        'INVALID_ARGUMENT',
        'The month of the days must be YYYY-MM, from 1970 on',
      );
    const timeZone = timeZoneOf(value.timeZone);
    return { command: value.command, jid, month, timeZone };
  }
  const since = string(value.since, 'since');
  if (
    utcDay(since.slice(0, 10)) === undefined ||
    (since.length > 10 &&
      !(instant.test(since) && Number.isFinite(Date.parse(since))))
  )
    throw new CommandError(
      'INVALID_ARGUMENT',
      'since must be a day, YYYY-MM-DD, or an instant with its offset, such as 2026-12-18T09:00:00-03:00, from 1970 on',
    );
  return {
    command: 'messages-since',
    jid,
    since,
    timeZone: timeZoneOf(value.timeZone),
    limit: integer(value.limit ?? 20, 1, 100),
    ...(value.include === undefined
      ? {}
      : { include: list(value.include, 'include', messageIncludes) }),
  };
}
