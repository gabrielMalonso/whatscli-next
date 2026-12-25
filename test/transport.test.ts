import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { parseRequest, RequestError } from '../src/protocol.js';

process.umask(0o077);
const temporary = () => mkdtempSync(join(tmpdir(), 'whatscli-wire-'));
const runFile = promisify(execFile);
const group = '120363000000000001@g.us';

test('CLI/RPC download preserves the exact message identity through parsing in full and compact', async (t) => {
  const directory = temporary();
  const parsed: ReturnType<typeof parseRequest>[] = [];
  // Selecting the stored message is the runtime's job, tested in context.test.ts.
  const server = createServer((socket) => {
    socket.setEncoding('utf8');
    let buffer = '';
    socket.on('data', (chunk) => {
      buffer += chunk;
      if (!buffer.includes('\n')) return;
      const request = parseRequest(buffer.slice(0, buffer.indexOf('\n')));
      parsed.push(request);
      socket.end(JSON.stringify({ id: request.id, ok: true, data: {} }) + '\n');
    });
  });
  await new Promise<void>((resolve) =>
    server.listen(join(directory, 'control.sock'), resolve),
  );
  t.after(() => server.close());
  const invoke = (...args: string[]) =>
    runFile(
      process.execPath,
      ['dist/src/cli.js', '--data-dir', directory, 'download', ...args],
      { timeout: 5000 },
    );
  const path = join(directory, 'download.bin');
  for (const key of [
    {},
    { fromMe: true },
    { fromMe: false, participant: '123450001@lid' },
  ]) {
    await invoke(
      '--jid',
      group,
      '--id',
      'fictional-document',
      '--out',
      path,
      ...(key.fromMe === undefined ? [] : ['--from-me', String(key.fromMe)]),
      ...(key.participant ? ['--participant', key.participant] : []),
    );
    assert.deepEqual(parsed.at(-1)?.command, {
      command: 'download',
      jid: group,
      messageId: 'fictional-document',
      path,
      ...key,
    });
  }
  assert.equal(
    new Set(parsed.map((request) => request.id)).size,
    parsed.length,
  );
  const before = parsed.length;
  await assert.rejects(
    invoke('--jid', group, '--out', join(directory, 'missing-id.bin')),
  );
  assert.equal(
    parsed.length,
    before,
    'a missing CLI --id must fail before RPC',
  );
});

test('download wire requires a messageId independently of correlation, including JSONL errors', () => {
  const directory = temporary();
  const command = {
    command: 'download',
    jid: group,
    path: join(directory, 'never-created.bin'),
    fromMe: true,
  };
  for (const messageId of [undefined, null, '', 123]) {
    assert.throws(
      () =>
        parseRequest(
          JSON.stringify({ id: 'fictional-document', ...command, messageId }),
        ),
      (error) =>
        error instanceof RequestError &&
        error.id === 'fictional-document' &&
        /messageId/.test(error.message),
    );
  }
  const explicit = { ...command, messageId: 'fictional-document' };
  assert.equal(
    parseRequest(JSON.stringify({ id: 'separate-correlation', ...explicit }))
      .command.command,
    'download',
  );
  for (const id of [undefined, null, '', 'x'.repeat(201)]) {
    assert.throws(
      () => parseRequest(JSON.stringify({ id, ...explicit })),
      RequestError,
    );
  }
  const child = spawnSync(
    process.execPath,
    ['dist/src/probe.js', '--data-dir', directory],
    {
      encoding: 'utf8',
      timeout: 5000,
      input:
        [
          { id: 'no-target', ...command },
          {
            id: 'explicit-target',
            ...command,
            messageId: 'fictional-document',
          },
          { id: 'stop', command: 'stop' },
        ]
          .map((value) => JSON.stringify(value))
          .join('\n') + '\n',
    },
  );
  assert.equal(child.status, 0, child.stderr);
  const replies: { id: string; ok: boolean; error?: string }[] = child.stdout
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  assert.equal(replies[0]?.id, 'no-target');
  assert.match(replies[0]?.error ?? '', /messageId/);
  assert.equal(replies[1]?.id, 'explicit-target');
  assert.match(replies[1]?.error ?? '', /requires network access/);
  assert.equal(replies[2]?.ok, true);
  assert.equal(existsSync(command.path), false);
});

test('CLI/RPC rejects mismatched response correlation in both output modes without retrying', async (t) => {
  const directory = temporary();
  let calls = 0;
  const server = createServer((socket) => {
    socket.setEncoding('utf8');
    let buffer = '';
    socket.on('data', (chunk) => {
      buffer += chunk;
      if (!buffer.includes('\n')) return;
      calls++;
      const request = parseRequest(buffer.slice(0, buffer.indexOf('\n')));
      if (request.command.command !== 'download')
        throw new Error('Expected download');
      // A message ID cannot be accepted as the response's RPC correlation.
      socket.end(
        JSON.stringify({
          id: request.command.messageId,
          ok: true,
          data: { bytes: 123 },
        }) + '\n',
      );
    });
  });
  await new Promise<void>((resolve) =>
    server.listen(join(directory, 'control.sock'), resolve),
  );
  t.after(() => server.close());
  await assert.rejects(
    runFile(
      process.execPath,
      [
        'dist/src/cli.js',
        '--data-dir',
        directory,
        'download',
        '--jid',
        group,
        '--id',
        'fictional-document',
        '--out',
        join(directory, 'no-download.bin'),
      ],
      { timeout: 5000 },
    ),
    (error) => {
      assert.ok(error && typeof error === 'object' && 'stdout' in error);
      const response: { ok: boolean; code: string } = JSON.parse(
        String(error.stdout),
      );
      assert.equal(response.ok, false);
      assert.equal(response.code, 'PROTOCOL');
      return true;
    },
  );
  assert.equal(calls, 1);
});
