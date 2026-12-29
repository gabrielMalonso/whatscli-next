import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { mac } from './conversation/typing.ts';
import { zoomBy, zoomOf, zooms } from './zoom.ts';

const own = mac ? 'metaKey' : 'ctrlKey';
const other = mac ? 'ctrlKey' : 'metaKey';
const press = (key: string, more: object = {}) => ({
  key,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  [own]: true,
  ...more,
});

test('the keys of the zoom go one step, or back to the size of the theme', () => {
  assert.equal(zoomOf(press('+'), 100), 110);
  // The same key without Shift.
  assert.equal(zoomOf(press('='), 110), 125);
  assert.equal(zoomOf(press('-'), 100), 90);
  assert.equal(zoomOf(press('0'), 150), 100);
  // At an end the key is still of the zoom, which stays.
  assert.equal(zoomOf(press('+'), 150), 150);
  assert.equal(zoomBy(80, -1), 80);
  for (const event of [
    // What is written, and the keys of the chats.
    press('+', { [own]: false }),
    press('0', { altKey: true }),
    press('-', { [other]: true }),
    press('1'),
    press('9'),
  ])
    assert.equal(zoomOf(event, 100), null);
});

test('the Rust side takes the same steps', () => {
  const rust = readFileSync('crates/bridge/src/preferences.rs', 'utf8');
  assert.deepEqual(
    /if \[([\d, ]+)\]\.contains\(&zoom\)/.exec(rust)?.[1]?.split(', '),
    zooms.map(String),
  );
});
