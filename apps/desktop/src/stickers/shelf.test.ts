import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  arranged,
  emptyWords,
  joined,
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
});

test('an answer of another form is no list, and a wrong row is left out', () => {
  for (const answer of [null, [], {}, { known: true, items: 'a' }])
    assert.equal(shelfOf(answer), null);
  const shelf = favorites({
    items: [{ ...item('a'), label: ' Sol ' }, { sha256: '../a' }, null],
  });
  assert.deepEqual(shelf.stickers, [
    { sha256: hash('a'), animated: false, label: 'Sol', sound: false },
  ]);
});

const letters = (stickers: readonly { sha256: string }[]) =>
  stickers.map(({ sha256 }) => sha256[0]).join('');
const shelf = (names: string) =>
  favorites({ items: [...names].map(item) }).stickers;

test('what comes later goes after those on screen, which stay in their places', () => {
  const before = shelf('ab');
  assert.equal(letters(joined(before, shelf('cbd'))), 'abcd');
  // One that is out keeps its place too.
  assert.equal(letters(joined(before, shelf('b'))), 'ab');
});

test('a sound known only later is told of one on screen too', () => {
  const [mute] = shelf('a');
  const now = [{ ...mute!, sound: true }];
  assert.deepEqual(joined([mute!], now), now);
});

test('one just asked for goes first, and one that goes out has no place', () => {
  const marks = new Map([
    [hash('b'), { value: false, at: '' }],
    [hash('f'), { value: true, at: '' }],
    [hash('c'), { value: true, at: '' }],
    // Of no list, so nobody can draw it yet.
    [hash('e'), { value: true, at: '' }],
  ]);
  const now = favorites({ items: [...'abcd'].map(item) });
  assert.equal(letters(arranged(now, marks, shelf('fb'))), 'cfad');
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

test('a sticker has a sound only when the runtime says so', () => {
  const sounds = [{ kept: false, seconds: null }, false, null, undefined];
  const items = sounds.map((sound) => ({ ...item('a'), sound }));
  assert.deepEqual(
    favorites({ items }).stickers.map(({ sound }) => sound),
    [true, false, false, false],
  );
});
