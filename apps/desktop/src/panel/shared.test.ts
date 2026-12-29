import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ReadCommand } from '../bridge.ts';
import type { Message } from '../conversation/message.ts';
import { SharedMessages, linksOf } from './shared.ts';

const jid = '12025550101@s.whatsapp.net';
const row = (id: number) => ({
  jid,
  id: `m${id}`,
  fromMe: false,
  timestamp: id,
});
/** Newest first, down from `newest`. */
const rowsFrom = (newest: number, count: number) =>
  Array.from({ length: count }, (_, at) => row(newest - at));
type Asked = Extract<ReadCommand, { command: 'messages' }>;

function setup() {
  const asked: { command: Asked; answer: (data: unknown) => void }[] = [];
  const shared = new SharedMessages(
    (_account, command) =>
      new Promise((resolve, reject) => {
        asked.push({
          command: command as Asked,
          answer: (data) =>
            data instanceof Error ? reject(data) : resolve(data),
        });
      }),
    '12025550100',
    jid,
    'media',
  );
  const answer = async (data: unknown) => {
    asked.at(-1)!.answer(data);
    await new Promise(setImmediate);
  };
  return {
    asked,
    shared,
    answer,
    state: () => shared.snapshot().state,
    count: () => shared.snapshot().messages.length,
  };
}

test('it goes on by itself over short and empty pages, and then only when asked', async () => {
  const { asked, shared, answer, state, count } = setup();
  shared.refresh();
  assert.equal(asked[0]!.command.has, 'media');
  assert.equal(asked[0]!.command.beforeId, undefined);
  await answer({ messages: [], next: 'a' });
  assert.equal(asked[1]!.command.beforeId, 'a');
  await answer({ messages: rowsFrom(200, 5), next: 'b' });
  // What came is there already.
  assert.deepEqual([count(), state()], [5, 'reading']);
  await answer({ messages: rowsFrom(195, 60), next: 'c' });
  assert.deepEqual([count(), state(), asked.length], [65, 'more', 3]);
  shared.more();
  shared.more();
  assert.equal(asked.length, 4);
  assert.equal(asked[3]!.command.beforeId, 'c');
  await answer({ messages: rowsFrom(135, 3), next: null });
  assert.deepEqual([count(), state()], [68, 'done']);
  shared.more();
  assert.equal(asked.length, 4);
});

test('it reads again as far as it had come, and keeps what is on screen until then', async () => {
  const { asked, shared, answer, count } = setup();
  shared.refresh();
  await answer({ messages: rowsFrom(200, 60), next: 'b' });
  shared.more();
  await answer({ messages: rowsFrom(140, 60), next: 'c' });
  const before = shared.snapshot().messages;
  shared.refresh();
  await answer({ messages: rowsFrom(201, 60), next: 'd' });
  assert.equal(shared.snapshot().messages, before);
  assert.equal(asked.at(-1)!.command.beforeId, 'd');
  await answer({ messages: rowsFrom(141, 60), next: 'e' });
  assert.equal(count(), 120);
  assert.equal(shared.snapshot().messages[0]!.id, 'm201');
  // The same objects, so what is drawn stays.
  assert.equal(shared.snapshot().messages[1], before[0]);
});

test('only the last reading counts, and nothing after it stops', async () => {
  const { asked, shared, answer, count } = setup();
  shared.refresh();
  shared.refresh();
  asked[0]!.answer({ messages: rowsFrom(9, 9), next: null });
  await answer({ messages: rowsFrom(200, 2), next: null });
  assert.equal(count(), 2);
  shared.refresh();
  shared.stop();
  await answer({ messages: [], next: null });
  assert.equal(count(), 2);
});

test('an older runtime gives every message, and none of them is shown', async () => {
  const { shared, answer, state, count } = setup();
  shared.refresh();
  await answer(rowsFrom(200, 60));
  assert.deepEqual([count(), state()], [0, 'failed']);
  assert.match(shared.snapshot().problem!, /Atualize o runtime/);
});

test('a failure keeps what was there, and it can be tried again', async () => {
  const { shared, answer, state, count } = setup();
  shared.refresh();
  await answer({ messages: rowsFrom(200, 60), next: 'b' });
  shared.more();
  await answer(Object.assign(new Error('Sem resposta.'), { code: 'TIMEOUT' }));
  assert.deepEqual(
    [count(), state(), shared.snapshot().problem],
    [60, 'failed', 'Sem resposta.'],
  );
  shared.refresh();
  // A place that leads to itself would go on forever.
  await answer({ messages: rowsFrom(200, 60), next: 'b' });
  await answer({ messages: [], next: 'b' });
  assert.equal(state(), 'failed');
  shared.refresh();
  await answer({ messages: rowsFrom(200, 60), next: null });
  assert.deepEqual([count(), state()], [60, 'done']);
});

test('the links of a message are its web addresses, each one once', () => {
  const links = (text: string | null) => linksOf({ text } as Message);
  assert.deepEqual(
    links(
      '*veja https://example.com/a.* e https://example.com/b\n- https://example.com/a\n> http://example.org',
    ),
    ['https://example.com/a', 'https://example.com/b', 'http://example.org'],
  );
  assert.deepEqual(
    links('sem nada, www.example.com, `https://example.com`'),
    [],
  );
  assert.deepEqual(links(null), []);
});
