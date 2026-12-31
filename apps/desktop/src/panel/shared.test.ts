import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ReadCommand } from '../bridge.ts';
import { readMessages } from '../conversation/message.ts';
import type { Message } from '../conversation/message.ts';
import { SharedMessages, linksOf, touched } from './shared.ts';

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

function setup(enough?: number) {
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
    enough,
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

test('a card looks only for the few that it shows', async () => {
  const { asked, shared, answer, count, state } = setup(4);
  shared.refresh();
  await answer({ messages: rowsFrom(200, 3), next: 'a' });
  assert.deepEqual([count(), state(), asked.length], [3, 'reading', 2]);
  await answer({ messages: rowsFrom(197, 2), next: 'b' });
  assert.deepEqual([count(), state(), asked.length], [5, 'more', 2]);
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

test('one reading at a time, and nothing after it stops', async () => {
  const { asked, shared, answer, count, state } = setup();
  shared.refresh();
  shared.refresh();
  assert.equal(asked.length, 1);
  await answer({ messages: rowsFrom(9, 9), next: null });
  await answer({ messages: rowsFrom(200, 2), next: null });
  assert.deepEqual([count(), state(), asked.length], [2, 'done', 2]);
  shared.refresh();
  shared.stop();
  // The account is back before the old answer.
  shared.refresh();
  asked[2]!.answer({ messages: [], next: null });
  await answer({ messages: rowsFrom(200, 3), next: null });
  assert.deepEqual([count(), state(), asked.length], [3, 'done', 4]);
});

test('what arrives costs one page, and does not cut a long reading short', async () => {
  const { asked, shared, answer, count, state } = setup();
  shared.refresh();
  await answer({ messages: rowsFrom(200, 5), next: 'a' });
  shared.arrived();
  shared.arrived();
  await answer({ messages: rowsFrom(195, 5), next: 'b' });
  assert.equal(asked.at(-1)!.command.beforeId, 'b');
  await answer({ messages: rowsFrom(190, 60), next: 'c' });
  assert.equal(asked.length, 4);
  assert.equal(asked[3]!.command.beforeId, undefined);
  await answer({ messages: rowsFrom(202, 60), next: 'x' });
  assert.deepEqual([count(), state(), asked.length], [72, 'more', 4]);
  // Its place is still the end of the list.
  shared.more();
  assert.equal(asked.at(-1)!.command.beforeId, 'c');
  await answer({ messages: rowsFrom(130, 1), next: null });
  // To read it all again keeps also what arrived.
  shared.refresh();
  await answer({ messages: rowsFrom(202, 60), next: 'x' });
  await answer({ messages: rowsFrom(142, 11), next: 'z' });
  assert.equal(asked.at(-1)!.command.beforeId, 'z');
  await answer({ messages: rowsFrom(131, 2), next: null });
  assert.equal(count(), 73);
  // More arrived than a page has.
  shared.arrived();
  await answer({ messages: rowsFrom(900, 60), next: 'y' });
  assert.equal(count(), 73);
  await answer({ messages: rowsFrom(900, 132), next: null });
  assert.deepEqual([count(), state()], [132, 'done']);
});

test('only a change of what the tab shows is read again', () => {
  const messages = (...rows: object[]) =>
    readMessages(
      rows.map((row) => ({ jid, fromMe: false, ...row })),
      jid,
    );
  const link = 'https://example.com/a';
  const [oldest, plain, linked] = messages(
    { id: 'a', timestamp: 10, text: 'oi' },
    { id: 'b', timestamp: 20, text: 'oi' },
    { id: 'c', timestamp: 30, text: link, edited: true },
  ) as [Message, Message, Message];
  const now = [linked, plain, oldest];
  const [arrived, late, older, chat, gone, edited] = messages(
    { id: 'd', timestamp: 40, text: link },
    { id: 'e', timestamp: 25, text: link },
    { id: 'f', timestamp: 5, text: link },
    { id: 'g', timestamp: 40, text: 'oi' },
    { id: 'c', timestamp: 30, text: null, deletion: { source: 'revoke' } },
    { id: 'b', timestamp: 20, text: link, edited: true },
  ) as [Message, Message, Message, Message, Message, Message];
  const cases: [string, Message[], ReturnType<typeof touched>][] = [
    ['nothing', [...now], null],
    ['a link arrives', [arrived, ...now], 'top'],
    ['words arrive', [chat, ...now], null],
    ['older ones are loaded', [...now, older], null],
    ['a link comes late', [linked, late, plain, oldest], 'all'],
    ['an edited link is deleted', [gone, plain, oldest], 'all'],
    ['a link is deleted for the account', [plain, oldest], 'all'],
    ['words are deleted for the account', [linked, oldest], null],
    ['a link comes with an edit', [linked, edited, oldest], 'all'],
    ['a tick', [{ ...linked, status: 4 }, plain, oldest], null],
  ];
  for (const [what, after, wanted] of cases)
    assert.equal(touched(now, after, 'links'), wanted, what);
  assert.equal(touched(now, [arrived, ...now], 'media'), null);
  assert.equal(touched([], [arrived], 'links'), 'top');
});

test('an older runtime gives every message, and none of them is shown', async () => {
  const { shared, answer, state, count } = setup();
  shared.refresh();
  await answer(rowsFrom(200, 60));
  assert.deepEqual([count(), state()], [0, 'failed']);
  assert.match(shared.snapshot().problem!, /Esta conta precisa ser atualizada/);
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
