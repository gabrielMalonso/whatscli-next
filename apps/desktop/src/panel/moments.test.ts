import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readMessages } from '../conversation/message.ts';
import { momentsOf } from './moments.ts';

const jid = '12025550101@s.whatsapp.net';
const of = (
  status: number | null,
  receipts: object = {},
  reads: boolean | null = true,
) => {
  const [message] = readMessages(
    [{ jid, id: 'one', fromMe: true, timestamp: 100, status, receipts }],
    jid,
  );
  return momentsOf(message!, reads).map(({ name, at, known }) => [
    name,
    at,
    known,
  ]);
};

test('each step has its hour, and one that nobody saw is not said to have happened', () => {
  assert.deepEqual(of(4, { deliveredAt: 200_000, readAt: 300_000 }), [
    ['Enviada', 100_000, true],
    ['Entregue', 200_000, true],
    ['Lida', 300_000, true],
  ]);
  assert.deepEqual(of(2), [
    ['Enviada', 100_000, true],
    ['Entregue', null, false],
    ['Lida', null, false],
  ]);
  // Nobody said that it left.
  assert.deepEqual(of(null)[0], ['Enviada', null, false]);
  // The ticks say that it was read, and nobody saw when.
  assert.deepEqual(of(4), [
    ['Enviada', 100_000, true],
    ['Entregue', null, true],
    ['Lida', null, true],
  ]);
});

test('without read receipts no read is told, but a voice message that was heard is', () => {
  const seen = { deliveredAt: 200_000, readAt: 300_000, playedAt: 400_000 };
  assert.deepEqual(of(5, seen, false), [
    ['Enviada', 100_000, true],
    ['Entregue', 200_000, true],
    ['Lida', null, false],
    ['Ouvida', 400_000, true],
  ]);
});

test('one that did not leave, or is on its way, says only that', () => {
  assert.deepEqual(of(0), [['Não enviada', 100_000, true]]);
  assert.deepEqual(of(1), [['Enviando', 100_000, true]]);
});
