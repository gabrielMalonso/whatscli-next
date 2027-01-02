import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readdirSync, readFileSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import type { Socket } from 'node:net';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { initAuthCreds } from 'baileys';
import type { BinaryNode, WASocket } from 'baileys';
import type {
  Call,
  CallManager,
  IncomingCall,
  RelayDialer,
} from 'baileys-voip';
import { createCallEngine } from '../src/call-engine.js';
import type { CallEngine } from '../src/call-engine.js';
import { CallAudio } from '../src/call-sound.js';
import { CommandError } from '../src/errors.js';
import { configureObservability } from '../src/observability.js';
import type { Command } from '../src/protocol.js';
import {
  CLIENT_GONE_MS,
  GOODBYE_MS,
  RINGS_MS,
  SETUP_MS,
  STANZA_MS,
} from '../src/runtime-call-control.js';
import { createRuntime } from '../src/runtime.js';
import type { CallView } from '../src/store-calls.js';
import { Store } from '../src/store.js';
import type { RequestRecord } from '../src/store.js';
import {
  callNetwork,
  callSocket,
  engineOn,
  plainDialer,
  watchedDialer,
} from './call-loopback.js';
import type { Side } from './call-loopback.js';
import { jids, offlineSdk, T0 } from './sdk-shapes/harness.js';
import { eventually, gate, stored, temporary } from './helpers.js';

type Started = { request: RequestRecord; call: CallView | null };
type Network = Awaited<ReturnType<typeof callNetwork>>;

/** Time that passes only when a test says so, by the length of what waits. */
function handClock() {
  const timers = new Set<{ callback: () => void; delay: number }>();
  return {
    clock: {
      now: Date.now,
      schedule(callback: () => void, delay: number) {
        const timer = { callback, delay };
        timers.add(timer);
        return () => void timers.delete(timer);
      },
    },
    waiting: (delay: number) =>
      [...timers].filter((timer) => timer.delay === delay).length,
    pass(delay: number) {
      for (const timer of [...timers])
        if (timer.delay === delay && timers.delete(timer)) timer.callback();
    },
  };
}

/**
 * A runtime on one side of the network, and on the other the phone of a fictional person: an engine
 * alone. `as` is the side of the runtime.
 */
async function open(
  t: TestContext,
  as: 'caller' | 'answerer',
  options: {
    network?: Network;
    directory?: string;
    seed?: (store: Store) => void;
    hook?: (action: BinaryNode) => unknown;
    allowedJid?: string;
    route?: string | null;
    createEngine?: typeof createCallEngine;
    dialRelay?: RelayDialer;
  } = {},
) {
  const network = options.network ?? (await callNetwork());
  const other = as === 'caller' ? 'answerer' : 'caller';
  const person = network.sides[other].lid.replace(':1@', '@');
  const personPn = network.sides[other].pn;
  const directory = options.directory ?? temporary();
  let side!: Side;
  let engines = 0;
  const connect = () => {
    side = network.connect(as, options.hook);
    return Object.assign(side.sock, {
      executeUSyncQuery: async () => ({
        list: options.route === null ? [] : [{ id: personPn, lid: person }],
        sideList: [],
      }),
    }) as WASocket;
  };
  if (!options.directory)
    stored(directory, (store) => {
      const creds = initAuthCreds();
      creds.me = network.sides[as].sock.authState.creds.me!;
      store.set('auth', 'creds', creds);
      for (const id of [person, personPn])
        store.observeChat({ id, conversationTimestamp: 1_700_000_000 });
      options.seed?.(store);
    });
  const time = handClock();
  const runtime = createRuntime(
    {
      dataDir: directory,
      connect: true,
      ...(options.allowedJid ? { allowedJid: options.allowedJid } : {}),
    },
    connect,
    time.clock,
    undefined,
    async (sock, more) => {
      engines++;
      return (options.createEngine ?? createCallEngine)(sock, {
        ...more,
        dialRelay: options.dialRelay ?? plainDialer,
      });
    },
  );
  runtime.start();
  const isOpen = () =>
    side.sock.ev.emit('connection.update', { connection: 'open' });
  isOpen();
  const phone = await engineOn(network.sides[other]);
  let isClosed = false;
  const close = async () => {
    if (isClosed) return;
    isClosed = true;
    await runtime.close();
  };
  t.after(async () => {
    await phone.destroy();
    await close();
    if (!options.network) network.close();
  });
  const run = async <T>(command: object) =>
    (await runtime.execute(command as Command)) as T;
  const list = () =>
    run<CallView[]>({ command: 'calls', limit: 20, offset: 0 });
  const states = async () =>
    (
      await run<{ data: { state: string; outcome: string | null } }[]>({
        command: 'events',
        after: 0,
        kind: 'calls',
      })
    ).map(({ data }) => data.outcome ?? data.state);
  /** A client that takes calls: it waits for events until it leaves. */
  function client() {
    const left = new AbortController();
    const wait = runtime.execute(
      {
        command: 'events',
        after: 1_000_000,
        waitMs: 60_000,
        takesCalls: true,
      },
      {},
      {},
      left.signal,
    );
    return async () => {
      left.abort();
      await wait;
    };
  }
  return {
    network,
    directory,
    person,
    personPn,
    phone,
    time,
    close,
    runtime,
    isOpen,
    side: () => side,
    engines: () => engines,
    run,
    list,
    states,
    client,
    start: (key = 'call-1', jid = person) =>
      run<Started>({ command: 'call-start', key, jid }),
    on: async (command: string, callId: string) =>
      (await run<{ call: CallView }>({ command, callId })).call,
    /** Waits for the call to be told so. */
    async until(state: string, at = 0): Promise<CallView> {
      await eventually(async () => (await list())[at]?.state === state);
      return (await list())[at]!;
    },
    offers: () => network.stanzas.filter(({ tag }) => tag === 'offer').length,
  };
}

/** What a made-up engine does not do. */
const unused = {
  ring: () => {},
  answer: () => assert.fail('Nobody answers'),
  rest: () => {},
  forget: () => {},
};
const refused = (reason: string) => (error: unknown) =>
  error instanceof CommandError && error.details?.reason === reason;
const incoming = async (phone: CallManager) =>
  ((await once(phone, 'incoming')) as [IncomingCall])[0];
const active = (call: Call) => eventually(() => `${call.status}` === 'active');

test('a client calls, sees each state, and hangs up', async (t) => {
  const f = await open(t, 'caller');
  f.client();
  const rings = incoming(f.phone);
  const { request, call } = await f.start();
  assert.equal(request.callId, call!.id);
  assert.equal(request.attempt, 'sdk-returned');
  assert.deepEqual(
    [call!.direction, call!.jid, call!.state],
    ['outgoing', f.person, 'offered'],
  );
  // The engine of the other side tells that it rings only as it answers.
  const offer = await rings;
  f.side().receive({
    tag: 'call',
    attrs: { from: f.network.sides.answerer.lid, id: 'rings' },
    content: [
      {
        tag: 'preaccept',
        attrs: {
          'call-id': call!.id,
          'call-creator': f.network.sides.caller.lid,
        },
      },
    ],
  });
  await f.until('ringing');
  const theirs = await offer.accept();
  const talking = await f.until('active');
  assert.ok(talking.startedAt! <= talking.ringingAt!);
  assert.ok(talking.ringingAt! <= talking.answeredAt!);
  assert.ok(talking.answeredAt! <= talking.activeAt!);
  const over = await f.on('call-hangup', call!.id);
  assert.deepEqual(
    [over.state, over.outcome, over.endedBy],
    ['ended', 'completed', 'this-device'],
  );
  await eventually(() => `${theirs.status}` === 'ended');
  assert.deepEqual(await f.states(), [
    'starting',
    'offered',
    'ringing',
    'connecting',
    'active',
    'completed',
  ]);
  // Hung up again, it is the same call.
  assert.deepEqual(await f.on('call-hangup', call!.id), over);
});

test('a client answers, and the other side hangs up', async (t) => {
  const f = await open(t, 'answerer');
  f.client();
  assert.equal(f.engines(), 0);
  const theirs = await f.phone.place(f.person.replace('0101', '0102'));
  const rings = await f.until('ringing');
  assert.deepEqual(
    [rings.direction, rings.jid, rings.callerPn],
    ['incoming', f.person, f.personPn],
  );
  // The number that came with the offer proves nothing, also to the SDK.
  assert.deepEqual(f.side().learned, []);
  // The offer that woke the engine reached it, and was written down first.
  assert.equal(f.engines(), 1);
  const answered = await f.on('call-answer', rings.id);
  assert.match(answered.state, /connecting|active/);
  await f.until('active');
  await active(theirs);
  assert.equal((await f.on('call-answer', rings.id)).id, rings.id);
  await theirs.hangup();
  const over = await f.until('ended');
  assert.deepEqual([over.outcome, over.endedBy], ['completed', 'other-side']);
  await assert.rejects(
    f.on('call-answer', rings.id),
    refused('call-not-ringing'),
  );
});

test('a client declines, also a second call while it is in one', async (t) => {
  const f = await open(t, 'answerer');
  f.client();
  const me = f.person.replace('0101', '0102');
  const first = await f.phone.place(me);
  const { id } = await f.until('ringing');
  const declined = await f.on('call-reject', id);
  assert.deepEqual(
    [declined.state, declined.outcome, declined.endedBy],
    ['ended', 'declined', 'this-device'],
  );
  await eventually(() => `${first.status}` === 'ended');
  assert.deepEqual(first.state.endReason, { by: 'peer', reason: 'declined' });
  assert.equal((await f.on('call-reject', id)).outcome, 'declined');

  await f.phone.place(me);
  await eventually(async () => (await f.list()).length === 2);
  const of = async (n: number) =>
    (await f.list()).filter((call) => call.id !== id)[n];
  await eventually(async () => (await of(0))?.state === 'ringing');
  const second = (await of(0))!.id;
  await f.on('call-answer', second);
  const other = await f.phone.place(me);
  const third = () =>
    f.list().then((all) => all.find((call) => call.id === other.id));
  await eventually(async () => (await third())?.state === 'ringing');
  await assert.rejects(
    f.on('call-answer', other.id),
    refused('call-in-progress'),
  );
  await assert.rejects(f.start(), refused('call-in-progress'));
  await f.on('call-reject', other.id);
  assert.equal((await third())!.outcome, 'declined');
  assert.match(
    (await f.list()).find((call) => call.id === second)!.state,
    /connecting|active/,
  );
});

test('a call that is over by its stanzas is not left open, and can be hung up whatever it is offered as', async (t) => {
  const f = await open(t, 'answerer');
  f.client();
  const again = (id: string, attrs: object, content: BinaryNode[] = []) => {
    const from = f.network.sides.caller.lid;
    f.side().receive({
      tag: 'call',
      attrs: { from, id: 'again' },
      content: [
        {
          tag: 'offer',
          attrs: { 'call-id': id, 'call-creator': from, ...attrs },
          content,
        },
      ],
    });
  };
  const talk = async () => {
    const theirs = await f.phone.place(f.person.replace('0101', '0102'));
    const row = () =>
      f.list().then((all) => all.find(({ id }) => id === theirs.id)!);
    await eventually(async () => (await row())?.state === 'ringing');
    await f.on('call-answer', theirs.id);
    await eventually(async () => (await row()).state === 'active');
    return { theirs, row };
  };
  const first = await talk();
  again(first.theirs.id, {}, [{ tag: 'video', attrs: {} }]);
  assert.equal((await first.row()).video, true);
  const over = await f.on('call-hangup', first.theirs.id);
  assert.equal(over.state, 'ended');
  await eventually(() => `${first.theirs.status}` === 'ended');

  const second = await talk();
  again(second.theirs.id, { is_call_ended: '1' });
  assert.equal((await second.row()).state, 'ended');
  await eventually(() => `${second.theirs.status}` === 'ended');
  assert.ok((await f.start()).request.callId);
});

test('a key calls once, also asked for together and after a restart', async (t) => {
  const f = await open(t, 'caller');
  f.client();
  const [one, two, three] = await Promise.all([
    f.start(),
    f.start(),
    f.start(),
  ]);
  assert.ok(one.request.callId);
  assert.deepEqual([two, three], [one, one]);
  assert.equal(f.offers(), 1);
  const [{ id }] = (await f.list()) as [CallView];
  assert.equal((await f.start()).request.callId, id);
  await assert.rejects(f.start('call-2'), refused('call-in-progress'));
  await assert.rejects(f.start('call-1', f.personPn), { code: 'KEY_CONFLICT' });
  await f.close();

  const again = await open(t, 'caller', {
    network: f.network,
    directory: f.directory,
  });
  const replay = await again.start();
  assert.equal(replay.request.callId, id);
  assert.equal(replay.call!.outcome, 'not-answered');
  assert.equal(f.offers(), 1);
  assert.equal(again.engines(), 0);
});

test('the key and the ID of a call are committed before its offer leaves, and a crash there calls nobody again', async (t) => {
  let atOffer: unknown[] = [];
  let directory = '';
  const f = await open(t, 'caller', {
    hook(action) {
      if (action.tag !== 'offer') return;
      // Another process reads only what was committed.
      const db = new DatabaseSync(join(directory, 'probe.sqlite'), {
        readOnly: true,
      });
      const one = (table: string) =>
        JSON.parse(String(db.prepare(`SELECT json FROM ${table}`).get()!.json));
      atOffer = [
        one('requests').callId === action.attrs['call-id'],
        one('calls').seen,
      ];
      db.close();
    },
  });
  directory = f.directory;
  f.client();
  await f.start();
  assert.deepEqual(atOffer, [true, ['offer', 'placed-here']]);
});

test('a call that a crash cut is unknown, and its key calls nobody again', async (t) => {
  const f = await open(t, 'caller', {
    seed(store) {
      const operation = { kind: 'call' as const, jid: '900000000000102@lid' };
      const request = {
        key: 'call-1',
        operation,
        messageId: null,
        callId: 'CUT',
        attempt: 'uncertain' as const,
        acceptance: 'unknown' as const,
        delivery: 'unknown' as const,
        read: 'unknown' as const,
        errorObserved: false,
      };
      store.saveRequest(request);
      const me = { id: '', lid: '900000000000101@lid' };
      store.calls.place('CUT', operation.jid, me, Date.now());
    },
  });
  const { request, call } = await f.start();
  assert.deepEqual(
    [request.attempt, call!.state, call!.outcome],
    ['uncertain', 'unknown', 'unknown'],
  );
  assert.equal(f.offers(), 0);
});

test('an offer that cannot be written down does not leave', async (t) => {
  const f = await open(t, 'caller', {
    seed: (store) =>
      store.db.exec(
        "CREATE TRIGGER full BEFORE INSERT ON calls BEGIN SELECT RAISE(ABORT,'full'); END",
      ),
  });
  const { request, call } = await f.start();
  assert.deepEqual(
    [request.notSent, request.callId, call],
    ['call-failed', undefined, null],
  );
  assert.equal(f.offers(), 0);
});

test('without a client that takes calls, the SDK answers as before and nothing loads', async (t) => {
  const f = await open(t, 'answerer');
  // One that only waits for events is not one of them.
  const left = new AbortController();
  const waiting = f.runtime.execute(
    { command: 'events', after: 1_000_000, waitMs: 60_000 },
    {},
    {},
    left.signal,
  );
  await f.phone.place(f.person.replace('0101', '0102'));
  const call = await f.until('offered');
  await eventually(() => f.side().confirmed.length > 0);
  assert.ok(f.side().confirmed.every(([, by]) => by === 'baileys'));
  assert.equal(f.engines(), 0);
  f.client();
  // It began before: the engine never had its offer.
  await assert.rejects(
    f.on('call-answer', call.id),
    refused('call-not-ringing'),
  );
  left.abort();
  await waiting;
});

test('a video or group call is seen, does not ring, and cannot be answered', async (t) => {
  const f = await open(t, 'answerer');
  f.client();
  const from = f.network.sides.caller.lid;
  const offer = (id: string, attrs: object, content: BinaryNode[] = []) =>
    f.side().receive({
      tag: 'call',
      attrs: { from, id },
      content: [
        {
          tag: 'offer',
          attrs: { 'call-id': id, 'call-creator': from, ...attrs },
          content,
        },
      ],
    });
  offer('VIDEO', {}, [{ tag: 'video', attrs: {} }]);
  offer('GROUP', { type: 'group', 'group-jid': '120363000000000077@g.us' });
  for (const id of ['VIDEO', 'GROUP'])
    for (const command of ['call-answer', 'call-reject'])
      await assert.rejects(f.on(command, id), refused('call-not-supported'));
  assert.deepEqual(
    (await f.list()).map(({ state }) => state),
    ['offered', 'offered'],
  );
  assert.equal(f.engines(), 0);
});

test('a lost connection ends the call, and the next one has an engine of its own', async (t) => {
  const f = await open(t, 'caller');
  f.client();
  const { call } = await f.start();
  const lost = f.runtime.execute({ command: 'reconnect' });
  await lost;
  const ended = (await f.list())[0]!;
  assert.deepEqual(
    [ended.id, ended.state, ended.outcome, ended.endedBy],
    [call!.id, 'ended', 'connection-lost', null],
  );
  f.isOpen();
  const again = await f.start('call-2');
  assert.equal(again.request.attempt, 'sdk-returned');
  assert.equal(f.engines(), 2);
  // What is late of the old call does not touch the new one.
  assert.equal((await f.list())[0]!.state, 'offered');
});

test('a call that rings when the connection is lost no longer rings here', async (t) => {
  const f = await open(t, 'answerer');
  f.client();
  await f.phone.place(f.person.replace('0101', '0102'));
  const { id } = await f.until('ringing');
  await f.runtime.execute({ command: 'reconnect' });
  f.isOpen();
  assert.equal((await f.list())[0]!.state, 'unknown');
  await assert.rejects(f.on('call-answer', id), refused('call-not-ringing'));
});

test('a call ends 15 s after its client leaves, unless it comes back', async (t) => {
  const f = await open(t, 'caller');
  // Of something else.
  const others = f.time.waiting(CLIENT_GONE_MS);
  const leave = f.client();
  const rings = incoming(f.phone);
  const { call } = await f.start();
  const theirs = await (await rings).accept();
  await f.until('active');
  assert.equal(f.time.waiting(CLIENT_GONE_MS), others);
  await leave();
  assert.equal(f.time.waiting(CLIENT_GONE_MS), others + 1);
  const leaveAgain = f.client();
  assert.equal(f.time.waiting(CLIENT_GONE_MS), others);
  await leaveAgain();
  f.time.pass(CLIENT_GONE_MS);
  await eventually(() => `${theirs.status}` === 'ended');
  const [over] = await f.list();
  assert.deepEqual(
    [over!.id, over!.outcome, over!.endedBy],
    [call!.id, 'completed', 'this-device'],
  );
});

/** A client with the sound of a call, and whether the runtime ended it. */
async function listen(t: TestContext, run: (c: object) => Promise<unknown>) {
  const server = createServer({ pauseOnConnect: true });
  const path = join(temporary(), 's');
  server.listen(path);
  await once(server, 'listening');
  return async (callId: string) => {
    const accepted = once(server, 'connection') as Promise<[Socket]>;
    const own = connect(path).resume();
    const [theirs] = await accepted;
    t.after(() => {
      own.destroy();
      theirs.destroy();
      server.close();
    });
    const audio = await run({ command: 'call-audio', callId });
    assert.ok(audio instanceof CallAudio);
    let isOver = false;
    void audio.open(theirs, Buffer.alloc(0)).then(() => (isOver = true));
    return { own, isOver: () => isOver };
  };
}

test('the sound is a sign of its client, and ends with a call however it ends', async (t) => {
  const f = await open(t, 'answerer');
  const others = f.time.waiting(CLIENT_GONE_MS);
  const leave = f.client();
  const me = f.person.replace('0101', '0102');
  const sound = await listen(t, f.run);
  const stateOf = async (id: string) =>
    (await f.list()).find((call) => call.id === id)?.state;
  const ring = async () => {
    const call = await f.phone.place(me);
    await eventually(async () => (await stateOf(call.id)) === 'ringing');
    return call;
  };
  await assert.rejects(sound('NONE'), refused('call-not-found'));

  // It rings, and who calls gives up.
  const given = await ring();
  const rings = await sound(given.id);
  await given.hangup();
  await eventually(rings.isOver);

  // The client leaves, and only its sound is here. Then that stops too, without an end.
  const theirs = await ring();
  const { id } = theirs;
  const talk = await sound(id);
  await f.on('call-answer', id);
  await eventually(async () => (await stateOf(id)) === 'active');
  await leave();
  f.time.pass(CLIENT_GONE_MS + 1);
  talk.own.write(Buffer.alloc(1920));
  assert.equal(f.time.waiting(CLIENT_GONE_MS), others + 1);
  assert.equal(talk.isOver(), false);
  f.time.pass(CLIENT_GONE_MS);
  await eventually(() => `${theirs.status}` === 'ended');
  assert.equal(talk.isOver(), true);

  // A connection that is lost takes what rings with it.
  f.client();
  const last = await sound((await ring()).id);
  await f.runtime.execute({ command: 'reconnect' });
  await eventually(last.isOver);
});

test('nobody answers, and the call ends as in WhatsApp Web', async (t) => {
  const f = await open(t, 'caller');
  f.client();
  await f.start();
  f.time.pass(RINGS_MS);
  const over = await f.until('ended');
  assert.equal(over.outcome, 'not-answered');
  await eventually(() =>
    f.network.stanzas.some(({ tag }) => tag === 'terminate'),
  );
});

test('a runtime that stops tells the other side, and waits for nobody', async (t) => {
  const f = await open(t, 'caller');
  f.client();
  const rings = incoming(f.phone);
  await f.start();
  const theirs = await (await rings).accept();
  await f.until('active');
  await f.close();
  await eventually(() => `${theirs.status}` === 'ended');
  stored(f.directory, (store) => {
    const [call] = store.calls.list(1, 0);
    assert.deepEqual(
      [call!.outcome, call!.endedBy],
      ['completed', 'this-device'],
    );
  });
});

test('a call given up before its offer never leaves, nor passes for the next one', async (t) => {
  const held = gate();
  const f = await open(t, 'caller');
  const { sock } = f.side();
  const devices = sock.getUSyncDevices;
  sock.getUSyncDevices = async (...args) => {
    await held.promise;
    return devices(...args);
  };
  const first = f.start();
  await eventually(() => f.engines() === 1);
  await eventually(
    async () =>
      (await f.run<RequestRecord | null>({
        command: 'request',
        key: 'call-1',
      })) !== null,
  );
  f.time.pass(CLIENT_GONE_MS);
  sock.getUSyncDevices = devices;
  const second = await f.start('call-2');
  held.release();
  // What gave it up is not waited for longer than this.
  f.time.pass(STANZA_MS);
  const { request } = await first;
  assert.deepEqual(
    [request.notSent, request.callId],
    ['call-failed', undefined],
  );
  assert.equal(f.offers(), 1);
  assert.deepEqual(
    (await f.list()).map(({ id }) => id),
    [second.request.callId],
  );
});

test('a call that takes too long to leave never does', async (t) => {
  const f = await open(t, 'caller');
  f.client();
  const held = gate();
  f.side().sock.getUSyncDevices = async () => {
    await held.promise;
    return [{ jid: f.person.replace('@', ':1@') }] as never;
  };
  const call = f.start();
  await eventually(() => f.time.waiting(SETUP_MS) > 0);
  f.time.pass(SETUP_MS);
  const { request } = await call;
  held.release();
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(
    [request.notSent, f.offers(), await f.list()],
    ['call-failed', 0, []],
  );
});

test('an engine that hangs or does not load leaves the messages alone', async (t) => {
  const silent = { on: () => {}, place: () => new Promise(() => {}) };
  let isLoading = false;
  const f = await open(t, 'answerer', {
    createEngine: async () => {
      if (!isLoading)
        throw new CommandError('PRECONDITION_FAILED', 'No engine', {
          details: { reason: 'calls-unavailable' },
        });
      return {
        ...unused,
        manager: silent as unknown as CallManager,
        receive: () => new Promise<undefined>(() => {}),
        close: () => {},
      } satisfies CallEngine;
    },
  });
  f.client();
  const me = f.person.replace('0101', '0102');
  await assert.rejects(f.start(), refused('calls-unavailable'));
  // Nothing was done with the key.
  assert.equal(await f.run({ command: 'request', key: 'call-1' }), null);
  const unheard = await f.phone.place(me);
  await eventually(() => f.side().confirmed.length > 0);
  await unheard.hangup();
  isLoading = true;
  f.side().confirmed.length = 0;
  await f.phone.place(me);
  await eventually(() => f.time.waiting(STANZA_MS) > 0);
  assert.deepEqual(f.side().confirmed, []);
  f.time.pass(STANZA_MS);
  await eventually(() => f.side().confirmed.length > 0);
  assert.equal(f.side().confirmed[0]![1], 'baileys');
  // A call that stays in the engine delays the end of the runtime no longer than this.
  void f.start('call-2').catch(() => {});
  await eventually(() => f.engines() > 2);
  await eventually(
    async () => (await f.run({ command: 'request', key: 'call-2' })) !== null,
  );
  const closing = f.close();
  f.time.pass(GOODBYE_MS);
  await closing;
});

test('a number is called only by the LID that WhatsApp proves', async (t) => {
  const f = await open(t, 'caller', { route: null });
  await assert.rejects(
    f.start('call-1', f.personPn),
    refused('route-unproven'),
  );
  await assert.rejects(
    f.start('call-1', '900000000000101@lid'),
    (error) => error instanceof CommandError,
  );
  const proven = await open(t, 'caller');
  const { call } = await proven.start('call-1', proven.personPn);
  assert.equal(call!.jid, proven.person);
});

test('a runtime for one person neither calls nor answers another', async (t) => {
  const f = await open(t, 'answerer', {
    allowedJid: '12025550177@s.whatsapp.net',
  });
  f.client();
  await assert.rejects(f.start(), refused('recipient-not-allowed'));
  await f.phone.place(f.person.replace('0101', '0102'));
  const { id } = await f.until('offered');
  await assert.rejects(f.on('call-answer', id), refused('call-not-ringing'));
});

test('neither the journal nor the logs say with whom a call was', async (t) => {
  const f = await open(t, 'caller', {
    seed: (store) => configureObservability(store.directory, true),
  });
  f.client();
  const rings = incoming(f.phone);
  const { call } = await f.start('call-1', f.personPn);
  await (await rings).accept();
  await f.until('active');
  await f.on('call-hangup', call!.id);
  const journal = JSON.stringify(await f.run({ command: 'events', after: 0 }));
  await f.close();
  const logs = (readdirSync(f.directory, { recursive: true }) as string[])
    .filter((name) => /\.(jsonl|log)$/.test(name))
    .map((name) => readFileSync(join(f.directory, name), 'utf8'));
  assert.ok(logs.length);
  const key = '0123456789abcdef0123456789abcdef';
  for (const secret of ['000102', '5550102', '127.0.0.1', key, 'qrvM'])
    for (const text of [journal, ...logs]) assert.ok(!text.includes(secret));
});

test('the view of the socket keeps its handler and says nothing of errors', async () => {
  const side = callSocket('0101');
  const { manager, receive, close } = await createCallEngine(side.sock, {
    beforeOffer: () => {},
  });
  assert.equal(side.hasHandler(), false);
  const broken = { tag: 'call', attrs: { from: side.lid, id: 'x' } };
  assert.deepEqual(await receive(broken), { ack: 'baileys' });
  close();
  await assert.rejects(manager.place('900000000000102@lid'));
});

test('with the engine on, the pinned SDK still confirms only what was written down', async () => {
  const sdk = await offlineSdk();
  const directory = temporary();
  stored(directory, (store) => store.set('auth', 'creds', sdk.creds));
  let by: 'baileys' | 'handled' = 'handled';
  const known: unknown[] = [];
  const acks = () => sdk.sent.filter(({ tag }) => tag === 'ack').length;
  const runtime = createRuntime(
    { dataDir: directory, connect: true },
    () => sdk.sock,
    handClock().clock,
    undefined,
    async () => ({
      ...unused,
      manager: { on: () => {} } as unknown as CallManager,
      async receive() {
        const rows = (await runtime.execute({
          command: 'calls',
          limit: 20,
          offset: 0,
        })) as CallView[];
        known.push([rows.length, rows[0]?.outcome, acks()]);
        return { ack: by };
      },
      close: () => {},
    }),
  );
  try {
    runtime.start();
    sdk.sock.ev.emit('connection.update', { connection: 'open' });
    const left = new AbortController();
    const wait = runtime.execute(
      { command: 'events', after: 1e6, waitMs: 60_000, takesCalls: true },
      {},
      {},
      left.signal,
    );
    const from = jids.anaLid;
    const stanza = (tag: string) => ({
      tag: 'call',
      attrs: { from, id: tag, t: String(T0) },
      content: [{ tag, attrs: { 'call-id': 'CALL', 'call-creator': from } }],
    });
    const before = acks();
    await sdk.receive(stanza('offer'));
    assert.equal(acks(), before);
    by = 'baileys';
    await sdk.receive(stanza('terminate'));
    assert.equal(acks(), before + 1);
    assert.deepEqual(known, [
      [1, null, before],
      [1, 'not-answered', before],
    ]);
    left.abort();
    await wait;
  } finally {
    void runtime.stop().catch(() => {});
    await sdk.close();
  }
});

type Dialer = ReturnType<typeof watchedDialer>;
/** A call that rings at a runtime whose servers are watched, and who made it. */
async function ringing(
  t: TestContext,
  prepare: (network: Network, dialer: Dialer) => void = () => {},
  hook: (
    network: Network,
    dialer: Dialer,
    action: BinaryNode,
  ) => unknown = () => {},
) {
  const network = await callNetwork();
  const dialer = watchedDialer();
  prepare(network, dialer);
  const f = await open(t, 'answerer', {
    network,
    dialRelay: dialer.dial,
    hook: (action) => hook(network, dialer, action),
  });
  t.after(() => network.close());
  const leave = f.client();
  const me = f.person.replace('0101', '0102');
  const theirs = await f.phone.place(me);
  const { id } = await f.until('ringing');
  const told = (tag: string) =>
    network.stanzas.filter((one) => one.from === '0102' && one.tag === tag)
      .length;
  return { ...f, network, dialer, leave, theirs, id, told, me };
}

test('the servers are open before the answer, and who calls is told once that it rings', async (t) => {
  const f = await ringing(t);
  const { ports } = f.network;
  await eventually(() => f.dialer.open().length === 3);
  await eventually(() => f.told('relaylatency') === 1);
  assert.equal(f.told('preaccept'), 1);
  assert.equal(f.told('accept'), 0);
  // Only the person who calls asks a server for a place.
  await eventually(() => f.network.allocations.length > 0);
  assert.equal(f.network.allocations.length, 1);
  await f.on('call-answer', f.id);
  await f.until('active');
  await active(f.theirs);
  assert.deepEqual(f.dialer.dialed, ports);
  await eventually(() => f.dialer.open().length === 1);
  assert.deepEqual(f.dialer.open(), [ports[0]]);
  assert.deepEqual([f.told('preaccept'), f.told('accept')], [1, 1]);
  await f.on('call-hangup', f.id);
  await eventually(() => f.dialer.open().length === 0);
});

test('with the first server silent, a call is answered by another, with its token', async (t) => {
  const f = await ringing(t, ({ ports }, { silent }) =>
    silent.set(ports[0]!, new Promise(() => {})),
  );
  const before = f.network.allocations.length;
  await f.on('call-answer', f.id);
  await f.until('active');
  assert.deepEqual(f.network.allocations.slice(before), [1]);
  assert.deepEqual(f.dialer.open(), [f.network.ports[1]]);
});

test('with the first server silent, a call is made by another', async (t) => {
  const network = await callNetwork();
  t.after(() => network.close());
  const dialer = watchedDialer();
  dialer.silent.set(network.ports[0]!, new Promise(() => {}));
  const f = await open(t, 'caller', { network, dialRelay: dialer.dial });
  f.client();
  const rings = incoming(f.phone);
  await f.start();
  await (await rings).accept();
  await f.until('active');
  assert.deepEqual(network.allocations.toSorted(), [0, 1]);
  assert.deepEqual(dialer.open(), [network.ports[1]]);
});

test('a server that falls while it rings gives its place to another', async (t) => {
  const f = await ringing(t);
  await eventually(() => f.dialer.open().length === 3);
  const before = f.network.allocations.length;
  f.dialer.fall(f.network.ports[0]!);
  await eventually(() => f.told('relaylatency') === 2);
  await f.on('call-answer', f.id);
  await f.until('active');
  assert.deepEqual(f.network.allocations.slice(before), [1]);
});

for (const [how, act] of [
  ['declined', (f) => f.on('call-reject', f.id)],
  ['given up by who made it', (f) => f.theirs.hangup()],
  [
    'answered on another device',
    async (f) =>
      f.side().receive({
        tag: 'call',
        attrs: { from: f.network.sides.caller.lid, id: 'elsewhere' },
        content: [
          {
            tag: 'terminate',
            attrs: {
              'call-id': f.id,
              'call-creator': f.network.sides.caller.lid,
              reason: 'accepted_elsewhere',
            },
          },
        ],
      }),
  ],
  [
    'without a client',
    async (f) => {
      await f.leave();
      f.time.pass(CLIENT_GONE_MS);
    },
  ],
  ['lost with its connection', (f) => f.runtime.execute(reconnect)],
] as [string, (f: Awaited<ReturnType<typeof ringing>>) => Promise<unknown>][])
  test(`a call that is ${how} leaves no server open`, async (t) => {
    let release = () => {};
    const late = new Promise<void>((resolve) => (release = resolve));
    const f = await ringing(t, ({ ports }, { silent }) =>
      silent.set(ports[2]!, late),
    );
    await eventually(() => f.dialer.open().length === 2);
    await act(f);
    await eventually(() => f.dialer.open().length === 0);
    // One that opens late is closed too.
    release();
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.deepEqual(f.dialer.open(), []);
    assert.equal(f.dialer.dialed.length, 3);
  });
const reconnect = { command: 'reconnect' } as const;

test('a second call that rings opens no server', async (t) => {
  const f = await ringing(t);
  await f.on('call-answer', f.id);
  await f.until('active');
  const second = await f.phone.place(f.me);
  await eventually(async () =>
    (await f.list()).some(
      ({ id, state }) => id === second.id && state === 'ringing',
    ),
  );
  assert.equal(f.dialer.dialed.length, 3);
});

test('a hang-up before any server opens reaches the other side at once', async (t) => {
  const f = await ringing(t, ({ ports }, { silent }) => {
    for (const port of ports) silent.set(port, new Promise(() => {}));
  });
  const answer = f.on('call-answer', f.id);
  const over = await f.on('call-hangup', f.id);
  assert.equal(over.state, 'ended');
  await assert.rejects(answer, refused('call-failed'));
  await eventually(() => `${f.theirs.status}` === 'ended');
  assert.deepEqual([f.told('accept'), f.told('reject')], [0, 1]);
});

test('a hang-up after the answer left, while its server is dialed, reaches the other side at once', async (t) => {
  const f = await ringing(
    t,
    ({ ports }, { silent }) => {
      for (const port of ports.slice(1))
        silent.set(port, new Promise(() => {}));
    },
    // The only server falls with the answer, and does not open again.
    async ({ ports }, { silent, fall, open }, { tag }) => {
      if (tag !== 'accept') return;
      silent.set(ports[0]!, new Promise(() => {}));
      fall(ports[0]!);
      await eventually(() => open().length === 0);
    },
  );
  const answer = f.on('call-answer', f.id);
  await eventually(() => f.dialer.dialed.length === 4);
  const over = await f.on('call-hangup', f.id);
  assert.equal(over.outcome, 'completed');
  await assert.rejects(answer, refused('call-failed'));
  await eventually(() => `${f.theirs.status}` === 'ended');
  assert.deepEqual([f.told('accept'), f.told('terminate')], [1, 1]);
});
