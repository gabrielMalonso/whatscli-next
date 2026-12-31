import assert from 'node:assert/strict';
import { chmodSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { rpc, RpcError } from '../src/rpc.js';
import { fakeDaemon, runCli, temporary } from './helpers.js';

test('RPC assembles fragmented Unicode, preserves full payload and separates correlation from download messageId', async (t) => {
  const text = 'São 😀 漢字 100%_\n'.repeat(20000);
  const data = {
    jid: '123450001@lid',
    messageId: 'fictional-download-id',
    text,
    caption: '',
  };
  let correlation: unknown;
  const directory = temporary();
  const server = await fakeDaemon(t, directory, async (request, socket) => {
    assert.equal(request.command, 'download');
    assert.equal(request.messageId, data.messageId);
    assert.notEqual(request.id, request.messageId);
    correlation = request.id;
    const bytes = Buffer.from(
      JSON.stringify({ id: request.id, ok: true, data }) + '\n',
    );
    // Force an actual data-event boundary inside the emoji's UTF-8 bytes, then many response fragments.
    const split = bytes.indexOf(Buffer.from('😀')) + 1;
    socket.write(bytes.subarray(0, split));
    await setImmediate();
    socket.write(bytes.subarray(split, split + 1));
    await setImmediate();
    for (let offset = split + 1; offset < bytes.length; offset += 8191) {
      socket.write(bytes.subarray(offset, offset + 8191));
      await setImmediate();
    }
    socket.end();
  });
  const result = await rpc(directory, {
    command: 'download',
    jid: data.jid,
    messageId: data.messageId,
    path: '/fictional/output',
  });
  assert.deepEqual(result, { id: correlation, ok: true, data });
  assert.equal(server.connections(), 1);
});

test('RPC retains the inclusive 8 MiB decoded UTF-8 response limit across fragments', async (t) => {
  const limit = 8 * 1024 * 1024;
  let overLimit = false;
  const directory = temporary();
  const server = await fakeDaemon(t, directory, (request, socket) => {
    const empty = JSON.stringify({ id: request.id, ok: true, data: '' }) + '\n';
    const remaining = limit - Buffer.byteLength(empty);
    const data =
      'á'.repeat(Math.floor(remaining / 2)) +
      'x'.repeat(remaining % 2) +
      (overLimit ? 'x' : '');
    const response = Buffer.from(
      JSON.stringify({ id: request.id, ok: true, data }) + '\n',
    );
    assert.equal(response.length, limit + Number(overLimit));
    socket.end(response);
  });
  const result = await rpc(directory, { command: 'status' });
  assert.equal(Buffer.byteLength(JSON.stringify(result) + '\n'), limit);
  overLimit = true;
  await assert.rejects(
    rpc(directory, { command: 'status' }),
    (error) =>
      error instanceof RpcError &&
      error.code === 'PROTOCOL' &&
      /exceeds 8 MiB/.test(error.message),
  );
  assert.equal(server.connections(), 2, 'limit rejection must not retry');
});

test('RPC rejects malformed, mismatched and incomplete fragmented responses without retry', async (t) => {
  let mode = 'malformed';
  const directory = temporary();
  const server = await fakeDaemon(t, directory, async (request, socket) => {
    socket.write('{"id":');
    await setImmediate();
    if (mode === 'closed') {
      socket.end();
      return;
    }
    if (mode === 'malformed') {
      socket.end('invalid}\n');
      return;
    }
    socket.end(
      // A message ID cannot be accepted as the response's RPC correlation.
      JSON.stringify(mode === 'mismatch' ? request.messageId : request.id) +
        ',"ok":' +
        (mode === 'wrong-ok' ? '"true"' : 'true') +
        '}\n',
    );
  });
  for (mode of ['malformed', 'mismatch', 'wrong-ok', 'closed']) {
    await assert.rejects(
      rpc(directory, {
        command: 'download',
        jid: '123450001@lid',
        messageId: 'fictional-download-id',
        path: '/fictional/output',
      }),
      (error) => error instanceof RpcError && error.code === 'PROTOCOL',
    );
  }
  assert.equal(server.connections(), 4);
});

test('RPC accepts only the first response line and preserves daemon error envelopes', async (t) => {
  const directory = temporary();
  const server = await fakeDaemon(t, directory, async (request, socket) => {
    socket.write(
      JSON.stringify({
        id: request.id,
        ok: false,
        error: 'Fictional conflict',
        code: 'CONFLICT',
      }),
    );
    await setImmediate();
    socket.end('\n{"id":"unrelated","ok":true}\n');
  });
  const result = await rpc(directory, {
    command: 'request',
    key: 'fictional-conflict',
  });
  assert.equal(result.ok, false);
  assert.equal(result.error, 'Fictional conflict');
  assert.equal(result.code, 'CONFLICT');
  assert.equal(server.connections(), 1);
});

/** A runtime in the last moment of its end: it drops who comes, answers nothing, and is gone. */
async function endingDaemon(directory: string, unread: boolean) {
  let connections = 0;
  const server = createServer({ pauseOnConnect: true }, (socket) => {
    connections++;
    socket.on('error', () => {});
    // What nobody read makes the system reset the connection, and not only end it.
    if (!unread) socket.resume();
    setTimeout(() => {
      server.close();
      socket.destroy();
    }, 100);
  });
  const path = join(directory, 'control.sock');
  await new Promise<void>((done) => server.listen(path, done));
  chmodSync(path, 0o600);
  return { connections: () => connections };
}

for (const unread of [true, false]) {
  const how = unread ? 'reset' : 'ended';
  test(`a status that the end of the runtime cut says that it is not running (${how})`, async () => {
    const directory = temporary();
    await endingDaemon(directory, unread);
    const { code, result } = await runCli(directory, ['status']);
    assert.deepEqual(result, {
      ok: true,
      running: false,
      data: { running: false, alreadyStopped: false, next: 'start' },
    });
    assert.equal(code, 0);
  });

  test(`a send that the end of the runtime cut is not repeated, and its result is not known (${how})`, async () => {
    const directory = temporary();
    const server = await endingDaemon(directory, unread);
    const { code, result } = await runCli(directory, [
      ...['send', '--jid', '123450001@lid'],
      ...['--key', 'fictional-cut', '--text', 'Example'],
    ]);
    assert.deepEqual(result, {
      ok: false,
      error:
        'Daemon closed before returning a result; query the idempotency key before resending',
      code: 'PROTOCOL',
    });
    assert.equal(code, 1);
    assert.equal(server.connections(), 1);
  });
}

test('a status that is cut every time is asked twice, and no more', async (t) => {
  const directory = temporary();
  const server = await fakeDaemon(t, directory, (_request, socket) => {
    socket.end();
  });
  await assert.rejects(
    rpc(directory, { command: 'status' }),
    (error) => error instanceof RpcError && error.code === 'PROTOCOL',
  );
  assert.equal(server.connections(), 2);
});
