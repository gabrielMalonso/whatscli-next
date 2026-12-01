import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { BinaryNode, WASocket } from 'baileys';
import { createRuntime } from '../src/runtime.js';

process.umask(0o077);
const temporary = () => mkdtempSync(join(tmpdir(), 'wcn-status-ack-'));
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

function fixture() {
  const sent: BinaryNode[] = [];
  const sockets: {
    ws: EventEmitter & { isClosed: boolean };
    ev: EventEmitter;
  }[] = [];
  const runtime = createRuntime({ dataDir: temporary(), connect: true }, () => {
    const ev = new EventEmitter();
    const ws = Object.assign(new EventEmitter(), { isClosed: false });
    sockets.push({ ws, ev });
    return {
      ev,
      ws,
      sendNode: async (node: BinaryNode) => {
        sent.push(node);
      },
      end: async () => {
        ws.isClosed = true;
        ws.emit('close');
        ev.emit('connection.update', { connection: 'close' });
      },
    } as unknown as WASocket;
  });
  return { runtime, sent, sockets };
}

test('top-level <status> stanzas are acked with class status and never stored', async () => {
  const f = fixture();
  try {
    f.runtime.start();
    const status: BinaryNode = {
      tag: 'status',
      attrs: {
        id: 'FICTIONAL_STATUS',
        from: '12025550101@s.whatsapp.net',
        participant: '123450001@lid',
        type: 'media',
        offline: '1',
      },
      content: [
        { tag: 'enc', attrs: { type: 'skmsg' }, content: new Uint8Array([1]) },
      ],
    };
    f.sockets[0]!.ws.emit('CB:status', status);
    await flush();
    assert.deepEqual(f.sent, [
      {
        tag: 'ack',
        attrs: {
          id: 'FICTIONAL_STATUS',
          to: '12025550101@s.whatsapp.net',
          class: 'status',
          participant: '123450001@lid',
          type: 'media',
        },
      },
    ]);
    const chats = (await f.runtime.execute({
      command: 'chats',
      limit: 50,
      offset: 0,
    })) as unknown[];
    assert.equal(JSON.stringify(chats).includes('FICTIONAL_STATUS'), false);
  } finally {
    await f.runtime.close();
  }
});

test('a stale socket does not ack after stop', async () => {
  const f = fixture();
  f.runtime.start();
  const ws = f.sockets[0]!.ws;
  await f.runtime.close();
  ws.emit('CB:status', {
    tag: 'status',
    attrs: { id: 'X', from: 'status@broadcast' },
  });
  await flush();
  assert.deepEqual(f.sent, []);
});
