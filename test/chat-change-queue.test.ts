import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { cpSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  initAuthCreds,
  makeEventBuffer,
  processSyncAction,
  proto,
} from 'baileys';
import type { ChatMutation, WAPatchCreate, WASocket } from 'baileys';
import { pino } from 'pino';
import { parseCommand } from '../src/protocol.js';
import type { Command } from '../src/protocol.js';
import { createRuntime } from '../src/runtime.js';
import { Store } from '../src/store.js';
import type { RequestRecord } from '../src/store.js';
import { appStateSeam, mutation, patchReply } from './fixtures/app-state.js';
import { base, lid, me, pn, refusal, text } from './fixtures/send-runtime.js';

process.umask(0o077);
const [ana, bia, caio, davi] = ['3', '4', '5', '6'].map(
  (digit) => `90000000000020${digit}@lid`,
) as [string, string, string, string];
const people = [ana, bia, caio, davi, lid];

/**
 * What the server does with a request: `lost` applies it and the answer never
 * comes, and `unsaved` answers it, but the SDK cannot save its version.
 */
type Fate =
  | 'accepted'
  | 'unmatched'
  | 'lost'
  | 'unsaved'
  | 'dropped'
  | 'blocked'
  | number;

/** A refusal of the SDK, as OWNED_SDK.md describes it. */
const refused = (statusCode: number, data?: object) =>
  Object.assign(new Error('Refused'), { data, output: { statusCode } });

const settle = async () => {
  for (let n = 0; n < 8; n++)
    await new Promise((resolve) => setImmediate(resolve));
};

/** A runtime with a clock that only moves by hand, over a server that can fail. */
function fixture(options: {
  directory?: string;
  now?: number;
  seed?: (s: Store) => void;
}) {
  const directory =
    options.directory ?? mkdtempSync(join(tmpdir(), 'whatscli-queue-'));
  if (!options.directory) {
    const store = new Store(directory);
    const creds = initAuthCreds();
    creds.me = { id: me, lid: '900000000000299:7@lid' };
    store.set('auth', 'creds', creds);
    for (const id of people) {
      store.observeChat({ id, archived: false, unreadCount: 0 });
      store.observeMessage(text(id, `hello ${id}`), false);
    }
    options.seed?.(store);
    store.close();
  }
  let now = options.now ?? Date.now();
  const timers = new Set<{ at: number; run: () => void }>();
  const sockets: ReturnType<typeof makeEventBuffer>[] = [];
  const patches: WAPatchCreate[] = [];
  /** The chats that each request named. */
  const requests: string[][] = [];
  const sends: string[] = [];
  /** What the server has and this device did not see yet. */
  const unseen: ChatMutation[] = [];
  const appState = appStateSeam();
  let version = 0;
  let syncs = 0;
  /** What another device does while each of the next requests is on its way. */
  const meanwhile: ChatMutation[][] = [];
  let limit = 100;
  let isBad = (_patch: WAPatchCreate) => false;
  let isCut = isBad;
  let fate: Fate = 'accepted';
  let gate: Promise<void> | undefined;
  const runtime = createRuntime(
    { dataDir: directory, connect: true },
    (config) => {
      appState.connect(config);
      const ev = makeEventBuffer(pino({ level: 'silent' }));
      const ws = Object.assign(new EventEmitter(), { isClosed: true });
      sockets.push(ev);
      const see = () => {
        const seen = unseen.splice(0);
        if (!seen.length) return;
        appState.sync(++version, seen);
        for (const one of seen) processSyncAction(one, ev, { id: me });
      };
      return {
        ev,
        ws,
        resyncAppState: async () => {
          syncs++;
          see();
        },
        // The SDK's contract; chat-change-requests.test.ts runs the SDK itself.
        appPatches: async (list: WAPatchCreate[]) => {
          if (list.length > limit)
            throw refused(413, { appPatches: 'too-large' });
          patches.push(...list);
          requests.push(list.map(({ index }) => index[1]!));
          const outcome = fate;
          await gate;
          unseen.push(...(meanwhile.shift() ?? []));
          if (outcome === 'blocked')
            throw refused(409, { appPatches: 'conflict', synced: false });
          if (outcome === 'dropped' || list.some(isCut))
            throw new Error('Connection Closed');
          if (unseen.length) {
            see();
            throw refused(409, { appPatches: 'conflict', synced: true });
          }
          if (typeof outcome === 'number' || list.some(isBad))
            throw Object.assign(new Error('Refused'), {
              data: typeof outcome === 'number' ? outcome : 400,
            });
          if (outcome === 'lost' || outcome === 'unsaved') {
            for (const { index, syncAction } of list)
              unseen.push({
                index: index as ChatMutation['index'],
                syncAction: { value: syncAction },
              });
            if (outcome === 'unsaved')
              for (const patch of list) appState.reply(patch, version + 1);
            throw new Error('Timed out');
          }
          version++;
          const reply = patchReply(
            outcome === 'accepted' ? version : version + 10,
          );
          for (const patch of list) appState.reply(patch, version, reply);
          if (outcome !== 'accepted') throw refused(502);
        },
        sendMessage: async (jid: string) => {
          sends.push(jid);
          throw new Error('Timed out');
        },
        executeUSyncQuery: async () => ({ list: [], sideList: [] }),
        end: async () => {
          ev.emit('connection.update', { connection: 'close' });
        },
      } as unknown as WASocket;
    },
    {
      now: () => now,
      schedule(run, delay) {
        const timer = { at: now + delay, run };
        timers.add(timer);
        return () => timers.delete(timer);
      },
    },
  );
  runtime.start();
  const f = {
    directory,
    runtime,
    patches,
    requests,
    sends,
    meanwhile,
    unseen,
    appState,
    syncs: () => syncs,
    now: () => now,
    /** Sets the clock back. */
    back: (ms: number) => (now -= ms),
    ev: () => sockets.at(-1)!,
    does: (next: Fate) => (fate = next),
    takes: (most: number) => (limit = most),
    refuses: (bad: typeof isBad) => (isBad = bad),
    cuts: (cut: typeof isBad) => (isCut = cut),
    /** Holds every answer until the returned function is called. */
    hold() {
      let release!: () => void;
      const own = (gate = new Promise<void>((resolve) => (release = resolve)));
      return async () => {
        if (gate === own) gate = undefined;
        release();
        await settle();
      };
    },
    open() {
      f.ev().emit('connection.update', { connection: 'open' });
    },
    /** What waited while offline has arrived. */
    async settled() {
      f.ev().emit('connection.update', { receivedPendingNotifications: true });
      await settle();
    },
    async drop() {
      const error = { output: { statusCode: 428 } } as unknown as Error;
      f.ev().emit('connection.update', {
        connection: 'close',
        lastDisconnect: { error, date: new Date(now) },
      });
      await settle();
    },
    async pass(ms: number) {
      const end = now + ms;
      let runs = 0;
      for (;;) {
        const next = [...timers]
          .filter(({ at }) => at <= end)
          .sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        assert.ok(++runs < 1000, 'A timer runs again and again with no wait');
        timers.delete(next);
        now = Math.max(now, next.at);
        next.run();
        await settle();
      }
      now = end;
    },
    receive(jid: string, id: string, extra: object = {}) {
      f.ev().emit('messages.upsert', {
        messages: [text(jid, id, {}, { messageTimestamp: base + 9, ...extra })],
        type: 'notify',
      });
    },
    async change(
      command: 'archive' | 'mark-read' | 'pin',
      jid: string,
      value: boolean,
      key: string,
      extra: {
        queued?: true;
        ifLatestIncoming?: string;
        allowUnavailable?: true;
      } = {},
    ) {
      const answer = await runtime.execute({
        command,
        jid,
        value,
        key,
        ...extra,
      });
      return command === 'pin'
        ? (answer as RequestRecord)
        : (answer as { request: RequestRecord }).request;
    },
    request: async (key: string) =>
      (await runtime.execute({ command: 'request', key })) as RequestRecord,
    chat: async (jid: string) =>
      (await runtime.execute({ command: 'chat', jid })) as {
        archived: boolean | null;
        unread: boolean | null;
        pinnedAt?: number;
        archivedBasis?: { key: string };
        pending: { archived?: object; unread?: object };
      },
    chats: async (filters: object) =>
      (
        (await runtime.execute({
          command: 'chats',
          limit: 100,
          offset: 0,
          ...filters,
        })) as { jid: string }[]
      ).map(({ jid }) => jid),
    async close() {
      await runtime.close();
      for (const ev of sockets) ev.destroy();
    },
  };
  return f;
}
type Fixture = ReturnType<typeof fixture>;

/** Runs over an open connection where nothing waits any more, and closes. */
async function run(
  work: (f: Fixture) => Promise<void>,
  seed?: (store: Store) => void,
): Promise<string> {
  const f = fixture(seed ? { seed } : {});
  try {
    f.open();
    await f.settled();
    await work(f);
  } finally {
    await f.close();
  }
  return f.directory;
}
const queued = { queued: true } as const;
const isArchive = ({ syncAction }: WAPatchCreate) =>
  syncAction.archiveChatAction?.archived;

/** Asks for everything while another change is on its way; then all of it is, until the returned call. */
async function onItsWay(f: Fixture, asked: () => Promise<unknown>) {
  const first = f.hold();
  await f.change('mark-read', lid, true, 'ahead', queued);
  await settle();
  const sent = f.requests.length;
  await asked();
  const release = f.hold();
  await first();
  f.requests.splice(0, sent);
  f.patches.splice(0, sent);
  return release;
}
const cited = ({ syncAction }: WAPatchCreate) =>
  syncAction.archiveChatAction?.messageRange?.messages?.map(
    ({ key }) => key?.id,
  );
const isDone = async (f: Fixture, key: string) => {
  const { queue, appStateResponse } = await f.request(key);
  return !queue && appStateResponse?.status === 'version-matched';
};

test('what waits together leaves in one request, and each change keeps its own evidence', async () => {
  await run(async (f) => {
    const asked = [ana, bia, caio].flatMap((jid) =>
      (['archive', 'mark-read'] as const).map((kind) => ({ kind, jid })),
    );
    const release = await onItsWay(f, async () => {
      for (const { kind, jid } of asked)
        await f.change(kind, jid, true, `${kind} ${jid}`, queued);
      await f.change('pin', davi, true, 'pin', queued);
    });
    await release();
    // One request for the seven, where each used to take two.
    assert.deepEqual(f.requests, [[ana, ana, bia, bia, caio, caio, davi]]);
    assert.equal(f.syncs(), 0);
    for (const { kind, jid } of asked) {
      const request = await f.request(`${kind} ${jid}`);
      assert.partialDeepStrictEqual(request, {
        operation: { kind, jid },
        attempt: 'sdk-returned',
        errorObserved: false,
        appStateResponse: { status: 'version-matched', version: 2 },
      });
      assert.equal('queue' in request, false);
    }
    const chat = await f.chat(bia);
    assert.equal(chat.archived, true);
    assert.equal(chat.unread, false);
    assert.ok((await f.chat(davi)).pinnedAt);
    const events = (await f.runtime.execute({
      command: 'events',
      after: 0,
    })) as { kind: string; data: { source?: string; requestId?: string } }[];
    const echoes = events
      .filter(({ data }) => data.source === 'local-echo')
      .map(({ data }) => data.requestId);
    assert.deepEqual(echoes, [
      'ahead',
      ...asked.map(({ kind, jid }) => `${kind} ${jid}`),
    ]);
  });
});

test('over an unrelated change of another device the list goes again at once, and answers as always', async () => {
  await run(async (f) => {
    f.meanwhile.push([mutation({ archived: true }, davi)]);
    const direct = await f.change('archive', ana, true, 'direct');
    assert.equal('queue' in direct, false);
    assert.partialDeepStrictEqual(direct, {
      attempt: 'sdk-returned',
      errorObserved: false,
      appStateResponse: { status: 'version-matched' },
    });
    assert.deepEqual(f.requests, [[ana], [ana]]);
    // The SDK already brought the change.
    assert.equal(f.syncs(), 0);
    assert.equal((await f.chat(davi)).archived, true);
  });
});

test('decision: after a conflict every rule is checked again, and only what still holds is sent', async () => {
  await run(async (f) => {
    await f.change('pin', ana, true, 'pinned 1');
    await f.change('pin', bia, true, 'pinned 2');
    const guard = { ifLatestIncoming: `hello ${caio}` };
    const release = await onItsWay(f, async () => {
      await f.change('archive', ana, true, 'undone', queued);
      await f.change('mark-read', bia, true, 'same', queued);
      await f.change('archive', caio, true, 'reply', queued);
      await f.change('mark-read', caio, false, 'guarded', {
        ...queued,
        ...guard,
      });
      await f.change('pin', davi, true, 'fourth', queued);
      await f.change('archive', davi, true, 'replaced', queued);
      await f.change('mark-read', davi, true, 'fine', queued);
    });
    assert.deepEqual(f.requests, [[ana, bia, caio, caio, davi, davi, davi]]);
    // All of it happens while the list is on its way.
    const timestamp = Date.now() + 1000;
    f.meanwhile.push([
      mutation({ archived: false }, ana, { timestamp }),
      mutation({ read: true }, bia, { timestamp }),
      {
        index: ['pin_v1', lid],
        syncAction: { value: { timestamp, pinAction: { pinned: true } } },
      },
    ]);
    f.receive(caio, 'reply');
    await f.change('archive', davi, false, 'newer', queued);
    await release();
    const over = { status: 'stopped', attempts: 0 };
    for (const [key, queue] of Object.entries({
      undone: { ...over, reason: 'state-changed' },
      same: { status: 'observed', attempts: 0 },
      reply: { ...over, reason: 'newer-incoming' },
      guarded: { ...over, reason: 'newer-incoming' },
      fourth: { ...over, reason: 'too-many-pinned' },
      replaced: { ...over, status: 'superseded', supersededBy: 'newer' },
    }))
      assert.deepEqual((await f.request(key)).queue, queue, key);
    assert.deepEqual(f.requests.slice(1), [[davi], [davi]]);
    assert.ok(await isDone(f, 'fine'));
    assert.ok(await isDone(f, 'newer'));
    // WhatsApp has nothing of them, so what was observed still holds.
    const chat = await f.chat(caio);
    assert.equal(chat.archived, false);
    assert.deepEqual(chat.pending, {});
  });
});

test('conflicts are tried a fixed number of times, and then wait like any failure', async () => {
  await run(async (f) => {
    for (let n = 0; n < 4; n++)
      f.meanwhile.push([mutation({ archived: n % 2 === 0 }, davi)]);
    const first = await f.change('archive', ana, true, 'a');
    assert.equal(f.requests.length, 3);
    // Not applied is known, and is told: no patch may be in WhatsApp.
    assert.partialDeepStrictEqual(first, {
      attempt: 'uncertain',
      errorObserved: true,
      queue: { status: 'queued', attempts: 0 },
    });
    assert.ok(first.queue && 'nextAttemptAt' in first.queue);
    await f.pass(900);
    assert.equal(f.requests.length, 3);
    // Then it meets the last one, and passes.
    await f.pass(200);
    assert.equal(f.requests.length, 5);
    assert.ok(await isDone(f, 'a'));
    assert.equal((await f.request('a')).errorObserved, false);

    // A collection that cannot be synced is not tried again at once, and waits longer each time.
    f.does('blocked');
    await f.change('archive', bia, true, 'b');
    const counts = [];
    for (let second = 0; second < 7; second++) {
      await f.pass(1000);
      counts.push(f.requests.length - 5);
    }
    assert.deepEqual(counts, [2, 2, 3, 3, 3, 3, 4]);
    assert.equal((await f.request('b')).queue?.attempts, 0);
    f.does('accepted');
    await f.pass(8000);
    assert.ok(await isDone(f, 'b'));
  });
});

test('a list that is too large goes in parts, and none is lost or sent twice', async () => {
  await run(async (f) => {
    f.takes(2);
    const release = await onItsWay(f, async () => {
      for (const jid of people)
        await f.change('archive', jid, true, jid, queued);
    });
    await release();
    assert.deepEqual(f.requests, [[ana, bia], [caio], [davi, lid]]);
    for (const jid of people) {
      assert.ok(await isDone(f, jid));
      assert.equal((await f.chat(jid)).archived, true);
    }
  });
});

test('a lost answer is uncertain for every change of the request, until a sync tells', async () => {
  for (const fate of ['lost', 'dropped'] as const)
    await run(async (f) => {
      f.does(fate);
      const release = await onItsWay(f, async () => {
        for (const jid of [ana, bia, caio])
          await f.change('archive', jid, true, jid, queued);
      });
      await release();
      for (const jid of [ana, bia, caio]) {
        const request = await f.request(jid);
        assert.partialDeepStrictEqual(request, {
          attempt: 'uncertain',
          errorObserved: true,
          queue: { status: 'queued', attempts: 1 },
        });
        assert.equal('appStateResponse' in request, false);
        assert.equal((await f.chat(jid)).archived, null);
      }
      f.does('accepted');
      f.requests.length = 0;
      await f.pass(1000);
      assert.ok(f.syncs() > 0);
      // Applied: nothing goes twice. Not applied: all goes again.
      const list = [ana, bia, caio];
      if (fate === 'lost') assert.deepEqual(f.requests, []);
      else assert.deepEqual(f.requests.flat().sort(), [...list, lid].sort());
      for (const jid of list) {
        const { queue } = await f.request(jid);
        assert.deepEqual(
          queue,
          fate === 'lost' ? { status: 'observed', attempts: 1 } : undefined,
        );
        assert.equal((await f.chat(jid)).archived, true);
      }
    });
});

test('a change that WhatsApp refuses does not stop the others of its request', async () => {
  await run(async (f) => {
    f.refuses(({ index }) => index[1] === caio);
    const release = await onItsWay(f, async () => {
      for (const jid of [ana, bia, caio, davi])
        await f.change('archive', jid, true, jid, queued);
    });
    await release();
    assert.deepEqual((await f.request(caio)).queue, {
      status: 'stopped',
      attempts: 1,
      reason: 'refused',
    });
    for (const jid of [ana, bia, davi]) assert.ok(await isDone(f, jid));
    assert.equal(f.syncs(), 0);
    await f.pass(24 * 60 * 60 * 1000);
    assert.deepEqual(f.requests, [
      [ana, bia, caio, davi],
      [ana, bia],
      [caio, davi],
      [caio],
      [davi],
    ]);
  });
});

test('a change that fails every request it is in ends up alone, and the others pass', async () => {
  await run(async (f) => {
    f.cuts(({ index }) => index[1] === ana);
    const release = await onItsWay(f, async () => {
      for (const jid of [ana, bia, caio])
        await f.change('archive', jid, true, jid, queued);
    });
    await release();
    await f.pass(5000);
    for (const jid of [bia, caio]) assert.ok(await isDone(f, jid));
    assert.equal((await f.request(ana)).queue?.status, 'queued');
  });
});

test('a crash with a list on its way leaves every change of it to be found', async () => {
  let sent: WAPatchCreate[] = [];
  const directory = await run(async (f) => {
    await onItsWay(f, async () => {
      for (const jid of [ana, bia, caio])
        await f.change('archive', jid, true, jid, queued);
    });
    assert.deepEqual(f.requests, [[ana, bia, caio]]);
    sent = [...f.patches];
  });
  for (const applied of [false, true]) {
    const copy = mkdtempSync(join(tmpdir(), 'whatscli-queue-'));
    cpSync(directory, copy, { recursive: true });
    const f = fixture({ directory: copy });
    try {
      if (applied)
        for (const { index, syncAction } of sent)
          f.unseen.push({
            index: index as ChatMutation['index'],
            syncAction: { value: syncAction },
          });
      f.open();
      await f.settled();
      assert.deepEqual(f.requests, applied ? [] : [[ana, bia, caio]]);
      for (const jid of [ana, bia, caio]) {
        assert.equal((await f.chat(jid)).archived, true);
        const { queue } = await f.request(jid);
        assert.equal(queue?.status, applied ? 'observed' : undefined);
      }
    } finally {
      await f.close();
    }
  }
});

test('archives in one request are each unpinned after it, unless another device undid one', async () => {
  await run(async (f) => {
    for (const jid of [ana, bia]) await f.change('pin', jid, true, jid);
    const release = await onItsWay(f, async () => {
      for (const jid of [ana, bia])
        await f.change('archive', jid, true, `archive ${jid}`, queued);
    });
    // The unpin of ana meets the phone, which took bia out of the archive.
    const timestamp = Date.now() + 1000;
    f.meanwhile.push([], [mutation({ archived: false }, bia, { timestamp })]);
    await release();
    assert.deepEqual(f.requests, [[ana, bia], [ana], [ana]]);
    assert.equal((await f.chat(ana)).pinnedAt, undefined);
    assert.ok((await f.chat(bia)).pinnedAt);
  });
});

test('an archive holds the place of its pin until the unpin is accepted', async () => {
  await run(async (f) => {
    for (const jid of [ana, bia]) await f.change('pin', jid, true, jid);
    const release = await onItsWay(f, async () => {
      await f.change('pin', caio, true, 'third', queued);
      await f.change('archive', ana, true, 'archive', queued);
      await f.change('pin', davi, true, 'fourth', queued);
    });
    await release();
    // Never four at once, though the last one has a place in the end.
    assert.deepEqual(f.requests, [[caio, ana], [ana], [davi]]);
    assert.deepEqual(
      new Set(await f.chats({ pinned: true })),
      new Set([bia, caio, davi]),
    );
  });
});

test('without a confirmation the caller hears that the change is still tried, and it is, until confirmed', async () => {
  await run(async (f) => {
    f.does('dropped');
    const first = await f.change('archive', ana, true, 'a');
    assert.equal(first.attempt, 'uncertain');
    assert.equal(first.errorObserved, true);
    assert.partialDeepStrictEqual(first.queue, {
      status: 'queued',
      attempts: 1,
    });
    // The waits double: 1, 2 and 4 seconds.
    const counts = [];
    for (let second = 0; second < 7; second++) {
      await f.pass(1000);
      counts.push(f.patches.length);
    }
    assert.deepEqual(counts, [2, 2, 3, 3, 3, 3, 4]);
    // The key only tells how it stands, and sends nothing.
    f.does('unmatched');
    const again = await f.change('archive', ana, true, 'a');
    assert.equal(again.queue?.attempts, 4);
    assert.equal(f.patches.length, 4);
    // An answer that proves nothing does not end it either.
    await f.pass(8000);
    assert.partialDeepStrictEqual(await f.request('a'), {
      attempt: 'uncertain',
      queue: { status: 'queued', attempts: 5 },
      appStateResponse: { status: 'response-received' },
    });
    f.does('accepted');
    await f.pass(16000);
    const done = await f.request('a');
    assert.partialDeepStrictEqual(done, {
      attempt: 'sdk-returned',
      errorObserved: false,
      appStateResponse: { status: 'version-matched' },
    });
    assert.equal('queue' in done, false);
    assert.equal((await f.chat(ana)).archived, true);
    await f.pass(3 * 60 * 60 * 1000);
    assert.equal(f.patches.length, 6);
  });
});

test('a change confirmed at once answers as it always did', async () => {
  await run(async (f) => {
    const keys = (record: object) => Object.keys(record).sort().join();
    const expected = [
      'key,operation,messageId,attempt,acceptance,delivery,read',
      'errorObserved,appStateResponse',
    ].join();
    for (const kind of ['archive', 'mark-read', 'pin'] as const)
      assert.equal(
        keys(await f.change(kind, ana, kind === 'pin', kind)),
        expected.split(',').sort().join(),
      );
    assert.equal(f.syncs(), 0);
  });
});

test('a queued answer comes before any patch leaves, and says so', async () => {
  await run(async (f) => {
    const release = f.hold();
    for (const [kind, jid] of [
      ['archive', ana],
      ['mark-read', bia],
      ['pin', caio],
    ] as const) {
      const answer = await f.change(kind, jid, true, kind, queued);
      assert.equal(answer.attempt, 'uncertain');
      assert.equal(answer.queue?.status, 'queued');
      assert.equal('appStateResponse' in answer, false);
    }
    assert.equal(f.patches.length, 1);
    const chat = await f.chat(ana);
    assert.equal(chat.archived, null);
    assert.deepEqual(chat.pending.archived, { key: 'archive', value: true });
    assert.equal((await f.chat(caio)).pinnedAt, undefined);
    await release();
    assert.equal(f.patches.length, 3);
    for (const key of ['archive', 'mark-read', 'pin']) {
      const { queue, appStateResponse } = await f.request(key);
      assert.equal(queue, undefined);
      assert.equal(appStateResponse?.status, 'version-matched');
    }
    // The option is not part of the intent.
    await f.change('pin', caio, true, 'pin');
    assert.equal(f.patches.length, 3);
  });
});

test('of the changes that wait only the last one of a chat and state is sent', async () => {
  await run(async (f) => {
    const release = f.hold();
    const toggles = [true, false, true, false, true, false];
    for (const [n, value] of toggles.entries())
      await f.change('archive', ana, value, `t${n}`, queued);
    // Another state of the chat, and another chat, are not replaced.
    await f.change('mark-read', ana, false, 'unread', queued);
    const other = f.change('archive', bia, true, 'other');
    const superseded = {
      status: 'superseded',
      attempts: 0,
      supersededBy: 't2',
    };
    assert.deepEqual((await f.request('t1')).queue, superseded);
    await release();
    await other;
    assert.deepEqual(f.patches.map(isArchive), [true, false, undefined, true]);
    for (const n of [1, 2, 3, 4]) {
      // Its key tells the same for ever, and never sends it.
      const { queue, attempt, appStateResponse } = await f.change(
        'archive',
        ana,
        toggles[n]!,
        `t${n}`,
      );
      assert.equal(queue?.status, 'superseded');
      assert.equal(attempt, 'uncertain');
      assert.equal(appStateResponse, undefined);
    }
    assert.equal(f.patches.length, 4);
    assert.equal((await f.chat(ana)).archived, false);
    assert.equal((await f.chat(ana)).archivedBasis?.key, 't5');
  });
});

test('a pin and an unpin right after it both go, also with a chat that was archived', async () => {
  await run(async (f) => {
    for (const value of [true, false]) {
      const release = f.hold();
      const first = f.change('pin', ana, value, `first ${value}`);
      await settle();
      const second = f.change('pin', ana, !value, `second ${value}`, queued);
      await second;
      await release();
      assert.equal((await first).queue, undefined);
      assert.equal((await f.request(`second ${value}`)).queue, undefined);
      assert.equal(Boolean((await f.chat(ana)).pinnedAt), !value);
    }
    // The unpin that follows the archive is still on its way.
    await f.change('archive', ana, true, 'archive');
    await f.change('archive', ana, false, 'unarchive');
    await f.change('pin', ana, true, 'pin');
    assert.equal((await f.request('pin')).queue, undefined);
    assert.ok((await f.chat(ana)).pinnedAt);
    // Another device still counts, under a patch of this one.
    f.does('dropped');
    await f.change('pin', ana, false, 'unpin');
    f.unseen.push({
      index: ['pin_v1', ana],
      syncAction: {
        value: { timestamp: Date.now() + 5000, pinAction: { pinned: true } },
      },
    });
    f.does('accepted');
    await f.pass(5000);
    assert.partialDeepStrictEqual((await f.request('unpin')).queue, {
      reason: 'state-changed',
    });
  });
});

test('what is asked for now does not wait for all that is tried again', async () => {
  await run(async (f) => {
    f.does('dropped');
    for (const jid of [ana, bia, caio])
      await f.change('archive', jid, true, jid);
    await f.pass(1000);
    // Twice without an answer: from here on each goes alone.
    f.does('accepted');
    const before = f.requests.length;
    const release = f.hold();
    await f.pass(2000);
    const now = f.change('archive', davi, true, 'now');
    await release();
    await now;
    assert.deepEqual(f.requests.slice(before), [[ana], [davi], [bia], [caio]]);
  });
});

test('a change on its way that fails gives way to a newer one', async () => {
  await run(async (f) => {
    const release = f.hold();
    f.does('dropped');
    const first = f.change('mark-read', ana, true, 'old');
    await settle();
    f.does('accepted');
    const second = f.change('mark-read', ana, false, 'new');
    await release();
    assert.deepEqual((await first).queue, {
      status: 'superseded',
      attempts: 1,
      supersededBy: 'new',
    });
    assert.equal((await second).queue, undefined);
    assert.equal(f.patches.length, 2);
  });
});

for (const [kind, guard] of [
  ['archive', undefined],
  ['archive', `hello ${ana}`],
  ['mark-read', undefined],
  ['mark-read', `hello ${ana}`],
] as const) {
  const named = `${kind}${guard ? ' with a guard' : ''}`;
  test(`decision: ${named} is not sent again over a message that came meanwhile`, async () => {
    await run(async (f) => {
      f.does('dropped');
      const extra = guard ? { ifLatestIncoming: guard } : {};
      await f.change(kind, ana, true, 'a', extra);
      f.receive(ana, 'reply');
      f.does('accepted');
      await f.pass(60_000);
      assert.equal(f.patches.length, 1);
      const { queue } = await f.change(kind, ana, true, 'a', extra);
      assert.deepEqual(queue, {
        status: 'stopped',
        attempts: 1,
        reason: 'newer-incoming',
      });
      // Given up, it does not look like a change on its way.
      const chat = await f.chat(ana);
      assert.deepEqual(chat.pending, {});
      if (kind === 'archive')
        assert.ok((await f.chats({ archived: 'not-true' })).includes(ana));
      await f.close();
      const again = fixture({ directory: f.directory });
      again.open();
      await again.settled();
      await again.pass(60_000);
      assert.equal(again.patches.length, 0);
      await again.close();
    });
  });
}

for (const value of [true, false])
  test(`decision: ${value ? 'a pin' : 'an unpin'} is sent also over a message that came meanwhile`, async () => {
    await run(async (f) => {
      await f.change('pin', ana, !value, 'before');
      f.does('dropped');
      await f.change('pin', ana, value, 'a');
      f.receive(ana, 'reply');
      f.does('accepted');
      await f.pass(1000);
      assert.ok(await isDone(f, 'a'));
      assert.equal(Boolean((await f.chat(ana)).pinnedAt), value);
    });
  });

const DAY = 24 * 60 * 60 * 1000;
const expired = (attempts: number) => ({
  status: 'stopped',
  attempts,
  reason: 'expired',
});

test('decision: a change without a confirmation expires 24 hours after it was asked for', async () => {
  await run(async (f) => {
    f.does('dropped');
    for (const kind of ['archive', 'mark-read', 'pin'] as const)
      await f.change(kind, ana, true, kind);
    await f.pass(DAY - 1);
    assert.equal((await f.request('archive')).queue?.status, 'queued');
    const attempts = f.patches.filter(
      ({ index }) => index[0] === 'archive',
    ).length;
    await f.pass(1);
    // WhatsApp may have it, and nobody can tell.
    const { queue } = await f.request('archive');
    assert.ok(attempts > 1);
    assert.deepEqual(queue, expired(attempts));
    for (const key of ['mark-read', 'pin'])
      assert.partialDeepStrictEqual((await f.request(key)).queue, {
        reason: 'expired',
      });
    const chat = await f.chat(ana);
    assert.equal(chat.archived, null);
    assert.deepEqual(chat.pending, {});
    f.does('accepted');
    f.requests.length = 0;
    await f.pass(DAY);
    assert.deepEqual(f.requests, []);
    // The same key tells the same, and a new one asks again.
    assert.deepEqual(
      (await f.change('archive', ana, true, 'archive')).queue,
      queue,
    );
    await f.change('archive', ana, true, 'again');
    assert.ok(await isDone(f, 'again'));
  });
});

test('a change expires without a connection, and never over one whose request is on its way', async () => {
  await run(async (f) => {
    const release = await onItsWay(f, async () => {
      for (const jid of [ana, bia])
        await f.change('archive', jid, true, jid, queued);
    });
    await f.pass(DAY);
    assert.equal((await f.request(ana)).queue?.status, 'queued');
    await release();
    for (const jid of [ana, bia]) assert.ok(await isDone(f, jid));

    await f.drop();
    await f.change('archive', caio, true, 'offline', queued);
    await f.pass(DAY);
    assert.deepEqual((await f.request('offline')).queue, expired(0));
    // WhatsApp was never asked, so what was observed still holds.
    assert.equal((await f.chat(caio)).archived, false);
  });
});

test('decision: after a day offline nothing old leaves, not even in the first request', async () => {
  let now = 0;
  const directory = await run(async (f) => {
    f.does('dropped');
    await f.change('archive', ana, true, 'sent');
    await f.drop();
    await f.change('archive', bia, true, 'old', queued);
    await f.pass(2 * 60 * 60 * 1000);
    await f.change('archive', caio, true, 'recent', queued);
    now = f.now();
  });
  const f = fixture({ directory, now: now + DAY - 60 * 60 * 1000 });
  try {
    // Before any connection.
    await settle();
    assert.deepEqual((await f.request('sent')).queue, expired(1));
    assert.deepEqual((await f.request('old')).queue, expired(0));
    f.open();
    await f.settled();
    assert.deepEqual(f.requests, [[caio]]);
    assert.ok(await isDone(f, 'recent'));
  } finally {
    await f.close();
  }
});

test('a clock that goes back starts the 24 hours again, once', async () => {
  let now = 0;
  const directory = await run(async (f) => {
    f.does('dropped');
    await f.change('archive', ana, true, 'a');
    await f.drop();
    f.back(30 * DAY);
    await f.change('archive', bia, true, 'other', queued);
    await settle();
    assert.equal((await f.request('a')).queue?.status, 'queued');
    now = f.now();
  });
  const f = fixture({ directory, now: now + DAY - 1000 });
  try {
    await settle();
    assert.equal((await f.request('a')).queue?.status, 'queued');
    await f.pass(1000);
    assert.deepEqual((await f.request('a')).queue, expired(1));
  } finally {
    await f.close();
  }
});

test('a clock that goes back does not take an earlier read on the phone for a later one', async () => {
  await run(async (f) => {
    f.ev().emit('message-receipt.update', [
      {
        key: { remoteJid: ana, id: `hello ${ana}`, fromMe: false },
        receipt: {
          userJid: me,
          readTimestamp: Math.floor(f.now() / 1000) - 600,
        },
      },
    ]);
    await f.drop();
    await f.change('mark-read', ana, false, 'unread', queued);
    f.back(3 * 60 * 60 * 1000);
    // The queue sees the clock.
    await f.change('archive', bia, true, 'other', queued);
    // It is right again, and the runtime connects.
    await f.pass(3 * 60 * 60 * 1000 + 5000);
    f.open();
    await f.settled();
    assert.ok(await isDone(f, 'unread'));
  });
});

test('decision: the guard holds when the patch leaves, not only when the change enters the queue', async () => {
  await run(async (f) => {
    const release = f.hold();
    await f.change('pin', caio, true, 'first', queued);
    const guard = { ifLatestIncoming: `hello ${ana}` };
    await f.change('archive', ana, true, 'late', { ...queued, ...guard });
    await f.change('mark-read', bia, true, 'buffered', queued);
    await f.change('archive', davi, true, 'free', queued);
    f.receive(ana, 'reply');
    // The SDK still holds this one, and only announced it.
    f.ev().buffer();
    f.receive(bia, 'reply');
    await release();
    const stopped = { status: 'stopped', attempts: 0 };
    for (const key of ['late', 'buffered'])
      assert.deepEqual((await f.request(key)).queue, {
        ...stopped,
        reason: 'newer-incoming',
      });
    assert.deepEqual(
      f.patches.map(({ index }) => index[1]),
      [caio, davi],
    );
    // Nothing left for WhatsApp, so what was observed before still holds.
    assert.equal((await f.chat(ana)).archived, false);
    f.ev().flush();
  });
});

test('decision: a change that allows what had no content waits with it, also over a restart, and ends when something comes', async () => {
  const empty = {
    message: null,
    messageStubType: proto.WebMessageInfo.StubType.CIPHERTEXT,
  };
  const ask = (ifLatestIncoming: string) =>
    ({ ...queued, ifLatestIncoming, allowUnavailable: true }) as const;
  const directory = await run(
    async (f) => {
      f.does('dropped');
      for (const [jid, id] of [
        [ana, 'last'],
        [bia, 'last'],
        [caio, 'later'],
        [davi, 'later'],
      ] as const)
        await f.change('archive', jid, true, jid, ask(id));
      await settle();
    },
    (store) => {
      // The last one of two chats has no content, and an earlier one of the others.
      for (const jid of [ana, bia])
        store.observeMessage(text(jid, 'last', {}, empty), false);
      for (const jid of [caio, davi]) {
        store.observeMessage(text(jid, 'early', {}, empty), false);
        store.observeMessage(text(jid, 'later'), false);
      }
    },
  );
  const f = fixture({ directory });
  try {
    f.open();
    // The content of the last one, which keeps its place, and a new one without any.
    f.receive(bia, 'last');
    f.receive(davi, 'new', empty);
    await f.settled();
    for (const jid of [ana, caio])
      assert.equal(
        (await f.request(jid)).appStateResponse?.status,
        'version-matched',
      );
    for (const jid of [bia, davi]) {
      const { queue } = await f.request(jid);
      assert.equal(queue?.status, 'stopped');
      assert.equal(queue.reason, 'newer-incoming');
    }
  } finally {
    await f.close();
  }
});

test('a change made on another device after the intent ends it', async () => {
  await run(async (f) => {
    f.does('dropped');
    await f.change('archive', ana, true, 'archive');
    await f.change('mark-read', bia, true, 'read');
    await f.change('pin', caio, true, 'pin');
    await f.change('archive', davi, true, 'same');
    f.does('accepted');
    // Nothing told this device yet: the queue asks before it sends again.
    // Later, as a change with the time of a patch of this CLI is that patch, which came back.
    const timestamp = Date.now() + 1000;
    f.unseen.push(
      mutation({ archived: false }, ana, { timestamp }),
      mutation({ read: false }, bia, { timestamp }),
      {
        index: ['pin_v1', caio],
        syncAction: { value: { timestamp, pinAction: { pinned: false } } },
      },
      mutation({ archived: true }, davi, { timestamp }),
    );
    await f.pass(60_000);
    assert.equal(f.patches.length, 4);
    for (const key of ['archive', 'read', 'pin'])
      assert.deepEqual((await f.request(key)).queue, {
        status: 'stopped',
        attempts: 1,
        reason: 'state-changed',
      });
    assert.deepEqual((await f.request('same')).queue, {
      status: 'observed',
      attempts: 1,
    });
    assert.equal((await f.chat(ana)).archived, false);
    assert.equal((await f.chat(bia)).unread, true);
    assert.equal((await f.chat(davi)).archived, true);
  });
});

test('a chat read on the phone is not marked unread by an older intent', async () => {
  await run(async (f) => {
    f.does('dropped');
    await f.change('mark-read', ana, false, 'unread');
    f.does('accepted');
    f.ev().emit('message-receipt.update', [
      {
        key: { remoteJid: ana, id: `hello ${ana}`, fromMe: false },
        receipt: {
          userJid: me,
          readTimestamp: Math.floor(Date.now() / 1000) + 2,
        },
      },
    ]);
    await f.pass(5000);
    assert.equal(f.patches.length, 1);
    assert.partialDeepStrictEqual((await f.request('unread')).queue, {
      reason: 'state-changed',
    });
  });
});

test('a patch that arrived and whose answer was lost is recognized, and not sent twice', async () => {
  await run(async (f) => {
    for (const [kind, jid] of [
      ['archive', ana],
      ['mark-read', bia],
      ['pin', caio],
    ] as const) {
      f.does('lost');
      await f.change(kind, jid, true, kind);
      const sent = f.patches.length;
      f.does('accepted');
      await f.pass(5000);
      assert.equal(f.patches.length, sent);
      assert.deepEqual((await f.request(kind)).queue, {
        status: 'observed',
        attempts: 1,
      });
    }
    assert.equal((await f.chat(ana)).archived, true);
    assert.equal((await f.chat(bia)).unread, false);
    assert.ok((await f.chat(caio)).pinnedAt);
  });
});

test('an own patch whose answer was lost does not undo the change asked for after it', async () => {
  await run(async (f) => {
    f.does('lost');
    await f.change('archive', ana, true, 'archive');
    // Refused over the archive, which nobody here knew of, and sent again at once.
    await f.change('pin', bia, true, 'pin');
    f.does('accepted');
    const { queue } = await f.change('archive', ana, false, 'unarchive');
    assert.equal(queue, undefined);
    await f.change('pin', bia, false, 'unpin');
    assert.equal((await f.request('archive')).queue?.status, 'superseded');
    assert.equal((await f.request('unpin')).queue, undefined);
    const chat = await f.chat(ana);
    assert.equal(chat.archived, false);
    assert.equal(chat.archivedBasis?.key, 'unarchive');
    assert.equal((await f.chat(bia)).pinnedAt, undefined);
    assert.equal(f.patches.length, 5);
  });
});

test('an accepted patch that the SDK could not save does not undo the change asked for after it', async () => {
  await run(async (f) => {
    f.does('unsaved');
    const { queue, appStateResponse } = await f.change(
      'archive',
      ana,
      true,
      'archive',
    );
    assert.equal(queue, undefined);
    assert.equal(appStateResponse?.status, 'version-matched');
    f.does('accepted');
    // The sync brings it back, and it is no other device.
    const undone = await f.change('archive', ana, false, 'unarchive');
    assert.equal(undone.queue, undefined);
    assert.equal((await f.chat(ana)).archived, false);
  });
});

test('what waits survives a restart, and leaves only once the offline messages arrived', async () => {
  const directory = await run(async (f) => {
    f.does('dropped');
    await f.change('archive', ana, true, 'sent');
    await f.change('archive', bia, true, 'answered');
    f.hold();
    // One is on its way, and the others never left.
    void f.change('mark-read', caio, true, 'sending', queued);
    await f.change('pin', davi, true, 'waiting', queued);
    await f.change('mark-read', davi, true, 'replaced', queued);
    await f.change('mark-read', davi, false, 'last', queued);
  });
  const f = fixture({ directory });
  try {
    f.open();
    await settle();
    assert.equal(f.patches.length, 0);
    f.receive(bia, 'while offline');
    await f.settled();
    assert.deepEqual(
      f.patches.map(({ index }) => index.slice(0, 2).join(' ')),
      [
        `archive ${ana}`,
        `markChatAsRead ${caio}`,
        `pin_v1 ${davi}`,
        `markChatAsRead ${davi}`,
      ],
    );
    assert.equal((await f.request('answered')).queue?.status, 'stopped');
    assert.equal((await f.request('replaced')).queue?.status, 'superseded');
    for (const key of ['sent', 'sending', 'waiting', 'last'])
      assert.equal(
        (await f.request(key)).appStateResponse?.status,
        'version-matched',
      );
  } finally {
    await f.close();
  }
});

test('an archive that waited cites what is stored when it leaves, and then unpins the chat', async () => {
  const mine = (id: string, messageTimestamp: number) =>
    text(ana, id, { fromMe: true }, { messageTimestamp });
  const directory = await run(
    async (f) => {
      await f.change('pin', ana, true, 'pin');
      f.does('dropped');
      await f.change('archive', ana, true, 'a');
    },
    (store) => {
      store.observeMessage(mine('own-1', base + 4), false);
      store.observeMessage(mine('own-3', base + 5), false);
    },
  );
  // Nothing of the range is saved with the change, whatever build saved it.
  const saved = new Store(directory);
  assert.doesNotMatch(
    JSON.stringify([saved.request('a'), saved.get('chat-change', 'a')]),
    /own-|messages/,
  );
  saved.close();
  const f = fixture({ directory });
  try {
    f.open();
    f.receive(ana, 'own-2', mine('own-2', base + 4));
    await f.settled();
    const [archive, unpin, ...more] = f.patches;
    assert.equal(more.length, 0);
    assert.deepEqual(cited(archive!), ['own-3', 'own-2', 'own-1']);
    assert.equal(unpin!.syncAction.pinAction?.pinned, false);
    assert.equal((await f.chat(ana)).archived, true);
  } finally {
    await f.close();
  }
});

test('decision: an uncertain request from before the queue is never tried again', async () => {
  await run(
    async (f) => {
      await f.pass(24 * 60 * 60 * 1000);
      const { queue } = await f.change('archive', ana, true, 'old');
      assert.equal(queue, undefined);
      assert.equal(f.patches.length, 0);
    },
    (store) =>
      store.saveRequest({
        key: 'old',
        operation: { kind: 'archive', jid: ana, value: true },
        messageId: null,
        attempt: 'uncertain',
        acceptance: 'unknown',
        delivery: 'unknown',
        read: 'unknown',
        errorObserved: true,
      }),
  );
});

test('decision: nothing that sends a message is tried again', async () => {
  const directory = await run(async (f) => {
    const send = { command: 'send', jid: ana, text: 'Fictional' } as const;
    await f.runtime.execute({ ...send, key: 'message' });
    await f.pass(24 * 60 * 60 * 1000);
    await f.drop();
    await f.pass(5000);
    f.open();
    await f.settled();
    assert.equal(f.sends.length, 1);
    assert.equal('queue' in (await f.request('message')), false);
  });
  const again = fixture({ directory });
  again.open();
  await again.settled();
  await again.pass(5000);
  assert.equal(again.sends.length, 0);
  await again.close();
});

test('a connection lost in the middle: what waits goes on the next one', async () => {
  await run(async (f) => {
    f.does('dropped');
    await f.change('archive', bia, true, 'b');
    // The next patch of this one is a minute away.
    await f.pass(70_000);
    const before = f.patches.length;
    const release = f.hold();
    const cut = f.change('archive', ana, true, 'cut');
    await settle();
    const behind = f.change('archive', caio, true, 'behind');
    await f.drop();
    await release();
    // Nobody waits for a connection: they hear that it is still tried.
    assert.equal((await cut).queue?.status, 'queued');
    assert.partialDeepStrictEqual((await behind).queue, {
      status: 'queued',
      attempts: 0,
    });
    // Without a connection only a queued answer takes a new one.
    await assert.rejects(
      f.change('archive', davi, true, 'refused'),
      refusal('connection-not-open'),
    );
    assert.equal(await f.request('refused'), null);
    await f.change('archive', davi, true, 'offline', queued);
    f.does('accepted');
    await f.pass(1000);
    f.open();
    await settle();
    assert.equal(f.patches.length, before + 1);
    await f.settled();
    await f.pass(1000);
    // Also the one that would still wait for a long time.
    for (const key of ['b', 'cut', 'behind', 'offline'])
      assert.equal((await f.request(key)).queue, undefined, key);
    assert.equal(f.patches.length, before + 5);
  });
});

test('a patch that ends every connection waits longer each time', async () => {
  await run(async (f) => {
    f.does('dropped');
    await f.change('archive', ana, true, 'poison');
    for (let n = 0; n < 8; n++) {
      const { length } = f.patches;
      await f.drop();
      await f.pass(1000);
      f.open();
      await f.settled();
      let waited = 1;
      for (; f.patches.length === length; waited++) await f.pass(1000);
      assert.equal(waited, 2 ** n);
    }
  });
});

test('what WhatsApp refuses ends, and what can pass is tried again', async () => {
  await run(async (f) => {
    f.does(403);
    const { queue } = await f.change('archive', ana, true, 'forbidden');
    assert.deepEqual(queue, {
      status: 'stopped',
      attempts: 1,
      reason: 'refused',
    });
    // It may have changed nothing, but that is not known.
    assert.equal((await f.chat(ana)).archived, null);
    for (const code of [409, 429, 500]) {
      f.does(code);
      const { queue } = await f.change('archive', bia, true, `code ${code}`);
      // Too many requests is no doubt about what WhatsApp has.
      if (code === 429) assert.equal(queue?.attempts, 0);
    }
    f.does('accepted');
    await f.pass(5000);
    assert.equal((await f.request('code 500')).queue, undefined);
    assert.equal(f.patches.length, 5);
  });
});

test('never more than three pinned chats, with those that wait', async () => {
  await run(async (f) => {
    for (const jid of [ana, bia]) await f.change('pin', jid, true, jid);
    f.does('dropped');
    await f.change('pin', caio, true, 'third');
    // Its place is taken, though WhatsApp has not confirmed it.
    for (const extra of [{}, queued])
      await assert.rejects(
        f.change('pin', davi, true, 'fourth', extra),
        refusal('too-many-pinned'),
      );
    f.does('accepted');
    await f.pass(1000);
    f.does('dropped');
    // The place of the fourth comes from an unpin that is not confirmed yet.
    await f.change('pin', ana, false, 'unpin', queued);
    await f.change('pin', davi, true, 'fourth', queued);
    await settle();
    assert.equal((await f.request('fourth')).queue?.status, 'queued');
    assert.equal((await f.request('fourth')).queue?.attempts, 0);
    f.does('accepted');
    await f.pass(2000);
    assert.deepEqual(
      new Set(await f.chats({ pinned: true })),
      new Set([bia, caio, davi]),
    );
    // The phone took the last place before this one left.
    await f.change('pin', bia, false, 'free');
    f.does('dropped');
    await f.change('pin', ana, true, 'late');
    f.appState.sync(900, [
      {
        index: ['pin_v1', lid],
        syncAction: {
          value: { timestamp: Date.now(), pinAction: { pinned: true } },
        },
      },
    ]);
    f.does('accepted');
    await f.pass(5000);
    assert.partialDeepStrictEqual((await f.request('late')).queue, {
      status: 'stopped',
      reason: 'too-many-pinned',
    });
  });
});

for (const [ending, act, result] of [
  ['is confirmed', async (f: Fixture) => f.does('accepted')],
  ['is refused', async (f: Fixture) => f.does(403), 'too-many-pinned'],
  [
    'is replaced',
    async (f: Fixture) => {
      f.does('accepted');
      await f.change('pin', ana, false, 'newer', queued);
    },
    // Asked for after the pin, the newer one is not what it waits for.
    'too-many-pinned',
  ],
  ['expires', async (f: Fixture) => f.pass(DAY - 60_000), 'too-many-pinned'],
  [
    'is still waiting, and the phone frees a place',
    async (f: Fixture) => {
      f.does('accepted');
      f.appState.sync(901, [
        {
          index: ['pin_v1', caio],
          syncAction: {
            value: { timestamp: Date.now(), pinAction: { pinned: false } },
          },
        },
      ]);
      await settle();
      assert.ok(await isDone(f, 'pin'));
      assert.equal((await f.request('unpin')).queue?.status, 'queued');
    },
  ],
  [
    'goes on a new connection',
    async (f: Fixture) => {
      f.does('accepted');
      await f.drop();
      await f.pass(1000);
      f.open();
      await f.settled();
    },
  ],
] as const)
  test(`a pin that failed and waits for the place of an unpin rests until it ${ending}`, async () => {
    await run(async (f) => {
      for (const jid of [ana, bia]) await f.change('pin', jid, true, jid);
      f.does('dropped');
      await f.change('pin', ana, false, 'unpin');
      await f.pass(7000);
      // It had a place and failed, and then the phone took that place.
      await f.change('pin', davi, true, 'pin');
      f.appState.sync(900, [
        {
          index: ['pin_v1', caio],
          syncAction: {
            value: { timestamp: Date.now(), pinAction: { pinned: true } },
          },
        },
      ]);
      const { length } = f.patches;
      await f.pass(2000);
      assert.equal(f.patches.length, length);
      assert.equal((await f.request('pin')).queue?.status, 'queued');
      await act(f);
      await f.pass(60_000);
      if (result)
        assert.partialDeepStrictEqual((await f.request('pin')).queue, {
          status: 'stopped',
          reason: result,
        });
      else assert.ok(await isDone(f, 'pin'));
    });
  });

test('an archive confirmed later also unpins the chat, and a pin waits for it', async () => {
  await run(async (f) => {
    await f.change('pin', ana, true, 'pin');
    f.does('dropped');
    await f.change('archive', ana, true, 'archive');
    f.does('accepted');
    await f.change('pin', ana, true, 'again', queued);
    await f.pass(5000);
    assert.deepEqual(
      f.patches.map(({ index, syncAction: { pinAction } }) =>
        [index[0], pinAction?.pinned].join(' ').trim(),
      ),
      ['pin_v1 true', 'archive', 'archive', 'pin_v1 false'],
    );
    assert.partialDeepStrictEqual((await f.request('again')).queue, {
      status: 'stopped',
    });
    assert.equal((await f.chat(ana)).archived, true);
  });
});

test('a conversation that moves to the LID while its change waits is changed there', async () => {
  await run(
    async (f) => {
      f.does('dropped');
      const first = await f.change('archive', pn, true, 'a');
      assert.equal(first.patchJid, undefined);
      // The person's two JIDs become known, and the phone writes under the LID.
      f.ev().emit('lid-mapping.update', { pn, lid });
      await f.pass(0);
      f.does('accepted');
      await f.pass(5000);
      assert.deepEqual(
        f.patches.map(({ index }) => index[1]),
        [pn, lid],
      );
      // Only what is stored under the JID that the patch names.
      assert.deepEqual(f.patches.map(cited), [
        [`hello ${lid}`, 'own pn'],
        [`hello ${lid}`, 'own lid'],
      ]);
      const done = await f.request('a');
      assert.equal(done.patchJid, lid);
      assert.equal(done.queue, undefined);
      for (const jid of [pn, lid]) {
        const chat = await f.chat(jid);
        assert.equal(chat.archived, true);
        assert.deepEqual(chat.pending, {});
      }
    },
    (store) => {
      store.observeChat({ id: pn, archived: false });
      // The same last message under both, as the phone keeps after the move.
      store.observeMessage(text(pn, `hello ${lid}`), false);
      for (const [jid, id] of [
        [pn, 'own pn'],
        [lid, 'own lid'],
      ] as const)
        store.observeMessage(
          text(jid, id, { fromMe: true }, { messageTimestamp: base - 1 }),
          false,
        );
    },
  );
});

test('decision: what was asked for never reads as confirmed or observed, in any state of the queue', async () => {
  await run(async (f) => {
    const looks = async (jid: string, key: string, status?: string) => {
      const { queue, acceptance, appStateResponse } = await f.request(key);
      assert.equal(queue?.status, status);
      assert.equal(acceptance, 'unknown');
      const confirmed = appStateResponse?.status === 'version-matched';
      assert.equal(confirmed, status === undefined);
      const { archived, archivedBasis } = await f.chat(jid);
      assert.equal(archivedBasis?.key === key, confirmed);
      if (!confirmed) assert.notEqual(archived, true);
      const strict = await f.chats({ archived: true, observedOnly: true });
      assert.equal(strict.includes(jid), false);
    };
    const release = f.hold();
    await f.change('archive', ana, true, 'sending', queued);
    await f.change('archive', bia, true, 'waiting', queued);
    await looks(ana, 'sending', 'queued');
    await looks(bia, 'waiting', 'queued');
    await f.change('archive', bia, true, 'newer', queued);
    await looks(bia, 'waiting', 'superseded');
    f.does('dropped');
    await release();
    await looks(bia, 'newer', 'queued');
    f.receive(bia, 'reply');
    await f.pass(5000);
    await looks(bia, 'newer', 'stopped');
    await looks(ana, 'sending');
  });
});

test('only a change of archive, read or pin takes a queued answer', () => {
  for (const command of ['archive', 'mark-read', 'pin']) {
    const line = { command, key: 'k', jid: ana, value: true, queued: true };
    assert.deepEqual(parseCommand(line), line as Command);
    assert.throws(() => parseCommand({ ...line, queued: false }));
  }
  const star = {
    command: 'star',
    key: 'k',
    jid: ana,
    value: true,
    target: { id: 'x', fromMe: false },
  };
  assert.equal('queued' in parseCommand({ ...star, queued: true }), false);
});
