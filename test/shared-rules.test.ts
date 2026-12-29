import assert from 'node:assert/strict';
import { test } from 'node:test';
import { proto } from 'baileys';
import type { WAMessage } from 'baileys';
import { ownJids } from '../src/own-jids.js';
import { isUnaccepted } from '../src/output.js';

test('the JIDs of the account are its number and its LID without a device, the ones it has', () => {
  const id = '12025550199:7@s.whatsapp.net';
  const lid = '900000000000299:7@lid';
  const [number, own] = ['12025550199@s.whatsapp.net', '900000000000299@lid'];
  assert.deepEqual(ownJids({ id, lid }), [number, own]);
  assert.deepEqual(ownJids({ id }), [number]);
  assert.deepEqual(ownJids({ id: '', lid }), [own]);
  assert.deepEqual(ownJids({ id: 'not a JID' }), []);
  assert.deepEqual(ownJids(undefined), []);
});

test('only an own message that waits for the server, or that it refused, is not accepted', () => {
  const unaccepted = (fromMe: boolean, status?: number | null) =>
    isUnaccepted({
      key: { remoteJid: '900000000000201@lid', id: 'one', fromMe },
      status,
    } as WAMessage);
  const { Status } = proto.WebMessageInfo;
  for (const status of [Status.ERROR, Status.PENDING]) {
    assert.equal(unaccepted(true, status), true);
    assert.equal(unaccepted(false, status), false);
  }
  for (const status of [Status.SERVER_ACK, Status.READ, null, undefined])
    assert.equal(unaccepted(true, status), false);
});
