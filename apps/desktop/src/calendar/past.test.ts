import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Call, ReadCommand } from '../bridge.ts';
import { History } from '../conversation/history.ts';
import type { Place } from '../conversation/history.ts';
import { People } from '../conversation/people.ts';
import { seenBy } from '../panel/seen.ts';
import { answerFrom } from '../conversation/runtime.fixture.ts';
import { goSince } from './past.ts';

const jid = '12025550101@s.whatsapp.net';
const base = 1_700_000_000;
const minute = 60;

/** A runtime with one message a minute, the newest first: `m0` is the oldest. */
async function opened(count: number, change: Record<string, unknown> = {}) {
  const row = (index: number) => ({
    jid,
    id: `m${index}`,
    fromMe: false,
    participant: null,
    timestamp: base + index * minute,
    contentType: 'conversation',
    text: `texto ${index}`,
    ...change,
  });
  type Row = Omit<ReturnType<typeof row>, 'text'> & Record<string, unknown>;
  const state = {
    rows: Array.from({ length: count }, (_, index): Row =>
      row(count - 1 - index),
    ),
    asked: [] as string[],
    fail: null as unknown,
    /** Runs once before the next page is answered. */
    meanwhile: null as (() => void) | null,
    receive: () => void state.rows.unshift(row(state.rows.length)),
    set(id: string, values: Record<string, unknown>) {
      state.rows = state.rows.map((one) =>
        one.id === id ? { ...one, ...values } : one,
      );
    },
  };
  const call: Call = async (_account, command: ReadCommand) => {
    await Promise.resolve();
    if (state.fail) throw state.fail;
    if (command.command === 'chat') return { jid, name: null, archived: null };
    if (command.command !== 'messages' && command.command !== 'messages-since')
      return [];
    const { command: name } = command;
    state.asked.push(
      name === 'messages-since'
        ? 'since'
        : command.afterId
          ? 'after'
          : command.beforeId
            ? 'before'
            : `${command.offset}`,
    );
    state.meanwhile?.();
    state.meanwhile = null;
    return structuredClone(answerFrom(state.rows, command));
  };
  const history = new History(call, new People(call, '1'), '1', jid);
  const settled = async () => {
    for (let turn = 0; turn < 2000; turn++) await Promise.resolve();
    return history.snapshot();
  };
  void history.refresh();
  await settled();
  state.asked = [];
  return { state, history, settled };
}
const second = (index: number) => base + index * minute;
const ids = ({ messages }: { messages: readonly { id: string | null }[] }) =>
  messages.map(({ id }) => id);
const at = (key: string): Place => ({
  key,
  bottom: 0,
  leftAt: null,
  first: null,
  last: null,
});

test('a day far away is one read, and from there the messages go on both ways', async () => {
  const { state, history, settled } = await opened(50_000);
  const receipts = { people: [{ jid, read: true }] };
  state.set('m1049', { fromMe: true, receipts });
  goSince(history, second(1000));
  let view = await settled();
  assert.deepEqual(state.asked, ['since']);
  assert.equal(
    view.messages.find(({ key }) => key === view.target?.key)?.id,
    'm1000',
  );
  assert.ok(view.target?.land);
  assert.equal(view.reading, null);
  assert.deepEqual(
    [view.hasOlder, view.hasNewer, view.recent.length],
    [true, true, 100],
  );
  // Who saw one is asked by its time: nobody knows how many came after it.
  const seen = await seenBy(
    history.past!.around(view.messages[50]!),
    '1',
    { jid, id: 'm1049' },
    50,
  );
  assert.deepEqual(seen, [{ jid, read: true }]);
  state.asked = [];
  history.ask('hasOlder');
  await settled();
  history.ask('hasNewer');
  view = await settled();
  assert.deepEqual(state.asked, ['before', 'after']);
  assert.deepEqual(
    ids(view),
    Array.from({ length: 300 }, (_, index) => `m${1199 - index}`),
  );
  // The newest ones are still there, and nothing is read to go back.
  history.present();
  assert.equal(history.snapshot().messages[0]!.id, 'm49999');
  assert.equal(history.snapshot().hasNewer, false);
  await settled();
  assert.equal(state.asked.length, 2);
});

test('a day that is already there needs no read, in the past too', async () => {
  const { state, history, settled } = await opened(1000);
  goSince(history, second(950));
  let view = await settled();
  assert.equal(view.hasNewer, false);
  assert.ok(view.target?.key.endsWith('m950'));
  goSince(history, second(400));
  await settled();
  history.ask('hasOlder');
  await settled();
  state.asked = [];
  goSince(history, second(350));
  view = await settled();
  assert.ok(view.target?.key.endsWith('m350'));
  assert.equal(view.hasNewer, true);
  // From the past to a day of the newest ones.
  goSince(history, second(920));
  view = await settled();
  assert.ok(view.target?.key.endsWith('m920'));
  assert.deepEqual([view.hasNewer, state.asked], [false, []]);
});

test('the past that reaches the newest ones becomes a part of them', async () => {
  const { state, history, settled } = await opened(350);
  goSince(history, second(120));
  await settled();
  // What comes meanwhile is of the newest ones.
  state.receive();
  void history.refresh();
  let view = await settled();
  assert.equal(view.recent[0]!.id, 'm350');
  assert.equal(view.messages[0]!.id, 'm219');
  history.ask('hasNewer');
  view = await settled();
  assert.equal(view.hasNewer, false);
  assert.deepEqual(
    ids(view),
    Array.from({ length: 231 }, (_, index) => `m${350 - index}`),
  );
  history.ask('hasOlder');
  history.ask('hasOlder');
  view = await settled();
  assert.equal(view.messages.length, 330 - 9);
});

test('the first message is as near as any other', async () => {
  const { state, history, settled } = await opened(1000);
  goSince(history, 0);
  const view = await settled();
  assert.ok(view.target?.key.endsWith('m0'));
  assert.equal(view.hasOlder, false);
  // A history sync brings others before it.
  const [first] = state.rows.slice(-1);
  state.rows.push({ ...first!, id: 'm-1', timestamp: base - minute });
  void history.refresh();
  assert.equal((await settled()).hasOlder, true);
  history.ask('hasOlder');
  assert.equal((await settled()).messages.at(-1)!.id, 'm-1');
});

test('a day with nothing to show goes to the next message that shows', async () => {
  const { state, history, settled } = await opened(1000);
  for (let index = 300; index < 450; index++)
    state.set(`m${index}`, { contentType: 'reactionMessage' });
  goSince(history, second(300));
  let view = await settled();
  assert.ok(view.target?.key.endsWith('m450'));
  assert.equal(view.notice, null);
  // And to the last one, when nothing after it shows.
  for (let index = 990; index < 1000; index++)
    state.set(`m${index}`, { contentType: 'reactionMessage' });
  void history.refresh();
  await settled();
  goSince(history, second(995));
  view = await settled();
  assert.ok(view.target?.key.endsWith('m989'));
});

test('what changes or goes away in the past is read again', async () => {
  const { state, history, settled } = await opened(1000);
  goSince(history, second(400));
  let view = await settled();
  const { key } = view.messages.find(({ id }) => id === 'm430')!;
  history.keep(at(key));
  state.set('m431', { text: 'mudou' });
  state.rows = state.rows.filter(({ id }) => id !== 'm432');
  void history.refresh();
  view = await settled();
  const text = (id: string) =>
    view.messages.find((message) => message.id === id)?.text;
  assert.equal(text('m431'), 'mudou');
  assert.equal(text('m432'), undefined);
  // One less, and one more at the end of what was read again.
  assert.equal(new Set(ids(view)).size, 100);
  // The conversation was cleared: nothing of what is on screen is left.
  state.rows = state.rows.slice(0, 5);
  void history.refresh();
  view = await settled();
  assert.equal(view.hasNewer, false);
  assert.ok(ids(view).includes('m999'));
});

test('from the past, a quote goes back and any other message is looked for from the newest', async () => {
  const { state, history, settled } = await opened(3000);
  goSince(history, second(500));
  await settled();
  const quote = {
    jid: null,
    participant: null,
    deleted: false,
    text: null,
    mentions: [],
    contentType: null,
  };
  history.goQuoted({ ...quote, id: 'm450' });
  let view = await settled();
  assert.ok(view.target?.key.endsWith('m450'));
  assert.equal(view.hasNewer, true);
  // One that is not found leaves the person where they are.
  history.go('m-7');
  view = await settled();
  assert.match(view.notice ?? '', /antiga demais/);
  assert.equal(view.hasNewer, true);
  history.go('m2900');
  view = await settled();
  assert.ok(view.target?.key.endsWith('m2900'));
  assert.equal(view.hasNewer, false);
  assert.ok(state.asked.length < 30);
});

test('a way that failed is tried again, and one that was given up goes nowhere', async () => {
  const { state, history, settled } = await opened(1000);
  state.fail = { code: 'TIMEOUT', message: 'Demorou.' };
  goSince(history, second(300));
  let view = await settled();
  assert.equal(view.reading, null);
  assert.ok(view.problem);
  assert.equal(view.messages[0]!.id, 'm999');
  state.fail = null;
  void history.refresh();
  view = await settled();
  assert.ok(view.target?.key.endsWith('m300'));

  // Choosing the day again is trying again, and what failed before holds nothing.
  history.present();
  state.fail = { code: 'TIMEOUT', message: 'Demorou.' };
  goSince(history, second(300));
  await settled();
  state.fail = null;
  goSince(history, second(300));
  await settled();
  history.ask('hasNewer');
  view = await settled();
  assert.equal(view.problem, null);
  assert.equal(view.messages.length, 200);

  // The end was asked for while the day was on its way.
  history.present();
  state.meanwhile = () => history.present();
  goSince(history, second(200));
  view = await settled();
  assert.deepEqual(
    [view.target, view.hasNewer, view.reading],
    [null, false, null],
  );
  // And another day: only the last one counts.
  state.meanwhile = () => goSince(history, second(600));
  goSince(history, second(200));
  view = await settled();
  assert.ok(view.target?.key.endsWith('m600'));
});
