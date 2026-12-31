import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tellChanged } from '../bridge.ts';
import type { Call, ReadCommand } from '../bridge.ts';
import { followIn } from '../media/following.ts';
import { Histories, History } from './history.ts';
import { Everyone, People } from './people.ts';

const jid = '12025550101@s.whatsapp.net';
type Row = Record<string, unknown> & { id: string };

/** A runtime with one chat. `rows` is newest first. */
function runtime(count: number) {
  const row = (index: number): Row => ({
    jid,
    id: `m${index}`,
    fromMe: false,
    participant: null,
    timestamp: 1_700_000_000 + index,
    contentType: 'conversation',
    text: `texto ${index}`,
  });
  const state = {
    rows: Array.from({ length: count }, (_, index) => row(count - 1 - index)),
    asked: [] as number[],
    fail: null as unknown,
    /** A runtime from before the pins. */
    old: false,
    failPins: false,
    chat: {} as Record<string, unknown>,
    receive(more: number) {
      const from = state.rows.length;
      for (let index = 0; index < more; index++)
        state.rows.unshift(row(from + index));
    },
  };
  const call: Call = async (_account, command: ReadCommand) => {
    await Promise.resolve();
    if (state.fail) throw state.fail;
    if (command.command === 'chat')
      return { jid, name: null, archived: null, ...state.chat };
    if (command.command === 'pinned-messages') {
      if (state.old)
        throw Object.assign(new Error('x'), { code: 'INVALID_ARGUMENT' });
      if (state.failPins) throw { code: 'LOCAL_STATE', message: 'x' };
      return structuredClone(state.rows.filter(({ pinned }) => pinned));
    }
    if (command.command !== 'messages') return [];
    state.asked.push(command.offset);
    return structuredClone(
      state.rows.slice(command.offset, command.offset + command.limit),
    );
  };
  const people = new People(call, '1');
  const history = new History(call, people, '1', jid);
  const settled = async () => {
    for (let turn = 0; turn < 2000; turn++) await Promise.resolve();
    return history.snapshot();
  };
  return { state, call, people, history, settled };
}

test('it opens at the newest page and reads older ones only when asked', async () => {
  const { state, history, settled } = runtime(250);
  void history.refresh();
  let view = await settled();
  assert.equal(view.messages.length, 100);
  assert.equal(view.messages[0]!.id, 'm249');
  assert.equal(view.hasOlder, true);
  assert.deepEqual(state.asked, [0]);
  // Asking many times while it reads is asking once.
  history.ask('hasOlder');
  history.ask('hasOlder');
  view = await settled();
  assert.equal(view.messages.length, 190);
  history.ask('hasOlder');
  view = await settled();
  assert.equal(view.messages.length, 250);
  assert.equal(view.hasOlder, false);
  history.ask('hasOlder');
  await settled();
  assert.deepEqual(state.asked, [0, 90, 180]);
  assert.equal(new Set(view.messages.map(({ key }) => key)).size, 250);
});

test('a change reads the newest page, and as many as arrived meanwhile', async () => {
  const { state, history, settled } = runtime(150);
  void history.refresh();
  await settled();
  history.ask('hasOlder');
  const before = await settled();
  state.receive(1);
  void history.refresh();
  let view = await settled();
  assert.equal(view.messages.length, 151);
  assert.equal(view.messages[1], before.messages[0]);
  state.receive(230);
  void history.refresh();
  view = await settled();
  assert.deepEqual(
    view.messages.map(({ id }) => id),
    state.rows.map(({ id }) => id),
  );
  void history.refresh();
  assert.equal((await settled()).messages, view.messages);
});

test('history that is synced while the chat is open can be reached', async () => {
  for (const count of [5, 150]) {
    const { state, history, settled } = runtime(count + 500);
    const synced = state.rows.splice(count);
    void history.refresh();
    await settled();
    history.ask('hasOlder');
    await settled();
    state.rows.push(...synced);
    void history.refresh();
    history.seek('m0', 1);
    const view = await settled();
    assert.equal(view.messages.length, count + 500);
    assert.equal(view.target?.key, view.messages.at(-1)!.key);
  }
});

test('older pages find their place when others arrived first', async () => {
  const { state, history, settled } = runtime(400);
  void history.refresh();
  await settled();
  // More than a page that no change announced yet.
  state.receive(150);
  history.ask('hasOlder');
  const view = await settled();
  assert.equal(view.messages.at(-1)!.id, 'm270');
  assert.equal(view.messages.length, 190);
});

test('one that goes away at the end of a page leaves the list', async () => {
  const { state, history, settled } = runtime(250);
  void history.refresh();
  await settled();
  // The last of the first page, which is then longer than what is known.
  state.rows.splice(97, 3);
  void history.refresh();
  const view = await settled();
  assert.deepEqual(
    view.messages.map(({ id }) => id),
    state.rows.slice(0, 100).map(({ id }) => id),
  );
});

const balloon = { emoji: '🎈', fromMe: null, sender: null };

test('what is on screen is read again after a change', async () => {
  const { state, history, settled } = runtime(400);
  void history.refresh();
  await settled();
  history.ask('hasOlder');
  await settled();
  history.ask('hasOlder');
  const { messages } = await settled();
  history.keep({
    first: null,
    last: null,
    leftAt: messages[0]!.key,
    key: messages[200]!.key,
    bottom: 10,
  });
  state.rows[205]!.reactions = [{ emoji: '🎈' }];
  void history.refresh();
  const view = await settled();
  assert.deepEqual(view.messages[205]!.reactions, [balloon]);
  assert.equal(view.messages[206], messages[206]);
});

test('a message that something was done to is read again wherever it is', async () => {
  const { state, history, settled } = runtime(400);
  void history.refresh();
  await settled();
  history.ask('hasOlder');
  await settled();
  history.ask('hasOlder');
  const { messages } = await settled();
  state.rows[205]!.reactions = [{ emoji: '🎈' }];
  await history.refresh(messages[205]!.key);
  const { messages: after } = history.snapshot();
  assert.deepEqual(after[205]!.reactions, [balloon]);
  assert.equal(after.length, messages.length);

  // Again while it is being read, for something that came after.
  state.asked = [];
  const first = history.refresh(messages[205]!.key);
  while (!state.asked.at(-1)) await Promise.resolve();
  state.rows[205]!.reactions = [];
  state.rows[205]!.text = 'Outro texto';
  await Promise.all([first, history.refresh(messages[205]!.key)]);
  assert.equal(history.snapshot().messages[205]!.text, 'Outro texto');
});

test('a chat that was cleared shows only what is left', async () => {
  const { state, history, settled } = runtime(250);
  void history.refresh();
  await settled();
  state.rows = state.rows.slice(200, 230);
  history.ask('hasOlder');
  const view = await settled();
  assert.equal(view.messages.length, 30);
  assert.equal(view.hasOlder, false);
  state.rows = [];
  void history.refresh();
  assert.equal((await settled()).messages.length, 0);
});

test('it goes back to a message within a limit, and says when it is not reached', async () => {
  const { state, history, settled } = runtime(3000);
  history.seek('m2500', 2);
  assert.deepEqual(state.asked, []);
  void history.refresh();
  let view = await settled();
  assert.equal(
    view.target?.key,
    view.messages.find(({ id }) => id === 'm2500')!.key,
  );
  assert.equal(view.reading, null);
  history.landed();
  history.seek('m10', 3);
  view = await settled();
  assert.equal(view.target, null);
  assert.match(view.notice!, /antiga demais/);
  assert.ok(state.asked.length <= 1 + 20 + 6);
  history.seek('m2999', 4);
  view = await settled();
  assert.equal(view.notice, null);
  // Chosen again before its highlight ends, it is another target.
  const { target } = view;
  history.seek('m2999', 5);
  assert.notEqual((await settled()).target, target);
  assert.equal(view.target?.key, view.messages[0]!.key);
});

test('a message that is gone or has nothing to show is explained', async () => {
  const { state, history, settled } = runtime(5);
  state.rows[1]!.contentType = 'reactionMessage';
  void history.refresh();
  history.seek('nenhuma', 6);
  assert.match((await settled()).notice!, /não aparece mais/);
  history.seek('m3', 7);
  assert.match((await settled()).notice!, /não pode ser mostrada/);
});

test('a quote goes to its message, and says when it is not here', async () => {
  const { state, history, settled } = runtime(250);
  const other = '90000000000001@lid';
  state.chat = { joined: { jids: [jid, other] } };
  const quote = {
    participant: null,
    deleted: false,
    text: 'x',
    mentions: [],
    contentType: 'conversation',
  };
  void history.refresh();
  await settled();
  // Far back, and named by either address of the person, or by none.
  for (const [chat, id] of [
    [jid, 'm3'],
    [other, 'm5'],
    [null, 'm7'],
  ] as const) {
    history.goQuoted({ ...quote, jid: chat, id });
    const view = await settled();
    assert.equal(view.notice, null);
    assert.equal(
      view.target?.key,
      view.messages.find((message) => message.id === id)!.key,
    );
  }
  history.landed();
  const asked = state.asked.length;
  // An answer in private to a message of a group. Another message here can have its ID.
  history.goQuoted({ ...quote, jid: '120363000000000001@g.us', id: 'm3' });
  let view = await settled();
  assert.match(view.notice!, /não é desta conversa/);
  assert.equal(view.target, null);
  history.goQuoted({ ...quote, jid, id: null });
  view = await settled();
  assert.match(view.notice!, /não aparece mais/);
  assert.equal(state.asked.length, asked, 'nothing is read for these');
});

test('a failure keeps what was read, and does not repeat by itself', async () => {
  const { state, history, settled } = runtime(250);
  void history.refresh();
  await settled();
  state.fail = { code: 'TIMEOUT', message: 'O runtime demorou.' };
  history.ask('hasOlder');
  let view = await settled();
  assert.equal(view.problem, 'O runtime demorou.');
  assert.equal(view.messages.length, 100);
  const asked = state.asked.length;
  state.fail = null;
  history.ask('hasOlder');
  await settled();
  assert.equal(state.asked.length, asked);
  void history.refresh();
  view = await settled();
  assert.equal(view.problem, null);
});

test('a closed chat stops reading', async () => {
  const { state, history, settled } = runtime(3000);
  void history.refresh();
  await settled();
  history.seek('m10', 8);
  history.setOpen(false);
  await settled();
  assert.ok(state.asked.length <= 2);
});

test('a proven person is one open chat under either identifier, read once', async () => {
  const lid = '900000001@lid';
  const { state, history, settled } = runtime(5);
  assert.ok(history.covers('1', jid));
  assert.ok(!history.covers('2', jid));
  state.rows[4]!.jid = lid;
  void history.refresh();
  // A runtime that does not join says nothing about the other one.
  await settled();
  assert.ok(!history.covers('1', lid));
  state.chat = { joined: { jid: lid, jids: [lid, jid] } };
  void history.refresh();
  const view = await settled();
  assert.ok(history.covers('1', lid));
  assert.deepEqual(state.asked, [0, 0]);
  assert.deepEqual(
    view.messages.map((message) => message.jid),
    [jid, jid, jid, jid, lid],
  );
});

test('what is done in a LID that takes nothing yet names the number', async () => {
  const lid = '90000000000001@lid';
  const chats: Record<string, object> = {
    [jid]: { joined: { jid: lid, jids: [lid, jid] } },
    [lid]: { existence: { routeFrom: jid } },
  };
  const call: Call = (_account, command) =>
    Promise.resolve(command.command === 'chat' ? chats[command.jid] : []);
  const everyone = new Everyone(call);
  const named: string[] = [];
  const act = everyone.reached((_account, command) => {
    if ('jid' in command) named.push(command.jid);
    return Promise.resolve();
  });
  const reaches = async (open: string) => {
    void new History(call, everyone.of('1'), '1', open).refresh();
    for (let turn = 0; turn < 50; turn++) await Promise.resolve();
    await act('1', {
      command: 'mark-read',
      key: 'k',
      jid: lid,
      value: true,
      ifLatestIncoming: null,
      allowUnavailable: true,
      queued: true,
    });
    return named.at(-1);
  };
  // Asked for under the number, the runtime says it only of the other half.
  assert.equal(await reaches(jid), jid);
  assert.equal(await reaches(lid), jid);
  // The number may be someone else's by now: nothing goes there by itself.
  chats[jid] = {};
  assert.equal(await reaches(lid), lid);
  // The person answered.
  chats[jid] = { joined: { jid: lid, jids: [lid, jid] } };
  assert.equal(await reaches(lid), jid);
  chats[lid] = {};
  assert.equal(await reaches(jid), lid);
});

test('each account keeps its open chat, and a message is sought once', async () => {
  const { state, call, people, settled } = runtime(250);
  const histories = new Histories(call);
  const history = histories.of(people, '1', jid);
  void history.refresh();
  history.seek('m200', 1);
  await settled();
  assert.equal(
    history.snapshot().target?.key,
    history.snapshot().messages[49]!.key,
  );
  // Another account comes on screen, and then this one again.
  history.setOpen(false);
  const asked = state.asked.length;
  assert.notEqual(histories.of(people, '2', jid), history);
  state.receive(1);
  await settled();
  assert.equal(state.asked.length, asked);
  assert.equal(histories.of(people, '1', jid), history);
  history.setOpen(true);
  history.seek('m200', 1);
  void history.refresh();
  await settled();
  assert.equal(history.snapshot().messages[0]!.id, 'm250');
  assert.equal(history.snapshot().target, null);
  // In the list of all it is the same one, and opening others there lets go of none here.
  const [second, third] = ['102', '103'].map(
    (end) => `12025550${end}@s.whatsapp.net`,
  ) as [string, string];
  assert.equal(histories.of(people, '1', jid, true), history);
  const inAll = histories.of(people, '1', second, true);
  assert.equal(histories.of(people, '1', second, true), inAll);
  histories.of(people, '2', third, true);
  assert.equal(histories.of(people, '1', jid), history);
  // There, one chat is open at a time, whichever account it is in.
  assert.notEqual(histories.of(people, '1', second, true), inAll);
  // Another chat takes its place.
  const other = histories.of(people, '1', '12025550102@s.whatsapp.net');
  assert.notEqual(other, history);
  assert.notEqual(histories.of(people, '1', jid), history);
});

test('what changes between two pages leaves no gap and no repetition', async () => {
  // Messages that arrive between the two reads, or that go when negative.
  for (const moved of [1, 9, 10, 11, 99, 101, 189, 190, 250, -9, -10, -20]) {
    const { state, call, people, settled } = runtime(1);
    let between = 0;
    const history = new History(
      async (account, command) => {
        const answer = await call(account, command);
        if (command.command === 'messages' && between) {
          if (between > 0) state.receive(between);
          else state.rows.splice(0, -between);
          between = 0;
        }
        return answer;
      },
      people,
      '1',
      jid,
    );
    const ids = () => history.snapshot().messages.map(({ id }) => id);
    const stored = () => state.rows.map(({ id }) => id);
    void history.refresh();
    await settled();
    state.receive(350);
    between = moved;
    void history.refresh();
    await settled();
    // What was read has no hole, and it never says that there is nothing older.
    const last = stored().indexOf(ids().at(-1) ?? '');
    assert.deepEqual(
      ids().filter((id) => state.rows.some((row) => row.id === id)),
      stored().slice(
        moved > 0 ? stored().indexOf(ids()[0] ?? '') : 0,
        last + 1,
      ),
      `${moved}`,
    );
    assert.ok(
      history.snapshot().hasOlder || last === stored().length - 1,
      `${moved}`,
    );
    // The change that moved them is read next, and going back reaches the first message.
    void history.refresh();
    await settled();
    while (history.snapshot().hasOlder) {
      history.ask('hasOlder');
      await settled();
    }
    assert.deepEqual(ids(), stored(), `${moved}`);
  }
});

test('the pinned messages come with the chat, also those not read yet', async () => {
  const { state, history, settled } = runtime(250);
  const pin = { at: 1, until: null };
  state.rows[1]!.pinned = pin;
  state.rows[200]!.pinned = pin;
  void history.refresh();
  let view = await settled();
  assert.deepEqual(
    view.pinned.map(({ id }) => id),
    ['m248', 'm49'],
  );
  const before = view.pinned;
  void history.refresh();
  view = await settled();
  assert.equal(view.pinned, before);

  state.old = true;
  void history.refresh();
  view = await settled();
  assert.deepEqual([view.pinned, view.problem], [[], null]);
});

test('a failed read of the pins holds no message', async () => {
  const { state, history, settled } = runtime(5);
  state.rows[1]!.pinned = { at: 1, until: null };
  void history.refresh();
  const { pinned } = await settled();
  assert.equal(pinned.length, 1);
  state.failPins = true;
  state.receive(1);
  void history.refresh();
  const view = await settled();
  assert.deepEqual(
    [view.messages.length, view.pinned, view.problem],
    [6, pinned, null],
  );
});

test('a pin ends by itself, also one too long for a timer', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  const timer = t.mock.method(globalThis, 'setTimeout');
  const { state, history, settled } = runtime(5);
  const [hour, month] = [3_600_000, 30 * 86_400_000];
  state.rows[0]!.pinned = { at: 1, until: 1000 + hour };
  state.rows[1]!.pinned = { at: 1, until: 1000 + month };
  state.rows[2]!.pinned = { at: 1, until: null };
  // The clock of the runtime can be late.
  state.rows[3]!.pinned = { at: 1, until: 999 };
  const left = () => history.snapshot().pinned.map(({ id }) => id);
  void history.refresh();
  await settled();
  assert.deepEqual(left(), ['m4', 'm3', 'm2']);
  t.mock.timers.tick(hour - 1);
  assert.equal(left().length, 3);
  t.mock.timers.tick(1);
  assert.deepEqual(left(), ['m3', 'm2']);
  t.mock.timers.tick(25 * 86_400_000);
  assert.deepEqual(left(), ['m3', 'm2']);
  const delays = timer.mock.calls.map((call) => Number(call.arguments[1]));
  assert.ok(Math.max(...delays) < 2 ** 31);
  // One that ends while the chat is not on screen.
  history.setOpen(false);
  t.mock.timers.tick(month);
  history.setOpen(true);
  assert.deepEqual(left(), ['m2']);
});

test('a chat that was left is read on while one of its audios plays, until that one is deleted', async () => {
  const { state, history, settled } = runtime(2);
  void history.refresh();
  const { messages } = await settled();
  history.setOpen(false);
  let gone = 0;
  const stop = followIn(history, messages[0]!.key, () => gone++);
  state.receive(1);
  tellChanged('1');
  const view = await settled();
  assert.deepEqual(
    view.messages.map(({ id }) => id),
    ['m2', 'm1', 'm0'],
  );
  assert.equal(gone, 0);
  state.rows[1]!.deletion = { status: 'deleted', source: 'revoke' };
  tellChanged('1');
  await settled();
  assert.ok(gone);

  // Nobody needs it any more.
  stop();
  const reads = state.asked.length;
  tellChanged('1');
  await settled();
  assert.equal(state.asked.length, reads);
});
