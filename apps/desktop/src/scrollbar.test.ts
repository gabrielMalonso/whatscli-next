import assert from 'node:assert/strict';
import { test } from 'node:test';
import { thumbOf } from './scrollbar.ts';

test('the thumb says how much is in sight, and where', () => {
  const half = { view: 100, full: 200, at: 50 };
  assert.deepEqual(thumbOf(half, 80, 20), { length: 40, slide: 20 });
  assert.deepEqual(thumbOf({ ...half, at: 100 }, 80, 20), {
    length: 40,
    slide: 40,
  });
});

test('the thumb of a very long list can still be taken, and never leaves its track', () => {
  const long = { view: 100, full: 1_000_000, at: 999_900 };
  assert.deepEqual(thumbOf(long, 80, 20), { length: 20, slide: 60 });
  // Past the ends, as on a Mac.
  assert.equal(thumbOf({ ...long, at: 1_000_050 }, 80, 20).slide, 60);
  assert.equal(thumbOf({ ...long, at: -50 }, 80, 20).slide, 0);
  // A box lower than the thumb.
  assert.deepEqual(thumbOf(long, 12, 20), { length: 12, slide: 0 });
});
