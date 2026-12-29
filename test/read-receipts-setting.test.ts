import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setImmediate as turn } from 'node:timers/promises';
import { makeEventBuffer } from 'baileys';
import type { WASocket } from 'baileys';
import { pino } from 'pino';
import { createRuntime } from '../src/runtime.js';

process.umask(0o077);
type Answer = Record<string, string> | Error;

test('status says whether the account shows read receipts, and null when it was not observed', async () => {
  const asked: ((answer: Answer) => void)[] = [];
  const ev = makeEventBuffer(pino({ level: 'silent' }));
  const ws = Object.assign(new EventEmitter(), { isClosed: true });
  const runtime = createRuntime(
    {
      dataDir: mkdtempSync(join(tmpdir(), 'read-receipts-setting-')),
      connect: true,
    },
    () =>
      ({
        ev,
        ws,
        fetchPrivacySettings: () =>
          new Promise((resolve, reject) => {
            asked.push((answer) =>
              answer instanceof Error ? reject(answer) : resolve(answer),
            );
          }),
        end: () => ev.emit('connection.update', { connection: 'close' }),
      }) as unknown as WASocket,
  );
  const setting = async () => {
    await turn();
    const status = await runtime.execute({ command: 'status' });
    return (status as { readReceipts: boolean | null }).readReceipts;
  };
  const notice = (...tags: string[]) =>
    ws.emit('CB:notification,type:account_sync', {
      tag: 'notification',
      attrs: { type: 'account_sync' },
      content: tags.map((tag) => ({ tag, attrs: {} })),
    });
  const changed = () => notice('devices', 'privacy');
  try {
    runtime.start();
    assert.equal(asked.length, 0);
    ev.emit('connection.update', { connection: 'open' });
    assert.equal(asked.length, 1);
    assert.equal(await setting(), null);
    asked[0]!({ readreceipts: 'none', last: 'all' });
    assert.equal(await setting(), false);
    // Turned on, and off and on again before the answers, which come in any order.
    changed();
    asked[1]!({ readreceipts: 'all' });
    assert.equal(await setting(), true);
    changed();
    changed();
    asked[3]!({ readreceipts: 'all' });
    asked[2]!({ readreceipts: 'none' });
    assert.equal(await setting(), true);
    // A failure, or an answer without it, is not observed, and is not asked again.
    changed();
    asked[4]!(new Error('PRIVATE_SDK_ERROR'));
    assert.equal(await setting(), null);
    changed();
    asked[5]!({ last: 'all' });
    assert.equal(await setting(), null);
    notice('devices');
    assert.equal(asked.length, 6);
    assert.equal(runtime.snapshot().connection, 'open');
    // A closed connection asks nothing.
    ev.emit('connection.update', { connection: 'close' });
    changed();
    assert.equal(asked.length, 6);
  } finally {
    await runtime.close();
    ev.destroy();
  }
});
