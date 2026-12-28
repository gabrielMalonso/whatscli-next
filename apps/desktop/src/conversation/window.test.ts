import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Item } from './message.ts';
import { extendDown, extendUp, most, rangeOf, windowAround } from './window.ts';
import type { Window } from './window.ts';

const items = (from: number, to: number): Item[] =>
  Array.from({ length: to - from }, (_, index) => ({
    key: String(from + index),
    day: null,
    joined: false,
    message: null,
  }));

test('it follows the end, and stays where it is when rows load before', () => {
  const end: Window = { first: null, last: null };
  assert.deepEqual(rangeOf(items(0, 1000), end), [880, 1000]);
  assert.deepEqual(rangeOf(items(0, 5), end), [0, 5]);
  assert.deepEqual(rangeOf([], end), [0, 0]);
  const middle = windowAround(items(0, 1000), 500);
  assert.deepEqual(rangeOf(items(0, 1000), middle), [440, 560]);
  assert.deepEqual(rangeOf(items(-100, 1001), middle), [540, 660]);
});

test('it never grows past its limit unless rows must stay', () => {
  const all = items(0, 1000);
  let window: Window = { first: null, last: null };
  for (let count = 0; count < 20; count++)
    window = extendUp(all, window, false);
  assert.deepEqual(rangeOf(all, window), [0, most]);
  assert.deepEqual(
    rangeOf(all, extendUp(all, { first: '700', last: null }, true)),
    [640, 1000],
  );
  for (let count = 0; count < 20; count++)
    window = extendDown(all, window, false);
  assert.deepEqual(rangeOf(all, window), [1000 - most, 1000]);
  assert.equal(window.last, null);
});
