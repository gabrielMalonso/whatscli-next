import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
import { mac } from '../conversation/typing.ts';
import {
  fitted,
  isSecond,
  mostOf,
  stepOf,
  turnOf,
  within,
  zoomed,
} from './enlarge.ts';
import type { Stage, View } from './enlarge.ts';

/** A photo that fits in a frame, with nothing beside it in one direction. */
const stage = (width: number, height: number, start: number): Stage => ({
  across: { start: 0, size: width, room: width },
  down: { start, size: height, room: height + 3 * start },
  most: 5,
});
const close = (one: number, other: number) =>
  assert.ok(Math.abs(one - other) < 0.001, `${one} is not ${other}`);

const sizes = fc.integer({ min: 100, max: 2000 });
const stages = fc
  .tuple(sizes, sizes, fc.integer({ min: 0, max: 600 }))
  .map((given) => stage(...given));
const parts = fc.double({ min: 0, max: 1, noNaN: true });
const scales = fc.double({ min: 0, max: 8, noNaN: true });
const turns = fc.array(fc.tuple(scales, parts, parts), {
  minLength: 1,
  maxLength: 6,
});

test('the edges of an enlarged photo never come inside its frame, and one that is still small never leaves it', async () => {
  await fc.assert(
    fc.property(stages, turns, (stage, turns) => {
      let view = fitted;
      for (const [scale, x, y] of turns) {
        view = zoomed(stage, view, scale, {
          x: x * stage.across.room,
          y: y * stage.down.room,
        });
        view = within(stage, { ...view, x: view.x + 900 * (x - 0.5) });
        assert.ok(view.scale >= 1 && view.scale <= 5);
        for (const [side, moved] of [
          [stage.across, view.x],
          [stage.down, view.y],
        ] as const) {
          const start = side.start + moved;
          const end = start + side.size * view.scale;
          if (side.size * view.scale >= side.room)
            assert.ok(start < 0.001 && end > side.room - 0.001);
          else assert.ok(start > -0.001 && end < side.room + 0.001);
        }
      }
    }),
  );
});

test('what is under the pointer stays there, as long as the edges allow it', () => {
  // As high as its frame, so only the edges can hold it.
  const full = stage(1000, 600, 0);
  const under = ({ scale, x, y }: View, point: { x: number; y: number }) => [
    (point.x - x) / scale,
    (point.y - y) / scale,
  ];
  const point = { x: 700, y: 200 };
  let view = fitted;
  for (const scale of [1.2, 3, 5, 2, 1.1]) {
    view = zoomed(full, view, scale, point);
    assert.equal(view.scale, scale);
    const [x, y] = under(view, point);
    close(x!, 700);
    close(y!, 200);
  }
  assert.equal(zoomed(full, view, 0.5, point), fitted);
});

test('a photo does not jump where it starts to be larger than its frame, nor where it fits again', () => {
  // It fills the frame at three times, from a place that is not its middle.
  const low = stage(1000, 300, 200);
  const point = { x: 500, y: 0 };
  const before = zoomed(low, fitted, 2.9999, point);
  const after = zoomed(low, before, 3.0001, point);
  assert.ok(Math.abs(after.y - before.y) < 0.2);
  // Smaller than that, the pointer still says where it grows from.
  const lower = { x: 500, y: 425 };
  const larger = zoomed(low, fitted, 2, lower);
  close(larger.y, -200);
  close(zoomed(low, fitted, 1.2, lower).y, -45);
  assert.ok(Math.abs(zoomed(low, larger, 1.0001, point).y) < 0.1);
});

test('it goes up to five times, or to all of its pixels', () => {
  assert.equal(mostOf(800, 1600), 5);
  assert.equal(mostOf(400, 4000), 10);
  const { scale } = zoomed(stage(800, 600, 0), fitted, 99, { x: 0, y: 0 });
  assert.equal(scale, 5);
});

test('the wheel enlarges upwards, and one event does not go far', () => {
  assert.ok(turnOf(-10) > 1 && turnOf(10) < 1);
  close(turnOf(-10) * turnOf(10), 1);
  assert.equal(turnOf(-5000), turnOf(-60));
});

test('the keys of the zoom are of the photo, and the others are not', () => {
  const press = (key: string, more: object = {}) =>
    stepOf({ key, ctrlKey: !mac, metaKey: mac, altKey: false, ...more });
  assert.equal(press('+'), press('='));
  close(press('+')! * press('-')!, 1);
  assert.equal(press('0'), 0);
  for (const other of [
    press('1'),
    press('+', { ctrlKey: false, metaKey: false }),
    press('0', { altKey: true }),
    press('0', { ctrlKey: true, metaKey: true }),
  ])
    assert.equal(other, undefined);
});

test('each two clicks in a row are two, whatever came before them', () => {
  const of = (...details: number[]) => {
    const waits = { current: false };
    return details.map((detail) => isSecond(waits, { detail }));
  };
  assert.deepEqual(of(1, 2, 3, 4, 5), [false, true, false, true, false]);
  // The first one opened the photo, so it was not on it.
  assert.deepEqual(of(2, 3), [false, true]);
  // Too late, or in another place.
  assert.deepEqual(of(1, 1, 2), [false, false, true]);
});
