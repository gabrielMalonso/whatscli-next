import assert from 'node:assert/strict';
import { test } from 'node:test';
import { moved, piecesOf } from './quiet.ts';

const night = { from: 22, to: 7 };

test('a night is in one piece, and what goes past midday is in two', () => {
  assert.deepEqual(piecesOf(night), [[10, 19]]);
  assert.deepEqual(piecesOf({ from: 9, to: 14 }), [
    [21, 24],
    [0, 2],
  ]);
  // It ends with the drawing, and not at its beginning.
  assert.deepEqual(piecesOf({ from: 8, to: 12 }), [[20, 24]]);
  assert.deepEqual(piecesOf({ from: 12, to: 11 }), [[0, 23]]);
});

test('an end moves alone, past midnight too, and never reaches the other', () => {
  assert.deepEqual(moved(night, 'from', 3), { from: 1, to: 7 });
  assert.deepEqual(moved(night, 'to', -8), { from: 22, to: 23 });
  assert.deepEqual(moved(night, 'from', 20), { from: 6, to: 7 });
  assert.deepEqual(moved(night, 'to', -20), { from: 22, to: 23 });
  assert.deepEqual(moved(night, 'to', 30), { from: 22, to: 21 });
  assert.deepEqual(moved(night, 'both', 5), { from: 3, to: 12 });
});

test('from any silence, every other one can be reached with its ends alone', () => {
  for (let from = 0; from < 24; from++)
    for (let to = 0; to < 24; to++) {
      if (from === to) continue;
      let hours = night;
      // One hour at a time, as the keys do.
      for (let press = 0; press < 48 && hours.to !== to; press++) {
        const next = moved(hours, 'to', 1);
        hours = next.to === hours.to ? moved(hours, 'from', 1) : next;
      }
      for (let press = 0; press < 24 && hours.from !== from; press++)
        hours = moved(hours, 'from', 1);
      for (let press = 0; press < 24 && hours.from !== from; press++)
        hours = moved(hours, 'from', -1);
      assert.deepEqual(hours, { from, to });
    }
});
