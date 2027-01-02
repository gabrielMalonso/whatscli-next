import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import * as fc from 'fast-check';
import type { BinaryNode } from 'baileys';
import { configureObservability } from '../src/observability.js';
import { callLog } from '../src/runtime-calls.js';
import { RING_LIMIT_MS } from '../src/store-calls.js';
import { Store } from '../src/store.js';
import { bob, fixture, group, lid, pn } from './fixtures/send-runtime.js';
import { cli, eventually, runProbe, stored, tempDir } from './helpers.js';
import { jids, offlineSdk, T0 } from './sdk-shapes/harness.js';

const me = { id: '12025550199:7@s.whatsapp.net', lid: '900000000000299:7@lid' };
const myLid = '900000000000299@lid';
const base = 1_700_000_000;
const now = base * 1000;

type Attrs = Record<string, string>;
/** A fictional stanza of a call, `after` seconds from the offer; the keys and servers are invented. */
function call(
  tag: string,
  attrs: Attrs = {},
  {
    from = lid.replace('@', ':38@'),
    after = 0,
    offline = false,
    id = 'CALL1',
    creator = lid.replace('@', ':38@'),
    children = [],
  }: {
    from?: string;
    after?: number;
    offline?: boolean;
    id?: string;
    creator?: string;
    children?: BinaryNode[];
  } = {},
): BinaryNode {
  return {
    tag: 'call',
    attrs: {
      from,
      id: `stanza-${tag}-${after}`,
      t: String(base + after),
      ...(offline ? { offline: '1' } : {}),
    },
    content: [
      {
        tag,
        attrs: { 'call-id': id, 'call-creator': creator, ...attrs },
        content: [
          { tag: 'audio', attrs: { enc: 'opus', rate: '16000' } },
          { tag: 'enc', attrs: {}, content: Buffer.from('FICTIONAL-KEY') },
          { tag: 'relay', attrs: { address: '192.0.2.77' } },
          ...children,
        ],
      },
    ],
  };
}
const video: BinaryNode = { tag: 'video', attrs: {} };
const mine = { creator: myLid };

function open(t: TestContext) {
  const store = new Store(tempDir(t));
  t.after(() => store.close());
  const list = (jid?: string) => store.calls.list(100, 0, jid);
  return {
    store,
    list,
    see: (...nodes: BinaryNode[]) =>
      nodes.forEach((node) => store.calls.observe(node, me, now)),
    journal: () =>
      (store.events(0, { kind: 'calls' }) as { data: unknown }[]).map(
        ({ data }) => data,
      ),
  };
}
/** How one call is told after these stanzas. */
function told(t: TestContext, ...nodes: BinaryNode[]) {
  const { see, list } = open(t);
  see(...nodes);
  const { state, outcome, direction } = list()[0]!;
  return [direction, state, outcome];
}

test('a received call tells who, when, its kind and how it ended, and no more', (t) => {
  const { see, list, journal } = open(t);
  see(call('offer', { caller_pn: pn }, { children: [video] }));
  const offered = {
    id: 'CALL1',
    jid: lid,
    direction: 'incoming',
    group: false,
    video: true,
    caller: lid,
    callerPn: pn,
    state: 'offered',
    outcome: null,
    endedBy: null,
    startedAt: now,
    ringingAt: null,
    answeredAt: null,
    activeAt: null,
    endedAt: null,
  };
  assert.deepEqual(list(), [offered]);
  see(
    call('relaylatency', { latency: '40' }, { after: 1 }),
    call('terminate', {}, { after: 9 }),
  );
  assert.deepEqual(list(), [
    {
      ...offered,
      state: 'ended',
      outcome: 'not-answered',
      endedAt: now + 9000,
    },
  ]);
  assert.deepEqual(journal(), [
    { id: 'CALL1', state: 'offered', outcome: null },
    { id: 'CALL1', state: 'ended', outcome: 'not-answered' },
  ]);
});

test('each end of a call is told apart, and only what was seen is claimed', (t) => {
  const offer = call('offer');
  const end = (reason: string) => call('terminate', { reason }, { after: 5 });
  const incoming = (...nodes: BinaryNode[]) => told(t, offer, ...nodes);
  const ended = (outcome: string) => ['incoming', 'ended', outcome];
  assert.deepEqual(incoming(end('timeout')), ended('not-answered'));
  assert.deepEqual(
    incoming(end('accepted_elsewhere')),
    ended('answered-elsewhere'),
  );
  assert.deepEqual(
    incoming(end('rejected_elsewhere')),
    ended('declined-elsewhere'),
  );
  assert.deepEqual(
    incoming(call('reject', {}, { from: '900000000000299:3@lid' })),
    ended('declined-elsewhere'),
  );
  assert.deepEqual(incoming(end('something_new')), ended('unknown'));
  // The reason that says more stays when the call is then over for everyone.
  assert.deepEqual(
    incoming(end('accepted_elsewhere'), call('terminate', {}, { after: 60 })),
    ended('answered-elsewhere'),
  );
  // It lasted, so somebody answered.
  assert.deepEqual(
    incoming(call('terminate', { duration: '14' })),
    ended('unknown'),
  );
  // Without the offer, an end with no reason of its own is not a missed call.
  assert.deepEqual(told(t, call('terminate')), ended('unknown'));
  assert.deepEqual(told(t, end('timeout')), ended('unknown'));
  assert.deepEqual(
    told(t, end('accepted_elsewhere')),
    ended('answered-elsewhere'),
  );
  // It waited at the server, and says itself that it is over.
  assert.deepEqual(
    told(t, call('offer', { is_call_ended: '1' }, { offline: true })),
    ended('not-answered'),
  );
});

test('a call of the account itself is outgoing, and says what the other side did', (t) => {
  const outgoing = (...nodes: [string, Attrs?][]) =>
    told(
      t,
      call('offer', {}, { ...mine, from: myLid }),
      ...nodes.map(([tag, attrs]) => call(tag, attrs, mine)),
    );
  assert.deepEqual(outgoing(['accept']), ['outgoing', 'answered', null]);
  const ended = (outcome: string) => ['outgoing', 'ended', outcome];
  assert.deepEqual(outgoing(['accept'], ['terminate']), ended('completed'));
  assert.deepEqual(outgoing(['reject'], ['terminate']), ended('declined'));
  // One device cannot take it, and the others still ring.
  assert.deepEqual(outgoing(['reject', { reason: 'busy' }]), [
    'outgoing',
    'offered',
    null,
  ]);
  assert.deepEqual(
    outgoing(['terminate', { reason: 'timeout' }]),
    ended('not-answered'),
  );
  // Its answer may have gone only to the device that called.
  assert.deepEqual(outgoing(['terminate']), ended('unknown'));

  const { store, see, list } = open(t);
  see(
    call('offer', {}, { ...mine, from: myLid }),
    call('accept', {}, { ...mine, after: 2 }),
  );
  assert.equal(list()[0]!.jid, lid);
  // Nobody else answers it, and no reason turns it into a received one.
  see(
    call('terminate', {}, { ...mine, from: bob, after: 3 }),
    call(
      'terminate',
      { reason: 'accepted_elsewhere' },
      { from: lid, creator: '' },
    ),
  );
  assert.deepEqual(
    [list()[0]!.direction, list()[0]!.outcome],
    ['outgoing', 'unknown'],
  );
  // With no LID of the account, that caller could be the account.
  store.calls.observe(call('offer', {}, { id: 'CALL2' }), { id: me.id }, now);
  const other = list().find(({ id }) => id === 'CALL2')!;
  assert.deepEqual(
    [other.direction, other.jid, other.caller],
    [null, null, lid],
  );
});

test('a group call is marked as one, and one member does not end it', (t) => {
  const { see, list } = open(t);
  const inGroup = { type: 'group', 'group-jid': group };
  see(call('offer', inGroup));
  const [row] = list();
  assert.deepEqual([row!.group, row!.jid, row!.caller], [true, group, lid]);
  see(call('terminate', { reason: 'group_call_ended' }, { after: 30 }));
  assert.equal(list(group)[0]!.outcome, 'not-answered');

  see(
    call('offer_notice', { type: 'group', media: 'video' }, { id: 'NOTICE' }),
    call(
      'offer',
      {},
      {
        id: 'PEOPLE',
        children: [
          {
            tag: 'group_info',
            attrs: {},
            content: [{ tag: 'user', attrs: { jid: bob } }],
          },
        ],
      },
    ),
  );
  for (const id of ['NOTICE', 'PEOPLE']) {
    const { group, jid, video } = list().find((one) => one.id === id)!;
    // No group was named, and the caller is not one.
    assert.deepEqual([group, jid, video], [true, null, id === 'NOTICE']);
  }

  see(
    call('offer', inGroup, { ...mine, id: 'OWN', from: myLid }),
    call('reject', {}, { ...mine, id: 'OWN', after: 3 }),
  );
  const own = list().find(({ id }) => id === 'OWN')!;
  assert.deepEqual([own.state, own.endedAt], ['offered', null]);
});

test('no order or repetition of the stanzas changes a call, or tells it twice', async (t) => {
  const stanzas = [
    call('offer', { caller_pn: pn }),
    call('offer', { caller_pn: pn }, { offline: true }),
    call('relaylatency'),
    call('terminate', { reason: 'accepted_elsewhere' }, { after: 4 }),
    call('terminate', {}, { after: 20, offline: true }),
  ];
  const { store, see, list, journal } = open(t);
  see(...stanzas);
  const expected = list();
  const entries = journal();
  see(...stanzas, ...stanzas);
  assert.deepEqual(journal(), entries);
  await fc.assert(
    fc.property(
      fc.shuffledSubarray([...stanzas, ...stanzas], { minLength: 10 }),
      (shuffled) => {
        store.db.exec('DELETE FROM calls');
        see(...shuffled);
        assert.deepEqual(list(), expected);
      },
    ),
    { numRuns: 200, seed: 1 },
  );
});

test('the number of a caller proves nothing, and nobody else changes the call', (t) => {
  const { store, see, list } = open(t);
  see(call('offer', { caller_pn: pn }));
  // The number came with the call alone: it is not a proven pair, nor a send route.
  assert.equal(store.linkedPeer(lid)?.mapping, 'unknown');
  assert.equal(store.contactView(lid).phone, null);
  assert.deepEqual(list(pn), []);
  see(call('terminate', {}, { creator: bob, from: bob, after: 1 }));
  assert.equal(list()[0]!.state, 'offered');
  // A LID where a number should be is not one.
  see(call('offer', { caller_pn: bob }, { id: 'CALL2' }));
  assert.equal(list().find(({ id }) => id === 'CALL2')!.callerPn, null);

  store.observeMapping(pn, lid, 'lid-mapping.update');
  assert.equal(list(pn).length, 2);
  see(call('terminate', {}, { creator: pn, after: 2 }));
  assert.equal(list(pn).find(({ id }) => id === 'CALL1')!.state, 'ended');
});

test('a broken stanza of a call is left out', (t) => {
  const { see, list } = open(t);
  see(
    { tag: 'call', attrs: {} },
    { tag: 'call', attrs: { from: lid }, content: Buffer.from('x') },
    call('offer', { 'call-id': '' }),
    call('group_update'),
  );
  assert.deepEqual(list(), []);
  const odd = call('offer', { 'call-creator': 'nobody' });
  odd.attrs.t = 'soon';
  see(odd);
  const [row] = list();
  assert.deepEqual([row!.caller, row!.jid, row!.startedAt], [null, null, now]);
});

test('a call whose end never comes stops ringing as unknown, and a late end still counts', (t) => {
  const store = new Store(tempDir(t));
  t.after(() => store.close());
  let time = now;
  let timer = undefined as { callback: () => void; wait: number } | undefined;
  const calls = callLog({
    store,
    fatal: () => assert.fail('No fatal failure'),
    me: () => me,
    connected: () => assert.fail('Nobody calls'),
    allowedJid: undefined,
    requireAllowedJid: undefined,
    createEngine: () => assert.fail('No engine is asked for'),
    clock: {
      now: () => time,
      schedule(callback, wait) {
        const mineTimer = { callback, wait };
        timer = mineTimer;
        return () => {
          if (timer === mineTimer) timer = undefined;
        };
      },
    },
  });
  let receive!: (node: BinaryNode) => void;
  calls.follow(
    {
      ws: {
        on: (_name: string, listener: typeof receive) => (receive = listener),
      },
      ev: { on: () => {} },
      setCallStanzaHandler: () => {},
    } as never,
    (write) => write(),
  );
  const waiting = () => timer?.wait;
  const states = () =>
    store.calls
      .list(10, 0)
      .map(({ id, state, outcome }) => [id, state, outcome]);
  receive(call('offer'));
  assert.equal(timer?.wait, RING_LIMIT_MS);
  time += 50_000;
  receive(call('offer', {}, { id: 'CALL2', after: 50 }));
  assert.equal(timer?.wait, RING_LIMIT_MS - 50_000);
  time += RING_LIMIT_MS - 50_000;
  timer!.callback();
  assert.deepEqual(states(), [
    ['CALL2', 'offered', null],
    ['CALL1', 'unknown', 'unknown'],
  ]);
  assert.equal(timer?.wait, 50_000);
  // One that waited at the server is old already: it never looks like ringing.
  receive(call('offer', {}, { id: 'OLD', after: -900, offline: true }));
  assert.deepEqual(states()[2], ['OLD', 'unknown', 'unknown']);
  receive(call('terminate', {}, { offline: true, after: 30 }));
  assert.deepEqual(states()[1], ['CALL1', 'ended', 'not-answered']);

  // A member who declines, of a group call whose offer was not seen, leaves no timer behind.
  receive(call('reject', { 'group-jid': group }, { ...mine, id: 'GROUP' }));
  receive(call('terminate', {}, { id: 'CALL2', after: 60 }));
  assert.ok(!timer);

  // After a restart, an answered call may be over. One that still rings goes on.
  receive(call('offer', {}, { ...mine, id: 'OWN', from: myLid }));
  receive(call('accept', {}, { ...mine, id: 'OWN' }));
  receive(call('offer', {}, { id: 'RINGS' }));
  assert.equal(calls.stop(), undefined);
  assert.ok(!timer);
  calls.resume();
  const after = new Map(states().map(([id, state]) => [id, state]));
  assert.deepEqual(
    [after.get('OWN'), after.get('RINGS')],
    ['unknown', 'offered'],
  );
  assert.equal(waiting(), RING_LIMIT_MS);
});

test('the runtime answers calls and wakes who waits for them, over a restart', async () => {
  const f = fixture({
    seed: (store) => configureObservability(store.directory, true),
  });
  const calls = { command: 'calls', limit: 20, offset: 0 } as const;
  const at = Math.floor(Date.now() / 1000) - base;
  const ring = call('offer', { caller_pn: pn }, { after: at });
  const events = (after: number, waitMs?: number) =>
    f.runtime.execute({
      command: 'events',
      after,
      kind: 'calls',
      ...(waitMs ? { waitMs } : {}),
    }) as Promise<{ sequence: number; data: unknown }[]>;
  const waited = events(0, 5000);
  f.ws.emit('CB:call', ring);
  const [entry] = await waited;
  assert.deepEqual(entry!.data, {
    id: 'CALL1',
    state: 'offered',
    outcome: null,
  });
  f.ws.emit('CB:call', ring);
  f.ws.emit('CB:call', call('terminate', {}, { after: at + 4 }));
  assert.equal((await events(entry!.sequence)).length, 1);
  const rows = await f.runtime.execute(calls);
  assert.equal((rows as unknown[]).length, 1);
  await f.close();

  // Beside the database there are only logs, which have none of it.
  for (const name of readdirSync(f.directory, {
    recursive: true,
  }) as string[]) {
    if (!/\.(jsonl|log)$/.test(name)) continue;
    const text = readFileSync(join(f.directory, name), 'utf8');
    for (const secret of ['CALL1', '12025550101', '900000000000201', '192.0.2'])
      assert.ok(!text.includes(secret), `${name} has ${secret}`);
  }
  // What the store keeps has no key or server either.
  const kept = stored(f.directory, (store) =>
    JSON.stringify(store.db.prepare('SELECT * FROM calls').all()),
  );
  assert.doesNotMatch(kept, /192\.0\.2|FICTIONAL|opus|enc/);

  const again = fixture({ directory: f.directory });
  try {
    assert.deepEqual(await again.runtime.execute(calls), rows);
    again.ws.emit('CB:call', call('offer', {}, { after: at, offline: true }));
    assert.deepEqual(await again.runtime.execute(calls), rows);
  } finally {
    await again.close();
  }
});

test('a database of an older build gets its place for calls as it opens', (t) => {
  const directory = tempDir(t);
  stored(directory, (store) => {
    store.event('connection', {});
    store.db.exec('DROP TABLE calls');
  });
  stored(directory, (store) => {
    assert.deepEqual(store.calls.list(20, 0), []);
    store.calls.observe(call('offer'), me, now);
    assert.equal(store.calls.list(20, 0).length, 1);
    assert.equal(store.events(0, { kind: 'connection' }).length, 1);
  });
});

test('calls pages from the last one, by person too, and refuses what it does not take', async (t) => {
  const directory = tempDir(t);
  stored(directory, (store) => {
    for (const [after, creator] of [lid, bob, lid].entries())
      store.calls.observe(
        call('offer', {}, { id: `C${after}`, after, creator, from: creator }),
        me,
        now,
      );
  });
  const ask = (more: object) => ({ id: 'x', command: 'calls', ...more });
  const answers = runProbe(directory, [
    ask({}),
    ask({ limit: 1, offset: 1 }),
    ask({ jid: lid }),
    ask({ jid: 'Ana' }),
    ask({ limit: 101 }),
  ]);
  const ids = answers.map(
    ({ data, error }) =>
      (data as { id: string }[] | undefined)?.map(({ id }) => id) ??
      typeof error,
  );
  assert.deepEqual(ids.slice(0, 3), [['C2', 'C1', 'C0'], ['C1'], ['C2', 'C0']]);
  assert.deepEqual(
    answers.slice(3).map(({ code }) => code),
    ['INVALID_ARGUMENT', 'INVALID_ARGUMENT'],
  );
});

test('decision: an agent sees the calls, and has no command to make, answer or decline one', async (t) => {
  const directory = tempDir(t);
  const { data } = await cli(directory, 'help');
  const { commands } = data as { commands: Record<string, string> };
  assert.deepEqual(
    Object.keys(commands).filter((name) => /call/.test(name)),
    ['calls'],
  );
  for (const name of ['call', 'call-start', 'call-answer', 'call-reject'])
    assert.equal((await cli(directory, name)).code, 'INVALID_ARGUMENT');
});

test('the pinned SDK still hands over the stanza of a call, whose reason its event hides', async (t) => {
  const sdk = await offlineSdk();
  const { store, list } = open(t);
  const statuses: string[] = [];
  try {
    sdk.sock.ev.on('call', ([event]) => void statuses.push(event!.status));
    let confirmed = 0;
    sdk.sock.ws.on('CB:call', (node: BinaryNode) => {
      // Written down before the SDK confirms it, after which it is never sent again.
      confirmed += sdk.sent.filter(({ tag }) => tag === 'ack').length;
      store.calls.observe(node, sdk.creds.me, T0 * 1000);
    });
    const from = jids.anaLid;
    const of = { from, creator: from, after: T0 - base };
    await sdk.receive(call('offer', {}, of));
    assert.equal(confirmed, 0);
    await sdk.receive(call('terminate', { reason: 'rejected_elsewhere' }, of));
    await eventually(() => statuses.length === 2);
    assert.deepEqual(statuses, ['offer', 'terminate']);
    assert.equal(list()[0]!.outcome, 'declined-elsewhere');
  } finally {
    await sdk.close();
  }
});

test('nobody passes for another caller, or changes how the call of another ended', (t) => {
  const { see, list } = open(t);
  const rowOf = (id: string) => list().find((row) => row.id === id)!;
  const claims = (row: ReturnType<typeof rowOf>) => [
    row.caller,
    row.jid,
    row.direction,
  ];
  // Bob says that the other person calls, and then that the account called him.
  const forged = { from: bob, id: 'FORGED' };
  see(
    call('offer', { caller_pn: pn }, forged),
    call('terminate', {}, { ...forged, after: 5 }),
  );
  assert.deepEqual(claims(rowOf('FORGED')), [null, null, null]);
  assert.equal(rowOf('FORGED').callerPn, null);
  const own = { ...mine, from: bob, id: 'OWN' };
  see(...['offer', 'accept', 'terminate'].map((tag) => call(tag, {}, own)));
  assert.deepEqual(claims(rowOf('OWN')), [null, null, null]);
  assert.notEqual(rowOf('OWN').outcome, 'completed');

  // Nor does a third person take the place of a caller who was not told.
  see(call('terminate', {}, { id: 'FORGED', from: lid, creator: lid }));
  assert.equal(rowOf('FORGED').caller, null);

  // He knows the ID of a real call of the other person.
  see(call('offer'));
  for (const reason of ['accepted_elsewhere', 'rejected_elsewhere'])
    for (const creator of [lid, ''])
      see(call('terminate', { reason }, { from: bob, creator }));
  assert.equal(rowOf('CALL1').state, 'offered');
  see(call('terminate', {}, { after: 9 }));
  assert.equal(rowOf('CALL1').outcome, 'not-answered');

  // In a group call, a member does not say what the devices of the account did.
  const ring = { type: 'group', 'group-jid': group };
  const elsewhere = { reason: 'accepted_elsewhere' };
  const member = call('terminate', elsewhere, { id: 'GROUP', from: bob });
  see(call('offer', ring, { id: 'GROUP', from: group }), member, member);
  assert.equal(rowOf('GROUP').outcome, 'unknown');
  see(call('terminate', elsewhere, { id: 'GROUP', from: group }));
  assert.equal(rowOf('GROUP').outcome, 'answered-elsewhere');
});
