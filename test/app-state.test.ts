import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BinaryNode } from 'baileys';
import { chatAppStateAction, patchResponse } from '../src/app-state.js';
import { mutation, patchReply } from './fixtures/app-state.js';

const jid = '12025550101@s.whatsapp.net';
const patch = { type: 'regular_low' } as const;
const common = {
  collection: 'regular_low',
  version: 4,
  requestId: 'fictional-key',
};

test('only a result naming the exact version of the collection is version-matched', () => {
  const respond = (reply: BinaryNode | undefined) =>
    patchResponse(patch, 4, reply, 'fictional-key');
  assert.deepEqual(respond(patchReply(4)), {
    ...common,
    status: 'version-matched',
    serverVersion: 4,
  });
  const received = { ...common, status: 'response-received' };
  assert.deepEqual(respond(patchReply(5)), { ...received, serverVersion: 5 });
  const typed = patchReply(4);
  typed.attrs.type = 'unknown';
  assert.deepEqual(respond(typed), { ...received, serverVersion: 4 });
  for (const reply of [
    patchReply(),
    patchReply(''),
    patchReply('4x'),
    patchReply('-4'),
    patchReply('99999999999999999999'),
    patchReply(4, { name: 'regular' }),
  ])
    assert.deepEqual(respond(reply), received);
});

test('a missing reply or one with an error proves nothing, even at the exact version', () => {
  const error: BinaryNode = { tag: 'error', attrs: { code: '409' } };
  const refused = patchReply(4);
  refused.attrs.type = 'error';
  for (const reply of [
    undefined,
    refused,
    patchReply(4, { type: 'error' }),
    patchReply(4, {}, [error]),
    { tag: 'iq', attrs: { type: 'result' }, content: [error] },
  ])
    assert.equal(
      patchResponse(patch, 4, reply, 'fictional-key'),
      undefined,
      JSON.stringify(reply),
    );
});

test('only a read or archive action with a value and a chat is projected', () => {
  const context = {
    source: 'sync',
    collection: 'regular_low',
    version: 4,
    initialSync: false,
  } as const;
  assert.deepEqual(
    chatAppStateAction(mutation({ archived: false }, jid), context)?.action,
    { kind: 'archive', archived: false },
  );
  for (const other of [
    mutation({ read: true }, ''),
    { index: ['archive'], syncAction: { value: { archiveChatAction: {} } } },
    {
      index: ['archive', jid],
      syncAction: { value: { archiveChatAction: {} } },
    },
    { index: ['mute', jid], syncAction: { value: { muteAction: {} } } },
    { index: ['archive', jid], syncAction: { value: null } },
  ])
    assert.equal(chatAppStateAction(other, context), undefined);
});
