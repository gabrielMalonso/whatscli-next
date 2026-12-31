import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Told } from './told.ts';

test('each step of a look is said, and what came of it is forgotten once it was read', () => {
  const update = new Told();
  let heard = 0;
  update.subscribe(() => heard++);
  update.receive(null, 'asking');
  update.receive(null, 'bringing');
  assert.equal(update.looking(), 'bringing');
  // The foot of the list says nothing until it is here.
  assert.equal(update.snapshot(), null);
  // The settings closed: it still comes.
  update.forget();
  assert.equal(update.looking(), 'bringing');
  update.receive('ready', null);
  assert.deepEqual([update.snapshot(), update.looking()], ['ready', null]);
  for (const result of ['nothing', 'unreachable'] as const) {
    update.receive(null, result);
    assert.equal(update.looking(), result);
    update.forget();
    assert.equal(update.looking(), null);
  }
  assert.equal(heard, 7);
});
