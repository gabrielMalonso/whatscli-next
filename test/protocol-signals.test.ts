import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { BinaryNode, WASocket } from 'baileys';
import { issueOrigin } from '../src/health.js';
import type { RecoveryClock } from '../src/health.js';
import {
  demandedAckClass,
  handlesTag,
  OFFLINE_SYNC_STALL_MS,
  offlinePreviewCount,
} from '../src/protocol-signals.js';
import { createRuntime } from '../src/runtime.js';

process.umask(0o077);
const temporary = () => mkdtempSync(join(tmpdir(), 'wcn-signals-'));
const pn = '12025550101@s.whatsapp.net';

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
  /** Run pending timers with exactly this delay. */
  fire(delay: number) {
    for (const task of this.tasks)
      if (!task.cancelled && task.delay === delay) {
        task.cancelled = true;
        this.time += delay;
        task.callback();
      }
  }
  pending(delay: number) {
    return this.tasks.filter((t) => !t.cancelled && t.delay === delay).length;
  }
}

type Status = {
  protocol: {
    unhandledStanzas: Record<string, number>;
    demandedAcks: Record<string, number>;
    offlinePending: number | null;
    offlineSyncStalled: boolean;
  };
  issueHistory: { code: string; count: number | null; active: boolean }[];
};

function fixture() {
  const clock = new Clock();
  const logs: Record<string, unknown>[] = [];
  let ws!: EventEmitter & { isClosed: boolean };
  let ev!: EventEmitter;
  const runtime = createRuntime(
    { dataDir: temporary(), connect: true, lifecycle: (r) => logs.push(r) },
    () => {
      ev = new EventEmitter();
      ws = Object.assign(new EventEmitter(), { isClosed: false });
      // The SDK's own handlers, as it registers them.
      for (const name of [
        'CB:message',
        'CB:ib,,offline',
        'CB:iq,type:set,pair-device',
      ])
        ws.on(name, () => {});
      const socket = ws;
      const events = ev;
      return {
        ev: events,
        ws: socket,
        sendNode: async () => {},
        end: async () => {
          socket.isClosed = true;
          socket.emit('close');
          events.emit('connection.update', { connection: 'close' });
        },
      } as unknown as WASocket;
    },
    clock,
  );
  const status = async () =>
    (await runtime.execute({ command: 'status' })) as unknown as Status;
  const signals = () => logs.filter((r) => r.event === 'protocol-signal');
  return { runtime, clock, logs, signals, status, ws: () => ws, ev: () => ev };
}

test('the handler check matches SDK callback names exactly', () => {
  const ws = new EventEmitter();
  ws.on('CB:ib,,offline', () => {});
  ws.on('CB:iq', () => {});
  assert.equal(handlesTag(ws, 'ib'), true);
  assert.equal(handlesTag(ws, 'iq'), true);
  assert.equal(handlesTag(ws, 'i'), false);
  assert.equal(handlesTag(ws, 'status'), false);
});

test('offline preview and stream-error parsing keep only counters and protocol terms', () => {
  assert.equal(
    offlinePreviewCount({
      tag: 'ib',
      attrs: {},
      content: [
        { tag: 'offline_preview', attrs: { count: '848', message: '8' } },
      ],
    }),
    848,
  );
  assert.equal(
    offlinePreviewCount({
      tag: 'ib',
      attrs: {},
      content: [{ tag: 'offline_preview', attrs: { count: pn } }],
    }),
    null,
  );
  assert.equal(
    demandedAckClass({
      tag: 'stream:error',
      attrs: {},
      content: [{ tag: 'ack', attrs: { class: 'status', id: 'FICTIONAL_ID' } }],
    }),
    'status',
  );
  assert.equal(
    demandedAckClass({
      tag: 'stream:error',
      attrs: {},
      content: [{ tag: 'ack', attrs: { class: 'maria' } }],
    }),
    'unknown',
  );
  assert.equal(
    demandedAckClass({
      tag: 'stream:error',
      attrs: {},
      content: [{ tag: 'conflict', attrs: {} }],
    }),
    null,
  );
});

test('a stanza type with no SDK handler is reported once with its count', async () => {
  const f = fixture();
  try {
    f.runtime.start();
    const frame = (tag: string) =>
      f.ws().emit('frame', {
        tag,
        attrs: { from: pn, id: 'FICTIONAL_ID' },
      } as BinaryNode);
    frame('message');
    frame('iq');
    frame('newsletter_update_x');
    frame('newsletter_update_x');
    const s = await f.status();
    assert.deepEqual(s.protocol.unhandledStanzas, { unknown: 2 });
    assert.deepEqual(f.signals(), [
      {
        level: 'lifecycle',
        event: 'protocol-signal',
        signal: 'unhandled-stanza',
        tag: 'unknown',
      },
    ]);
    const issue = s.issueHistory.find((i) => i.code === 'unhandled-stanza');
    assert.equal(issue?.count, 1);
    assert.equal(issue?.active, true);
    assert.equal(JSON.stringify(f.logs).includes('FICTIONAL_ID'), false);
  } finally {
    await f.runtime.close();
  }
});

test('offline delivery that does not finish is reported and cleared when it completes', async () => {
  const f = fixture();
  try {
    f.runtime.start();
    f.ws().emit('CB:ib,,offline_preview', {
      tag: 'ib',
      attrs: {},
      content: [{ tag: 'offline_preview', attrs: { count: '848' } }],
    });
    f.ev().emit('connection.update', { connection: 'open' });
    assert.equal(f.clock.pending(OFFLINE_SYNC_STALL_MS), 1);
    f.clock.fire(OFFLINE_SYNC_STALL_MS);
    let s = await f.status();
    assert.equal(s.protocol.offlineSyncStalled, true);
    assert.equal(s.protocol.offlinePending, 848);
    assert.equal(
      s.issueHistory.find((i) => i.code === 'offline-sync-stalled')?.active,
      true,
    );
    f.ev().emit('connection.update', { receivedPendingNotifications: true });
    s = await f.status();
    assert.equal(s.protocol.offlineSyncStalled, false);
    assert.equal(
      s.issueHistory.find((i) => i.code === 'offline-sync-stalled')?.active,
      false,
    );
    assert.deepEqual(
      f.signals().map((r) => r.signal),
      ['offline-sync-stalled', 'offline-sync-completed'],
    );
  } finally {
    await f.runtime.close();
  }
});

test('no announced backlog, delivery in time, or a close reports nothing', async () => {
  const f = fixture();
  const preview = () =>
    f.ws().emit('CB:ib,,offline_preview', {
      tag: 'ib',
      attrs: {},
      content: [{ tag: 'offline_preview', attrs: { count: '3' } }],
    });
  try {
    f.runtime.start();
    f.ev().emit('connection.update', { connection: 'open' });
    assert.equal(
      f.clock.pending(OFFLINE_SYNC_STALL_MS),
      0,
      'no backlog announced',
    );
    preview(); // announced after open
    assert.equal(f.clock.pending(OFFLINE_SYNC_STALL_MS), 1);
    f.ev().emit('connection.update', { receivedPendingNotifications: true });
    assert.equal(f.clock.pending(OFFLINE_SYNC_STALL_MS), 0);
    f.ev().emit('connection.update', {
      connection: 'open',
      receivedPendingNotifications: false,
    });
    preview();
    assert.equal(f.clock.pending(OFFLINE_SYNC_STALL_MS), 1);
    f.ev().emit('connection.update', { connection: 'close' });
    assert.equal(f.clock.pending(OFFLINE_SYNC_STALL_MS), 0);
    assert.deepEqual(f.signals(), []);
  } finally {
    await f.runtime.close();
  }
});

test('a retryable close, a reconnect or a stop cancels a pending offline watch', async () => {
  for (const end of ['close', 'reconnect', 'stop'] as const) {
    const f = fixture();
    try {
      f.runtime.start();
      f.ws().emit('CB:ib,,offline_preview', {
        tag: 'ib',
        attrs: {},
        content: [{ tag: 'offline_preview', attrs: { count: '3' } }],
      });
      f.ev().emit('connection.update', { connection: 'open' });
      assert.equal(f.clock.pending(OFFLINE_SYNC_STALL_MS), 1);
      let done: Promise<unknown> | undefined;
      if (end === 'stop') done = f.runtime.stop();
      else if (end === 'reconnect')
        done = f.runtime.execute({ command: 'reconnect' });
      else
        f.ev().emit('connection.update', {
          connection: 'close',
          lastDisconnect: { error: { output: { statusCode: 503 } } },
        });
      // Before the old socket has finished closing.
      assert.equal(f.clock.pending(OFFLINE_SYNC_STALL_MS), 0, end);
      await done;
      assert.equal(f.clock.pending(OFFLINE_SYNC_STALL_MS), 0, end);
      assert.deepEqual(f.signals(), []);
    } finally {
      await f.runtime.close();
    }
  }
});

test('a stream error naming a missing ack is reported with its class', async () => {
  const f = fixture();
  try {
    f.runtime.start();
    f.ws().emit('CB:stream:error', {
      tag: 'stream:error',
      attrs: {},
      content: [
        {
          tag: 'ack',
          attrs: { class: 'status', type: 'media', id: 'FICTIONAL_ID' },
        },
      ],
    });
    const s = await f.status();
    assert.deepEqual(s.protocol.demandedAcks, { status: 1 });
    assert.deepEqual(f.signals(), [
      {
        level: 'lifecycle',
        event: 'protocol-signal',
        signal: 'server-demanded-ack',
        class: 'status',
      },
    ]);
    assert.equal(JSON.stringify(f.logs).includes('FICTIONAL_ID'), false);
  } finally {
    await f.runtime.close();
  }
});

test('review regressions: zero backlog, revoked ownership, query replies and repeated stalls', async () => {
  const f = fixture();
  const preview = (count: string) =>
    f.ws().emit('CB:ib,,offline_preview', {
      tag: 'ib',
      attrs: {},
      content: [{ tag: 'offline_preview', attrs: { count } }],
    });
  try {
    f.runtime.start();
    f.ev().emit('connection.update', { connection: 'open' });
    // S1: a preview announcing nothing pending arms nothing.
    preview('0');
    assert.equal(f.clock.pending(OFFLINE_SYNC_STALL_MS), 0);
    // S1: a positive preview followed by zero or an unreadable count withdraws the watch.
    preview('5');
    assert.equal(f.clock.pending(OFFLINE_SYNC_STALL_MS), 1);
    preview('0');
    assert.equal(f.clock.pending(OFFLINE_SYNC_STALL_MS), 0);
    preview('5');
    preview('not-a-number');
    assert.equal(f.clock.pending(OFFLINE_SYNC_STALL_MS), 0);
    f.clock.fire(OFFLINE_SYNC_STALL_MS);
    assert.equal((await f.status()).protocol.offlineSyncStalled, false);
    // S5: a reply consumed by a TAG:<id> waiter is not an unhandled stanza.
    f.ws().once('TAG:FICTIONAL_QUERY', () => {});
    f.ws().emit('frame', { tag: 'mystery', attrs: { id: 'FICTIONAL_QUERY' } });
    assert.deepEqual((await f.status()).protocol.unhandledStanzas, {});
    // S3: an active stall is not rearmed by a repeated preview.
    preview('5');
    f.clock.fire(OFFLINE_SYNC_STALL_MS);
    preview('5');
    assert.equal(f.clock.pending(OFFLINE_SYNC_STALL_MS), 0);
    // S2: once the close revokes ownership, late frames of that socket are ignored.
    f.ev().emit('connection.update', { connection: 'close' });
    f.ws().emit('frame', { tag: 'mystery', attrs: {} });
    preview('9');
    const s = await f.status();
    assert.deepEqual(s.protocol.unhandledStanzas, {});
    assert.equal(s.protocol.offlinePending, 5);
    assert.equal(s.protocol.offlineSyncStalled, false);
    // S3: a later stall on a new socket counts in history but logs no second line.
    await f.runtime.execute({ command: 'reconnect' });
    f.ev().emit('connection.update', { connection: 'open' });
    preview('5');
    f.clock.fire(OFFLINE_SYNC_STALL_MS);
    const again = await f.status();
    assert.equal(again.protocol.offlineSyncStalled, true);
    assert.equal(
      again.issueHistory.find((i) => i.code === 'offline-sync-stalled')?.count,
      2,
    );
    assert.equal(
      f.signals().filter((r) => r.signal === 'offline-sync-stalled').length,
      1,
    );
  } finally {
    await f.runtime.close();
  }
});

test('issues carry a likely origin; a stop takes the origin of what stopped it', async () => {
  const close = (f: ReturnType<typeof fixture>, statusCode: number) =>
    f.ev().emit('connection.update', {
      connection: 'close',
      lastDisconnect: {
        error: Object.assign(new Error('PRIVATE'), { output: { statusCode } }),
        date: new Date(),
      },
    });
  const stopOrigin = (f: ReturnType<typeof fixture>) =>
    (
      f.runtime.snapshot().activeIssues as { code: string; origin: string }[]
    ).find((i) => i.code === 'connection-stopped-review-required')?.origin;
  const cases: [number, boolean, string][] = [
    [405, false, 'whatsapp-change'],
    [401, false, 'account'],
    [500, false, 'unknown'],
    // A missing-ack stream error with an explicit 500 still stops (a code-less one is 408 in 7.2).
    [500, true, 'whatsapp-change'],
  ];
  for (const [code, demanded, origin] of cases) {
    const f = fixture();
    try {
      f.runtime.start();
      f.ev().emit('connection.update', { connection: 'open' });
      if (demanded)
        f.ws().emit('CB:stream:error', {
          tag: 'stream:error',
          attrs: { code: String(code) },
          content: [{ tag: 'ack', attrs: { class: 'status' } }],
        });
      close(f, code);
      assert.equal(stopOrigin(f), origin, `code ${code}`);
      if (demanded)
        assert.equal(
          (
            (await f.status()).issueHistory as unknown as {
              code: string;
              origin: string;
            }[]
          ).find((entry) => entry.code === 'server-demanded-ack')?.origin,
          'whatsapp-change',
        );
    } finally {
      await f.runtime.close();
    }
  }
});

test('a stall alone is session-sync; with an unhandled stanza on the socket it is a WhatsApp change', async () => {
  const stallOrigin = async (unhandled: boolean) => {
    const f = fixture();
    try {
      f.runtime.start();
      f.ev().emit('connection.update', { connection: 'open' });
      if (unhandled) f.ws().emit('frame', { tag: 'mystery', attrs: {} });
      f.ws().emit('CB:ib,,offline_preview', {
        tag: 'ib',
        attrs: {},
        content: [{ tag: 'offline_preview', attrs: { count: '7' } }],
      });
      f.clock.fire(OFFLINE_SYNC_STALL_MS);
      return (
        (await f.status()).issueHistory as unknown as {
          code: string;
          origin: string;
        }[]
      ).find((entry) => entry.code === 'offline-sync-stalled')?.origin;
    } finally {
      await f.runtime.close();
    }
  };
  assert.equal(await stallOrigin(false), 'session-sync');
  assert.equal(await stallOrigin(true), 'whatsapp-change');
});

test('origin lookup never resolves through the object prototype', () => {
  for (const code of ['constructor', 'toString', '__proto__', 'hasOwnProperty'])
    assert.equal(issueOrigin(code), 'unknown');
  assert.equal(issueOrigin('logged-out'), 'account');
  assert.equal(issueOrigin(null), 'unknown');
});
