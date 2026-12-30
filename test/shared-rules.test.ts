import assert from 'node:assert/strict';
import { test } from 'node:test';
import { proto } from 'baileys';
import type { WAMessage } from 'baileys';
import { isUnaccepted } from '../src/output.js';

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
