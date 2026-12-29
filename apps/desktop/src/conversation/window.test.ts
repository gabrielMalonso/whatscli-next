import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Item } from './message.ts';
import {
  extendDown,
  extendUp,
  most,
  rangeOf,
  survivor,
  windowAround,
} from './window.ts';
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

test('a row that is gone gives its place to the nearest one', () => {
  const all = items(0, 150);
  const without = (...gone: number[]) =>
    all.filter(({ key }) => !gone.includes(Number(key)));
  assert.equal(survivor(all, all, '7'), '7');
  assert.equal(survivor(all, without(7, 6), '7'), '5');
  assert.equal(survivor(all, without(0, 1), '0'), '2');
  assert.equal(survivor(all, without(149), '149'), '148');
  assert.equal(survivor(all, [], '7'), '7');
  assert.equal(survivor(all, all, null), null);
  // A chat that starts over without the row, and then changes again.
  let last: string | null = '7';
  const steps = [all, [], items(100, 200), items(100, 201)];
  for (const [index, now] of steps.entries())
    last = survivor(steps[index - 1] ?? all, now, last);
  assert.deepEqual(rangeOf(steps.at(-1)!, { first: null, last }), [0, 101]);
  // Without this, the window would start 120 rows before the end.
  const now = without(0);
  const first = survivor(all, now, '0');
  assert.deepEqual(rangeOf(now, { first, last: null }), [0, 149]);
});
