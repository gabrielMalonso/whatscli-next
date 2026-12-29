import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ReadCommand } from '../bridge.ts';
import { seenBy } from './seen.ts';

const jid = '120363000000000001@g.us';
const people = [
  { jid: '900000000000001@lid', read: true },
  { jid: '12025550101@s.whatsapp.net', read: false },
];
const row = (id: string, receipts?: object, fromMe = true) => ({
  jid,
  id,
  fromMe,
  receipts,
});

test('who saw a message is asked with only the messages around it', async () => {
  const asked: ReadCommand[] = [];
  const ask = (index: number, answer: unknown) =>
    seenBy(
      (_account, command) => {
        asked.push(command as ReadCommand);
        return Promise.resolve(answer);
      },
      'uma',
      { jid, id: 'b' },
      index,
    );
  const receipts = { delivered: 2, read: 1, people };
  // Another person can use the same ID.
  const page = [row('a'), row('b', undefined, false), row('b', receipts)];
  assert.deepEqual(await ask(250, page), people);
  assert.deepEqual(await ask(3, page), people);
  assert.deepEqual(
    asked.map((command) => 'offset' in command && command.offset),
    [240, 0],
  );
  // Not said is not nobody.
  assert.equal(await ask(3, [row('b', { delivered: 2, read: 1 })]), null);
  assert.equal(await ask(3, [row('a', receipts)]), null);
});
