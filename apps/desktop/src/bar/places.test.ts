import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
import { between, makesRoom, moved, placeAt, pull, within } from './places.ts';

/** Four accounts. The second is the chosen one, which says its name. */
const slots = [
  { left: 12, width: 36 },
  { left: 52, width: 120 },
  { left: 176, width: 36 },
  { left: 216, width: 36 },
];

test('an account takes the place of another once it is nearer to it than to its own', () => {
  assert.equal(placeAt(slots, 1, 0), 1);
  assert.equal(placeAt(slots, 1, 19), 1);
  assert.equal(placeAt(slots, 1, 21), 2);
  assert.equal(placeAt(slots, 1, 500), 3);
  assert.equal(placeAt(slots, 1, -500), 0);
  // A narrow one has all of the wide one to go past.
  assert.equal(placeAt(slots, 2, -61), 2);
  assert.equal(placeAt(slots, 2, -63), 1);
  // It never goes past the first or the last.
  assert.equal(within(slots, 1, 500), 80);
  assert.equal(within(slots, 1, -500), -40);
  assert.equal(within(slots, 1, 20), 20);
});

test('what is dragged and the others are drawn where the new order puts them', async () => {
  const width = fc.integer({ min: 30, max: 200 });
  const place = fc.nat({ max: 7 });
  /** One after the other, as the page draws them. */
  const layOut = (widths: readonly number[]) => {
    let left = 12;
    return widths.map((width) => {
      const slot = { left, width };
      left += width + 4;
      return slot;
    });
  };
  await fc.assert(
    fc.property(
      fc.array(width, { minLength: 8, maxLength: 8 }),
      place,
      place,
      (widths, from, to) => {
        const before = layOut(widths);
        const items = widths.map((_, index) => index);
        const order = moved(items, from, to);
        const after = layOut(order.map((item) => widths[item]!));
        assert.equal(order[to], from);
        for (const item of items)
          assert.equal(
            before[item]!.left +
              (item === from
                ? between(before, from, to)
                : makesRoom(before, item, from, to)),
            after[order.indexOf(item)]!.left,
          );
      },
    ),
  );
});

test('near an end the bar scrolls, faster closer to it, until the last account is seen', () => {
  const at = (left: number, pointer: number) =>
    pull({ left, right: left + 150, pointer: left + pointer }, slots, 40);
  assert.equal(at(20, 75), 0);
  assert.ok(at(20, 125) > 0 && at(20, 125) < at(20, 140));
  assert.equal(at(20, 400), 1);
  assert.ok(at(20, 30) < 0);
  assert.equal(at(20, -400), -1);
  assert.equal(at(102, 150), 0);
  assert.equal(at(12, 0), 0);
});
