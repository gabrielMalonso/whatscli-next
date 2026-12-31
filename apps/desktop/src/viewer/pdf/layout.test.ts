import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Layout, inside, scaleOf, sharpness } from './layout.ts';

const paper = { width: 800, height: 1000 };
const room = { width: 1000, height: 700, gap: 16 };

test('the pages are one below the other, in the middle, and each height is of one of them', () => {
  const layout = new Layout([paper, { width: 400, height: 100 }, paper], room);
  assert.deepEqual(layout.boxOf(1), {
    width: 400,
    height: 100,
    left: 300,
    top: 1016,
  });
  assert.equal(layout.height, 2132);
  assert.deepEqual(
    [-50, 0, 1015, 1016, 1131, 1132, 9999].map((y) => layout.at(y)),
    [0, 0, 0, 1, 1, 2, 2],
  );
});

test('the page being read is the first with half of it on screen, and the last one at the end', () => {
  const layout = new Layout([paper, paper, { width: 800, height: 50 }], room);
  assert.equal(layout.readAt(0, 700), 0);
  assert.equal(layout.readAt(640, 700), 0);
  assert.equal(layout.readAt(660, 700), 1);
  assert.equal(layout.readAt(layout.height - 700, 700), 2);
  // All of it is on screen.
  assert.equal(layout.readAt(0, 5000), 0);
});

test('a point of a page stays that point in any other size', () => {
  const before = new Layout([paper, paper], room);
  const after = new Layout(
    [paper, paper].map(({ width, height }) => ({
      width: width * 3,
      height: height * 3,
    })),
    room,
  );
  const place = before.placeOf(300, 1516);
  assert.deepEqual(place, { page: 1, across: 0.25, down: 0.5 });
  assert.deepEqual(after.pointOf(place), { x: 600, y: 4516 });
});

test('it opens as large as the paper, or less, and fits its width or a whole page', () => {
  const at = (fit: Parameters<typeof scaleOf>[0], width = 1000) =>
    scaleOf(fit, [paper], { ...room, width });
  assert.equal(at('start'), 1);
  assert.equal(at('start', 400), 0.5);
  assert.equal(at('width'), 1.25);
  assert.equal(at('page'), 0.7);
  assert.equal(at(99), 5);
  assert.equal(at(0.01), 0.25);
  // So many pages that WebKit could not place the last ones.
  const many = Array.from({ length: 10_000 }, () => paper);
  assert.ok(scaleOf(5, many, room) * 10_000 * 1000 <= 2 ** 24);
});

test('a canvas never has more pixels than it may, and a small page goes inside its box', () => {
  for (const [size, density] of [
    [paper, 2],
    [{ width: 4000, height: 5000 }, 2],
    [{ width: 2, height: 9_000_000 }, 3],
  ] as const) {
    const scale = sharpness(size, density);
    assert.ok(scale <= density);
    assert.ok(size.width * size.height * scale ** 2 <= 2 ** 24 + 1);
    assert.ok(size.height * scale <= 2 ** 14 + 1);
  }
  assert.equal(sharpness(paper, 2), 2);
  assert.deepEqual(inside(paper, { width: 84, height: 50 }), {
    width: 40,
    height: 50,
  });
});
