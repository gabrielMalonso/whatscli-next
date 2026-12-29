import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Visits } from './visits.ts';

const visit = (jid: string, account = 'one') => ({ account, jid, title: jid });

test('going back twice returns to the same chat', () => {
  const visits = new Visits();
  assert.equal(visits.before?.jid, undefined);
  let leave = visits.enter(visit('a'));
  assert.equal(visits.before?.jid, undefined);
  for (const [next, before] of [
    ['b', 'a'],
    ['c', 'b'],
    ['b', 'c'],
    ['c', 'b'],
  ] as const) {
    leave();
    leave = visits.enter(visit(next));
    assert.equal(visits.before?.jid, before);
  }
});

test('with no chat on screen, the last one seen comes back', () => {
  const visits = new Visits();
  visits.enter(visit('a'))();
  const leave = visits.enter(visit('b'));
  leave();
  assert.equal(visits.before?.jid, 'b');
  // Seen again, it does not count twice.
  visits.enter(visit('b'));
  assert.equal(visits.before?.jid, 'a');
});

test('the same address in another account is another chat', () => {
  const visits = new Visits();
  visits.enter(visit('a', 'one'))();
  visits.enter(visit('a', 'two'));
  assert.equal(visits.before?.account, 'one');
});
