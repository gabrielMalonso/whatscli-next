import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sideOf } from './side.ts';

test('the chats of an account come from the side that it is at, and from none when the bar does not have both', () => {
  const places = ['every', 'one', 'two'];
  assert.equal(sideOf(places, 'every', 'two'), 'right');
  assert.equal(sideOf(places, 'two', 'one'), 'left');
  assert.equal(sideOf(places, 'one', 'one'), null);
  assert.equal(sideOf(places, null, 'one'), null);
  assert.equal(sideOf(places, 'gone', 'one'), null);
});
