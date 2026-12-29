import assert from 'node:assert/strict';
import { test } from 'node:test';
import { backAt, timesFrom } from './times.ts';

const offered = (now: Date) =>
  timesFrom(now).map(({ label, at }) => `${label}: ${backAt(at, now)}`);

test('the times offered are all to come, each one once', () => {
  // A Tuesday.
  assert.deepEqual(offered(new Date(2026, 11, 29, 14, 5)), [
    'Daqui a 1 hora: 15:05',
    'Hoje à noite: 20:00',
    'Amanhã: amanhã, 9:00',
    'Segunda: seg, 9:00',
  ]);
  // Late, in the last hour of the year.
  assert.deepEqual(offered(new Date(2026, 11, 31, 23, 30)), [
    'Daqui a 1 hora: amanhã, 0:30',
    'Amanhã: amanhã, 9:00',
    'Segunda: seg, 9:00',
  ]);
  // On a Sunday, Monday is tomorrow; on a Monday, it is the next one.
  assert.equal(offered(new Date(2027, 0, 3, 21, 0)).length, 2);
  assert.equal(
    offered(new Date(2027, 0, 4, 0, 10)).at(-1),
    'Segunda: 11/01, 9:00',
  );
  // The menu says the date only then, at any hour of that Monday.
  const detail = (now: Date) => timesFrom(now).at(-1)!.detail;
  assert.equal(detail(new Date(2026, 11, 29, 14, 5)), '9:00');
  assert.equal(detail(new Date(2027, 0, 4, 23, 0)), '11/01, 9:00');
});
