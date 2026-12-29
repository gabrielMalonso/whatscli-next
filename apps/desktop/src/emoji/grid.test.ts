import assert from 'node:assert/strict';
import { test } from 'node:test';
import { drawnIn, sectionAt, step, topsOf } from './grid.ts';

const shape = { columns: 4, cell: 10, heading: 5 };
/** The first is of the emoji of late, before there is one. */
const counts = [0, 10, 4, 7];

test('each section begins where the one before ends, and an empty one takes no room', () => {
  const tops = topsOf(counts, shape);
  assert.deepEqual(tops, [0, 0, 35, 50, 75]);
  assert.deepEqual(
    [0, 34, 35, 49, 50, 74, 75, 900].map((at) => sectionAt(tops, at)),
    [1, 1, 2, 2, 3, 3, 3, 3],
  );
});

test('whole rows are drawn, for what is seen and nothing else', () => {
  assert.deepEqual(drawnIn(10, 0, [-20, 12], shape), [0, 4]);
  assert.deepEqual(drawnIn(10, 0, [16, 24], shape), [4, 8]);
  assert.deepEqual(drawnIn(10, 0, [0, 900], shape), [0, 10]);
  const [first, end] = drawnIn(10, 0, [500, 900], shape);
  assert.ok(first >= end);
  assert.deepEqual(drawnIn(10, 500, [0, 100], shape), [0, 0]);
});

test('the arrows go over the sections as if they were one, and stop at the ends', () => {
  const from = (section: number, index: number, key: string) => {
    const to = step(counts, 4, { section, index }, `Arrow${key}`);
    return [to.section, to.index];
  };
  assert.deepEqual(from(1, 3, 'Right'), [1, 4]);
  assert.deepEqual(from(1, 9, 'Right'), [2, 0]);
  assert.deepEqual(from(2, 0, 'Left'), [1, 9]);
  assert.deepEqual(from(1, 1, 'Down'), [1, 5]);
  // The last row is shorter: first its end, and then the next section.
  assert.deepEqual(from(1, 7, 'Down'), [1, 9]);
  assert.deepEqual(from(1, 9, 'Down'), [2, 1]);
  assert.deepEqual(from(2, 3, 'Up'), [1, 9]);
  assert.deepEqual(from(3, 1, 'Up'), [2, 1]);
  assert.deepEqual(from(1, 0, 'Left'), [1, 0]);
  assert.deepEqual(from(1, 2, 'Up'), [1, 2]);
  assert.deepEqual(from(3, 6, 'Right'), [3, 6]);
  assert.deepEqual(from(3, 5, 'Down'), [3, 5]);
});
