import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
import { makesRoom, moved, placeAt, pull, within } from './places.ts';

/** Four accounts, the first one in the strip: smaller, and further from the others. */
const slots = [
  { top: 4, height: 48 },
  { top: 61, height: 52 },
  { top: 117, height: 52 },
  { top: 173, height: 52 },
];

test('an account takes the place of another once it is nearer to it than to its own', () => {
  assert.equal(placeAt(slots, 1, 0), 1);
  assert.equal(placeAt(slots, 1, 27), 1);
  assert.equal(placeAt(slots, 1, 29), 2);
  assert.equal(placeAt(slots, 1, 500), 3);
  assert.equal(placeAt(slots, 1, -500), 0);
  // It never goes past the first or the last.
  assert.equal(within(slots, 1, 500), 112);
  assert.equal(within(slots, 1, -500), -59);
  assert.equal(within(slots, 1, 20), 20);
});

test('the others are drawn where the new order puts them', async () => {
  const place = fc.nat({ max: 7 });
  await fc.assert(
    fc.property(place, place, (from, to) => {
      const items = Array.from({ length: 8 }, (_, index) => index);
      const after = moved(items, from, to);
      assert.equal(after[to], from);
      for (const item of items)
        if (item !== from) assert.equal(after[makesRoom(item, from, to)], item);
    }),
  );
});

test('near an end the bar scrolls, faster closer to it, until the last account is seen', () => {
  const at = (top: number, pointer: number) =>
    pull({ top, bottom: top + 150, pointer: top + pointer }, slots, 50);
  assert.equal(at(20, 75), 0);
  assert.ok(at(20, 125) > 0 && at(20, 125) < at(20, 140));
  assert.equal(at(20, 400), 1);
  assert.ok(at(20, 30) < 0);
  assert.equal(at(20, -400), -1);
  assert.equal(at(75, 150), 0);
  assert.equal(at(4, 0), 0);
});
