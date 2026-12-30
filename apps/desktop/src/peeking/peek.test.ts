import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { leaveMs, openMs, patienceMs, Peek, readMs, switchMs } from './peek.ts';

const here = { x: 10, y: 10 };

/** Chats that show their own name, but for `empty`. `slow` ones answer when `arrive` says so. */
function setup(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const known = new Map<string, string | null>([['empty', null]]);
  const asked: string[] = [];
  const waits = new Map<string, (shows: string | null) => void>();
  const now = { allowed: true };
  const peek = new Peek<string>({
    known: (key) => known.get(key),
    bring: (key) => {
      asked.push(key);
      return new Promise((done) => waits.set(key, done));
    },
    allowed: () => now.allowed,
  });
  /** Every one that was on screen, in order, also for no time at all. */
  const seen: (string | null)[] = [];
  peek.subscribe(() => seen.push(peek.snapshot()?.shows ?? null));
  for (const key of ['a', 'b', 'c']) known.set(key, key);
  return {
    peek,
    known,
    asked,
    seen,
    now,
    // One by one: a timer that another one starts counts from the end of the tick.
    tick: (ms: number) => {
      for (let at = 0; at < ms; at++) t.mock.timers.tick(1);
    },
    arrive: async (key: string, shows: string | null = key) => {
      waits.get(key)!(shows);
      await Promise.resolve();
      await Promise.resolve();
    },
    shows: () => peek.snapshot()?.shows ?? null,
  };
}

test('it opens once the mouse rests, and a hand that is not quite still rests too', (t) => {
  const { peek, tick, shows } = setup(t);
  peek.over('a', here);
  tick(openMs - 100);
  peek.over('a', { x: 60, y: 10 });
  tick(openMs - 100);
  assert.equal(shows(), null);
  peek.over('a', { x: 62, y: 11 });
  tick(100);
  assert.equal(shows(), 'a');
});

test('with one open, the next row takes its place soon, with nothing between them', (t) => {
  const { peek, tick, seen } = setup(t);
  peek.over('a', here);
  tick(openMs);
  peek.over('b', here);
  // Only on the way.
  tick(switchMs - 1);
  peek.over('c', here);
  tick(switchMs);
  assert.deepEqual(seen, ['a', 'c']);
  peek.over('empty', here);
  tick(switchMs);
  assert.deepEqual(seen, ['a', 'c', null]);
});

test('it waits a moment for the mouse to come from the row, and then goes', (t) => {
  const { peek, tick, shows } = setup(t);
  peek.over('a', here);
  tick(openMs);
  peek.leave();
  tick(leaveMs - 1);
  peek.hold();
  tick(leaveMs * 10);
  assert.equal(shows(), 'a');
  peek.leave();
  tick(leaveMs);
  assert.equal(shows(), null);
  // It is a rest again, not a switch.
  peek.over('b', here);
  tick(openMs - 1);
  assert.equal(shows(), null);
});

test('after a press nothing opens there until the mouse goes elsewhere, and a scroll begins the rest again', (t) => {
  const { peek, tick, shows } = setup(t);
  peek.over('a', here);
  tick(openMs - 1);
  peek.press(here);
  peek.over('a', { x: 90, y: 10 });
  tick(openMs * 2);
  assert.equal(shows(), null);
  // Out of the list, where another press is not on that row.
  peek.over(null, here);
  peek.press({ x: 90, y: 10 });
  peek.over('a', here);
  tick(openMs - 1);
  peek.stop();
  tick(openMs);
  assert.equal(shows(), null);
  peek.over('a', here);
  tick(openMs);
  assert.equal(shows(), 'a');
});

test('after a press, another row that comes under the mouse opens only once the hand moves', (t) => {
  const { peek, tick, shows } = setup(t);
  peek.over('a', here);
  peek.press(here);
  peek.over('b', { x: 11, y: 10 });
  tick(openMs * 2);
  assert.equal(shows(), null);
  peek.over('b', { x: 30, y: 10 });
  tick(openMs);
  assert.equal(shows(), 'b');
});

test('what is read is asked for before it opens, and what comes too late opens nothing', async (t) => {
  const { peek, tick, shows, asked, arrive } = setup(t);
  peek.over('slow', here);
  tick(readMs - 1);
  assert.deepEqual(asked, []);
  tick(1);
  assert.deepEqual(asked, ['slow']);
  await arrive('slow');
  assert.equal(shows(), null);
  tick(openMs - readMs);
  assert.equal(shows(), 'slow');

  peek.stop();
  peek.over('late', here);
  tick(openMs);
  tick(patienceMs - 1);
  await arrive('late');
  assert.equal(shows(), 'late');
  peek.stop();
  peek.over('later', here);
  tick(openMs);
  tick(patienceMs);
  await arrive('later');
  assert.equal(shows(), null);
});

test('nothing opens where it cannot, nor without anything to show', (t) => {
  const { peek, tick, seen, now } = setup(t);
  peek.over('empty', here);
  tick(openMs);
  now.allowed = false;
  peek.over('a', here);
  tick(openMs);
  peek.toggle('a');
  assert.deepEqual(seen, []);
});

test('its key opens and closes it at once, the arrows take it along, and the mouse leaves it alone', (t) => {
  const { peek, tick, shows } = setup(t);
  peek.follow('a');
  assert.equal(shows(), null);
  peek.toggle('a');
  assert.equal(shows(), 'a');
  peek.follow('b');
  assert.equal(shows(), 'b');
  peek.leave();
  tick(leaveMs * 2);
  assert.equal(shows(), 'b');
  peek.toggle('b');
  assert.equal(shows(), null);
});

test('what is open stays as it was until what changed is here, and an old answer does not come back', async (t) => {
  const { peek, known, shows, asked, arrive, seen } = setup(t);
  peek.toggle('a');
  peek.refresh();
  assert.equal(shows(), 'a');
  await arrive('a', 'a, and more');
  assert.equal(shows(), 'a, and more');
  peek.refresh();
  peek.toggle('b');
  // Of the one before.
  await arrive('a', 'old');
  assert.equal(shows(), 'b');
  peek.refresh();
  await arrive('b', null);
  assert.equal(shows(), null);

  // It changed between the read and the moment it opens.
  asked.length = seen.length = 0;
  known.delete('c');
  peek.toggle('c');
  await arrive('c', 'before');
  await arrive('c', 'after');
  assert.deepEqual(seen, ['before', 'after']);
  assert.deepEqual(asked, ['c', 'c']);
});
