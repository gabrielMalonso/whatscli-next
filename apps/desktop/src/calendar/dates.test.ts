import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  dayOf,
  daysOf,
  movedByDays,
  movedByMonths,
  monthOf,
  secondsOf,
} from './dates.ts';

/** `TZ` counts from the next date on, for this file alone: each one has a process of its own. */
const inZone = (zone: string) => (process.env.TZ = zone);
const today = new Date(2026, 11, 31);
const nameOf = (day: Date) =>
  `${monthOf(day)}-${String(day.getDate()).padStart(2, '0')}`;
const names = (days: Date[]) => days.map(nameOf);

test('a month has its own days, also in a leap year', () => {
  const lengths = [
    [2026, 1, 28],
    [2024, 1, 29],
    [2000, 1, 29],
    [2026, 3, 30],
    [2026, 11, 31],
  ] as const;
  for (const [year, month, count] of lengths) {
    const days = daysOf(new Date(year, month, 15));
    assert.equal(days.length, count);
    assert.equal(days[0]!.getDate(), 1);
  }
  assert.equal(nameOf(new Date(2026, 0, 9)), '2026-01-09');
});

test('the arrows go through days and months, within what there is', () => {
  const day = (...date: [number, number, number]) => new Date(...date);
  const moved = [
    [movedByDays(day(2026, 2, 1), -1, today), '2026-02-28'],
    [movedByDays(day(2024, 1, 28), 1, today), '2024-02-29'],
    [movedByDays(day(2026, 0, 3), -7, today), '2025-12-27'],
    // The last day of a longer month has none in a shorter one.
    [movedByMonths(day(2026, 2, 31), -1, today), '2026-02-28'],
    [movedByMonths(day(2023, 11, 31), 2, today), '2024-02-29'],
    [movedByMonths(day(2026, 0, 31), -1, today), '2025-12-31'],
    // No month after this one, nor before the first that a runtime takes.
    [movedByDays(day(2026, 11, 31), 1, today), '2026-12-31'],
    [movedByMonths(day(2026, 11, 5), 1, today), '2026-12-31'],
    [movedByMonths(day(1970, 0, 5), -1, today), '1970-01-01'],
  ] as const;
  for (const [is, name] of moved) assert.equal(nameOf(is), name);
});

test('a day begins where the clock of the person says, also without a midnight', () => {
  // The clock went from 23:59 to 01:00, and the month still has each day once.
  inZone('America/Sao_Paulo');
  const skipped = new Date(2018, 10, 4);
  assert.equal(
    new Date(secondsOf(skipped) * 1000).toISOString(),
    '2018-11-04T03:00:00.000Z',
  );
  const november = names(daysOf(skipped));
  assert.equal(new Set(november).size, 30);
  assert.equal(
    nameOf(movedByDays(new Date(2018, 10, 3), 1, today)),
    november[3],
  );
  // One of 25 hours: the next begins that much later.
  assert.equal(
    secondsOf(new Date(2018, 1, 18)) - secondsOf(new Date(2018, 1, 17)),
    25 * 3600,
  );
  // The same moment is another day further east.
  const moment = Date.UTC(2026, 11, 18, 20);
  assert.equal(nameOf(dayOf(new Date(moment))), '2026-12-18');
  inZone('Asia/Tokyo');
  assert.equal(nameOf(dayOf(new Date(moment))), '2026-12-19');
  // The runtime takes no instant before 1970.
  assert.equal(secondsOf(new Date(1970, 0, 1)), 0);
});
