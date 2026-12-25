import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { contactCard } from '../src/contact-card.js';
import { CommandError, errorResponse } from '../src/errors.js';
import { perform } from '../src/operations.js';
import { formatResponse } from '../src/response.js';
import { rpc, RpcError } from '../src/rpc.js';
import { Store } from '../src/store.js';
import type { Operation } from '../src/store.js';
import { fakeDaemon, runCli, runProbe, spawnDaemon } from './helpers.js';

process.umask(0o077);
const temporary = () => mkdtempSync(join(tmpdir(), 'wcn-errors-'));
const jid = '123450001@lid';

async function cli(directory: string, ...args: string[]) {
  const { code, result, stderr } = await runCli(directory, args);
  return { status: code, stderr, data: result };
}

async function wire(
  directory: string,
  line: string,
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const socket = connect(join(directory, 'control.sock'));
    let response = '';
    socket.setEncoding('utf8');
    socket.once('connect', () => socket.write(line + '\n'));
    socket.on('data', (chunk) => {
      response += chunk;
    });
    socket.once('error', reject);
    socket.once('end', () =>
      resolve(JSON.parse(response) as Record<string, unknown>),
    );
  });
}

test('public error projection preserves proven codes and never classifies arbitrary messages or code properties', () => {
  const secret = 'FICTIONAL_PRIVATE_BODY /private/example SDK auth';
  for (const error of [
    new Error(secret),
    new Error('Idempotency key already used with different arguments'),
    Object.assign(new Error('Daemon is not running'), { code: 'NOT_RUNNING' }),
    secret,
    null,
  ]) {
    assert.deepEqual(errorResponse(error), {
      ok: false,
      error: 'Command failed',
      code: 'UNKNOWN',
    });
  }
  for (const error of [
    new CommandError('LOCAL_STATE', 'Local completion failed', {
      cause: new Error(secret),
    }),
    new RpcError('TIMEOUT', 'Daemon response timed out'),
  ]) {
    const response = errorResponse(error);
    assert.deepEqual(response, {
      ok: false,
      error: error.message,
      code: error.code,
    });
    assert.equal(formatResponse('send', response), response);
    assert.doesNotMatch(
      JSON.stringify(response),
      /FICTIONAL_PRIVATE_BODY|cause|stack/,
    );
  }
});

test('CLI, socket and JSONL agree on validation, key conflicts and preconditions without changing durable replays', async () => {
  const directory = temporary();
  const path = join(directory, '--fictional-名.txt'); // Deliberately absent: replay must not open it.
  const name = '--名 👩🏽‍💻; Fictional';
  const phone = '+12025550103';
  const text = '--Olá 😀\n漢字';
  const operations: Operation[] = [
    { kind: 'send', jid, text },
    {
      kind: 'send-file',
      jid,
      path,
      mime: 'text/plain',
      caption: '',
      bytes: 12,
      sha256: 'a'.repeat(64),
    },
    {
      kind: 'send-contact',
      jid,
      name,
      phone,
      vcard: contactCard(name, phone).vcard,
    },
  ];
  const store = new Store(directory);
  const records = [];
  let calls = 0;
  try {
    for (const operation of operations)
      records.push(
        await perform(
          store,
          `--${operation.kind}`,
          operation,
          () => {},
          async () => {
            calls++;
            throw new Error('FICTIONAL_PRIVATE_SDK_ERROR');
          },
        ),
      );
  } finally {
    store.close();
  }
  const commands = [
    { command: 'send', jid, key: '--send', text },
    {
      command: 'send-file',
      jid,
      key: '--send-file',
      path,
      mime: 'text/plain',
      caption: '',
    },
    { command: 'send-contact', jid, key: '--send-contact', name, phone },
  ];
  const args = [
    ['send', '--jid', jid, '--key=--send', `--text=${text}`],
    [
      'send-file',
      '--jid',
      jid,
      '--key=--send-file',
      '--file',
      path,
      '--mime',
      'text/plain',
      '--caption=',
    ],
    [
      'send-contact',
      '--jid',
      jid,
      '--key=--send-contact',
      `--name=${name}`,
      '--phone',
      phone,
    ],
  ];
  const failures = [
    {
      command: { command: 'messages', jid, limit: -1 },
      args: ['messages', '--jid', jid, '--limit=-1'],
      code: 'INVALID_ARGUMENT',
    },
    {
      command: { command: 'send', jid, key: '--send', text: 'Different' },
      args: ['send', '--jid', jid, '--key=--send', '--text', 'Different'],
      code: 'KEY_CONFLICT',
    },
    {
      command: {
        command: 'send-file',
        jid,
        key: '--send-file',
        path,
        mime: 'text/plain',
        caption: 'Different',
      },
      args: [
        'send-file',
        '--jid',
        jid,
        '--key=--send-file',
        '--file',
        path,
        '--mime',
        'text/plain',
        '--caption',
        'Different',
      ],
      code: 'KEY_CONFLICT',
    },
    {
      command: {
        command: 'send-contact',
        jid: '12025550101@s.whatsapp.net',
        key: '--send-contact',
        name,
        phone,
      },
      args: [
        'send-contact',
        '--jid',
        '12025550101@s.whatsapp.net',
        '--key=--send-contact',
        `--name=${name}`,
        '--phone',
        phone,
      ],
      code: 'KEY_CONFLICT',
    },
    {
      command: { command: 'resolve', phone },
      args: ['resolve', '--phone', phone],
      code: 'PRECONDITION_FAILED',
    },
  ];
  try {
    assert.equal((await cli(directory, 'status')).data.running, false);
    assert.equal((await cli(directory, 'stop')).data.running, false);
    assert.equal((await cli(directory, 'start', '--offline')).status, 0);
    const expected = [];
    for (const [index, failure] of failures.entries()) {
      const id = `failure-${index}`;
      const response = await wire(
        directory,
        JSON.stringify({ ...failure.command, id }),
      );
      assert.equal(response.id, id);
      assert.equal(response.ok, false);
      assert.equal(response.code, failure.code);
      expected.push(response);
      const result = await cli(directory, ...failure.args);
      assert.equal(result.status, 1);
      assert.equal(result.stderr, '');
      const { id: _id, ...data } = result.data;
      const { id: _wireId, ...wireData } = response;
      assert.deepEqual(data, wireData);
    }
    const malformed = '{"id":"private", FICTIONAL_PRIVATE_BODY}';
    const invalid = await wire(directory, malformed);
    assert.deepEqual(invalid, {
      id: null,
      ok: false,
      error: 'Invalid JSON request',
      code: 'INVALID_ARGUMENT',
    });
    assert.equal(
      (await wire(directory, ' '.repeat(131073))).code,
      'INVALID_ARGUMENT',
    );
    for (const [index, commandArgs] of args.entries()) {
      const result = await cli(directory, ...commandArgs);
      assert.equal(result.status, 0);
      assert.deepEqual(result.data.data, records[index]);
      assert.equal('code' in result.data, false);
    }
    const badOptions = await cli(
      directory,
      'send',
      '--jid',
      jid,
      '--key=--send',
      '--text',
      '--FICTIONAL_PRIVATE_BODY',
    );
    assert.equal(badOptions.data.code, 'INVALID_ARGUMENT');
    assert.equal(badOptions.status, 1);
    assert.doesNotMatch(JSON.stringify(badOptions), /FICTIONAL_PRIVATE_BODY/);
    const missing = await cli(directory, 'send', '--jid', jid, '--key', 'new');
    assert.equal(missing.data.code, 'INVALID_ARGUMENT');
    assert.equal(
      'id' in missing.data,
      false,
      'local errors do not invent a correlation id',
    );
    assert.equal((await cli(directory, 'stop')).status, 0);
    const rows = runProbe(directory, [
      ...failures.map((failure, index) => ({
        ...failure.command,
        id: `failure-${index}`,
      })),
      malformed,
      ...commands.map((command, index) => ({
        ...command,
        id: `replay-${index}`,
      })),
    ]);
    assert.deepEqual(rows.slice(0, failures.length), expected);
    assert.deepEqual(rows[failures.length], invalid);
    for (const [index, record] of records.entries())
      assert.deepEqual(rows[failures.length + 1 + index]?.data, record);
    assert.doesNotMatch(
      JSON.stringify(rows),
      /FICTIONAL_PRIVATE_BODY|FICTIONAL_PRIVATE_SDK_ERROR/,
    );
    const reopened = new Store(directory);
    try {
      assert.equal(
        reopened
          .events(0)
          .filter(
            (event) => (event as { kind: string }).kind === 'operation-attempt',
          ).length,
        3,
      );
    } finally {
      reopened.close();
    }
    assert.equal(calls, 3);
  } finally {
    await cli(directory, 'stop');
  }
});

test('new clients forward legacy and unfamiliar daemon codes verbatim without inventing evidence', async (t) => {
  const directory = temporary();
  const legacy = {
    ok: false,
    error: 'Idempotency key already used with different arguments',
  };
  const { requests } = await fakeDaemon(t, directory, (request) => ({
    ...legacy,
    ...(request.key === 'future' ? { code: 'FUTURE_CODE' } : {}),
  }));
  for (const key of ['legacy', 'future']) {
    const result = await cli(directory, 'request', '--key', key);
    assert.equal(result.status, 1);
    assert.equal(result.stderr, '');
    const { id, ...response } = result.data;
    assert.equal(typeof id, 'string');
    assert.deepEqual(response, {
      ...legacy,
      ...(key === 'future' ? { code: 'FUTURE_CODE' } : {}),
    });
  }
  assert.equal(requests.length, 2);
  await assert.rejects(
    rpc(temporary(), { command: 'request', key: 'absent' }),
    (error) => error instanceof RpcError && error.code === 'NOT_RUNNING',
  );
});

test('a stopped runtime says it is not running and names start as the next step', async () => {
  const directory = temporary();
  const refused = await cli(directory, 'chats');
  assert.equal(refused.status, 1);
  assert.deepEqual(refused.data, {
    ok: false,
    error:
      'Runtime is not running for this data directory; nothing was done. Run start with the options it last ran with (such as --allow-jid or --offline), then retry',
    code: 'NOT_RUNNING',
    details: { reason: 'runtime-not-running', next: 'start' },
  });
  const status = await cli(directory, 'status');
  assert.equal(status.status, 0);
  assert.deepEqual(status.data, {
    ok: true,
    running: false,
    data: { running: false, alreadyStopped: false, next: 'start' },
  });
  // stop has nothing to do; it names no next step.
  assert.deepEqual((await cli(directory, 'stop')).data, {
    ok: true,
    running: false,
    data: { running: false, alreadyStopped: true },
  });
});

test('local completion failure crosses CLI/socket/JSONL as local, preserves receipts, and never becomes an SDK failure or resend', async () => {
  const directory = temporary();
  const seed = new Store(directory);
  seed.observeChat({ id: jid });
  seed.db.exec(
    "CREATE TRIGGER fail_completion BEFORE INSERT ON events WHEN NEW.kind='operation-sdk-returned' BEGIN SELECT RAISE(ABORT,'FICTIONAL_PRIVATE_SQL_BODY'); END",
  );
  seed.close();
  const { child, exited, diagnostics } = spawnDaemon(directory, 'error');
  try {
    await once(child, 'message', { signal: AbortSignal.timeout(5000) });
    const result = await cli(
      directory,
      'send',
      '--jid',
      jid,
      '--key',
      'cli-local',
      '--text',
      'Fictional',
    );
    assert.equal(result.status, 1);
    assert.equal(result.stderr, '');
    assert.equal(result.data.code, 'LOCAL_STATE');
    assert.match(
      String(result.data.error),
      /completion could not be persisted/,
    );
    const record = (await cli(directory, 'request', '--key', 'cli-local')).data
      .data;
    assert.deepEqual(
      (
        await cli(
          directory,
          'send',
          '--jid',
          jid,
          '--key',
          'cli-local',
          '--text',
          'Fictional',
        )
      ).data.data,
      record,
    );
    const overWire = await wire(
      directory,
      JSON.stringify({
        id: 'wire-local',
        command: 'send',
        jid,
        key: 'wire-local',
        text: 'Fictional',
      }),
    );
    assert.equal(overWire.id, 'wire-local');
    assert.equal(overWire.code, 'LOCAL_STATE');
    const uncertain = await cli(
      directory,
      'send',
      '--jid',
      jid,
      '--key',
      'uncertain',
      '--text',
      'uncertain',
    );
    assert.equal(uncertain.status, 0);
    assert.equal(uncertain.data.ok, true);
    assert.equal('code' in uncertain.data, false);
    const unknown = await cli(
      directory,
      'group',
      '--jid',
      '120363000000000001@g.us',
    );
    assert.equal(unknown.status, 1);
    assert.equal(unknown.data.code, 'UNKNOWN');
    assert.equal(unknown.data.error, 'Command failed');
  } finally {
    await cli(directory, 'stop');
    assert.deepEqual(await exited, [0, null], diagnostics());
  }
  const commands = [
    {
      id: 'jsonl-local',
      command: 'send',
      jid,
      key: 'jsonl-local',
      text: 'Fictional',
    },
    {
      id: 'jsonl-replay',
      command: 'send',
      jid,
      key: 'cli-local',
      text: 'Fictional',
    },
    { id: 'jsonl-unknown', command: 'group', jid: '120363000000000001@g.us' },
  ];
  const probe = spawnSync(
    process.execPath,
    [
      '--import',
      './dist/test/fixtures/error-hooks.js',
      'dist/src/probe.js',
      '--data-dir',
      directory,
      '--test-jid',
      jid,
    ],
    {
      encoding: 'utf8',
      input:
        commands.map((command) => JSON.stringify(command)).join('\n') + '\n',
      timeout: 10000,
    },
  );
  assert.equal(probe.status, 0, probe.stderr);
  const rows = probe.stdout
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  assert.equal(rows[0]?.code, 'LOCAL_STATE');
  assert.equal(rows[0]?.id, 'jsonl-local');
  assert.equal(rows[1]?.ok, true);
  assert.equal(rows[2]?.code, 'UNKNOWN');
  assert.doesNotMatch(
    probe.stdout + diagnostics(),
    /FICTIONAL_PRIVATE_|stack|cause/,
  );
  const store = new Store(directory);
  try {
    for (const key of ['cli-local', 'wire-local', 'jsonl-local']) {
      const record = store.request(key);
      assert.ok(record?.messageId);
      assert.equal(record.attempt, 'uncertain');
      assert.equal(record.delivery, 'delivered');
      assert.equal(
        record.errorObserved,
        false,
        'a local completion error is not an SDK error',
      );
    }
    assert.equal(store.request('uncertain')?.errorObserved, true);
    assert.equal(store.request('uncertain')?.attempt, 'uncertain');
    assert.equal(store.request('uncertain')?.delivery, 'delivered');
    assert.equal(
      store
        .events(0)
        .filter(
          (event) => (event as { kind: string }).kind === 'operation-attempt',
        ).length,
      4,
    );
  } finally {
    store.close();
  }
});

test('a signal to the probe reports a failed stop as one safe line, without the raw error', async () => {
  const child = spawn(
    process.execPath,
    [
      '--import',
      './dist/test/fixtures/error-hooks.js',
      'dist/src/probe.js',
      '--data-dir',
      temporary(),
    ],
    {
      stdio: ['pipe', 'ignore', 'pipe', 'ipc'],
      env: { ...process.env, FICTIONAL_END_FAILURE: '1' },
    },
  );
  let stderr = '';
  child.stderr!.on('data', (chunk) => (stderr += String(chunk)));
  const signal = AbortSignal.timeout(10000);
  try {
    await once(child, 'message', { signal });
    child.kill('SIGINT');
    const [code] = await once(child, 'close', { signal });
    assert.equal(code, 1);
    assert.deepEqual(JSON.parse(stderr), {
      ok: false,
      error: 'Command failed',
      code: 'UNKNOWN',
    });
  } finally {
    child.kill('SIGKILL');
  }
});

test('a missing file to send and an existing download output keep their codes through the daemon, and the key stays unused', async () => {
  const directory = temporary();
  const files = temporary();
  const file = join(files, 'fictional.txt');
  const existing = join(files, 'existing.bin');
  writeFileSync(existing, 'Kept');
  const seed = new Store(directory);
  seed.observeMessage({
    key: { remoteJid: jid, id: 'FICTIONAL-IMAGE', fromMe: false },
    messageTimestamp: 1700000000,
    message: { imageMessage: { mimetype: 'image/png', fileLength: 4 } },
  });
  seed.close();
  const { child, exited } = spawnDaemon(directory, 'error');
  try {
    await once(child, 'message', { signal: AbortSignal.timeout(5000) });
    const target = ['--jid', jid, '--key', 'file-key'];
    const missing = await cli(
      directory,
      'send-file',
      ...target,
      '--file',
      file,
    );
    assert.equal(missing.status, 1);
    assert.partialDeepStrictEqual(missing.data, {
      ok: false,
      error: 'File to send does not exist; nothing was sent',
      code: 'INVALID_ARGUMENT',
      details: { reason: 'file-not-found' },
    });
    const request = await cli(directory, 'request', '--key', 'file-key');
    assert.equal(request.data.data, null);
    // Other arguments would be a KEY_CONFLICT if the refusal had used the key.
    writeFileSync(file, 'Fictional');
    const sent = await cli(
      directory,
      'send-file',
      ...target,
      '--file',
      file,
      '--caption',
      'Other',
    );
    assert.equal(sent.data.ok, true);
    const download = await cli(
      directory,
      'download',
      '--jid',
      jid,
      '--id',
      'FICTIONAL-IMAGE',
      '--out',
      existing,
    );
    assert.equal(download.status, 1);
    assert.partialDeepStrictEqual(download.data, {
      ok: false,
      error:
        'Output path already exists and was not changed; choose a new --out',
      code: 'PRECONDITION_FAILED',
      details: { reason: 'output-exists' },
    });
    assert.equal(readFileSync(existing, 'utf8'), 'Kept');
  } finally {
    child.kill('SIGTERM');
    await exited;
  }
});
