import assert from 'node:assert/strict';
import { test } from 'node:test';
import { between, layOut, shift } from './window.ts';

const list = (...keys: string[]) =>
  layOut(keys.map((key) => ({ key, height: 10 })));

test('only the items between two heights are drawn', () => {
  const layout = list('a', 'b', 'c', 'd');
  assert.deepEqual(between(layout, -5, 10), [0, 1]);
  assert.deepEqual(between(layout, 10, 25), [1, 3]);
  assert.deepEqual(between(layout, 39, 99), [3, 4]);
  assert.deepEqual(between(layout, 80, 99), [4, 4]);
  assert.deepEqual(between(list(), 0, 99), [0, 0]);
});

test('what is on screen stays still when a chat arrives above', () => {
  const before = list('a', 'b', 'c', 'd', 'e');
  const after = list('new', 'a', 'b', 'c', 'd', 'e');
  assert.equal(shift(before, after, 15, 30), 10);
  // At the top it stays at the top.
  assert.equal(shift(before, after, 0, 30), 0);
});

test('one chat on screen that goes to the top does not take the others along', () => {
  const before = list('a', 'b', 'c', 'd', 'e');
  assert.equal(shift(before, list('c', 'a', 'b', 'd', 'e'), 20, 30), 0);
  // One from below the screen pushes all of them.
  assert.equal(shift(before, list('e', 'a', 'b', 'c', 'd'), 10, 30), 10);
  assert.equal(shift(before, list('x'), 20, 30), 0);
});

test('rows above that get higher do not move what is on screen', () => {
  const of = (first: number) =>
    layOut(
      ['a', 'b', 'c', 'd', 'e'].map((key, index) => ({
        key,
        height: index ? 10 : first,
      })),
    );
  assert.equal(shift(of(10), of(18), 15, 30), 8);
});
