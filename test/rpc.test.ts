import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { rpc, RpcError } from '../src/rpc.js';
import { fakeDaemon } from './helpers.js';

process.umask(0o077);

const temporary = () => mkdtempSync(join(tmpdir(), 'wcn-rpc-'));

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
