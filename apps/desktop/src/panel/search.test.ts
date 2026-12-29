import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ReadCommand } from '../bridge.ts';
import { ChatSearch } from './search.ts';

const row = (id: number) => ({
  jid: '12025550101@s.whatsapp.net',
  id: `m${id}`,
  fromMe: false,
  participant: null,
  timestamp: id,
  text: `farol ${id}`,
  contentType: 'conversation',
});
type Asked = Extract<ReadCommand, { command: 'search' }>;

function setup() {
  const asked: { command: Asked; answer: (rows: unknown) => void }[] = [];
  const search = new ChatSearch(
    (_account, command) =>
      new Promise((resolve, reject) => {
        asked.push({
          command: command as Asked,
          answer: (rows) =>
            rows instanceof Error ? reject(rows) : resolve(rows),
        });
      }),
    '12025550100',
    '12025550101@s.whatsapp.net',
  );
  return {
    asked,
    search,
    ids: () => search.snapshot().hits.map(({ brief }) => brief.id),
  };
}
const settle = async () => {
  for (let turn = 0; turn < 10; turn++) await Promise.resolve();
};

test('only the last words count, in this conversation, from two characters on', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const { asked, search, ids } = setup();
  for (const typed of ['f', 'fa', 'far']) search.write(typed);
  context.mock.timers.tick(1000);
  assert.deepEqual(
    asked.map(({ command }) => [command.query, command.jid]),
    [['far', '12025550101@s.whatsapp.net']],
  );
  search.write('farol');
  context.mock.timers.tick(1000);
  asked[1]!.answer([row(2)]);
  await settle();
  asked[0]!.answer([row(1)]);
  await settle();
  assert.deepEqual(ids(), ['m2']);
  search.write('');
  assert.deepEqual(ids(), []);
});

test('pages join without repeating, and a failed one can be asked again', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const { asked, search, ids } = setup();
  search.write('farol');
  context.mock.timers.tick(1000);
  const first = Array.from({ length: 50 }, (_, index) => row(100 - index));
  asked[0]!.answer(first);
  await settle();
  search.more();
  search.more();
  assert.equal(asked.length, 2, 'one page at a time');
  asked[1]!.answer(new Error('fail'));
  await settle();
  assert.equal(search.snapshot().state, 'failed');
  search.more();
  assert.equal(asked[2]!.command.offset, 50);
  // One arrived meanwhile and moved the pages.
  asked[2]!.answer([row(51), row(50)]);
  await settle();
  assert.equal(ids().length, 51);
  assert.equal(search.snapshot().state, 'done');
});
