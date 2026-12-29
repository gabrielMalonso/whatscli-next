import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Act } from './journal.ts';
import { inDoubt, markOf, readTold } from './told.ts';

const base = {
  attempt: 'sdk-returned',
  acceptance: 'unknown',
  delivery: 'unknown',
  read: 'unknown',
  errorObserved: false,
};
const request = (change: object, operation: object = {}) => ({
  ...base,
  ...change,
  operation: { kind: 'send', jid: '1@lid', text: 'Oi', ...operation },
});
const at = 1_000_000;
const act = (kind = 'send'): Act => ({
  sequence: 1,
  at,
  key: 'a',
  kind,
  jid: '1@lid',
  messageId: 'm',
});

test('a send is in doubt when it failed or nobody knows, and not when it is only late', () => {
  const doubt = (change: object, after: number, kind = 'send') =>
    inDoubt(act(kind), readTold(request(change))!, at + after);
  const uncertain = { attempt: 'uncertain' };
  assert.equal(doubt(uncertain, 5_000), false);
  assert.equal(doubt(uncertain, 61_000), true);
  // A file takes longer to leave.
  assert.equal(doubt(uncertain, 61_000, 'send-media'), false);
  assert.equal(doubt({ ...uncertain, errorObserved: true }, 0), true);
  // It left, and only the answer of WhatsApp is missing.
  assert.equal(doubt({}, 3_600_000), false);
  // A receipt is worth more than an error that came before it.
  assert.equal(
    doubt({ acceptance: 'server-ack', errorObserved: true }, 0),
    false,
  );
  assert.equal(doubt({ delivery: 'delivered', ...uncertain }, 61_000), false);
});

test('a change of a chat that the runtime still tries is late, and one it gave up is in doubt', () => {
  const change = (queue: object, errorObserved = true) =>
    inDoubt(
      act('archive'),
      readTold(request({ attempt: 'uncertain', errorObserved, queue }))!,
      at + 3_600_000,
    );
  assert.equal(change({ status: 'queued', attempts: 1 }), false);
  assert.equal(change({ status: 'observed', attempts: 1 }), false);
  assert.equal(change({ status: 'stopped', attempts: 3 }), true);
});

test('each kind says what it carries, and a file never says its folder', () => {
  const said = (operation: object) => {
    const { text, icon } = readTold(request({}, operation))!;
    return [icon, text];
  };
  assert.deepEqual(said({}), [null, 'Oi']);
  assert.deepEqual(
    said({ kind: 'send-file', text: undefined, path: '/casa/x/lista.pdf' }),
    ['file', 'lista.pdf'],
  );
  assert.deepEqual(
    said({ kind: 'send-media', text: undefined, media: 'image', caption: '' }),
    ['image', 'Foto'],
  );
  assert.deepEqual(
    said({ kind: 'send-contact', text: undefined, name: 'Robô Limonada' }),
    ['person', 'Robô Limonada'],
  );
  assert.deepEqual(said({ kind: 'forward' }), ['share', 'Oi']);
  assert.equal(readTold(null), null);
});

test('until it was read, nobody says whether a chat was archived or came back', () => {
  assert.equal(markOf('archive')[1], 'Arquivou ou desarquivou');
  assert.equal(markOf('archive', true)[1], 'Arquivou');
  assert.equal(markOf('mark-read', false)[1], 'Marcou como não lida');
  assert.equal(markOf('something-new')[1], 'Outra ação');
});
