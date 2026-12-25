import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { proto } from 'baileys';
import type {
  AuthenticationCreds,
  BaileysEventMap,
  WAMessage,
  WASocket,
} from 'baileys';
import { HANDSHAKE_TIMEOUT_MS } from '../src/health.js';
import type { RecoveryClock } from '../src/health.js';
import { createRuntime } from '../src/runtime.js';
import { formatResponse } from '../src/response.js';
import { object } from '../src/protocol.js';
import { encode, Store } from '../src/store.js';
import type { VersionResolution, VersionResolver } from '../src/wa-version.js';
import type { RequestRecord } from '../src/store.js';

type SocketOptions = Parameters<
  NonNullable<Parameters<typeof createRuntime>[1]>
>[0];

process.umask(0o077);
const temporary = () => mkdtempSync(join(tmpdir(), 'recovery-'));
const pn = '12025550101@s.whatsapp.net';
const lid = '123450001@lid';
const me = '12025550199:1@s.whatsapp.net';

class Clock implements RecoveryClock {
  time = 1700000000000;
  tasks: { callback: () => void; delay: number; cancelled: boolean }[] = [];
  now = () => this.time;
  schedule(callback: () => void, delay: number) {
    const task = { callback, delay, cancelled: false };
    this.tasks.push(task);
    return () => {
      task.cancelled = true;
    };
  }
  pending() {
    return this.tasks.filter((task) => !task.cancelled);
  }
  /** Pending timers other than the connecting-phase handshake watchdog. */
  retries() {
    return this.pending().filter((task) => task.delay !== HANDSHAKE_TIMEOUT_MS);
  }
  watchdogs() {
    return this.pending().filter((task) => task.delay === HANDSHAKE_TIMEOUT_MS);
  }
  async tick() {
    assert.equal(this.pending().length, 1, 'exactly one retry timer');
    const task = this.pending()[0]!;
    this.time += task.delay;
    task.cancelled = true;
    task.callback();
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

function fixture(
  directory = temporary(),
  factoryError?: unknown,
  lifecycle?: (record: Record<string, unknown>) => void,
  resolveVersion?: VersionResolver,
) {
  const clock = new Clock();
  const sockets: {
    events: EventEmitter;
    config: SocketOptions;
    ws: EventEmitter & { isClosed: boolean };
    active: boolean;
    ends: number;
  }[] = [];
  let creations = 0;
  let endWait: Promise<void> | undefined;
  let endError = false;
  let sendWait: Promise<void> | undefined;
  let sends = 0;
  let pairing = 0;
  const runtime = createRuntime(
    {
      dataDir: directory,
      connect: true,
      ...(lifecycle ? { lifecycle } : {}),
      ...(resolveVersion ? { resolveVersion } : {}),
    },
    (config) => {
      creations++;
      assert.ok(
        !sockets.some((socket) => socket.active),
        'no overlapping live sockets',
      );
      if (factoryError) throw factoryError;
      const events = new EventEmitter();
      const ws = Object.assign(new EventEmitter(), { isClosed: false });
      events.on('creds.update', (update) => {
        Object.assign(config.auth!.creds, update);
      });
      const entry = { events, config, ws, active: true, ends: 0 };
      sockets.push(entry);
      // The only assertion is at the deliberately partial, injected SDK boundary.
      return {
        ev: events,
        ws,
        end: async () => {
          entry.ends++;
          await endWait;
          if (endError) throw new Error('PRIVATE_END_ERROR');
          entry.active = false;
          ws.isClosed = true;
          ws.emit('close');
          events.emit('connection.update', { connection: 'close' });
        },
        requestPairingCode: async () => {
          pairing++;
          return 'FICTIONAL_CODE';
        },
        sendMessage: async (
          _jid: string,
          _body: unknown,
          options: { messageId: string },
        ) => {
          sends++;
          const intent = (await runtime.execute({
            command: 'request',
            key: 'uncertain',
          })) as RequestRecord;
          assert.equal(intent.messageId, options.messageId);
          assert.equal(intent.attempt, 'uncertain');
          await sendWait;
          throw new Error('PRIVATE_SEND_ERROR');
        },
      } as unknown as WASocket;
    },
    clock,
  );
  const latest = () => sockets.at(-1)!;
  const emit = <K extends keyof BaileysEventMap>(
    name: K,
    value: BaileysEventMap[K],
  ) => {
    latest().events.emit(name, value);
  };
  const drop = (code?: number) => {
    latest().active = false;
    latest().ws.isClosed = true;
    latest().ws.emit('close');
    emit('connection.update', {
      connection: 'close',
      lastDisconnect: {
        error: Object.assign(new Error('PRIVATE_DISCONNECT_ERROR'), {
          output: { statusCode: code },
          data: { secret: 'PRIVATE_ERROR_DATA' },
        }),
        date: new Date(clock.time),
      },
    });
  };
  const link = () =>
    emit('creds.update', {
      registered: false,
      me: { id: me },
      account: {
        details: Buffer.from('FICTIONAL_PRIVATE_IDENTITY'),
        deviceSignature: Buffer.from('FICTIONAL_PRIVATE_SIGNATURE'),
      },
    });
  return {
    runtime,
    clock,
    sockets,
    latest,
    emit,
    drop,
    link,
    directory,
    counts: () => ({ creations, sends, pairing }),
    waitEnd(value: Promise<void> | undefined) {
      endWait = value;
    },
    failEnd(value: boolean) {
      endError = value;
    },
    waitSend(value: Promise<void>) {
      sendWait = value;
    },
  };
}

const gate = () => {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
};

const socketSource = readFileSync(
  new URL(import.meta.resolve('baileys/lib/Socket/socket.js')),
  'utf8',
);

function installedEnd(
  events: EventEmitter,
  ws: Pick<WASocket['ws'], 'isClosed' | 'isClosing' | 'close'> & {
    removeAllListeners(event: string): unknown;
  },
  handlers: (() => Promise<void>)[] = [],
): WASocket['end'] {
  const start = socketSource.indexOf('    const end = async (error) => {');
  const finish = socketSource.indexOf('    const waitForSocketOpen', start);
  assert.ok(start > 0 && finish > start);
  return runInNewContext(
    `(() => {
    let closed = false; let destroying = false; let closingPromise;
    let keepAliveReq; let qrTimer; let refreshPairingQR; let status = 'open';
    const connectionEndHandlers = [];
    const runHandlers = async (list, error) => {
      for (const handler of list) {
        try { await handler(error); } catch {}
      }
    };
    ${socketSource.slice(start, finish)}
    return end;
  })()`,
    {
      ws,
      // 7.2.0 lifecycle hooks that are inert with the default autoConnect.
      cancelReconnect() {},
      stopOfflineCatchUp() {},
      settleConnect() {},
      Boom: Error,
      DisconnectReason: { connectionClosed: 428 },
      ev: {
        emit: events.emit.bind(events),
        removeAllListeners: events.removeAllListeners.bind(events),
        destroy() {},
      },
      logger: { trace() {}, info() {}, error() {} },
      signalRepository: { close() {} },
      socketEndHandlers: handlers,
      clearInterval() {},
      clearTimeout() {},
    },
  ) as WASocket['end'];
}

function installedCredentialListener(
  events: EventEmitter,
  creds: AuthenticationCreds,
): void {
  const start = socketSource.indexOf("    ev.on('creds.update', update => {");
  const finish = socketSource.indexOf(
    '    const updateServerTimeOffset',
    start,
  );
  assert.ok(start > 0 && finish > start);
  runInNewContext(socketSource.slice(start, finish), {
    ev: events,
    creds,
    logger: { debug() {}, warn() {} },
    sendNode: async () => {},
  });
}

const incoming: WAMessage = {
  key: { id: 'INCOMING', remoteJid: pn, fromMe: false },
  messageTimestamp: 1700000000,
  message: {
    conversation: 'Fictional incoming text',
    messageContextInfo: {
      messageSecret: Buffer.from('PRIVATE_MESSAGE_SECRET'),
    },
  },
};

test('runtime recovers after over an hour and 160 offline failures using the same linked session', async () => {
  const f = fixture();
  try {
    f.runtime.start();
    f.link();
    const auth = f.latest().config.auth!;
    await auth.keys.set({
      session: { fictional: Buffer.from('FICTIONAL_SIGNAL_KEY') },
    });
    const began = f.clock.time;
    for (let i = 0; i < 160; i++) {
      f.drop([408, 428, 503][i % 3]);
      const state = f.runtime.snapshot().recovery;
      assert.equal(state.state, 'waiting-retry');
      assert.equal(state.attempt, i + 1);
      const delay = Math.min(1000 * 2 ** Math.min(i, 5), 30000);
      assert.equal(state.nextRetryAt, f.clock.time + delay);
      assert.equal(f.clock.pending()[0]?.delay, delay);
      assert.deepEqual(
        await f.runtime.execute({ command: 'chats', limit: 10, offset: 0 }),
        [],
      );
      await f.clock.tick();
      assert.equal(f.runtime.snapshot().recovery.state, 'connecting');
      assert.notEqual(f.latest().config.auth?.creds, auth.creds);
      assert.deepEqual(f.latest().config.auth?.creds, auth.creds);
    }
    assert.ok(f.clock.time - began > 3600000);
    f.emit('connection.update', {
      connection: 'open',
      receivedPendingNotifications: true,
    });
    assert.deepEqual(f.runtime.snapshot().recovery, {
      state: 'open',
      reason: null,
      code: null,
      attempt: 0,
      nextRetryAt: null,
      since: f.clock.time,
    });
    assert.equal(f.runtime.snapshot().receiveContinuity.status, 'unproven');
    assert.equal(f.runtime.snapshot().coverage, 'partial');
    assert.equal(f.runtime.snapshot().appState, 'unknown');
    assert.deepEqual(
      await f.latest().config.auth!.keys.get('session', ['fictional']),
      { fictional: Buffer.from('FICTIONAL_SIGNAL_KEY') },
    );
    const ids: string[] = [];
    for await (const id of f.latest().config.auth!.keys.listIds!('session'))
      ids.push(id);
    assert.deepEqual(ids, ['fictional']);
    assert.deepEqual(f.counts(), { creations: 161, sends: 0, pairing: 0 });
    assert.equal(f.clock.pending().length, 0);
  } finally {
    await f.runtime.close();
  }
});

test('a socket stalled after a 503 retry is ended by the handshake watchdog and retried with backoff', async () => {
  const lines: Record<string, unknown>[] = [];
  const f = fixture(undefined, undefined, (record) => lines.push(record));
  const created = f.clock.time;
  try {
    assert.equal(f.runtime.snapshot().recovery.since, created);
    f.clock.time += 5_000;
    f.runtime.start();
    assert.deepEqual(f.runtime.snapshot().recovery, {
      state: 'connecting',
      reason: 'startup',
      code: null,
      attempt: 0,
      nextRetryAt: null,
      since: created + 5_000,
    });
    // The initial connect is bounded too.
    assert.equal(f.clock.watchdogs().length, 1);
    await f.clock.tick();
    const initial = f.sockets[0]!;
    assert.equal(initial.ends, 1, 'the stalled socket is ended');
    assert.equal(initial.active, false);
    assert.deepEqual(f.runtime.snapshot().recovery, {
      state: 'waiting-retry',
      reason: 'handshake-timeout',
      code: null,
      attempt: 1,
      nextRetryAt: f.clock.time + 1_000,
      since: f.clock.time,
    });
    assert.equal(
      f.runtime.snapshot().receiveContinuity.lastInterruption?.reason,
      'connection-closed',
    );
    // end() emitted close; neither it nor a late open owns recovery again.
    const waiting = f.runtime.snapshot();
    initial.events.emit('connection.update', { connection: 'open' });
    assert.deepEqual(f.runtime.snapshot(), waiting);
    await f.clock.tick();
    assert.equal(f.counts().creations, 2);
    f.drop(503);
    assert.equal(f.runtime.snapshot().recovery.attempt, 2);
    await f.clock.tick();
    const retried = f.clock.time;
    assert.deepEqual(f.runtime.snapshot().recovery, {
      state: 'connecting',
      reason: 'service-unavailable',
      code: 503,
      attempt: 2,
      nextRetryAt: null,
      since: retried,
    });
    assert.equal(f.counts().creations, 3);
    // The replacement socket never reports open or close.
    assert.equal(f.clock.watchdogs().length, 1);
    assert.equal(f.clock.retries().length, 0);
    assert.equal(f.clock.pending()[0]!.delay, HANDSHAKE_TIMEOUT_MS);
    await f.clock.tick();
    assert.equal(f.clock.time, retried + HANDSHAKE_TIMEOUT_MS);
    assert.deepEqual(f.runtime.snapshot().recovery, {
      state: 'waiting-retry',
      reason: 'handshake-timeout',
      code: null,
      attempt: 3,
      nextRetryAt: f.clock.time + 4_000,
      since: f.clock.time,
    });
    assert.equal(f.runtime.snapshot().connection, 'close');
    assert.deepEqual(lines.at(-1), {
      level: 'lifecycle',
      event: 'connection',
      state: 'close',
      recovery: 'waiting-retry',
      reason: 'handshake-timeout',
      disconnectCode: null,
      attempt: 3,
    });
    await f.clock.tick();
    assert.equal(f.counts().creations, 4);
    assert.equal(f.runtime.snapshot().recovery.reason, 'handshake-timeout');
    assert.equal(f.runtime.snapshot().recovery.state, 'connecting');
    f.emit('connection.update', { connection: 'open' });
    assert.deepEqual(f.runtime.snapshot().recovery, {
      state: 'open',
      reason: null,
      code: null,
      attempt: 0,
      nextRetryAt: null,
      since: f.clock.time,
    });
    assert.equal(f.clock.pending().length, 0);
    assert.doesNotMatch(encode(lines), /PRIVATE_|Handshake timed out/);
  } finally {
    await f.runtime.close();
  }
});

test('open, close or a pairing QR before the deadline cancels the handshake watchdog', async () => {
  for (const outcome of ['open', 'close', 'qr'] as const) {
    const f = fixture();
    try {
      f.runtime.start();
      const watchdog = f.clock.watchdogs()[0]!;
      // The SDK's own initial "connecting" update clears qr but is not progress.
      f.latest().events.emit('connection.update', {
        connection: 'connecting',
        qr: undefined,
      });
      assert.equal(f.clock.watchdogs().length, 1);
      if (outcome === 'open')
        f.emit('connection.update', { connection: 'open' });
      else if (outcome === 'close') f.drop(503);
      else f.emit('connection.update', { qr: 'FICTIONAL_QR' });
      assert.equal(watchdog.cancelled, true, outcome);
      assert.equal(f.clock.watchdogs().length, 0);
      const snapshot = f.runtime.snapshot();
      f.clock.time += HANDSHAKE_TIMEOUT_MS;
      watchdog.callback(); // Simulate an already queued, cancelled callback.
      assert.deepEqual(f.runtime.snapshot(), snapshot);
      assert.equal(f.latest().ends, 0);
      assert.equal(f.counts().creations, 1);
      assert.equal(
        f.runtime.snapshot().recovery.state,
        { open: 'open', close: 'waiting-retry', qr: 'connecting' }[outcome],
      );
    } finally {
      await f.runtime.close();
    }
  }
});

test('stop while connecting cancels the handshake watchdog', async () => {
  const f = fixture();
  f.runtime.start();
  const watchdog = f.clock.watchdogs()[0]!;
  f.clock.time += 1_000;
  await f.runtime.stop();
  assert.equal(watchdog.cancelled, true);
  const stopped = f.runtime.snapshot();
  assert.equal(stopped.recovery.state, 'stopping');
  assert.equal(stopped.recovery.since, f.clock.time);
  watchdog.callback();
  assert.deepEqual(f.runtime.snapshot(), stopped);
  assert.equal(f.clock.pending().length, 0);
  assert.equal(f.counts().creations, 1);
  await f.runtime.close();
});

test('a stale handshake watchdog never ends or times out a replacement socket', async () => {
  const f = fixture();
  try {
    f.runtime.start();
    const stale = f.clock.watchdogs()[0]!;
    f.clock.time += 10_000;
    await f.runtime.execute({ command: 'reconnect' });
    assert.equal(stale.cancelled, true);
    assert.equal(f.counts().creations, 2);
    const replacement = f.latest();
    const current = f.clock.watchdogs();
    assert.equal(current.length, 1);
    const snapshot = f.runtime.snapshot();
    assert.equal(snapshot.recovery.reason, 'manual-reconnect');
    assert.equal(snapshot.recovery.since, f.clock.time);
    f.clock.time += HANDSHAKE_TIMEOUT_MS;
    stale.callback();
    assert.deepEqual(f.runtime.snapshot(), snapshot);
    assert.equal(replacement.ends, 0);
    assert.equal(current[0]!.cancelled, false);
    // A watchdog armed during an automatic retry is replaced the same way.
    f.drop(428);
    const retryWatchdog = current[0]!;
    assert.equal(retryWatchdog.cancelled, true);
    await f.clock.tick();
    const next = f.clock.watchdogs();
    assert.equal(next.length, 1);
    retryWatchdog.callback();
    assert.equal(f.runtime.snapshot().recovery.state, 'connecting');
    assert.equal(f.latest().ends, 0);
    assert.equal(f.counts().creations, 3);
  } finally {
    await f.runtime.close();
  }
});

test('515 supports linked pairing restart and repeated restarts always wait, including brief opens', async () => {
  const f = fixture();
  try {
    f.runtime.start();
    f.link();
    for (let i = 0; i < 20; i++) {
      f.drop(515);
      assert.equal(f.runtime.snapshot().recovery.reason, 'restart-required');
      assert.ok(f.clock.pending()[0]!.delay >= 1000);
      await f.clock.tick();
      if (i >= 10) f.emit('connection.update', { connection: 'open' });
    }
    assert.deepEqual(f.counts(), { creations: 21, sends: 0, pairing: 0 });
    assert.equal(
      (
        (await f.runtime.execute({ command: 'status' })) as {
          hasLinkedCredentials: boolean;
        }
      ).hasLinkedCredentials,
      true,
    );
  } finally {
    await f.runtime.close();
  }
});

test('all rc14 terminal reasons and unknown errors stop retries with safe actionable current evidence', async () => {
  const cases = [
    [401, 'logged-out'],
    [403, 'forbidden'],
    [411, 'multidevice-mismatch'],
    [440, 'session-replaced'],
    [500, 'bad-session'],
    [405, 'client-version-rejected'],
    [499, 'unknown-disconnect'],
    [undefined, 'unknown-disconnect'],
  ] as const;
  for (const [code, reason] of cases) {
    const f = fixture();
    try {
      f.runtime.start();
      f.emit('chats.upsert', [{ id: pn, archived: true }]);
      f.drop(code);
      const snapshot = f.runtime.snapshot();
      assert.deepEqual(snapshot.recovery, {
        state: 'intervention-required',
        reason,
        code: code ?? null,
        attempt: 0,
        nextRetryAt: null,
        since: f.clock.time,
      });
      assert.equal(f.clock.pending().length, 0);
      assert.equal(
        (
          (await f.runtime.execute({ command: 'chat', jid: pn })) as {
            archived: boolean;
          }
        ).archived,
        true,
      );
      assert.ok(snapshot.issues.includes('connection-stopped-review-required'));
      const response = {
        ok: true,
        data: await f.runtime.execute({ command: 'status' }),
        ...snapshot,
      };
      const publicResult = formatResponse('status', response);
      assert.deepEqual(publicResult.recovery, snapshot.recovery);
      assert.deepEqual(
        publicResult.receiveContinuity,
        snapshot.receiveContinuity,
      );
      assert.doesNotMatch(
        encode(publicResult),
        /PRIVATE_|lastDisconnect|output|secret|stack/,
      );
      await f.runtime.execute({ command: 'reconnect' });
      f.emit('connection.update', { connection: 'open' });
      assert.equal(f.runtime.snapshot().recovery.state, 'open');
      assert.ok(
        f.runtime
          .snapshot()
          .issues.includes('connection-stopped-review-required'),
        'history is distinct from current recovery',
      );
    } finally {
      await f.runtime.close();
    }
  }
});

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
const stale: VersionResolution = { version: [2, 3000, 1000], source: 'live' };
const current: VersionResolution = { version: [2, 3000, 2000], source: 'live' };
const bundled: VersionResolution = {
  version: [2, 3000, 500],
  source: 'bundled',
};
/** Answers lookups in order, repeating the last; counts calls. */
const versions = (...answers: (VersionResolution | Error)[]) => {
  const state = { calls: 0 };
  const resolve: VersionResolver = async () => {
    const answer = answers[Math.min(state.calls++, answers.length - 1)]!;
    if (answer instanceof Error) throw answer;
    return answer;
  };
  return { state, resolve };
};
const announced = (f: ReturnType<typeof fixture>) => f.latest().config.version;

test('startup announces the version looked up from WhatsApp Web and reports it', async () => {
  const logs: Record<string, unknown>[] = [];
  const lookup = versions(current);
  const f = fixture(
    temporary(),
    undefined,
    (r) => logs.push(r),
    lookup.resolve,
  );
  try {
    f.runtime.start();
    assert.equal(
      f.counts().creations,
      0,
      'no socket before the lookup settles',
    );
    assert.equal(f.runtime.snapshot().recovery.reason, 'startup');
    await flush();
    assert.equal(f.counts().creations, 1);
    assert.deepEqual(announced(f), [2, 3000, 2000]);
    assert.deepEqual(
      (
        (await f.runtime.execute({ command: 'status' })) as {
          waVersion: unknown;
        }
      ).waVersion,
      { version: '2.3000.2000', source: 'live' },
    );
    assert.ok(
      logs.some(
        (r) =>
          r.event === 'wa-version' &&
          r.version === '2.3000.2000' &&
          r.source === 'live',
      ),
    );
  } finally {
    await f.runtime.close();
  }
});

test('without a resolver the SDK default version is used and status reports none', async () => {
  const f = fixture();
  try {
    f.runtime.start();
    assert.equal(f.counts().creations, 1);
    assert.equal(announced(f), undefined);
    assert.equal(
      (
        (await f.runtime.execute({ command: 'status' })) as {
          waVersion: unknown;
        }
      ).waVersion,
      null,
    );
  } finally {
    await f.runtime.close();
  }
});

test('405 with a newer advertised version retries once with it; a repeated rejection stops', async () => {
  const other: VersionResolution = { version: [2, 3000, 3000], source: 'live' };
  // Alternating answers must neither replace the retry's version nor allow a second version retry.
  const lookup = versions(stale, current, other);
  const f = fixture(temporary(), undefined, undefined, lookup.resolve);
  try {
    f.runtime.start();
    await flush();
    assert.deepEqual(announced(f), [2, 3000, 1000]);
    f.drop(405);
    assert.equal(f.runtime.snapshot().recovery.state, 'intervention-required');
    assert.equal(
      f.runtime.snapshot().recovery.reason,
      'client-version-rejected',
    );
    await flush();
    const waiting = f.runtime.snapshot();
    assert.equal(waiting.recovery.state, 'waiting-retry');
    assert.equal(waiting.recovery.reason, 'client-version-rejected');
    assert.equal(waiting.recovery.code, 405);
    assert.ok(
      !waiting.activeIssues.some(
        (i) => i.code === 'connection-stopped-review-required',
      ),
    );
    await f.clock.tick();
    assert.equal(f.counts().creations, 2);
    assert.deepEqual(announced(f), [2, 3000, 2000]);
    f.drop(405);
    await flush();
    assert.equal(lookup.state.calls, 2);
    assert.equal(f.runtime.snapshot().recovery.state, 'intervention-required');
    assert.equal(f.clock.retries().length, 0);
    assert.equal(f.counts().creations, 2);
  } finally {
    await f.runtime.close();
  }
});

test('405 when WhatsApp still advertises the rejected version stops without retrying', async () => {
  const lookup = versions(current);
  const f = fixture(temporary(), undefined, undefined, lookup.resolve);
  try {
    f.runtime.start();
    await flush();
    f.drop(405);
    await flush();
    assert.equal(lookup.state.calls, 2);
    assert.equal(f.runtime.snapshot().recovery.state, 'intervention-required');
    assert.equal(f.clock.retries().length, 0);
    assert.equal(f.counts().creations, 1);
  } finally {
    await f.runtime.close();
  }
});

test('a failed lookup keeps the last live version instead of the bundled constant', async () => {
  const lookup = versions(current, bundled, new Error('PRIVATE_LOOKUP_ERROR'));
  const f = fixture(temporary(), undefined, undefined, lookup.resolve);
  try {
    f.runtime.start();
    await flush();
    f.drop(428);
    await flush();
    await f.clock.tick();
    assert.deepEqual(announced(f), [2, 3000, 2000]);
    f.drop(428);
    await flush();
    await f.clock.tick();
    assert.equal(lookup.state.calls, 3);
    assert.deepEqual(announced(f), [2, 3000, 2000]);
  } finally {
    await f.runtime.close();
  }
});

test('a synchronously throwing resolver does not block later lookups', async () => {
  let calls = 0;
  const f = fixture(temporary(), undefined, undefined, () => {
    if (calls++ === 0) throw new Error('PRIVATE_LOOKUP_ERROR');
    return Promise.resolve(current);
  });
  try {
    f.runtime.start();
    await flush();
    assert.equal(announced(f), undefined);
    f.drop(428);
    await flush();
    await f.clock.tick();
    assert.equal(calls, 2);
    assert.deepEqual(announced(f), [2, 3000, 2000]);
  } finally {
    await f.runtime.close();
  }
});

test('a failed first lookup still connects with the bundled version', async () => {
  const f = fixture(
    temporary(),
    undefined,
    undefined,
    versions(bundled).resolve,
  );
  try {
    f.runtime.start();
    await flush();
    assert.equal(f.counts().creations, 1);
    assert.deepEqual(announced(f), [2, 3000, 500]);
  } finally {
    await f.runtime.close();
  }
});

test('stop or an explicit reconnect during the startup lookup keeps precedence', async () => {
  const pending = gate();
  const slow: VersionResolver = async () => {
    await pending.promise;
    return current;
  };
  const stopped = fixture(temporary(), undefined, undefined, slow);
  stopped.runtime.start();
  await stopped.runtime.close();
  pending.release();
  await flush();
  assert.equal(stopped.counts().creations, 0);

  const gate2 = gate();
  const f = fixture(temporary(), undefined, undefined, async () => {
    await gate2.promise;
    return current;
  });
  try {
    f.runtime.start();
    await f.runtime.execute({ command: 'reconnect' });
    assert.equal(f.counts().creations, 1);
    gate2.release();
    await flush();
    assert.equal(
      f.counts().creations,
      1,
      'the lookup never opens a second socket',
    );
  } finally {
    await f.runtime.close();
  }
});

test('stop during a 405 lookup does not schedule a retry', async () => {
  const pending = gate();
  let calls = 0;
  const f = fixture(temporary(), undefined, undefined, async () => {
    if (calls++ === 0) return stale;
    await pending.promise;
    return current;
  });
  f.runtime.start();
  await flush();
  f.drop(405);
  await f.runtime.close();
  pending.release();
  await flush();
  assert.equal(f.clock.retries().length, 0);
  assert.equal(f.counts().creations, 1);
});

test('duplicates and stale socket events cannot reschedule, persist credentials or reopen after stop', async () => {
  const f = fixture();
  f.runtime.start();
  const old = f.latest();
  f.drop(408);
  const snapshot = f.runtime.snapshot();
  for (const connection of ['close', 'open'] as const)
    old.events.emit('connection.update', { connection });
  old.events.emit('creds.update', { me: { id: 'STALE_ACCOUNT' } });
  old.events.emit('messages.upsert', { messages: [incoming], type: 'notify' });
  assert.deepEqual(f.runtime.snapshot(), snapshot);
  assert.throws(
    () =>
      old.config.auth!.keys.set({ session: { stale: Buffer.from('stale') } }),
    /no longer owns/,
  );
  await assert.rejects(
    old.config.auth!.keys.listIds!('session')[Symbol.asyncIterator]().next(),
    /no longer owns/,
  );
  await f.clock.tick();
  old.events.emit('connection.update', { connection: 'close' });
  assert.equal(f.clock.retries().length, 0);
  assert.equal(f.clock.watchdogs().length, 1, 'only the new socket is bounded');
  assert.equal(f.counts().creations, 2);
  assert.deepEqual(
    await f.runtime.execute({
      command: 'messages',
      jid: pn,
      limit: 10,
      offset: 0,
    }),
    [],
  );
  await f.runtime.stop();
  for (const task of f.clock.tasks) task.callback(); // Simulate an already queued, cancelled callback.
  f.runtime.start();
  await assert.rejects(f.runtime.execute({ command: 'reconnect' }), /stopping/);
  assert.equal(f.counts().creations, 2);
  assert.equal(f.runtime.snapshot().recovery.state, 'stopping');
  await Promise.all([f.runtime.close(), f.runtime.close()]);
});

test('manual reconnect cancels a pending timer and concurrent reconnects share one replacement', async () => {
  const f = fixture();
  try {
    f.runtime.start();
    f.drop(428);
    const cancelled = f.clock.pending()[0]!;
    await Promise.all([
      f.runtime.execute({ command: 'reconnect' }),
      f.runtime.execute({ command: 'reconnect' }),
    ]);
    cancelled.callback();
    assert.equal(f.counts().creations, 2);
    assert.equal(f.clock.retries().length, 0);
    const previous = f.latest();
    const wait = gate();
    f.waitEnd(wait.promise);
    const first = f.runtime.execute({ command: 'reconnect' });
    const second = f.runtime.execute({ command: 'reconnect' });
    assert.equal(previous.ends, 1);
    assert.equal(f.counts().creations, 2);
    previous.events.emit('connection.update', { connection: 'close' });
    assert.equal(f.clock.pending().length, 0, 'no watchdog during cleanup');
    wait.release();
    await Promise.all([first, second]);
    assert.equal(f.counts().creations, 3);
  } finally {
    await f.runtime.close();
  }
});

test('stop during an awaited reconnect prevents replacement and preserves exclusive database ownership', async () => {
  const f = fixture();
  f.runtime.start();
  f.emit('connection.update', { connection: 'open' });
  const wait = gate();
  f.waitEnd(wait.promise);
  const reconnect = f.runtime.execute({ command: 'reconnect' });
  const stop = f.runtime.stop();
  assert.equal(f.runtime.snapshot().recovery.state, 'stopping');
  assert.throws(() => new Store(f.directory), /locked/);
  wait.release();
  await Promise.all([reconnect, stop, f.runtime.close()]);
  assert.equal(f.counts().creations, 1);
  const reopened = new Store(f.directory);
  reopened.close();
});

test('stop while connecting or waiting cancels recovery and ignores every late event', async () => {
  for (const waiting of [false, true]) {
    const f = fixture();
    f.runtime.start();
    if (waiting) f.drop(503);
    await f.runtime.stop();
    const stopped = f.runtime.snapshot();
    f.emit('connection.update', {
      connection: 'open',
      receivedPendingNotifications: true,
    });
    f.emit('connection.update', { connection: 'close' });
    for (const task of f.clock.tasks) task.callback();
    assert.deepEqual(f.runtime.snapshot(), stopped);
    assert.equal(f.counts().creations, 1);
    await f.runtime.close();
  }
});

test('synchronous factory errors require intervention, including failures on an automatic retry', async () => {
  for (const code of [undefined, 401, 408, 500]) {
    const f = fixture(
      undefined,
      Object.assign(new Error('PRIVATE_FACTORY_ERROR'), {
        output: { statusCode: code },
      }),
    );
    try {
      f.runtime.start();
      f.runtime.start();
      assert.equal(
        f.runtime.snapshot().recovery.reason,
        'socket-creation-failed',
      );
      assert.equal(
        f.runtime.snapshot().recovery.state,
        'intervention-required',
      );
      assert.equal(f.clock.pending().length, 0);
      assert.deepEqual(
        await f.runtime.execute({ command: 'chats', limit: 10, offset: 0 }),
        [],
      );
      await assert.rejects(
        f.runtime.execute({ command: 'reconnect' }),
        /investigate and restart/,
      );
      assert.equal(f.counts().creations, 1);
    } finally {
      await f.runtime.close();
    }
  }
  const clock = new Clock();
  const events = new EventEmitter();
  let calls = 0;
  const runtime = createRuntime(
    { dataDir: temporary(), connect: true },
    () => {
      if (++calls > 1) throw new Error('PRIVATE_FACTORY_ERROR');
      return {
        ev: events,
        ws: { isClosed: true },
        end: async () => {},
      } as unknown as WASocket;
    },
    clock,
  );
  try {
    runtime.start();
    events.emit('connection.update', {
      connection: 'close',
      lastDisconnect: { error: { output: { statusCode: 408 } } },
    });
    await clock.tick();
    assert.equal(runtime.snapshot().recovery.reason, 'socket-creation-failed');
    assert.equal(runtime.snapshot().recovery.attempt, 1);
    assert.equal(clock.pending().length, 0);
  } finally {
    await runtime.close();
  }
});

test('failed socket cleanup never authorizes an overlapping replacement', async () => {
  const f = fixture();
  try {
    f.runtime.start();
    f.failEnd(true);
    await assert.rejects(
      f.runtime.execute({ command: 'reconnect' }),
      /cleanup failed/,
    );
    assert.equal(f.runtime.snapshot().recovery.reason, 'socket-end-failed');
    const failed = f.runtime.snapshot();
    f.emit('connection.update', {
      connection: 'open',
      receivedPendingNotifications: true,
    });
    f.emit('creds.update', { me: { id: 'STALE_ACCOUNT' } });
    f.emit('messages.upsert', { messages: [incoming], type: 'notify' });
    assert.deepEqual(f.runtime.snapshot(), failed);
    assert.equal(
      (
        (await f.runtime.execute({ command: 'status' })) as {
          accountJid: string | null;
        }
      ).accountJid,
      null,
    );
    assert.deepEqual(
      await f.runtime.execute({
        command: 'messages',
        jid: pn,
        limit: 10,
        offset: 0,
      }),
      [],
    );
    assert.throws(
      () =>
        f
          .latest()
          .config.auth!.keys.set({ session: { stale: Buffer.from('stale') } }),
      /no longer owns/,
    );
    // A retry would now succeed, so the refusal cannot come from a second cleanup failure.
    f.failEnd(false);
    await assert.rejects(
      f.runtime.execute({ command: 'reconnect' }),
      /investigate and restart/,
    );
    assert.equal(f.counts().creations, 1);
  } finally {
    await f.runtime.close();
  }
  assert.equal(f.latest().active, false);
});

test('manual reconnect and shutdown await rc14 cleanup already started internally by the SDK', async () => {
  // Run only the installed end closure with fictional dependencies, never makeWASocket.
  // rc14 marks closed before awaiting transport cleanup; a second end returns immediately.
  for (const action of ['reconnect', 'stop'] as const) {
    const transport = gate();
    const handlers = gate();
    let creations = 0;
    let active = 0;
    let internalEnd: WASocket['end'] | undefined;
    const runtime = createRuntime(
      { dataDir: temporary(), connect: true },
      () => {
        creations++;
        assert.equal(
          active,
          0,
          'transport and socket-end handlers must both finish before replacement',
        );
        active++;
        const events = new EventEmitter();
        const ws = Object.assign(new EventEmitter(), {
          isClosed: false,
          isClosing: false,
          close: async () => {
            await transport.promise;
            ws.isClosed = true;
            ws.emit('close');
          },
        });
        const end = installedEnd(events, ws, [
          async () => {
            await handlers.promise;
            active--;
          },
        ]);
        internalEnd ??= end;
        return { ev: events, end, ws } as unknown as WASocket;
      },
    );
    try {
      runtime.start();
      assert.ok(internalEnd);
      const sdkEnding = internalEnd(
        new Error('Fictional internally initiated SDK shutdown'),
      );
      let completed = false;
      const changing = (
        action === 'reconnect'
          ? runtime.execute({ command: 'reconnect' })
          : runtime.stop()
      ).then(() => {
        completed = true;
      });
      await flush();
      assert.equal(completed, false);
      assert.equal(creations, 1);
      transport.release();
      await flush();
      assert.equal(
        completed,
        false,
        'transport closure alone is not socket-end completion',
      );
      assert.equal(creations, 1);
      handlers.release();
      await Promise.all([sdkEnding, changing]);
      assert.equal(completed, true);
      assert.equal(creations, action === 'reconnect' ? 2 : 1);
      assert.equal(active, action === 'reconnect' ? 1 : 0);
    } finally {
      transport.release();
      handlers.release();
      await runtime.close();
      assert.equal(active, 0);
    }
  }
});

test('closing transport blocks manual/automatic replacement and stop even when rc14 emits close early', async () => {
  const source = readFileSync(
    new URL(import.meta.resolve('baileys/lib/Socket/Client/websocket.js')),
    'utf8',
  );
  const start = source.indexOf('    async close() {');
  const finish = source.indexOf('    send(str', start);
  assert.ok(start > 0 && finish > start);
  for (const action of ['manual', 'automatic', 'stop'] as const) {
    const clock = new Clock();
    let active = 0;
    const sockets: {
      events: EventEmitter;
      end: WASocket['end'];
      finish: () => void;
    }[] = [];
    const runtime = createRuntime(
      { dataDir: temporary(), connect: true },
      () => {
        assert.equal(active, 0, 'never overlap transport in CLOSING');
        active++;
        const events = new EventEmitter();
        const raw = Object.assign(new EventEmitter(), {
          readyState: 1,
          close() {
            raw.readyState = 2;
          },
        });
        class Transport extends EventEmitter {
          socket: typeof raw | null = raw;
          get isClosed() {
            return this.socket === null || this.socket.readyState === 3;
          }
          get isClosing() {
            return this.socket === null || this.socket.readyState === 2;
          }
          close: () => Promise<void> = async () => {
            assert.fail('Installed close body must be injected');
          };
        }
        const ws = new Transport();
        // Installed WebSocketClient.close() with an EventEmitter instead of a network WebSocket.
        const close = runInNewContext(
          `({${source.slice(start, finish)}}).close`,
          { WebSocket: { CLOSED: 3 } },
        ) as (this: Transport) => Promise<void>;
        ws.close = close.bind(ws);
        const end = installedEnd(events, ws);
        sockets.push({
          events,
          end,
          finish() {
            if (raw.readyState === 3) return;
            raw.readyState = 3;
            active--;
            raw.emit('close');
            ws.emit('close');
          },
        });
        return { ev: events, ws, end } as unknown as WASocket;
      },
      clock,
    );
    try {
      runtime.start();
      const first = sockets[0]!;
      first.events.emit('connection.update', { connection: 'open' });
      const dropping = runtime.execute({ command: 'drop-connection' });
      let completed = false;
      let changing: Promise<unknown>;
      if (action === 'automatic') {
        await first.end(
          Object.assign(new Error('Fictional outage'), {
            output: { statusCode: 408 },
          }),
        );
        assert.equal(runtime.snapshot().recovery.state, 'waiting-retry');
        await clock.tick();
        assert.equal(runtime.snapshot().recovery.state, 'connecting');
        changing = Promise.resolve();
      } else {
        changing = (
          action === 'manual'
            ? runtime.execute({ command: 'reconnect' })
            : runtime.stop()
        ).then(() => {
          completed = true;
        });
      }
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.equal(completed, false);
      assert.equal(sockets.length, 1);
      assert.equal(active, 1, 'SDK close has not completed the transport');
      first.finish();
      await Promise.all([dropping, changing]);
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.equal(sockets.length, action === 'stop' ? 1 : 2);
      assert.equal(active, action === 'stop' ? 0 : 1);
    } finally {
      for (const socket of sockets) socket.finish();
      await runtime.close();
      assert.equal(active, 0);
    }
  }
});

test('installed SDK credential listener cannot mutate authoritative auth after its owner is retired', async () => {
  const directory = temporary();
  const cleanup = gate();
  const sockets: { events: EventEmitter; config: SocketOptions }[] = [];
  const runtime = createRuntime(
    { dataDir: directory, connect: true },
    (config) => {
      const events = new EventEmitter();
      assert.ok(config.auth);
      installedCredentialListener(events, config.auth.creds);
      sockets.push({ events, config });
      const ws = Object.assign(new EventEmitter(), {
        isClosed: false,
        isClosing: false,
        close: async () => {
          await cleanup.promise;
          ws.isClosed = true;
          ws.emit('close');
        },
      });
      return {
        ev: events,
        ws,
        end: installedEnd(events, ws),
      } as unknown as WASocket;
    },
  );
  try {
    runtime.start();
    const old = sockets[0]!;
    const details = Buffer.from('FICTIONAL_LINKED_DEVICE');
    old.events.emit('creds.update', {
      me: { id: me },
      account: { details },
      registered: false,
    });
    old.events.emit('creds.update', { pairingCode: 'FICTIONAL_PENDING_CODE' });
    old.events.emit('creds.update', { pairingCode: undefined });
    old.events.emit('connection.update', { connection: 'open' });
    const replacing = runtime.execute({ command: 'reconnect' });
    // The real SDK listener runs before the runtime guard; even nested mutable values
    // in an earlier accepted update must not be shared with authoritative storage.
    details.fill(0);
    old.config.auth!.creds.me!.id = 'STALE_DIRECT_MUTATION';
    old.events.emit('creds.update', {
      me: { id: 'STALE_INTERNAL_LISTENER' },
      registered: true,
    });
    assert.equal(old.config.auth!.creds.me?.id, 'STALE_INTERNAL_LISTENER');
    const status = (await runtime.execute({ command: 'status' })) as {
      accountJid: string;
      registered: boolean;
    };
    assert.equal(status.accountJid, me);
    assert.equal(status.registered, false);
    cleanup.release();
    await replacing;
    assert.equal(sockets[1]!.config.auth!.creds.me?.id, me);
    assert.equal(sockets[1]!.config.auth!.creds.registered, false);
    assert.equal(sockets[1]!.config.auth!.creds.pairingCode, undefined);
    assert.deepEqual(
      sockets[1]!.config.auth!.creds.account?.details,
      Buffer.from('FICTIONAL_LINKED_DEVICE'),
    );
    assert.notEqual(sockets[1]!.config.auth!.creds, old.config.auth!.creds);
  } finally {
    cleanup.release();
    await runtime.close();
  }
  const reopened = new Store(directory);
  try {
    const creds = reopened.get<AuthenticationCreds>('auth', 'creds');
    assert.equal(creds?.me?.id, me);
    assert.equal(creds?.registered, false);
    assert.equal(creds?.pairingCode, undefined);
    assert.deepEqual(
      creds?.account?.details,
      Buffer.from('FICTIONAL_LINKED_DEVICE'),
    );
  } finally {
    reopened.close();
  }
});

test('same-directory restart retains linked credentials, local observations and unproven receive continuity', async () => {
  const f = fixture();
  f.runtime.start();
  f.link();
  f.emit('messages.upsert', { messages: [incoming], type: 'notify' });
  f.drop(503);
  const outage = f.runtime.snapshot().receiveContinuity;
  assert.equal(outage.lastInterruption?.reason, 'connection-closed');
  await f.runtime.close();
  const offline = createRuntime({ dataDir: f.directory, connect: false }, () =>
    assert.fail('offline must never create a socket'),
  );
  offline.start();
  const persisted = offline.snapshot().receiveContinuity;
  assert.equal(persisted.lastInterruption?.reason, 'runtime-stop');
  assert.equal(persisted.status, 'unproven');
  assert.equal(offline.snapshot().recovery.state, 'offline');
  assert.equal(
    (
      (await offline.execute({
        command: 'messages',
        jid: pn,
        limit: 10,
        offset: 0,
      })) as unknown[]
    ).length,
    1,
  );
  await assert.rejects(
    offline.execute({ command: 'reconnect' }),
    /Network access is disabled/,
  );
  await offline.close();
  const restored = fixture(f.directory);
  try {
    assert.deepEqual(restored.runtime.snapshot().receiveContinuity, persisted);
    restored.runtime.start();
    assert.equal(restored.latest().config.auth!.creds.me?.id, me);
    assert.equal(restored.latest().config.auth!.creds.registered, false);
    assert.deepEqual(
      restored.latest().config.auth!.creds.account?.details,
      Buffer.from('FICTIONAL_PRIVATE_IDENTITY'),
    );
    restored.emit('connection.update', {
      connection: 'open',
      receivedPendingNotifications: true,
    });
    assert.equal(
      restored.runtime.snapshot().receiveContinuity.status,
      'unproven',
    );
    assert.equal(
      restored.runtime.snapshot().receiveContinuity.lastInterruption?.reason,
      'runtime-start',
    );
    assert.equal(restored.counts().pairing, 0);
  } finally {
    await restored.runtime.close();
  }
});

test('crash leaves a durable receive-risk observation available even on an offline restart', async () => {
  const directory = temporary();
  const child = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    import { EventEmitter } from 'node:events';
    import { createRuntime } from './dist/src/runtime.js';
    const runtime = createRuntime({dataDir:process.argv[1],connect:true}, () => ({ev:new EventEmitter(),end:async()=>{}}));
    runtime.start(); process.exit(23);
  `,
      directory,
    ],
    { encoding: 'utf8' },
  );
  assert.equal(child.status, 23, child.stderr);
  const offline = createRuntime({ dataDir: directory, connect: false });
  try {
    assert.equal(
      offline.snapshot().receiveContinuity.lastInterruption?.reason,
      'runtime-start',
    );
    assert.equal(offline.snapshot().receiveContinuity.status, 'unproven');
  } finally {
    await offline.close();
  }
});

test('uncertain concurrent intents survive outage/restart with exact late receipts and no resend', async () => {
  const f = fixture();
  f.runtime.start();
  f.link();
  f.emit('connection.update', { connection: 'open' });
  f.emit('chats.upsert', [{ id: pn }]);
  f.emit('messages.upsert', { messages: [incoming], type: 'notify' });
  const wait = gate();
  f.waitSend(wait.promise);
  const command = {
    command: 'send' as const,
    jid: pn,
    key: 'uncertain',
    text: 'Fictional outgoing text',
  };
  const sending = f.runtime.execute(command);
  const duplicate = (await f.runtime.execute(command)) as RequestRecord;
  assert.equal(duplicate.attempt, 'uncertain');
  f.drop(408);
  assert.deepEqual(await f.runtime.execute(command), duplicate);
  await assert.rejects(
    f.runtime.execute({ ...command, key: 'new-offline-key' }),
    /not open/,
  );
  assert.equal(
    await f.runtime.execute({ command: 'request', key: 'new-offline-key' }),
    null,
  );
  await f.clock.tick();
  f.emit('connection.update', { connection: 'open' });
  wait.release();
  const result = (await sending) as RequestRecord;
  assert.equal(result.attempt, 'uncertain');
  assert.equal(result.errorObserved, true);
  assert.equal(f.counts().sends, 1);
  assert.equal(f.latest().config.enableRecentMessageCache, false);
  const getMessage = f.latest().config.getMessage;
  assert.ok(getMessage);
  // Neither the uncertain intent nor a stored own message may reach the SDK's re-relay.
  assert.equal(
    await getMessage({ remoteJid: pn, id: result.messageId!, fromMe: true }),
    undefined,
  );
  const own = {
    ...incoming,
    key: { ...incoming.key, id: 'fictional-own', fromMe: true },
  };
  f.emit('messages.upsert', { messages: [own], type: 'notify' });
  assert.equal(await getMessage(own.key), undefined);
  f.emit('messages.delete', { keys: [incoming.key] });
  f.emit('messages.upsert', {
    messages: [
      incoming,
      { ...incoming, key: { ...incoming.key, remoteJid: lid } },
    ],
    type: 'notify',
  });
  await f.runtime.close();
  const restored = fixture(f.directory);
  try {
    restored.runtime.start();
    assert.deepEqual(
      await restored.runtime.execute(command),
      result,
      'retry original key even while connecting',
    );
    restored.emit('connection.update', { connection: 'open' });
    const key = { id: result.messageId!, remoteJid: pn, fromMe: true };
    for (const wrong of [
      { ...key, remoteJid: lid },
      { ...key, fromMe: false },
    ]) {
      restored.emit('messages.update', [
        { key: wrong, update: { status: proto.WebMessageInfo.Status.READ } },
      ]);
    }
    assert.equal(
      (
        (await restored.runtime.execute({
          command: 'request',
          key: command.key,
        })) as RequestRecord
      ).read,
      'unknown',
    );
    for (const status of [
      proto.WebMessageInfo.Status.READ,
      proto.WebMessageInfo.Status.SERVER_ACK,
      proto.WebMessageInfo.Status.ERROR,
    ]) {
      restored.emit('messages.update', [{ key, update: { status } }]);
    }
    const receipt = (await restored.runtime.execute(command)) as RequestRecord;
    assert.equal(receipt.read, 'read');
    assert.equal(receipt.delivery, 'delivered');
    assert.equal(receipt.acceptance, 'server-ack');
    assert.equal(receipt.attempt, 'uncertain');
    assert.equal(receipt.messageId, result.messageId);
    restored.emit('messages.upsert', {
      messages: [incoming, incoming],
      type: 'notify',
    });
    const messages = (await restored.runtime.execute({
      command: 'messages',
      jid: pn,
      limit: 10,
      offset: 0,
    })) as { id: string; text: string | null }[];
    const original = messages.filter(
      (message) => message.id === incoming.key.id,
    );
    assert.equal(original.length, 1);
    assert.equal(original[0]!.text, null);
    const aliases = (await restored.runtime.execute({
      command: 'messages',
      jid: lid,
      limit: 10,
      offset: 0,
    })) as { text: string }[];
    assert.equal(aliases[0]?.text, 'Fictional incoming text');
    assert.equal(restored.counts().sends, 0);
    const events = await restored.runtime.execute({
      command: 'events',
      after: 0,
    });
    assert.doesNotMatch(
      encode({ events, messages, status: restored.runtime.snapshot() }),
      /PRIVATE_|deviceSignature|messageSecret|lastDisconnect/,
    );
  } finally {
    await restored.runtime.close();
  }
});

test('credential/key persistence failures fail closed rather than entering transient recovery', () => {
  for (const boundary of ['factory-key', 'credential-event']) {
    const directory = temporary();
    const child = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
      import { EventEmitter } from 'node:events';
      import { createRuntime } from './dist/src/runtime.js';
      import { Store } from './dist/src/store.js';
      const events = new EventEmitter();
      const runtime = createRuntime({dataDir:process.argv[1],connect:true}, config => {
        if (process.argv[2] === 'factory-key') config.auth.keys.set({session:{fictional:Buffer.from('key')}});
        return {ev:events,end:async()=>{}};
      });
      // Startup observation also persists. Permit only that write to reach the intended boundary.
      Store.prototype.set = category => { if(category !== 'runtime') throw new Error('PRIVATE_PERSISTENCE_ERROR'); };
      runtime.start();
      if (process.argv[2] === 'credential-event') events.emit('creds.update', {registered:true});
      process.exit(42);
    `,
        directory,
        boundary,
      ],
      { encoding: 'utf8' },
    );
    assert.equal(child.status, 1, child.stderr);
    assert.equal(child.stdout, '');
    assert.match(child.stderr, /Fatal persistence failure/);
    assert.doesNotMatch(child.stderr, /PRIVATE_/);
  }
});

test('issues keep timed history across restarts while activity tracks current state and this process only', async () => {
  const directory = temporary();
  const seed = new Store(directory);
  // Recorded by an earlier build that kept codes only; one malformed log entry is ignored.
  seed.set('probe', 'issues', ['initial-sync-timed-out']);
  seed.set('probe', 'issue-log', {
    'initial-sync-timed-out': { count: 'many', lastAt: 1 },
  });
  seed.close();
  const decrypt = (f: ReturnType<typeof fixture>) => {
    f.latest().config.logger!.warn('failed to decrypt message');
  };
  const status = async (f: ReturnType<typeof fixture>) =>
    (
      (await f.runtime.execute({ command: 'status' })) as {
        issueHistory: unknown[];
      }
    ).issueHistory;
  const first = fixture(directory);
  try {
    const t0 = first.clock.time;
    assert.deepEqual(first.runtime.snapshot().issues, [
      'initial-sync-timed-out',
    ]);
    assert.deepEqual(first.runtime.snapshot().activeIssues, []);
    assert.deepEqual(await status(first), [
      {
        code: 'initial-sync-timed-out',
        origin: 'session-sync',
        count: null,
        firstAt: null,
        lastAt: null,
        last24h: { count: 0 },
        active: false,
      },
    ]);
    first.runtime.start();
    first.drop(401);
    first.clock.time += 1000;
    decrypt(first);
    first.clock.time += 1000;
    decrypt(first);
    await new Promise<void>((resolve) => setImmediate(resolve));
    const decryption = {
      code: 'decryption-or-integrity-failure',
      origin: 'session-sync',
      count: 2,
      firstAt: t0 + 1000,
      lastAt: t0 + 2000,
      // These SDK records name no chat, so their scope is unknown.
      last24h: { count: 2, conversations: 0, status: 0, other: 0, unknown: 2 },
    };
    const stopped = {
      code: 'connection-stopped-review-required',
      // Takes the origin of what stopped it: a 401 is the account link.
      origin: 'account',
      count: 1,
      firstAt: t0,
      lastAt: t0,
      last24h: { count: 1 },
    };
    assert.deepEqual(first.runtime.snapshot().activeIssues, [
      stopped,
      decryption,
    ]);
    // The stop no longer holds once recovery leaves intervention; SDK evidence has no end signal.
    await first.runtime.execute({ command: 'reconnect' });
    first.emit('connection.update', { connection: 'open' });
    const open = first.runtime.snapshot();
    assert.deepEqual(open.issues, [
      'initial-sync-timed-out',
      'connection-stopped-review-required',
      'decryption-or-integrity-failure',
    ]);
    assert.deepEqual(open.activeIssues, [decryption]);
    assert.deepEqual(
      formatResponse('status', { ok: true, data: null, ...open }),
      {
        ok: true,
        data: null,
        connection: 'open',
        receiveContinuity: open.receiveContinuity,
        receivedPendingNotifications: false,
        activeIssues: [
          {
            ...decryption,
            last24h: { count: 2, conversations: 0, unknown: 2 },
          },
        ],
        inactiveIssues: 2,
      },
    );
  } finally {
    await first.runtime.close();
  }
  const second = fixture(directory);
  try {
    second.runtime.start();
    assert.deepEqual(second.runtime.snapshot().activeIssues, []);
    assert.deepEqual(await status(second), [
      {
        code: 'initial-sync-timed-out',
        origin: 'session-sync',
        count: null,
        firstAt: null,
        lastAt: null,
        last24h: { count: 0 },
        active: false,
      },
      {
        code: 'connection-stopped-review-required',
        // A new process does not know why an earlier one stopped.
        origin: 'unknown',
        count: 1,
        firstAt: 1700000000000,
        lastAt: 1700000000000,
        last24h: { count: 1 },
        active: false,
      },
      {
        code: 'decryption-or-integrity-failure',
        origin: 'session-sync',
        count: 2,
        firstAt: 1700000001000,
        lastAt: 1700000002000,
        last24h: {
          count: 2,
          conversations: 0,
          status: 0,
          other: 0,
          unknown: 2,
        },
        active: false,
      },
    ]);
    second.clock.time += 5000;
    second.latest().config.logger!.warn('Timeout in AwaitingInitialSync');
    await new Promise<void>((resolve) => setImmediate(resolve));
    // A code recorded before timing was kept, with no journal entry, never invents its first time or total.
    assert.deepEqual(second.runtime.snapshot().activeIssues, [
      {
        code: 'initial-sync-timed-out',
        origin: 'session-sync',
        count: 1,
        firstAt: null,
        lastAt: 1700000005000,
        last24h: { count: 1 },
      },
    ]);
  } finally {
    await second.runtime.close();
  }
});

test('issue counts read as recent or historical: journal backfill and a scoped 24-hour window', async () => {
  const directory = temporary();
  const day = 24 * 60 * 60 * 1000;
  const now = 1700000000000;
  const seed = new Store(directory);
  // An earlier build kept the code before timing; the log started counting later.
  seed.set('probe', 'issues', ['decryption-or-integrity-failure']);
  seed.set('probe', 'issue-log', {
    'decryption-or-integrity-failure': {
      count: 3,
      firstAt: null,
      lastAt: now - 2 * day,
    },
  });
  // Every build journaled each occurrence; old ones carry no scope.
  for (const at of [
    now - 50 * day,
    now - 40 * day,
    now - 3 * day,
    now - 2 * day,
  ])
    seed.event('diagnostic', { issue: 'decryption-or-integrity-failure' }, at);
  seed.event(
    'diagnostic',
    { issue: 'decryption-or-integrity-failure', scope: 'status' },
    now - 60_000,
  );
  seed.close();
  const f = fixture(directory);
  try {
    f.runtime.start();
    const history = (
      (await f.runtime.execute({ command: 'status' })) as {
        issueHistory: unknown[];
      }
    ).issueHistory;
    assert.deepEqual(history, [
      {
        code: 'decryption-or-integrity-failure',
        origin: 'session-sync',
        // The journal holds all five; the log alone counted three since timing began.
        count: 5,
        firstAt: now - 50 * day,
        lastAt: now - 60_000,
        last24h: {
          count: 1,
          conversations: 0,
          status: 1,
          other: 0,
          unknown: 0,
        },
        active: false,
      },
    ]);
    const decrypt = (remoteJid: string) =>
      f
        .latest()
        .config.logger!.error(
          { key: { remoteJid, id: 'FICTIONAL-ID', fromMe: false } },
          'failed to decrypt message',
        );
    f.clock.time += 1000;
    decrypt('status@broadcast');
    decrypt('12025550101@s.whatsapp.net');
    decrypt('123450001@lid');
    decrypt('120363000000000001@g.us');
    decrypt('120363000000000002@newsletter');
    await new Promise<void>((resolve) => setImmediate(resolve));
    const active = f.runtime.snapshot().activeIssues;
    assert.deepEqual(active, [
      {
        code: 'decryption-or-integrity-failure',
        origin: 'session-sync',
        count: 10,
        firstAt: now - 50 * day,
        lastAt: now + 1000,
        last24h: {
          count: 6,
          conversations: 3,
          status: 2,
          other: 1,
          unknown: 0,
        },
      },
    ]);
    assert.deepEqual(
      object(
        formatResponse('status', {
          ok: true,
          data: null,
          ...f.runtime.snapshot(),
        }),
      ).activeIssues,
      [
        {
          ...active[0],
          last24h: { count: 6, conversations: 3, status: 2, other: 1 },
        },
      ],
    );
    // Only the fixed scope label is journaled, never the chat JID.
    const journal = JSON.stringify(
      await f.runtime.execute({
        command: 'events',
        after: 0,
        kind: 'diagnostic',
      }),
    );
    assert.match(journal, /"scope":"conversation"/);
    assert.doesNotMatch(journal, /12025550101|123450001|120363|FICTIONAL-ID/);
    // A day later the window no longer counts them; the totals remain.
    f.clock.time += day + 1;
    assert.deepEqual(object(f.runtime.snapshot().activeIssues[0]).last24h, {
      count: 0,
      conversations: 0,
      status: 0,
      other: 0,
      unknown: 0,
    });
  } finally {
    await f.runtime.close();
  }
});
