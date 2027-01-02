import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import type { Socket } from 'node:net';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { initAuthCreds } from 'baileys';
import type { Call } from 'baileys-voip';
import {
  BLOCK_BYTES,
  BLOCK_MS,
  callSounds,
  MAX_BLOCKS,
  PATIENCE_MS,
  SETTLES,
} from '../src/call-sound.js';
import { socketPath } from '../src/paths.js';
import type { Command } from '../src/protocol.js';
import { rpc } from '../src/rpc.js';
import type { CallView } from '../src/store-calls.js';
import { loudest } from './call-loopback.js';
import type { PhoneOrder } from './fixtures/calls-runtime.js';
import { eventually, runProbe, stored, tempDir } from './helpers.js';

/** A block whose samples all have this value, so that a wrong cut shows. */
const block = (value: number) =>
  Buffer.from(Int16Array.from({ length: BLOCK_BYTES / 2 }, () => value).buffer);
const valueOf = (samples: Int16Array) => {
  assert.equal(samples.length, BLOCK_BYTES / 2);
  assert.ok(samples.every((sample) => sample === samples[0]));
  return samples[0]!;
};
const valuesIn = (bytes: Buffer) => {
  assert.equal(bytes.length % BLOCK_BYTES, 0);
  return Array.from({ length: bytes.length / BLOCK_BYTES }, (_, at) => {
    const from = at * BLOCK_BYTES;
    const sound = Buffer.from(bytes.subarray(from, from + BLOCK_BYTES));
    return valueOf(new Int16Array(sound.buffer, sound.byteOffset, 960));
  });
};

/** The sound of an invented call, with a time that passes only when told. */
async function invented(t: TestContext, status = 'active') {
  let now = 1000;
  let signs = 0;
  let failures = 0;
  const timers = new Set<{ callback: () => void; at: number }>();
  const sounds = callSounds({
    now: () => now,
    sign: () => void signs++,
    clock: {
      schedule(callback, delay) {
        const timer = { callback, at: now + delay };
        timers.add(timer);
        return () => void timers.delete(timer);
      },
    },
  });
  /** What the engine was given. */
  const given: number[] = [];
  const told: boolean[] = [];
  const engine = {
    isBroken: false,
    status,
    speaks: new Readable({ read() {} }),
  };
  const call = Object.assign(new EventEmitter(), {
    get status() {
      return engine.status;
    },
    receiver: { subscribe: () => engine.speaks },
    subscribe: (player: { subscribe(sink: object): void }) =>
      player.subscribe({
        ready: () => engine.status === 'active',
        writeFrame(samples: Int16Array) {
          if (engine.isBroken) throw new Error('Fictional fault');
          given.push(valueOf(samples));
        },
      }),
    setMuted: async (value: boolean) => void told.push(value),
  });
  const sound = sounds.of('CALL');
  sound.attach(call as unknown as Call, () => void failures++);
  const server = createServer({ pauseOnConnect: true });
  const path = join(tempDir(t), 's');
  server.listen(path);
  await once(server, 'listening');
  const sockets: Socket[] = [];
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    server.close();
  });
  return {
    sounds,
    sound,
    given,
    told,
    engine,
    call,
    signs: () => signs,
    failures: () => failures,
    pass(ms: number) {
      for (const end = now + ms; now < end;) {
        now++;
        for (const timer of [...timers])
          if (timer.at <= now && timers.delete(timer)) timer.callback();
      }
    },
    /** A client on a real socket, joined to the sound. */
    async client(early = Buffer.alloc(0)) {
      const accepted = once(server, 'connection') as Promise<[Socket]>;
      const own = connect(path);
      const [theirs] = await accepted;
      sockets.push(own, theirs);
      const closed = sound.join(theirs, early);
      return { own, theirs, closed };
    },
  };
}

test('blocks that come in any cut reach the engine whole and in order', async (t) => {
  const f = await invented(t);
  f.given.length = 0;
  const all = Buffer.concat([1, 2, 3, 4, 5, 6].map(block));
  // The first came with the request, and not even to the end of a sample.
  const { own } = await f.client(all.subarray(0, 2501));
  let at = 2501;
  for (const size of [1, 1919, 77, 3000, all.length]) {
    const before = f.signs();
    own.write(all.subarray(at, (at += size)));
    await eventually(() => f.signs() > before);
    f.pass(BLOCK_MS);
  }
  assert.deepEqual(f.given.filter(Boolean), [1, 2, 3, 4, 5, 6]);
});

test('sound that comes late or too much is thrown away, and its delay does not stay', async (t) => {
  const f = await invented(t);
  f.pass(BLOCK_MS);
  f.given.length = 0;
  const { own } = await f.client();
  const send = async (...values: number[]) => {
    const before = f.signs();
    own.write(Buffer.concat(values.map(block)));
    await eventually(() => f.signs() > before);
  };
  // At once, the newest ones, and never more than three ahead of the clock.
  f.pass(PATIENCE_MS);
  f.given.length = 0;
  await send(1, 2, 3, 4, 5, 6, 7);
  assert.ok(f.given.length >= MAX_BLOCKS - 1 && f.given.length <= MAX_BLOCKS);
  assert.deepEqual(f.given, [5, 6, 7].slice(-f.given.length));
  f.pass(20);
  await send(8);
  assert.ok(!f.given.includes(8));
  // Then one each 60 ms. What was ahead is made up for, a block at a time.
  let sent = 0;
  f.given.length = 0;
  for (; sent < 4 * SETTLES; sent++) {
    f.pass(BLOCK_MS);
    await send(100 + sent);
  }
  const lost = sent - f.given.length;
  assert.ok(lost >= 1 && lost <= MAX_BLOCKS, String(lost));
  // Nobody was given silence while the sound came.
  assert.ok(!f.given.includes(0));
  assert.deepEqual(f.given.slice(-20), [
    ...Array.from({ length: 20 }, (_, n) => 100 + sent - 20 + n),
  ]);
});

test('without sound of the client the engine gets silence, also before one comes', async (t) => {
  const f = await invented(t, 'ringing');
  const { own } = await f.client();
  own.write(block(1));
  await eventually(() => f.signs() > 1);
  f.pass(1000);
  // Nobody listens yet, and it would be old by then.
  assert.deepEqual(f.given, []);
  f.engine.status = 'active';
  f.call.emit('active');
  f.pass(10 * BLOCK_MS);
  assert.deepEqual(f.given, Array(11).fill(0));
  own.write(block(2));
  await eventually(() => f.given.includes(2));
  f.given.length = 0;
  // A short wait is not silence yet.
  f.pass(BLOCK_MS);
  assert.deepEqual(f.given, []);
  f.pass(PATIENCE_MS + 10 * BLOCK_MS);
  assert.ok(f.given.length >= 10);
  f.sounds.close('CALL');
  f.given.length = 0;
  f.pass(1000);
  assert.deepEqual(f.given, []);
});

test('a client that stops reading gets whole blocks, and the last ones, when it is back', async (t) => {
  const f = await invented(t);
  const { own, theirs } = await f.client();
  own.pause();
  // In the pieces of the engine.
  for (let value = 1; value <= 2000; value++) {
    const whole = block(value);
    for (let at = 0; at < BLOCK_BYTES; at += 640)
      f.engine.speaks.push(whole.subarray(at, at + 640));
  }
  await eventually(() => f.engine.speaks.readableLength === 0);
  assert.ok(theirs.writableLength <= BLOCK_BYTES);
  const read: Buffer[] = [];
  own.on('data', (bytes: Buffer) => read.push(bytes)).resume();
  const values = () => {
    const all = Buffer.concat(read);
    return all.length % BLOCK_BYTES ? [] : valuesIn(all);
  };
  await eventually(() => values().includes(2000));
  const all = values();
  assert.ok(all.length < 1000);
  assert.deepEqual(all.slice(-2), [1999, 2000]);
  assert.deepEqual(
    all,
    [...all].sort((one, other) => one - other),
  );
});

test('a new connection takes the sound, and the end of the call closes it', async (t) => {
  const f = await invented(t);
  const first = await f.client();
  const second = await f.client();
  first.own.resume();
  await once(first.own, 'end');
  await first.closed;
  const before = f.signs();
  second.own.write(block(7));
  await eventually(() => f.given.includes(7));
  assert.ok(f.signs() > before);
  // Who still sends sees the end, and not an error.
  const errors: unknown[] = [];
  second.own.on('error', (error) => errors.push(error));
  second.own.resume();
  second.own.write(Buffer.concat([block(8), block(8)]));
  f.sounds.close('CALL');
  await once(second.own, 'end');
  await second.closed;
  assert.deepEqual(errors, []);
  const late = await f.client();
  late.own.resume();
  await once(late.own, 'end');
});

test('a call that becomes active after it was given up gets no sound', async (t) => {
  const f = await invented(t, 'connecting');
  await f.sound.mute(true);
  f.sounds.close('CALL');
  f.engine.status = 'active';
  f.call.emit('active');
  f.pass(1000);
  assert.deepEqual([f.given, f.told], [[], []]);
});

test('a fault of the engine with the sound ends the call, and is not thrown', async (t) => {
  const f = await invented(t);
  f.engine.isBroken = true;
  const { own } = await f.client();
  own.write(block(1));
  await eventually(() => f.failures() > 0);
});

test('muted, silence goes whatever the client sends, and the last word is told', async (t) => {
  const f = await invented(t);
  const { own } = await f.client();
  await Promise.all([true, false, true].map((value) => f.sound.mute(value)));
  assert.equal(f.told.at(-1), true);
  f.given.length = 0;
  f.pass(BLOCK_MS);
  own.write(block(9));
  await eventually(() => f.signs() > 1);
  f.pass(1000);
  assert.ok(f.given.length > 10 && !f.given.includes(9));
  await f.sound.mute(false);
  own.write(block(10));
  await eventually(() => f.given.includes(10));
  assert.equal(f.told.at(-1), false);
});

const me = '900000000000102@lid';
const other = '900000000000101@lid';

/** A daemon of who is called, and the phone of who calls, in a process of their own. */
async function daemon(t: TestContext, nodeOptions: string[] = []) {
  const directory = tempDir(t);
  stored(directory, (store) => {
    const creds = initAuthCreds();
    creds.me = {
      id: '12025550102:1@s.whatsapp.net',
      lid: me.replace('@', ':1@'),
    };
    store.set('auth', 'creds', creds);
    store.observeChat({ id: other, conversationTimestamp: 1_700_000_000 });
  });
  const child = spawn(
    process.execPath,
    [
      ...nodeOptions,
      '--import',
      './dist/test/fixtures/runtime-hooks.js?runtime=calls',
      'dist/src/daemon.js',
      '--data-dir',
      directory,
      '--offline',
    ],
    { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] },
  );
  let stderr = '';
  child.stderr!.on('data', (text) => (stderr += String(text)));
  t.after(async () => {
    if (child.exitCode !== null) return;
    const exited = once(child, 'exit');
    child.kill('SIGTERM');
    await exited;
  });
  const path = socketPath(directory);
  await eventually(() => existsSync(path) && stderr.includes('"ready"'));
  let orders = 0;
  const ask = async <T>(command: object) =>
    (await rpc(directory, command as Command)) as {
      ok: boolean;
      data: T;
      details?: { reason?: string };
    };
  /** A client that takes calls, until it leaves. */
  const wait = connect(path).on('error', () => {});
  wait.write(
    `${JSON.stringify({ id: 'w', command: 'events', after: 1e9, waitMs: 60_000, takesCalls: true })}\n`,
  );
  t.after(() => wait.destroy());
  // Asked later and answered: the wait is there.
  await ask({ command: 'status' });
  /** When the sound of the other side began or stopped being loud there. */
  const changes: { at: number; loud: boolean }[] = [];
  child.on('message', (message: { changed?: (typeof changes)[0] }) => {
    if (message.changed) changes.push(message.changed);
  });
  const call = async () =>
    (await ask<CallView[]>({ command: 'calls', limit: 1, offset: 0 })).data[0];
  return {
    directory,
    child,
    ask,
    call,
    changes,
    stderr: () => stderr,
    phone<T>(what: PhoneOrder): Promise<T> {
      const order = ++orders;
      return new Promise((resolve, reject) => {
        const hear = (said: { done?: number; result: T; error?: string }) => {
          if (said.done !== order) return;
          child.off('message', hear);
          if (said.error === undefined) resolve(said.result);
          else reject(new Error(said.error));
        };
        child.on('message', hear);
        child.send({ order, what });
      });
    },
    async until(state: string): Promise<CallView> {
      await eventually(async () => (await call())?.state === state);
      return (await call())!;
    },
    audio: (callId: string) => audioClient(path, callId),
  };
}

/** As an app would: the line, sound right behind it, and the microphone without a pause. */
function audioClient(path: string, callId: string) {
  const socket = connect(path);
  socket.on('error', () => {});
  const heard: Buffer[] = [];
  let answer: Record<string, unknown> | undefined;
  let held = Buffer.alloc(0);
  socket.on('data', (bytes: Buffer) => {
    if (answer) return void heard.push(bytes);
    held = Buffer.concat([held, bytes]);
    const end = held.indexOf(10);
    if (end < 0) return;
    answer = JSON.parse(held.toString('utf8', 0, end));
    heard.push(held.subarray(end + 1));
  });
  let sample = 0;
  let hertz = 440;
  const tone = () => {
    const sound = Buffer.alloc(BLOCK_BYTES);
    for (let at = 0; at < BLOCK_BYTES; at += 2)
      sound.writeInt16LE(
        Math.round(
          10_000 * Math.sin((2 * Math.PI * hertz * sample++) / 16_000),
        ),
        at,
      );
    return sound;
  };
  const line = JSON.stringify({ id: 'a', command: 'call-audio', callId });
  socket.write(Buffer.concat([Buffer.from(`${line}\n`), tone()]));
  const microphone = setInterval(() => socket.write(tone()), BLOCK_MS);
  const closed = new Promise<void>((resolve) =>
    socket.once('close', () => {
      clearInterval(microphone);
      resolve();
    }),
  );
  return {
    socket,
    closed,
    heard,
    speak: (next: number) => (hertz = next),
    async answer() {
      await eventually(() => answer);
      return answer!;
    },
    /** The frequency of what comes from here on. */
    async hear() {
      heard.length = 0;
      await eventually(() => Buffer.concat(heard).length > 2 * 16_000 + 9000);
      const bytes = Buffer.concat(heard).subarray(0, 32_000);
      return loudest(
        Array.from({ length: bytes.length / 2 }, (_, at) =>
          bytes.readInt16LE(at * 2),
        ),
      );
    },
  };
}

test('over the socket, a client hears and is heard, mutes, comes back and hangs up', async (t) => {
  const f = await daemon(t);
  await f.phone('place');
  const { id } = await f.until('ringing');
  // Before the answer, so that nobody answers without sound.
  const first = f.audio(id);
  const { ok, data } = (await first.answer()) as {
    ok: boolean;
    data: { call: CallView; muted: boolean };
  };
  assert.deepEqual([ok, data.call.state, data.muted], [true, 'ringing', false]);
  await f.ask({ command: 'call-answer', callId: id });
  await f.until('active');
  assert.deepEqual(
    await Promise.all([first.hear(), f.phone('hear')]),
    [1000, 440],
  );

  const mute = (value: boolean) =>
    f.ask<{ muted: boolean }>({ command: 'call-mute', callId: id, value });
  const before = await f.phone<string[]>('stanzas');
  assert.equal((await mute(true)).data.muted, true);
  await eventually(() => f.changes.at(-1)?.loud === false);
  const tags = await f.phone<string[]>('stanzas');
  assert.deepEqual(tags.slice(before.length), ['mute_v2']);
  // What was on its way is over.
  await first.hear();
  const changes = f.changes.length;
  // The voice still comes, and nobody hears it. The other side is still heard.
  assert.equal(await first.hear(), 1000);
  assert.equal(f.changes.length, changes);

  // Another connection takes the place, and is told that it is muted.
  const second = f.audio(id);
  second.speak(600);
  assert.partialDeepStrictEqual(await second.answer(), {
    data: { muted: true },
  });
  await first.closed;
  await mute(false);
  await eventually(() => f.changes.at(-1)?.loud === true);
  assert.deepEqual(
    await Promise.all([second.hear(), f.phone('hear')]),
    [1000, 600],
  );

  await f.phone('hangup');
  await second.closed;
  await f.until('ended');
  for (const command of ['call-audio', 'call-mute'])
    assert.equal(
      (await f.ask({ command, callId: id, value: true })).details?.reason,
      'call-not-in-progress',
    );
});

test('a client that floods, or stops reading, holds no other request and no memory', async (t) => {
  const f = await daemon(t, ['--expose-gc']);
  await f.phone('place');
  const { id } = await f.until('ringing');
  const client = f.audio(id);
  await client.answer();
  await f.ask({ command: 'call-answer', callId: id });
  await f.until('active');
  await client.hear();
  type Memory = { heapUsed: number; external: number };
  const held = async () => {
    const { heapUsed, external } = await f.phone<Memory>('memory');
    return (heapUsed + external) / 2 ** 20;
  };
  const before = await held();
  // It reads nothing, and sends as fast as the socket takes it.
  client.socket.pause();
  let isOver = false;
  const loud = block(5000);
  const flood = (async () => {
    while (!isOver)
      if (!client.socket.write(Buffer.concat(Array(30).fill(loud))))
        await once(client.socket, 'drain');
  })();
  const times: number[] = [];
  for (let n = 0; n < 60; n++) {
    const started = performance.now();
    assert.equal(
      (await f.ask({ command: 'chats', limit: 1, offset: 0 })).ok,
      true,
    );
    times.push(performance.now() - started);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const grown = (await held()) - before;
  isOver = true;
  client.socket.resume();
  await flood;
  times.sort((one, next) => one - next);
  t.diagnostic(
    `requests: p50 ${times[30]!.toFixed(1)} ms, p95 ${times[57]!.toFixed(1)}; memory ${grown.toFixed(1)} MB`,
  );
  assert.ok(times[30]! < 100, `p50 ${times[30]}`);
  assert.ok(grown < 10, `${grown} MB`);
  // The call goes on, and the sound is in its place.
  assert.equal((await f.call())!.state, 'active');
  await client.hear();
  assert.equal(await client.hear(), 1000);
});

test('a runtime that stops ends the sound, and nothing of it is written', async (t) => {
  const f = await daemon(t);
  await f.phone('place');
  const { id } = await f.until('ringing');
  const client = f.audio(id);
  await client.answer();
  await f.ask({ command: 'call-answer', callId: id });
  await f.until('active');
  const stop = f.ask({ command: 'stop' });
  // A runtime that stops ends the connection of the sound, and does not wait for it.
  await client.closed;
  assert.equal((await stop).ok, true);
  await once(f.child, 'exit');
  const names = (
    readdirSync(f.directory, { recursive: true }) as string[]
  ).filter((name) => /\.(jsonl|log|sqlite.*)$/.test(name));
  assert.ok(names.length);
  const tone = Buffer.alloc(8);
  for (let at = 0; at < 4; at++)
    tone.writeInt16LE(
      Math.round(10_000 * Math.sin((2 * Math.PI * 440 * at) / 16_000)),
      at * 2,
    );
  for (const name of names)
    assert.ok(!readFileSync(join(f.directory, name)).includes(tone));
});

test('the sound of a call is only for the socket', async (t) => {
  const [answer] = await runProbe(tempDir(t), [
    { id: '1', command: 'call-audio', callId: 'CALL' },
  ]);
  assert.partialDeepStrictEqual(answer, {
    ok: false,
    code: 'INVALID_ARGUMENT',
  });
});
