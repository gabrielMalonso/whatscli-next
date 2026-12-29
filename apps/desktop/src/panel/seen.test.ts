import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ReadCommand } from '../bridge.ts';
import { Receivers, seenBy } from './seen.ts';
import type { Seen } from './seen.ts';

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
    [247, 0],
  );
  assert.deepEqual(await ask(3, [row('b')]), []);
  assert.equal(await ask(3, [row('a', receipts)]), null);
});

/** Requests that the test answers, one by one. */
function asking() {
  const waiting: {
    resolve: (seen: Seen[] | null) => void;
    reject: (error: unknown) => void;
  }[] = [];
  const receivers = new Receivers(
    () =>
      new Promise((resolve, reject) => {
        waiting.push({ resolve, reject });
      }),
  );
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  return { receivers, waiting, settle };
}

test('in a burst of receipts each answer is shown, and one more is asked', async () => {
  const { receivers, waiting, settle } = asking();
  receivers.refresh();
  receivers.refresh();
  receivers.refresh();
  assert.equal(waiting.length, 1);
  waiting[0]!.resolve([people[1]!]);
  await settle();
  assert.deepEqual(receivers.snapshot(), [people[1]]);
  assert.equal(waiting.length, 2);
  waiting[1]!.resolve(people);
  await settle();
  assert.deepEqual(receivers.snapshot(), people);
  assert.equal(waiting.length, 2);
});

test('what failed is asked again when it can work, and what was known stays', async () => {
  const { receivers, waiting, settle } = asking();
  receivers.retry();
  assert.equal(waiting.length, 0);
  receivers.refresh();
  waiting[0]!.resolve(people);
  await settle();
  receivers.refresh();
  waiting[1]!.reject(Object.assign(new Error('gone'), { code: 'OFFLINE' }));
  await settle();
  assert.deepEqual(receivers.snapshot(), people);
  receivers.retry();
  // It was not where it should be.
  waiting[2]!.resolve(null);
  await settle();
  receivers.retry();
  // An older runtime would refuse it again.
  waiting[3]!.reject({ code: 'INVALID_ARGUMENT' });
  await settle();
  receivers.retry();
  assert.equal(waiting.length, 4);
});

test('an answer after the panel closed does not count', async () => {
  const { receivers, waiting, settle } = asking();
  receivers.refresh();
  receivers.stop();
  receivers.refresh();
  waiting[1]!.resolve(people);
  await settle();
  waiting[0]!.resolve([]);
  await settle();
  assert.deepEqual(receivers.snapshot(), people);
});
