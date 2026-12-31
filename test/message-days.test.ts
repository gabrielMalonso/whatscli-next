import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { proto } from 'baileys';
import type { WAMessage } from 'baileys';
import { CommandError } from '../src/errors.js';
import { daysOf, sinceSeconds } from '../src/message-days.js';
import { parseCommand } from '../src/protocol.js';
import { createRuntime } from '../src/runtime.js';
import { Store } from '../src/store.js';
import { fakeDaemon, runCli, tempDir } from './helpers.js';

// Fictional identities only.
const pn = '12025550101@s.whatsapp.net';
const lid = '123450001@lid';
const saoPaulo = 'America/Sao_Paulo';
const seconds = (iso: string) => Date.parse(iso) / 1000;

const say = (id: string, at: string | number, jid = pn): WAMessage => ({
  key: { remoteJid: jid, id, fromMe: false },
  messageTimestamp: typeof at === 'number' ? at : seconds(at),
  message: { conversation: `Fictional ${id}` },
});

type Answer = Record<string, unknown> & { messages: { id: string }[] };

/** A runtime over what was seeded, and what it answers to a command of the socket. */
function serve(t: TestContext, seed: (store: Store) => void) {
  const directory = tempDir(t);
  const store = new Store(directory);
  store.transaction(() => seed(store));
  store.close();
  const runtime = createRuntime({ dataDir: directory, connect: false });
  t.after(() => runtime.close());
  return async (command: Record<string, unknown>) =>
    (await runtime.execute(parseCommand({ jid: pn, ...command }))) as Answer;
}
const ids = ({ messages }: Answer) => messages.map(({ id }) => id);

test('a day begins and ends where the clock of its time zone says', () => {
  const day = (date: string, timeZone: string) => {
    const { from, until } = daysOf(date.slice(0, 7), timeZone).find(
      (one) => one.day === date,
    )!;
    assert.equal(sinceSeconds(date, timeZone), from);
    return [
      new Date(from * 1000).toISOString().slice(0, 16),
      (until - from) / 3600,
    ];
  };
  for (const [date, timeZone, begins, hours] of [
    ['2026-12-18', saoPaulo, '2026-12-18T03:00', 24],
    ['2026-12-18', 'UTC', '2026-12-18T00:00', 24],
    ['2026-12-18', 'Asia/Kathmandu', '2026-12-17T18:15', 24],
    ['2026-12-18', 'Pacific/Kiritimati', '2026-12-17T10:00', 24],
    // Daylight saving time begins and ends.
    ['2026-03-08', 'America/New_York', '2026-03-08T05:00', 23],
    ['2026-11-01', 'America/New_York', '2026-11-01T04:00', 25],
    // It has no midnight: 23:59 is followed by 01:00.
    ['2018-11-04', saoPaulo, '2018-11-04T03:00', 23],
    // It has two.
    ['2026-11-01', 'America/Havana', '2026-11-01T04:00', 25],
    // It never was: Samoa went over the date line.
    ['2011-12-30', 'Pacific/Apia', '2011-12-30T10:00', 0],
  ] as const)
    assert.deepEqual(day(date, timeZone), [begins, hours], date + timeZone);
  assert.equal(daysOf('2028-02', saoPaulo).length, 29);
});

test('the days of a month are those of who asks, over both halves of a person, and only with what is listed', async (t) => {
  const edit = say('edit-of-late', '2026-12-25T15:00:00Z');
  edit.message = {
    protocolMessage: {
      type: proto.Message.ProtocolMessage.Type.MESSAGE_EDIT,
      key: { remoteJid: pn, id: 'late', fromMe: false },
      editedMessage: { conversation: 'Fictional edit' },
      timestampMs: seconds('2026-12-25T15:00:00Z') * 1000,
    },
  };
  const ask = serve(t, (store) => {
    for (const message of [
      say('undated', 0),
      say('before', '2026-12-01T02:59:59Z'),
      say('first', '2026-12-01T03:00:00Z'),
      say('late', '2026-12-18T02:30:00Z'),
      say('other-half', '2026-12-20T15:00:00Z', lid),
      edit,
      say('last', '2027-01-01T02:59:59Z'),
      say('after', '2027-01-01T03:00:00Z'),
    ])
      store.observeMessage(message);
    store.observeMapping(pn, lid, 'lid-mapping.update', 1);
  });
  const days = async (month: string, timeZone = saoPaulo, jid = pn) =>
    (await ask({ command: 'message-days', month, timeZone, jid })).days;
  const december = ['2026-12-01', '2026-12-17', '2026-12-20', '2026-12-31'];
  assert.deepEqual(await days('2026-12'), december);
  assert.deepEqual(await days('2026-12', saoPaulo, lid), december);
  assert.deepEqual(await days('2026-12', 'UTC'), [
    '2026-12-01',
    '2026-12-18',
    '2026-12-20',
  ]);
  assert.deepEqual(await days('1970-01', 'UTC'), []);
  assert.deepEqual(
    await ask({
      command: 'message-days',
      month: '2026-10',
      timeZone: saoPaulo,
    }),
    {
      jid: pn,
      month: '2026-10',
      timeZone: saoPaulo,
      days: [],
      coverage: 'local',
    },
  );
});

test('from a day, the pages go both ways without a gap or a repetition, also inside one second', async (t) => {
  const start = seconds('2026-12-18T03:00:00Z');
  const ask = serve(t, (store) => {
    // Neither stored nor named in order, two with one ID, and several in the first second.
    for (const [id, at, jid] of [
      ['undated', 0, pn],
      ['old', start - 5000, lid],
      ['z', start - 1, pn],
      ['b', start - 1, lid],
      ['twice', start, lid],
      ['a', start, pn],
      ['y', start, pn],
      ['c', start, lid],
      ['twice', start + 9, pn],
      ['d', start + 9, lid],
      ['new', start + 5000, pn],
    ] as const)
      store.observeMessage(say(id, at, jid));
    store.observeMapping(pn, lid, 'lid-mapping.update', 1);
  });
  // The plain listing has the order that the pages must keep.
  const all = (
    (await ask({ command: 'messages', limit: 100 })) as unknown as {
      id: string;
    }[]
  )
    .map(({ id }) => id)
    .reverse();
  const from = { command: 'messages-since', timeZone: saoPaulo };
  for (const jid of [pn, lid])
    for (const limit of [1, 2, 3, 7, 100]) {
      let page = await ask({ ...from, jid, since: '2026-12-18', limit });
      let before = page.before;
      const newer = ids(page);
      while (page.truncated) {
        page = await ask({
          command: 'messages',
          jid,
          limit,
          afterId: page.next,
        });
        newer.push(...ids(page));
      }
      assert.equal(page.next, null);
      const older: string[] = [];
      while (before !== null) {
        page = await ask({ command: 'messages', jid, limit, beforeId: before });
        older.push(...ids(page));
        before = page.next;
      }
      assert.deepEqual(newer, all.slice(4));
      assert.deepEqual([...older.reverse(), ...newer], all);
    }
  // An instant, the first of all, and nothing after it.
  const at = await ask({
    ...from,
    since: '2026-12-18T00:00:09.500-03:00',
    limit: 1,
  });
  assert.deepEqual(
    [at.since, ids(at)],
    ['2026-12-18T03:00:09.000Z', ['twice']],
  );
  const first = await ask({ ...from, since: '1970-01-01', limit: 1 });
  assert.deepEqual(ids(first), ['old']);
  assert.equal(typeof first.before, 'string');
  const none = await ask({ ...from, since: '2027-02-01' });
  assert.deepEqual([ids(none), none.truncated, none.next], [[], false, null]);
  const alone = serve(t, (store) => store.observeMessage(say('one', start)));
  assert.equal((await alone({ ...from, since: '2026-12-18' })).before, null);
});

test('reading by time uses the index of the conversation and sorts nothing', (t) => {
  const store = new Store(tempDir(t));
  t.after(() => store.close());
  const prepare = store.db.prepare.bind(store.db);
  const asked: string[] = [];
  store.db.prepare = (sql) => {
    if (sql.includes('FROM messages')) asked.push(sql);
    return prepare(sql);
  };
  store.dated.has(pn, 1, 2);
  store.dated.after(pn, { timestamp: 1, position: 0 }, 5);
  assert.equal(asked.length, 2);
  for (const sql of asked) {
    const plan = prepare(`EXPLAIN QUERY PLAN ${sql}`)
      .all()
      .map(({ detail }) => String(detail))
      .join('\n');
    assert.equal(plan.split('INDEX message_history ').length, 3, plan);
    assert.equal(plan.split(/\(?timestamp(?:,rowid\))?>/).length, 3, plan);
    assert.doesNotMatch(plan, /TEMP B-TREE/);
  }
});

test('a wrong day, month or time zone is refused, and only the time zone gives a reason', () => {
  const zone = { timeZone: saoPaulo };
  const wrong = (value: Record<string, unknown>) => {
    try {
      parseCommand({ jid: pn, ...value });
    } catch (error) {
      assert.ok(error instanceof CommandError);
      assert.equal(error.code, 'INVALID_ARGUMENT');
      return error.details?.reason;
    }
    assert.fail(`Accepted ${JSON.stringify(value)}`);
  };
  for (const month of ['2026-13', '2026-1', '2026', '1969-12', '2026-12-01', 5])
    assert.equal(wrong({ command: 'message-days', month, ...zone }), undefined);
  for (const since of [
    undefined,
    '2026-02-31',
    '2026-02-31T10:00:00Z',
    '2026-12-18T10:00:00',
    '2026-12-18T99:00:00Z',
    '18/12/2026',
    '1969-12-31',
    1766000000,
  ])
    assert.equal(
      wrong({ command: 'messages-since', since, ...zone }),
      undefined,
    );
  const since = { command: 'messages-since', since: '2026-12-18' };
  assert.equal(wrong({ ...since, ...zone, limit: 101 }), undefined);
  assert.equal(wrong({ ...since, ...zone, include: ['people'] }), undefined);
  assert.equal(wrong(since), undefined);
  assert.equal(
    wrong({ ...since, timeZone: 'Mars/Olympus' }),
    'unknown-time-zone',
  );
});

test('--since and --days ask with the time zone of who asks, and are refused before anything is asked', async (t) => {
  const directory = tempDir(t);
  const { requests } = await fakeDaemon(t, directory, () => ({
    ok: true,
    data: { jid: pn, messages: [] },
  }));
  const cli = (...args: string[]) =>
    runCli(directory, ['messages', '--jid', pn, ...args]);
  for (const [args, sent] of [
    [
      ['--since', '2026-12-18', '--limit', '7', '--include', 'receipt-people'],
      {
        command: 'messages-since',
        since: '2026-12-18',
        limit: 7,
        include: ['receipt-people'],
        timeZone: new Intl.DateTimeFormat().resolvedOptions().timeZone,
      },
    ],
    [
      ['--days', '2026-12', '--time-zone', 'Asia/Tokyo'],
      { command: 'message-days', month: '2026-12', timeZone: 'Asia/Tokyo' },
    ],
  ] as const) {
    assert.equal((await cli(...args)).code, 0);
    const { id: _id, ...asked } = requests.at(-1)!;
    assert.deepEqual(asked, { jid: pn, ...sent });
  }
  for (const args of [
    ['--since', '2026-12-18', '--days', '2026-12'],
    ['--since', '2026-12-18', '--before', 'm-1'],
    ['--since', '2026-12-18', '--has', 'media'],
    ['--since', 'yesterday'],
    ['--days', '2026-12', '--limit', '5'],
    ['--time-zone', 'UTC'],
  ])
    assert.equal((await cli(...args)).result.code, 'INVALID_ARGUMENT');
  assert.equal(requests.length, 2);
});
