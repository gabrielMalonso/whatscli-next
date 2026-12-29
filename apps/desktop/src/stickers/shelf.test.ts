import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  emptyWords,
  joined,
  mayGrow,
  moreWords,
  shelfOf,
  step,
} from './shelf.ts';

const hash = (letter: string) => letter.repeat(64);
const item = (letter: string) => ({
  sha256: hash(letter),
  animated: false,
  bytes: null,
  kept: true,
  label: null,
});
const favorites = (change: object) =>
  shelfOf({
    list: 'favorites',
    source: 'app-state',
    known: true,
    items: [],
    truncated: false,
    reading: false,
    reason: null,
    coming: 0,
    unavailable: 0,
    ...change,
  })!;

test('only a list that is known and empty is said to be empty', () => {
  const nothing = { known: false, items: null };
  const words = (change: object) => emptyWords('favorites', favorites(change));
  assert.equal(words({}), 'Nenhuma favorita');
  // While it is read, or files come, nothing is said yet.
  assert.equal(words({ ...nothing, reading: true }), null);
  assert.equal(words({ coming: 2 }), null);
  for (const change of [
    nothing,
    { ...nothing, reason: 'not-connected' },
    { ...nothing, reason: 'read-failed' },
    { reason: 'not-keeping', coming: 2 },
    { unavailable: 3 },
    { ...nothing, reason: 'a-newer-one' },
  ]) {
    const said = words(change);
    assert.ok(said && said !== 'Nenhuma favorita', JSON.stringify(change));
  }
  assert.equal(moreWords(favorites({ items: [item('a')] })), null);
  assert.ok(moreWords(favorites({ items: [item('a')], known: false })));
  assert.ok(
    moreWords(
      favorites({ items: [item('a')], coming: 2, reason: 'not-connected' }),
    ),
  );
  assert.ok(mayGrow(favorites(nothing)));
  assert.ok(!mayGrow(favorites({ unavailable: 1 })));
});

test('an answer of another form is no list, and a wrong row is left out', () => {
  for (const answer of [null, [], {}, { known: true, items: 'a' }])
    assert.equal(shelfOf(answer), null);
  const shelf = favorites({
    items: [{ ...item('a'), label: ' Sol ' }, { sha256: '../a' }, null],
  });
  assert.deepEqual(shelf.stickers, [
    { sha256: hash('a'), animated: false, label: 'Sol' },
  ]);
});

test('what comes later goes after those on screen, which stay in their places', () => {
  const before = favorites({ items: [item('a'), item('b')], known: false });
  const now = favorites({ items: [item('c'), item('b'), item('d')] });
  const shelf = joined(before, now);
  assert.deepEqual(
    shelf.stickers.map(({ sha256 }) => sha256[0]),
    ['a', 'b', 'c', 'd'],
  );
  assert.ok(shelf.known);
});

test('the arrows go through the grid, and out of it only by the top', () => {
  // Four columns, six stickers.
  const go = (at: number, key: string) => step(at, key, 6, 4);
  assert.equal(go(0, 'ArrowRight'), 1);
  assert.equal(go(0, 'ArrowLeft'), 0);
  assert.equal(go(5, 'ArrowRight'), 5);
  assert.equal(go(1, 'ArrowDown'), 5);
  // Under it there is nothing, but there is a row.
  assert.equal(go(3, 'ArrowDown'), 5);
  assert.equal(go(4, 'ArrowDown'), 4);
  assert.equal(go(5, 'ArrowUp'), 1);
  assert.equal(go(2, 'ArrowUp'), null);
});
