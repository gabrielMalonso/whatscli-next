import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import type { BinaryNode, WASocket } from 'baileys';
import { SIGN_MS, SILENCE_MS, watchSilence } from '../src/silence.js';
import { ManualClock } from './fixtures/clock.js';

const minute = 60_000;

/** A connection whose time passes only here, with what WhatsApp sends on it. */
function connect() {
  const clock = new ManualClock();
  const start = clock.time;
  const ws = new EventEmitter();
  const ev = new EventEmitter();
  let owned = true;
  const pings: number[] = [];
  const ends: { at: number; code: unknown }[] = [];
  /** How long the answer to a ping made now takes, or null for never. */
  let answers = (_at: number): number | null => 0;
  const at = () => clock.time - start;
  const socket = {
    ws,
    ev,
    generateMessageTag: () => `ping-${pings.length}`,
    query(node: BinaryNode) {
      assert.equal(node.attrs.id, `ping-${pings.length}`);
      pings.push(at());
      const delay = answers(at());
      if (delay !== null) clock.schedule(() => ws.emit('frame', {}), delay);
      return Promise.reject(new Error('Timed out'));
    },
    async end(error: { output?: { statusCode?: unknown } }) {
      ends.push({ at: at(), code: error.output?.statusCode });
      ev.emit('connection.update', { connection: 'close' });
    },
  };
  watchSilence(socket as unknown as WASocket, clock, () => owned);
  const due = new Map<object, number>();
  const pending = () => clock.tasks.filter((task) => !task.cancelled);
  return {
    clock,
    pings,
    ends,
    pending,
    update: (update: object) => ev.emit('connection.update', update),
    hears: () => ws.emit('frame', {}),
    answer: (how: typeof answers) => void (answers = how),
    disown: () => void (owned = false),
    /** Lets time pass, a second at a time, running what is due. */
    pass(ms: number, each: (at: number) => void = () => {}) {
      for (let left = ms; left > 0; left -= 1000) {
        for (const task of pending())
          if (!due.has(task)) due.set(task, clock.time + task.delay);
        clock.time += 1000;
        for (const task of pending())
          if ((due.get(task) ?? Infinity) <= clock.time) {
            task.cancelled = true;
            task.callback();
          }
        each(at());
      }
    },
    /** Nothing runs. As the computer sleeps, the timers do not count that time either. */
    halt(ms: number, asleep: boolean) {
      clock.time += ms;
      if (asleep) for (const [task, when] of due) due.set(task, when + ms);
    },
  };
}
const opened = () => {
  const one = connect();
  one.update({ connection: 'open' });
  return one;
};

test('a connection that died in silence ends within 30 seconds, as lost', () => {
  for (let second = 0; second < 15; second++) {
    const one = opened();
    const died = 10 * minute + second * 1000;
    one.answer((at) => (at < died ? 0 : null));
    one.pass(died);
    assert.deepEqual(one.ends, []);
    one.pass(minute);
    assert.equal(one.ends.length, 1);
    const [{ at, code }] = one.ends as [(typeof one.ends)[0]];
    assert.equal(code, 408);
    const took = at - died;
    assert.ok(took >= SIGN_MS && took <= SILENCE_MS + SIGN_MS, `${took} ms`);
    assert.equal(one.pending().length, 0);
  }
});

test('a quiet connection stays, also when each answer takes 14 seconds', () => {
  for (const delay of [0, 14_000]) {
    const one = opened();
    one.answer(() => delay);
    one.pass(60 * minute);
    assert.deepEqual(one.ends, []);
    assert.ok(one.pings.length <= 60 * 4 + 1, `${one.pings.length} pings`);
  }
});

test('anything that comes is a sign of life, and a ping without an answer ends nothing', () => {
  // One that never rests is not even asked. The others come between the pings.
  for (const [every, asks] of [
    [3, false],
    [20, true],
    [29, true],
  ] as const) {
    const one = opened();
    one.answer(() => null);
    one.pass(60 * minute, (at) => {
      if (at % (every * 1000) === 0) one.hears();
    });
    assert.deepEqual(one.ends, []);
    assert.equal(one.pings.length > 0, asks);
  }
});

test('after a sleep or a long stop, it asks and waits before it ends anything', () => {
  // As it waited for silence, and as it waited for the answer to a ping.
  for (const [before, pings] of [
    [5_000, 1],
    [16_000, 2],
  ] as const)
    for (const [stopped, asleep] of [
      [17_000, false],
      [60 * minute, false],
      [60 * minute, true],
    ] as const)
      for (const alive of [true, false]) {
        const one = opened();
        one.answer(() => null);
        one.pass(before);
        one.halt(stopped, asleep);
        one.answer(() => (alive ? 3_000 : null));
        one.pass(SIGN_MS - 1000);
        assert.equal(one.pings.length, pings);
        assert.deepEqual(one.ends, []);
        one.pass(SILENCE_MS);
        assert.equal(one.ends.length, alive ? 0 : 1);
      }
});

test('it lasts as long as the connection of the runtime', () => {
  const one = connect();
  one.update({ connection: 'connecting' });
  assert.equal(one.pending().length, 0, 'not before it opens');
  one.update({ connection: 'open' });
  one.update({ receivedPendingNotifications: true });
  assert.equal(one.pending().length, 1, 'other news do not stop it');
  one.update({ connection: 'close' });
  assert.equal(one.pending().length, 0);

  const replaced = opened();
  replaced.answer(() => null);
  replaced.disown();
  replaced.pass(minute);
  assert.equal(replaced.pending().length, 0);
  assert.deepEqual([replaced.pings, replaced.ends], [[], []]);
});
