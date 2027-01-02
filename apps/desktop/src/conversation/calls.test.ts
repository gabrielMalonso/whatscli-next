import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Call } from '../bridge.ts';
import { goSince } from '../calendar/past.ts';
import { Calls, callsAmong } from './calls.ts';
import { History } from './history.ts';
import { itemsOf, readMessages } from './message.ts';
import type { ChatCall } from './message.ts';
import { People, peopleOf } from './people.ts';
import { answerFrom } from './runtime.fixture.ts';

const jid = '12025550101@s.whatsapp.net';
const base = 1_700_000_000;

/** As the runtime gives it. `at` is a second after `base`. */
const callRow = (id: string, at: number, change: object = {}) => ({
  id,
  jid,
  direction: 'incoming',
  group: false,
  video: false,
  caller: jid,
  callerPn: null,
  state: 'ended',
  outcome: 'not-answered',
  startedAt: (base + at) * 1000 + 999,
  endedAt: (base + at + 9) * 1000,
  ...change,
});

const read = async (...rows: object[]): Promise<readonly ChatCall[]> => {
  const calls = new Calls(() => Promise.resolve(rows));
  await calls.refresh();
  return calls.list;
};

const settle = async () => {
  for (let turn = 0; turn < 2000; turn++) await Promise.resolve();
};

/** A runtime with one message a minute and some calls, both newest first. */
function runtime(count: number, calls: ReturnType<typeof callRow>[]) {
  const state = {
    rows: Array.from({ length: count }, (_, index) => ({
      jid,
      id: `m${count - 1 - index}`,
      fromMe: false,
      participant: null,
      timestamp: base + (count - 1 - index) * 60,
      contentType: 'conversation' as string | null,
      stubType: null as number | null,
      text: 'texto',
    })),
    calls,
    asked: [] as number[],
    fail: null as unknown,
  };
  const call: Call = async (_account, command) => {
    await Promise.resolve();
    if (command.command === 'chat') return { jid };
    if (command.command === 'calls') {
      if (state.fail) throw state.fail;
      state.asked.push(command.offset);
      return structuredClone(
        state.calls.slice(command.offset, command.offset + command.limit),
      );
    }
    return command.command === 'messages' ||
      command.command === 'messages-since'
      ? structuredClone(answerFrom(state.rows, command))
      : [];
  };
  const history = new History(call, new People(call, '1'), '1', jid);
  /** The rows on screen, by the ID of their message or call. */
  const shown = () => {
    const { messages, calls, hasOlder, hasNewer } = history.snapshot();
    return itemsOf(
      messages,
      () => 'other',
      new Date(),
      callsAmong(calls, messages, hasOlder, hasNewer),
    ).map(({ message, call }) => call?.id ?? message?.id);
  };
  return { state, history, shown };
}

test('only what is known of a call is said, and a value that is not known here is unknown', async () => {
  const ends = [
    ['ended', 'not-answered', 'not-answered'],
    ['ended', 'answered-elsewhere', 'answered-elsewhere'],
    ['ended', 'declined-elsewhere', 'declined-elsewhere'],
    ['ended', 'declined', 'declined'],
    ['ended', 'completed', 'completed'],
    ['offered', null, 'offered'],
    ['answered', null, 'answered'],
    ['ended', 'unknown', 'unknown'],
    ['unknown', 'unknown', 'unknown'],
    ['ended', 'media-failed', 'unknown'],
    ['connecting', null, 'unknown'],
    ['unknown', 'not-answered', 'unknown'],
    ['ended', 'toString', 'unknown'],
  ] as const;
  const calls = await read(
    ...ends.map(([state, outcome], index) =>
      callRow(`c${index}`, 0, { state, outcome }),
    ),
  );
  assert.deepEqual(
    calls.map(({ end }) => end),
    ends.map(([, , end]) => end),
  );
  const [one] = await read(
    callRow('c', 0, { direction: null, video: null, startedAt: null }),
  );
  assert.equal(one!.outgoing, null);
  assert.equal(one!.video, null);
  assert.equal(one!.at, base + 9);
  assert.deepEqual(await read(callRow('c', 0, { jid: null })), []);
});

test('a call stands where it began, with its day, and takes the place of its made-up message', async () => {
  const now = new Date(2026, 11, 28, 12);
  const noon = now.getTime() / 1000 - base;
  const day = 86_400;
  const calls = await read(
    callRow('live', noon, { state: 'offered', outcome: null }),
    callRow('next', noon - day + 2),
    callRow('same', noon - day),
    callRow('made', noon - day - 9, { direction: 'outgoing' }),
  );
  const messages = readMessages(
    [
      // What the SDK makes up for a missed call, and for one of a group.
      { id: 'next', timestamp: base + noon - day + 30, stubType: 40 },
      { id: 'same', timestamp: base + noon - day + 20, contentType: 'call' },
      { id: 'b', timestamp: base + noon - day, contentType: 'conversation' },
      { id: 'a', timestamp: base + noon - day - 1, contentType: 'x' },
    ],
    jid,
  );
  assert.deepEqual(
    itemsOf(messages, () => 'other', now, calls).map(
      ({ message, call, day, joined }) => [
        call?.id ?? message?.id,
        day,
        joined,
      ],
    ),
    [
      ['made', 'Ontem, 27 de dezembro', false],
      ['a', null, false],
      ['same', null, false],
      ['b', null, false],
      ['next', null, false],
      ['live', 'Hoje', false],
    ],
  );
  // Without the call, its message is as before.
  assert.equal(itemsOf(messages, () => 'other', now).length, 4);
  // One of another day has no message with it, and two in a row of one side stand together.
  assert.deepEqual(
    itemsOf([], () => 'other', now, calls).map(({ joined }) => joined),
    [false, false, true, false],
  );
});

test('only a group says who called, so only there the name is asked for', async () => {
  const caller = '12025550102@s.whatsapp.net';
  const rows = itemsOf(
    [],
    () => 'other',
    new Date(),
    await read(callRow('c', 0, { caller })),
  );
  const group = '120363000000001000@g.us';
  assert.deepEqual(peopleOf(group, rows), [group, caller]);
  assert.deepEqual(peopleOf(jid, rows), [jid]);
});

test('a call comes, changes and ends with the next read, and nothing else is drawn again', async () => {
  const { state, history, shown } = runtime(3, [callRow('old', 70)]);
  await history.refresh();
  assert.deepEqual(shown(), ['m0', 'm1', 'old', 'm2']);
  const ringing = { state: 'offered', outcome: null, endedAt: null };
  state.calls = [callRow('new', 500, ringing), ...state.calls];
  await history.refresh();
  assert.deepEqual(shown(), ['m0', 'm1', 'old', 'm2', 'new']);
  const before = history.snapshot().calls;
  await history.refresh();
  assert.equal(history.snapshot().calls, before);
  state.calls[0] = callRow('new', 500);
  await history.refresh();
  const after = history.snapshot().calls;
  assert.equal(after[0]!.end, 'not-answered');
  assert.equal(after[1], before[1]);
});

test('older calls come with the older messages, never beside newer ones', async () => {
  const { state, history, shown } = runtime(
    250,
    // One a minute, half a minute after each message.
    Array.from({ length: 250 }, (_, index) =>
      callRow(`c${249 - index}`, (249 - index) * 60 + 30),
    ),
  );
  const pairs = (from: number) =>
    Array.from({ length: 250 - from }, (_, index) => [
      `m${from + index}`,
      `c${from + index}`,
    ]).flat();
  await history.refresh();
  assert.deepEqual(shown(), pairs(150));
  history.ask('hasOlder');
  await settle();
  assert.deepEqual(shown(), pairs(60));
  history.ask('hasOlder');
  await settle();
  assert.deepEqual(shown(), pairs(0));
  // A change reads only the last ones again.
  state.asked = [];
  await history.refresh();
  assert.deepEqual(state.asked, [0]);
  assert.deepEqual(shown(), pairs(0));
});

test('more calls than a page that came meanwhile leave no gap', async () => {
  const many = (count: number) =>
    Array.from({ length: count }, (_, index) =>
      callRow(`c${count - 1 - index}`, count - 1 - index),
    );
  const { state, history, shown } = runtime(1, many(150));
  await history.refresh();
  assert.equal(shown().length, 151);
  state.calls = many(400);
  await history.refresh();
  assert.equal(new Set(shown()).size, 401);
});

test('a day of the past can begin with a call, and has none of the newer ones', async () => {
  // The second reaches the newest messages that are loaded, so both become one list.
  for (const [after, isFar] of [
    [300, true],
    [850, false],
  ] as const) {
    const { history, shown } = runtime(1000, [
      callRow('recent', 990 * 60 + 1),
      callRow('there', after * 60 + 1),
      callRow('before', 100 * 60 + 1),
    ]);
    await history.refresh();
    assert.equal(shown().includes('there'), false);
    goSince(history, base + after * 60 + 1);
    await settle();
    assert.equal(history.snapshot().hasNewer, isFar);
    assert.equal(history.snapshot().target?.key, 'call there');
    const rows = shown();
    assert.equal(rows[rows.indexOf('there') - 1], `m${after}`);
    assert.equal(rows[rows.indexOf('there') + 1], `m${after + 1}`);
    assert.equal(rows.includes('recent'), !isFar);
    history.present();
    assert.equal(shown().includes('recent'), true);
  }
});

test('the made-up message of a call is found as the call', async () => {
  const { state, history } = runtime(3, [callRow('m1', 55)]);
  state.rows[1] = { ...state.rows[1]!, contentType: null, stubType: 40 };
  await history.refresh();
  history.go('m1');
  await settle();
  assert.equal(history.snapshot().target?.key, 'call m1');
  assert.equal(history.snapshot().notice, null);
});

test('a runtime from before the calls has none, and a failure keeps them', async () => {
  const { state, history, shown } = runtime(2, [callRow('c', 70)]);
  await history.refresh();
  state.fail = { code: 'TIMEOUT', message: 'x' };
  await history.refresh();
  assert.deepEqual(shown(), ['m0', 'm1', 'c']);
  state.fail = { code: 'INVALID_ARGUMENT', message: 'x' };
  await history.refresh();
  assert.deepEqual(shown(), ['m0', 'm1']);
  assert.equal(history.snapshot().problem, null);
});
