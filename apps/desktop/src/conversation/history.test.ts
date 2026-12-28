import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Call, ReadCommand } from '../bridge.ts';
import { History } from './history.ts';
import { People } from './people.ts';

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
    if (command.command !== 'messages') return [];
    state.asked.push(command.offset);
    return structuredClone(
      state.rows.slice(command.offset, command.offset + command.limit),
    );
  };
  const history = new History(call, new People(call, '1'), '1', jid);
  const settled = async () => {
    for (let turn = 0; turn < 2000; turn++) await Promise.resolve();
    return history.snapshot();
  };
  return { state, history, settled };
}

test('it opens at the newest page and reads older ones only when asked', async () => {
  const { state, history, settled } = runtime(250);
  history.refresh();
  let view = await settled();
  assert.equal(view.messages.length, 100);
  assert.equal(view.messages[0]!.id, 'm249');
  assert.equal(view.hasOlder, true);
  assert.deepEqual(state.asked, [0]);
  // Asking many times while it reads is asking once.
  history.older();
  history.older();
  view = await settled();
  assert.equal(view.messages.length, 190);
  history.older();
  view = await settled();
  assert.equal(view.messages.length, 250);
  assert.equal(view.hasOlder, false);
  history.older();
  await settled();
  assert.deepEqual(state.asked, [0, 90, 180]);
  assert.equal(new Set(view.messages.map(({ key }) => key)).size, 250);
});

test('a change reads the newest page, and as many as arrived meanwhile', async () => {
  const { state, history, settled } = runtime(150);
  history.refresh();
  await settled();
  history.older();
  const before = await settled();
  state.receive(1);
  history.refresh();
  let view = await settled();
  assert.equal(view.messages.length, 151);
  assert.equal(view.messages[1], before.messages[0]);
  state.receive(230);
  history.refresh();
  view = await settled();
  assert.deepEqual(
    view.messages.map(({ id }) => id),
    state.rows.map(({ id }) => id),
  );
  history.refresh();
  assert.equal((await settled()).messages, view.messages);
});

test('history that is synced while the chat is open can be reached', async () => {
  for (const count of [5, 150]) {
    const { state, history, settled } = runtime(count + 500);
    const synced = state.rows.splice(count);
    history.refresh();
    await settled();
    history.older();
    await settled();
    state.rows.push(...synced);
    history.refresh();
    history.seek('m0');
    const view = await settled();
    assert.equal(view.messages.length, count + 500);
    assert.equal(view.target?.key, view.messages.at(-1)!.key);
  }
});

test('older pages find their place when others arrived first', async () => {
  const { state, history, settled } = runtime(400);
  history.refresh();
  await settled();
  // More than a page that no change announced yet.
  state.receive(150);
  history.older();
  const view = await settled();
  assert.equal(view.messages.at(-1)!.id, 'm270');
  assert.equal(view.messages.length, 190);
});

test('what is on screen is read again after a change', async () => {
  const { state, history, settled } = runtime(400);
  history.refresh();
  await settled();
  history.older();
  await settled();
  history.older();
  const { messages } = await settled();
  history.place(messages[200]!.key);
  state.rows[205]!.reactions = [{ emoji: '🎈' }];
  history.refresh();
  const view = await settled();
  assert.deepEqual(view.messages[205]!.reactions, [{ emoji: '🎈', count: 1 }]);
  assert.equal(view.messages[206], messages[206]);
});

test('a chat that was cleared shows only what is left', async () => {
  const { state, history, settled } = runtime(250);
  history.refresh();
  await settled();
  state.rows = state.rows.slice(200, 230);
  history.older();
  const view = await settled();
  assert.equal(view.messages.length, 30);
  assert.equal(view.hasOlder, false);
  state.rows = [];
  history.refresh();
  assert.equal((await settled()).messages.length, 0);
});

test('it goes back to a message within a limit, and says when it is not reached', async () => {
  const { state, history, settled } = runtime(3000);
  history.seek('m2500');
  assert.deepEqual(state.asked, []);
  history.refresh();
  let view = await settled();
  assert.equal(
    view.target?.key,
    view.messages.find(({ id }) => id === 'm2500')!.key,
  );
  assert.equal(view.reading, null);
  history.landed();
  history.seek('m10');
  view = await settled();
  assert.equal(view.target, null);
  assert.match(view.notice!, /antiga demais/);
  assert.ok(state.asked.length <= 1 + 20 + 6);
  history.seek('m2999');
  view = await settled();
  assert.equal(view.notice, null);
  // Chosen again before its highlight ends, it is another target.
  const { target } = view;
  history.seek('m2999');
  assert.notEqual((await settled()).target, target);
  assert.equal(view.target?.key, view.messages[0]!.key);
});

test('a message that is gone or has nothing to show is explained', async () => {
  const { state, history, settled } = runtime(5);
  state.rows[1]!.contentType = 'reactionMessage';
  history.refresh();
  history.seek('nenhuma');
  assert.match((await settled()).notice!, /não aparece mais/);
  history.seek('m3');
  assert.match((await settled()).notice!, /não pode ser mostrada/);
});

test('a failure keeps what was read, and does not repeat by itself', async () => {
  const { state, history, settled } = runtime(250);
  history.refresh();
  await settled();
  state.fail = { code: 'TIMEOUT', message: 'O runtime demorou.' };
  history.older();
  let view = await settled();
  assert.equal(view.problem, 'O runtime demorou.');
  assert.equal(view.messages.length, 100);
  const asked = state.asked.length;
  state.fail = null;
  history.older();
  await settled();
  assert.equal(state.asked.length, asked);
  history.refresh();
  view = await settled();
  assert.equal(view.problem, null);
});

test('a closed chat stops reading', async () => {
  const { state, history, settled } = runtime(3000);
  history.refresh();
  await settled();
  history.seek('m10');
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
  history.refresh();
  // A runtime that does not join says nothing about the other one.
  await settled();
  assert.ok(!history.covers('1', lid));
  state.chat = { joined: { jid: lid, jids: [lid, jid] } };
  history.refresh();
  const view = await settled();
  assert.ok(history.covers('1', lid));
  assert.deepEqual(state.asked, [0, 0]);
  assert.deepEqual(
    view.messages.map((message) => message.jid),
    [jid, jid, jid, jid, lid],
  );
});
