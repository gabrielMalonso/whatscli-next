import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { WASocket } from 'baileys';
import type { RecoveryClock } from '../src/health.js';
import {
  configureObservability,
  queryObservability,
} from '../src/observability.js';
import { parseRequest } from '../src/protocol.js';
import { rpc } from '../src/rpc.js';
import { eventWaits, MAX_EVENT_WAITS } from '../src/runtime-event-waits.js';
import { createRuntime } from '../src/runtime.js';
import { Store } from '../src/store.js';
import type { Committed, Said } from './fixtures/events-runtime.js';
import { client } from './fixtures/media-daemon.js';
import { runProbe, spawnDaemon, tempDir } from './helpers.js';

process.umask(0o077);
type Entry = { sequence: number; kind: string; data: unknown };

/** Time that moves only by hand. */
function manualClock() {
  const timers = new Set<() => void>();
  const clock: RecoveryClock = {
    now: () => 1700000000000,
    schedule(callback) {
      timers.add(callback);
      return () => timers.delete(callback);
    },
  };
  return {
    clock,
    timers,
    end: () => [...timers].forEach((callback) => callback()),
  };
}

/** The waits over a real store, and what each of them was answered so far. */
function fixture(t: TestContext) {
  const store = new Store(tempDir(t));
  t.after(() => store.close());
  store.event('connection', { n: 0 });
  const time = manualClock();
  const waits = eventWaits({ store, clock: time.clock });
  const last = () => (store.events(0, { tail: 1 }) as Entry[])[0]!.sequence;
  const ask = (query: { after?: number; kind?: string; waitMs?: number }) => {
    const left = new AbortController();
    const state: { envelope?: Record<string, unknown>; cancel: AbortSignal } = {
      cancel: left.signal,
    };
    const asked = {
      state,
      kinds: undefined as string[] | undefined,
      leave: () => left.abort(),
      done: Promise.resolve(),
    };
    const answer = waits.answer(
      { after: last(), tail: 1, waitMs: 25000, ...query },
      state,
    );
    asked.done = Promise.resolve(answer).then((entries) => {
      asked.kinds = (entries as Entry[]).map(({ kind }) => kind);
    });
    return asked;
  };
  return { store, time, waits, ask };
}
const turn = () => new Promise((resolve) => setImmediate(resolve));

test('events with a wait answers at once what is there, and otherwise what is committed next', async (t) => {
  const { store, time, ask } = fixture(t);
  const there = ask({ after: 0 });
  await there.done;
  assert.deepEqual(there.kinds, ['connection']);
  assert.deepEqual(there.state.envelope, { waitedMs: 0 });
  assert.equal(time.timers.size, 0);

  const any = ask({});
  const ofKind = ask({ kind: 'messages.upsert' });
  await turn();
  assert.equal(any.kinds, undefined);
  store.event('chats.update', []);
  await turn();
  assert.deepEqual([any.kinds, ofKind.kinds], [['chats.update'], undefined]);
  store.event('messages.upsert', {});
  await turn();
  assert.deepEqual(ofKind.kinds, ['messages.upsert']);
  assert.equal(typeof ofKind.state.envelope?.waitedMs, 'number');
  assert.equal(time.timers.size, 0, 'no timer is left behind');
});

test('nothing is told from inside a transaction, or after a rollback', async (t) => {
  const { store, ask } = fixture(t);
  const wait = ask({});
  assert.throws(
    () =>
      store.transaction(() => {
        store.event('messages.upsert', {});
        throw new Error('Fictional failure');
      }),
    /Fictional failure/,
  );
  await turn();
  assert.equal(wait.kinds, undefined);

  // The entry can come before the rest of its transaction, and of its turn.
  store.transaction(() => {
    store.event('chats.update', []);
    store.transaction(() => store.event('messages.upsert', {}));
    assert.equal(wait.kinds, undefined);
  });
  store.set('fictional', 'after', true);
  assert.equal(wait.kinds, undefined);
  await turn();
  assert.deepEqual(wait.kinds, ['messages.upsert']);
});

test('a wait ends with its time, its client or the runtime, and there is a limit of them', async (t) => {
  const { store, time, waits, ask } = fixture(t);
  const timed = ask({});
  time.end();
  await timed.done;
  assert.deepEqual(timed.kinds, []);

  const many = Array.from({ length: MAX_EVENT_WAITS }, () => ask({}));
  assert.throws(() => ask({}), {
    code: 'PRECONDITION_FAILED',
    details: { reason: 'too-many-event-waits' },
  });
  // What is there needs no place, and neither does a request without the option.
  await ask({ after: 0 }).done;
  many[0]!.leave();
  await many[0]!.done;
  assert.equal(time.timers.size, MAX_EVENT_WAITS - 1);
  many.push(ask({}));
  // One that left before its request began takes no place, and has no time to wait for.
  const gone = new AbortController();
  gone.abort();
  const { length } = many;
  assert.deepEqual(
    await waits.answer({ after: 1, waitMs: 25000 }, { cancel: gone.signal }),
    [],
  );
  assert.equal(time.timers.size, length - 1);

  // One change wakes them all.
  store.event('chats.update', []);
  await turn();
  for (const { kinds } of many.slice(1))
    assert.deepEqual(kinds, ['chats.update']);

  const open = ask({});
  waits.stop();
  await open.done;
  assert.deepEqual(open.kinds, []);
  assert.equal(time.timers.size, 0);
  await ask({}).done;
});

test('waitMs has a maximum, and only the socket takes it', (t) => {
  const parse = (waitMs: unknown) =>
    parseRequest(JSON.stringify({ id: 'a', command: 'events', waitMs }))
      .command;
  assert.deepEqual(parse(60000), {
    command: 'events',
    after: 0,
    waitMs: 60000,
  });
  for (const waitMs of [0, 60001, 1.5, '25000', null])
    assert.throws(() => parse(waitMs), /waitMs must be an integer/);
  const [refused, plain] = runProbe(tempDir(t), [
    { id: 'a', command: 'events', waitMs: 25000 },
    { id: 'b', command: 'events' },
  ]);
  assert.equal(refused!.code, 'INVALID_ARGUMENT');
  assert.deepEqual([plain!.ok, 'waitedMs' in plain!], [true, false]);
});

test('names, the setting of read receipts and a reconnect asked for are in the journal too', async (t) => {
  const ev = new EventEmitter();
  let end = () => {};
  const runtime = createRuntime({ dataDir: tempDir(t), connect: true }, () => {
    const ws = Object.assign(new EventEmitter(), { isClosed: true });
    return {
      ev,
      ws,
      fetchPrivacySettings: async () => ({ readreceipts: 'none' }),
      end: () =>
        new Promise<void>((resolve) => {
          end = () => {
            ev.emit('connection.update', { connection: 'close' });
            resolve();
          };
        }),
    } as unknown as WASocket;
  });
  t.after(async () => {
    const closing = runtime.close();
    end();
    await closing;
  });
  let after = 0;
  const next = async () => {
    const entries = (await runtime.execute({
      command: 'events',
      after,
    })) as Entry[];
    after = entries.at(-1)?.sequence ?? after;
    return entries.map(({ kind, data }) => ({ kind, data }));
  };
  runtime.start();
  ev.emit('connection.update', { connection: 'open' });
  await turn();
  assert.deepEqual((await next()).at(-1), {
    kind: 'read-receipts-setting',
    data: {},
  });

  const id = '12025550101@s.whatsapp.net';
  const changed = [{ kind: 'contacts-changed', data: { count: 1 } }];
  ev.emit('contacts.upsert', [{ id, name: 'Fictional' }]);
  assert.deepEqual(await next(), changed);
  // As with every message of the same person.
  ev.emit('contacts.update', [{ id, name: 'Fictional' }]);
  assert.deepEqual(await next(), []);
  ev.emit('contacts.update', [{ id, notify: 'Fic' }]);
  assert.deepEqual(await next(), changed);
  ev.emit('contacts.update', [{ id, lid: '900000000000201@lid' }]);
  assert.deepEqual(await next(), changed);

  // Before the old connection is gone, which can take long.
  const reconnecting = runtime.execute({ command: 'reconnect' });
  assert.partialDeepStrictEqual(await next(), [
    {
      kind: 'connection',
      data: { connection: 'connecting', reason: 'manual-reconnect' },
    },
  ]);
  end();
  await reconnecting;
});

test('over the socket a commit answers at once, a client can leave, and a stop does not wait', async (t) => {
  const directory = tempDir(t);
  configureObservability(directory, true);
  const { child, exited, diagnostics } = spawnDaemon(directory, 'events');
  t.after(() => child.kill('SIGKILL'));
  // The file of the socket is there a moment before it takes connections.
  await once(child, 'message', { signal: AbortSignal.timeout(5000) });
  const say = async (...said: Said) => {
    child.send(said);
    const [{ committed }] = (await once(child, 'message')) as [Committed];
    return committed;
  };
  const read = async (query: object = {}) => {
    const answer = await client(directory, {
      command: 'events',
      tail: 1,
      ...query,
    }).line();
    return answer as { data: Entry[]; waitedMs?: number; connection: string };
  };
  while ((await read()).connection !== 'open') await delay(10);
  const last = async () => (await read()).data[0]!.sequence;
  const wait = (after: number) => {
    const query = { command: 'events', after, tail: 1, waitMs: 25000 };
    const { socket, line } = client(directory, query);
    return { socket, answer: line() };
  };

  const took: number[] = [];
  for (let n = 0; n < 20; n++) {
    const waiting = wait(await last()).answer;
    await delay(n ? 10 : 400);
    // Another command does not wait for it.
    assert.equal((await rpc(directory, { command: 'status' })).ok, true);
    const received = waiting.then((answer) => ({
      answer,
      at: performance.timeOrigin + performance.now(),
    }));
    const committed = await say({ event: 'chats.update', value: [] });
    const { answer, at } = await received;
    assert.equal(answer.data[0].kind, 'chats.update');
    assert.ok(answer.waitedMs >= 0 && answer.waitedMs < 20000);
    took.push(at - committed);
  }
  took.sort((a, b) => a - b);
  t.diagnostic(
    `from the commit to the answer: median ${took[10]!.toFixed(2)} ms, longest ${took.at(-1)!.toFixed(2)} ms`,
  );
  assert.ok(took[10]! < 100, `${took[10]} ms`);

  // The time it waited on purpose is told apart from the time it took.
  for (const origin of ['runtime', 'daemon']) {
    const { records } = queryObservability(directory, {
      action: 'events',
      origin,
      limit: 500,
    });
    const waited = (
      records as unknown as { waitedMs?: number; durationMs: number }[]
    ).filter(({ waitedMs = 0 }) => waitedMs >= 300);
    assert.ok(waited.length, origin);
    for (const { waitedMs, durationMs } of waited)
      assert.ok(durationMs < waitedMs! / 2, `${origin}: ${durationMs} ms`);
  }

  const after = await last();
  const open = Array.from({ length: MAX_EVENT_WAITS }, () => wait(after));
  /** Why one more is refused; without a reason, it waits with the others. */
  const refused = async () => {
    const one = wait(after);
    const answer = await Promise.race([one.answer, delay(100)]);
    if (!answer) open.push(one);
    return answer?.details.reason as string | undefined;
  };
  assert.equal(await refused(), 'too-many-event-waits');
  const leaving = open.shift()!;
  const gone = assert.rejects(leaving.answer);
  leaving.socket.destroy();
  await gone;
  while (await refused()) await delay(10);

  const stopping = performance.now();
  child.kill('SIGTERM');
  for (const { ok, data } of await Promise.all(
    open.map(({ answer }) => answer),
  ))
    assert.deepEqual([ok, data], [true, []]);
  assert.deepEqual(await exited, [0, null], diagnostics());
  assert.ok(performance.now() - stopping < 5000);
});
