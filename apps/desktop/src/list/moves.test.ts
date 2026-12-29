import assert from 'node:assert/strict';
import { test } from 'node:test';
import { reordered, ways } from './moves.ts';
import type { Spots } from './moves.ts';
import { layOut } from './window.ts';

const list = (...keys: string[]) =>
  layOut(keys.map((key) => ({ key, height: 10 })));
const spots = (...all: [string, number, number?][]): Spots =>
  new Map(all.map(([key, top, height = 10]) => [key, { top, height }]));
/** Rows are letters, and a block has the letters of its rows. */
const of =
  (...blocks: string[]) =>
  (key: string) =>
    key.length > 1
      ? null
      : (blocks.find((block) => block.includes(key)) ?? null);

test('chats that change places move, and more of the list does not', () => {
  const before = list('a', 'b', 'note:chats');
  assert.equal(reordered(before, list('a', 'b', 'c', 'note:chats')), false);
  assert.equal(reordered(before, list('a', 'b')), false);
  assert.equal(reordered(list('note:chats'), before), false);
  assert.equal(reordered(list('a', 'b'), list('b')), true);
  // The rest of the list waits for the person to scroll.
  assert.equal(reordered(list('a', 'b', 'note:more'), list('b')), true);
  // Another account answered while the list was being read.
  assert.equal(reordered(before, list('a', 'c', 'b')), false);
  assert.equal(reordered(list('a', 'b'), list('new', 'a', 'b')), true);
  const tall = layOut([
    { key: 'a', height: 20 },
    { key: 'b', height: 10 },
  ]);
  assert.equal(reordered(list('a', 'b'), tall), false);
});

test('the ones below an archived chat close its room, with the next block', () => {
  const all = ways(
    spots(
      ['abc', 0, 30],
      ['a', 0],
      ['b', 10],
      ['c', 20],
      ['de', 40],
      ['d', 40],
    ),
    spots(['abc', 0, 20], ['a', 0], ['c', 10], ['de', 30], ['d', 30]),
    of('abc', 'de'),
    () => true,
    100,
  );
  assert.deepEqual(
    [...all].map(([key, { by }]) => [key, by]),
    // Its block takes the last one along.
    [
      ['abc', 0],
      ['a', 0],
      ['c', 10],
      ['de', 10],
      ['d', 0],
    ],
  );
});

test('a chat that comes back shows, and one from far away does not slide', () => {
  const all = ways(
    spots(['abc', 0, 20], ['a', 0], ['c', 5]),
    spots(['abc', 0, 30], ['a', 0], ['b', 10], ['c', 20], ['x', 500]),
    of('abc'),
    (key) => key === 'x',
    100,
  );
  assert.deepEqual(all.get('b'), { by: 0, comes: true });
  // Halfway to its last place, it goes on from there.
  assert.deepEqual(all.get('c'), { by: -15, comes: false });
  // Only drawn now, but it was in the list.
  assert.deepEqual(all.get('x'), { by: 0, comes: false });
  const far = ways(spots(['a', 900]), spots(['a', 0]), of(), () => true, 100);
  assert.deepEqual(far.get('a'), { by: 0, comes: false });
});

test('a chat slides to a block that was not there, which does not hide it', () => {
  const all = ways(
    spots(['ab', 0, 20], ['a', 0], ['b', 10]),
    spots(['bz', 0], ['b', 0], ['ab', 20], ['a', 20], ['yx', 40], ['y', 40]),
    (key) => (key === 'b' ? 'bz' : of('ab', 'yx')(key)),
    () => false,
    100,
  );
  assert.deepEqual(all.get('bz'), { by: 0, comes: false });
  assert.deepEqual(all.get('b'), { by: 10, comes: false });
  // Nothing slides to this one.
  assert.deepEqual(all.get('yx'), { by: 0, comes: true });
});
