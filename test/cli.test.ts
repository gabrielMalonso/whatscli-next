import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { rpc, RpcError } from '../src/rpc.js';
import { Store } from '../src/store.js';
import type { WAMessage } from 'baileys';
import { publicResponse, uncertain } from './fixtures/responses.js';
import { contactCard } from '../src/contact-card.js';

process.umask(0o077);
mkdirSync('.tmp', { recursive: true, mode: 0o700 });
// Keep real Unix socket paths below the platform limit, including in long worktree paths.
const temporary = (): string => mkdtempSync(join(tmpdir(), 'whatscli-cli-'));
const runFile = promisify(execFile);
const jid = '12025550101@s.whatsapp.net';

async function cli(
  directory: string,
  ...args: string[]
): Promise<Record<string, unknown>> {
  try {
    const { stdout } = await runFile(
      process.execPath,
      ['dist/src/cli.js', '--data-dir', directory, ...args],
      { timeout: 15000 },
    );
    return JSON.parse(stdout) as Record<string, unknown>;
  } catch (error) {
    if (
      error &&
      typeof error === 'object' &&
      'stdout' in error &&
      typeof error.stdout === 'string' &&
      error.stdout.trim()
    )
      return JSON.parse(error.stdout) as Record<string, unknown>;
    throw error;
  }
}

test('CLI/socket and JSONL expose server response and pending queue membership in full, compact and observed-only queries', async (t) => {
  const directory = temporary();
  const seed = new Store(directory);
  seed.observeChat({ id: jid, unreadCount: 0, archived: false });
  const requestFixture = {
    key: 'fictional-unread',
    operation: { kind: 'mark-read', jid, value: false },
    messageId: null,
    attempt: 'sdk-returned',
    acceptance: 'unknown',
    delivery: 'unknown',
    read: 'unknown',
    errorObserved: false,
    appStateResponse: {
      collection: 'regular_low',
      version: 1,
      serverVersion: 1,
      status: 'version-matched',
      receivedAt: 1700000000000,
    },
  } as const;
  seed.saveRequest(requestFixture);
  seed.invalidateChatState('fictional-unread', {
    kind: 'mark-read',
    jid,
    value: false,
  });
  seed.close();
  const start = await cli(directory, 'start', '--offline');
  assert.equal(start.ok, true);
  t.after(async () => {
    await cli(directory, 'stop');
  });
  const queue = await cli(
    directory,
    'chats',
    '--unread',
    'true',
    '--archived',
    'false',
  );
  assert.ok(Array.isArray(queue.data));
  assert.equal(queue.data.length, 1);
  const item = queue.data[0] as Record<string, unknown>;
  assert.equal(item.unread, null);
  assert.deepEqual(item.matchedBy, { unread: 'pending-intent' });
  assert.deepEqual(
    (await cli(directory, 'chats', '--unread', 'true', '--observed-only')).data,
    [],
  );
  const request = (await cli(directory, 'request', '--key', 'fictional-unread'))
    .data as Record<string, unknown>;
  assert.equal(
    (request.appStateResponse as Record<string, unknown>).status,
    'version-matched',
  );
  assert.equal(
    (await cli(directory, 'chat', '--jid', jid, '--observed-only')).ok,
    false,
  );
  assert.equal(
    (
      await rpc(directory, {
        command: 'chats',
        limit: 100,
        offset: 0,
        unread: true,
        observedOnly: true,
      })
    ).ok,
    true,
  );
  assert.equal((await cli(directory, 'stop')).ok, true);
  const probe = spawnSync(
    process.execPath,
    ['dist/src/probe.js', '--data-dir', directory],
    {
      input:
        [
          { id: 'queue', command: 'chats', unread: true, archived: false },
          {
            id: 'observed',
            command: 'chats',
            unread: true,
            observedOnly: true,
          },
          {
            id: 'invalid',
            command: 'chats',
            unread: true,
            observedOnly: 'true',
          },
          { id: 'request', command: 'request', key: 'fictional-unread' },
        ]
          .map((command) => JSON.stringify(command))
          .join('\n') + '\n',
      encoding: 'utf8',
      timeout: 15000,
    },
  );
  assert.equal(probe.status, 0, probe.stderr);
  const lines = probe.stdout
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  assert.equal(lines.length, 4);
  assert.deepEqual(
    (lines[0]?.data as Record<string, unknown>[])[0]?.matchedBy,
    { unread: 'pending-intent' },
  );
  assert.deepEqual(lines[1]?.data, []);
  assert.equal(lines[2]?.ok, false);
  assert.equal(
    (
      (lines[3]?.data as Record<string, unknown>).appStateResponse as Record<
        string,
        unknown
      >
    ).status,
    'version-matched',
  );
});

test('offline CLI lifecycle, pagination, literal Unicode search, validation and single daemon ownership', async (t) => {
  const directory = temporary();
  const store = new Store(directory);
  const incoming: WAMessage = {
    key: { id: 'example-1', remoteJid: jid, fromMe: false },
    messageTimestamp: 10,
    message: {
      conversation: 'São Paulo 100%_literal',
      messageContextInfo: {
        messageSecret: Buffer.from('PRIVATE_SEARCH_SECRET'),
      },
    },
  };
  store.observeChat({ id: jid, name: 'Example contact', unreadCount: 0 });
  store.observeMessage(incoming);
  store.observeMessage({
    ...incoming,
    key: { ...incoming.key, id: 'example-2' },
    messageTimestamp: 20,
    message: { conversation: 'Second example' },
  });
  store.close();
  t.after(async () => {
    await cli(directory, 'stop');
  });

  const first = await cli(directory, 'start', '--offline');
  assert.equal(first.ok, true);
  assert.equal(first.connection, 'offline');
  assert.equal(first.running, true);
  assert.equal('recovery' in first, false);
  assert.deepEqual(first.receiveContinuity, {
    status: 'unproven',
    lastInterruption: null,
  });
  const status = await cli(directory, 'status');
  assert.equal('recovery' in status, false);
  assert.deepEqual(status.receiveContinuity, first.receiveContinuity);
  const contact = await cli(directory, 'contact', '--jid', '123450001@lid');
  assert.equal(contact.ok, true);
  assert.equal((contact.data as { phone: unknown }).phone, null);
  assert.equal('source' in (contact.data as Record<string, unknown>), false);
  const resolution = await cli(directory, 'resolve', '--phone', '+12025550101');
  assert.equal(resolution.ok, false);
  assert.match(String(resolution.error), /not open/);
  assert.equal((await cli(directory, 'resolve')).ok, false);
  assert.equal(
    (await cli(directory, 'resolve', '--phone', '12025550101')).ok,
    false,
  );
  const again = await cli(directory, 'start', '--offline');
  assert.equal(again.alreadyRunning, true);
  assert.equal(again.pid, first.pid);
  const changedRecipient = await cli(
    directory,
    'start',
    '--offline',
    '--allow-jid',
    jid,
  );
  assert.equal(changedRecipient.ok, false);
  assert.match(String(changedRecipient.error), /different options/);
  assert.equal((await cli(directory, 'status')).pid, first.pid);
  assert.equal(statSync(join(directory, 'control.sock')).mode & 0o777, 0o600);
  assert.equal(statSync(join(directory, 'probe.sqlite')).mode & 0o777, 0o600);

  const chats = await cli(directory, 'chats', '--limit', '1');
  assert.equal((chats.data as { jid: string }[])[0]?.jid, jid);
  const messages = await cli(
    directory,
    'messages',
    '--jid',
    jid,
    '--limit',
    '1',
    '--offset',
    '1',
  );
  assert.equal((messages.data as { id: string }[])[0]?.id, 'example-1');
  const beforeCompactEvents = await cli(directory, 'events');
  assert.deepEqual(
    (messages.data as { jid?: string; id: string }[]).map((message) => [
      message.jid,
      message.id,
    ]),
    [[undefined, 'example-1']],
  );
  assert.equal('jid' in messages, false);
  const nextPage = await cli(
    directory,
    'messages',
    '--jid',
    jid,
    '--limit',
    '1',
    '--offset',
    '2',
  );
  assert.deepEqual(nextPage.data, []);
  assert.deepEqual(
    (await cli(directory, 'events')).data,
    beforeCompactEvents.data,
  );
  const search = await cli(directory, 'search', '--query', 'SÃO PAULO 100%_');
  assert.equal((search.data as unknown[]).length, 1);
  assert.doesNotMatch(
    JSON.stringify(search),
    /PRIVATE_SEARCH_SECRET|messageSecret/,
  );
  const notInBody = await cli(
    directory,
    'search',
    '--query',
    'PRIVATE_SEARCH_SECRET',
  );
  assert.deepEqual(notInBody.data, []);
  const invalid = await cli(directory, 'messages', '--jid', jid, '--limit=-1');
  assert.equal(invalid.ok, false);
  assert.match(String(invalid.error), /integer/);
  const blocked = await cli(
    directory,
    'send',
    '--jid',
    jid,
    '--key',
    'offline-request',
    '--text',
    'Fictional test',
  );
  assert.equal(blocked.ok, false);
  assert.match(String(blocked.error), /not open/);
  const noIntent = await cli(directory, 'request', '--key', 'offline-request');
  assert.equal(noIntent.data, null);
  const offlineDownload = await cli(
    directory,
    'download',
    '--jid',
    jid,
    '--id',
    'example-1',
    '--out',
    join(directory, 'download.txt'),
  );
  assert.equal(offlineDownload.ok, false);
  assert.match(String(offlineDownload.error), /requires network access/);
  assert.equal(existsSync(join(directory, 'download.txt')), false);

  assert.equal((await cli(directory, 'stop')).running, false);
  assert.equal(existsSync(join(directory, 'control.sock')), false);
  assert.equal((await cli(directory, 'status')).running, false);
  assert.equal((await cli(directory, 'start', '--offline')).ok, true);
  assert.equal(
    (
      (await cli(directory, 'search', '--query', 'Second example'))
        .data as unknown[]
    ).length,
    1,
  );
});

test('restart recovers a private socket left by process exit and preserves an unfamiliar regular file', async (t) => {
  const directory = temporary();
  const path = join(directory, 'control.sock');
  const child = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    import { createServer } from 'node:net';
    import { chmodSync } from 'node:fs';
    createServer().listen(process.argv[1], () => { chmodSync(process.argv[1], 0o600); process.exit(0); });
  `,
      path,
    ],
    { encoding: 'utf8' },
  );
  assert.equal(child.status, 0, child.stderr);
  assert.ok(statSync(path).isSocket());
  t.after(async () => {
    await cli(directory, 'stop');
  });
  assert.equal((await cli(directory, 'start', '--offline')).ok, true);
  assert.equal((await cli(directory, 'stop')).running, false);

  const other = temporary();
  const existing = join(other, 'control.sock');
  writeFileSync(existing, 'Preserve this unrelated file', { mode: 0o600 });
  const attempt = await cli(other, 'start', '--offline');
  assert.equal(attempt.ok, false);
  assert.equal(readFileSync(existing, 'utf8'), 'Preserve this unrelated file');
});

test('offline CLI chat filters preserve state, exact identity and redaction across daemon restart', async (t) => {
  const directory = temporary();
  const store = new Store(directory);
  const lid = '123450001@lid';
  const key = { remoteJid: jid, id: 'deleted', fromMe: false };
  const message = {
    key,
    messageTimestamp: 200,
    message: {
      conversation: 'DELETED_CHAT_BODY',
      messageContextInfo: { messageSecret: Buffer.from('PRIVATE_CHAT_SECRET') },
    },
  };
  store.observeChat({
    id: jid,
    unreadCount: 1,
    archived: false,
    conversationTimestamp: 200,
    messages: [{ message }],
  });
  store.observeMessage(message);
  store.deleteMessages({ keys: [key] });
  store.observeChat({ id: lid });
  store.observeMapping(jid, lid, 'lid-mapping.update');
  store.close();
  t.after(async () => {
    await cli(directory, 'stop');
  });
  assert.equal((await cli(directory, 'start', '--offline')).ok, true);
  const before = await cli(directory, 'chat', '--jid', jid);
  const events = await cli(directory, 'events');
  const { stdout } = await runFile(process.execPath, [
    'dist/src/cli.js',
    '--data-dir',
    directory,
    'chats',
    '--unread',
    'true',
    '--archived',
    'false',
    '--limit',
    '1',
  ]);
  assert.equal(stdout.trim().split('\n').length, 1);
  const filtered = JSON.parse(stdout) as {
    data: { jid: string; activityAt?: number }[];
    connection: string;
  };
  assert.equal('source' in filtered, false);
  assert.equal('coverage' in filtered, false);
  assert.equal(filtered.connection, 'offline');
  assert.deepEqual(
    filtered.data.map((chat) => chat.jid),
    [jid],
  );
  assert.equal(filtered.data[0]?.activityAt, 200);
  assert.doesNotMatch(
    stdout,
    /DELETED_CHAT_BODY|PRIVATE_CHAT_SECRET|messageSecret|messages|mediaKey/,
  );
  assert.deepEqual(
    (
      (
        await cli(
          directory,
          'chats',
          '--unread',
          'unknown',
          '--archived',
          'unknown',
        )
      ).data as { jid: string }[]
    ).map((chat) => chat.jid),
    [lid],
  );
  assert.deepEqual(
    (
      (await cli(directory, 'chats', '--archived', 'not-true')).data as {
        jid: string;
        archived: boolean | null;
      }[]
    ).map(({ jid, archived }) => [jid, archived]),
    [
      [jid, false],
      [lid, null],
    ],
  );
  assert.deepEqual(
    (
      (
        await cli(
          directory,
          'chats',
          '--unread',
          'not-true',
          '--archived',
          'not-true',
        )
      ).data as { jid: string }[]
    ).map((chat) => chat.jid),
    [lid],
  );
  assert.deepEqual(
    (await cli(directory, 'chats', '--unread', 'false')).data,
    [],
  );
  const filteredChats = await cli(
    directory,
    'chats',
    '--unread',
    'true',
    '--archived',
    'false',
    '--limit',
    '1',
  );
  assert.deepEqual(
    (filteredChats.data as { jid: string }[]).map((chat) => chat.jid),
    [jid],
  );
  assert.deepEqual(
    (await cli(directory, 'chats', '--unread', 'true', '--offset', '1')).data,
    [],
  );
  for (const args of [
    ['--unread', 'yes'],
    ['--archived', 'null'],
    ['--archived', 'not_true'],
    ['--unread'],
    ['--jid', jid],
  ])
    assert.equal((await cli(directory, 'chats', ...args)).ok, false);
  assert.equal((await cli(directory, 'unread', '--limit', '1')).ok, false);
  assert.equal(
    // @ts-expect-error Deliberately malformed input exercises validation at the wire boundary.
    (await rpc(directory, { command: 'chats', unread: 'true' })).ok,
    false,
  );
  assert.deepEqual(
    (await cli(directory, 'chat', '--jid', jid)).data,
    before.data,
  );
  assert.deepEqual((await cli(directory, 'events')).data, events.data);
  assert.equal((await cli(directory, 'stop')).ok, true);
  assert.equal((await cli(directory, 'start', '--offline')).ok, true);
  assert.deepEqual(
    (await cli(directory, 'chat', '--jid', jid)).data,
    before.data,
  );
  assert.deepEqual(
    (await cli(directory, 'chats', '--unread', 'true', '--archived', 'false'))
      .data,
    filtered.data,
  );
});

test('insecure existing storage is rejected without changing its permissions', async () => {
  const directory = temporary();
  chmodSync(directory, 0o755);
  const result = await cli(directory, 'start', '--offline');
  assert.equal(result.ok, false);
  assert.equal(statSync(directory).mode & 0o777, 0o755);
});

test('RPC timeout makes one attempt and instructs the caller to inspect the durable key', async (t) => {
  const directory = temporary();
  let connections = 0;
  const sockets = new Set<import('node:net').Socket>();
  const server = createServer((socket) => {
    connections++;
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) =>
    server.listen(join(directory, 'control.sock'), resolve),
  );
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    server.close();
  });
  await assert.rejects(
    rpc(
      directory,
      { command: 'send', key: 'fictional-timeout-key', jid, text: 'Example' },
      80,
    ),
    (error) =>
      error instanceof RpcError &&
      error.code === 'TIMEOUT' &&
      /idempotency key/.test(error.message),
  );
  assert.equal(connections, 1);
});

test('CLI compact sends one unchanged command, keeps JSON/exit codes, and validates output before I/O', async (t) => {
  const directory = temporary();
  const commands: Record<string, unknown>[] = [];
  const cardName = '名; Fictional, \\name';
  const cardPhone = '+12025550103';
  const card = {
    ...uncertain,
    key: 'card',
    operation: {
      kind: 'send-contact',
      jid,
      name: cardName,
      phone: cardPhone,
      vcard: contactCard(cardName, cardPhone).vcard,
    },
  };
  const server = createServer((socket) => {
    socket.setEncoding('utf8');
    let buffer = '';
    socket.on('data', (chunk) => {
      buffer += chunk;
      if (!buffer.includes('\n')) return;
      const command = JSON.parse(buffer.trim()) as Record<string, unknown>;
      commands.push(command);
      if (command.key === 'closed') {
        socket.end();
        return;
      }
      const response =
        command.key === 'error'
          ? { ok: false, error: 'Fictional conflict', code: 'CONFLICT' }
          : publicResponse(command.key === 'card' ? card : uncertain);
      socket.end(JSON.stringify({ ...response, id: command.id }) + '\n');
    });
  });
  await new Promise<void>((resolve) =>
    server.listen(join(directory, 'control.sock'), resolve),
  );
  t.after(() => server.close());
  const invoke = (...args: string[]) =>
    runFile(
      process.execPath,
      ['dist/src/cli.js', '--data-dir', directory, ...args],
      { timeout: 5000 },
    );
  const { stdout, stderr } = await invoke(
    'send',
    '--jid',
    jid,
    '--key',
    uncertain.key,
    '--text',
    uncertain.operation.kind === 'send' ? uncertain.operation.text : '',
  );
  assert.equal(stdout.trim().split('\n').length, 1);
  assert.equal(stderr, '');
  assert.deepEqual((JSON.parse(stdout) as { data: unknown }).data, uncertain);
  assert.equal(commands.length, 1);
  assert.deepEqual(Object.keys(commands[0]!).sort(), [
    'command',
    'id',
    'jid',
    'key',
    'text',
  ]);
  assert.equal(commands[0]?.command, 'send');
  assert.equal(commands[0]?.key, uncertain.key);
  assert.equal(commands[0]?.jid, jid);

  for (const [key, code] of [
    ['error', 'CONFLICT'],
    ['closed', 'PROTOCOL'],
  ]) {
    await assert.rejects(invoke('request', '--key', key!), (error) => {
      assert.ok(
        error &&
          typeof error === 'object' &&
          'stdout' in error &&
          'code' in error,
      );
      assert.equal(error.code, 1);
      assert.equal(typeof error.stdout, 'string');
      const result = JSON.parse(String(error.stdout)) as {
        ok: boolean;
        code: string;
      };
      assert.equal(result.ok, false);
      assert.equal(result.code, code);
      return true;
    });
  }
  assert.equal(
    commands.length,
    3,
    'neither an error nor protocol uncertainty causes a retry',
  );
  assert.equal((await cli(directory, 'send', '--unknown-flag')).ok, false);
  assert.equal(
    commands.length,
    3,
    'invalid options cannot invoke an operation',
  );

  {
    const { stdout, stderr } = await invoke(
      'send-contact',
      '--jid',
      jid,
      '--key',
      'card',
      '--name',
      cardName,
      '--phone',
      cardPhone,
    );
    assert.equal(stdout.trim().split('\n').length, 1);
    assert.equal(stderr, '');
    assert.deepEqual((JSON.parse(stdout) as { data: unknown }).data, card);
    const { id: _id, ...sent } = commands.at(-1)!;
    assert.deepEqual(sent, {
      command: 'send-contact',
      jid,
      key: 'card',
      name: cardName,
      phone: cardPhone,
    });
    assert.deepEqual(
      (await cli(directory, 'request', '--key', 'card')).data,
      card,
    );
  }
  const count = commands.length;
  for (const args of [
    [],
    ['--phone', cardPhone],
    ['--name', cardName],
    ['--text', 'wrong'],
  ]) {
    assert.equal(
      (
        await cli(
          directory,
          'send-contact',
          '--jid',
          jid,
          '--key',
          'card',
          ...args,
        )
      ).ok,
      false,
    );
  }
  assert.equal(commands.length, count, 'invalid CLI fields never reach I/O');
  const help = await cli(directory, 'help');
  assert.match(
    String(
      (help.data as { commands: Record<string, string> }).commands[
        'send-contact'
      ],
    ),
    /--name NAME --phone/,
  );
  {
    const { stdout } = await invoke('status');
    const legacy = JSON.parse(stdout) as { data: Record<string, unknown> };
    assert.equal(
      'build' in legacy.data,
      false,
      'a client cannot invent identity for a legacy daemon',
    );
  }
});

test('WHATSCLI_* env defaults and --max-text work end-to-end without repeating flags', async (t) => {
  const { runCli } = await import('./helpers.js');
  const dir = temporary();
  const store = new Store(dir);
  const jid = '12025550101@s.whatsapp.net';
  store.observeChat({
    id: jid,
    unreadCount: 1,
    conversationTimestamp: 1700000000,
  });
  store.observeMessage({
    key: { remoteJid: jid, id: 'm-long', fromMe: false },
    messageTimestamp: 1700000000,
    message: { conversation: '0123456789abcdefghij' },
  });
  store.close();
  // One hook, in this order: removing the directory first hides the control
  // socket, so `stop` reports success and the daemon outlives the suite.
  t.after(async () => {
    const stopped = await runCli(dir, ['stop']);
    rmSync(dir, { recursive: true, force: true });
    assert.deepEqual(stopped.result.data, { stopping: true });
  });
  const env = {
    ...process.env,
    WHATSCLI_DATA_DIR: dir,
  };
  const started = await runCli(undefined, ['start', '--offline'], { env });
  assert.equal(started.code, 0);
  assert.equal(started.result.ok, true);
  assert.equal('id' in started.result, false);

  const msgs = await runCli(undefined, ['messages', '--jid', jid], {
    env: { ...env, WHATSCLI_MAX_TEXT: '10' },
  });
  assert.equal(msgs.code, 0);
  assert.equal(msgs.result.ok, true);
  assert.equal('pid' in msgs.result, false);
  const row = (msgs.result.data as Record<string, unknown>[])[0]!;
  assert.equal('jid' in row, false);
  assert.equal(row.text, '0123456789');
  assert.equal(row.textTruncated, true);
  assert.equal('contentType' in row, false);
});

// Decision (docs/decisions.md, output contract): compact JSON is the only
// output format (#72). The removed --output flag is refused before any I/O,
// and the removed WHATSCLI_OUTPUT variable cannot bring back full output.
test('decision: compact JSON is the only output format; --output is refused and WHATSCLI_OUTPUT is ignored', async (t) => {
  const directory = temporary();
  const commands: Record<string, unknown>[] = [];
  const server = createServer((socket) => {
    socket.setEncoding('utf8');
    let buffer = '';
    socket.on('data', (chunk) => {
      buffer += chunk;
      if (!buffer.includes('\n')) return;
      const command = JSON.parse(buffer.trim()) as Record<string, unknown>;
      commands.push(command);
      socket.end(
        JSON.stringify({ ...publicResponse(uncertain), id: command.id }) + '\n',
      );
    });
  });
  await new Promise<void>((resolve) =>
    server.listen(join(directory, 'control.sock'), resolve),
  );
  t.after(() => server.close());
  const invoke = (args: string[], env: NodeJS.ProcessEnv = process.env) =>
    runFile(
      process.execPath,
      ['dist/src/cli.js', '--data-dir', directory, ...args],
      { timeout: 5000, env },
    );

  for (const flag of [['--output', 'full'], ['--output=compact']]) {
    await assert.rejects(
      invoke(['request', '--key', uncertain.key, ...flag]),
      (error) => {
        assert.ok(error && typeof error === 'object' && 'stdout' in error);
        const refused = JSON.parse(String(error.stdout)) as Record<
          string,
          unknown
        >;
        assert.equal(refused.ok, false);
        assert.equal(refused.code, 'INVALID_ARGUMENT');
        return true;
      },
    );
  }
  assert.equal(commands.length, 0);

  const plain = await invoke(['request', '--key', uncertain.key]);
  const withEnv = await invoke(['request', '--key', uncertain.key], {
    ...process.env,
    WHATSCLI_OUTPUT: 'full',
  });
  assert.equal(withEnv.stdout, plain.stdout);
  const output = JSON.parse(withEnv.stdout) as Record<string, unknown>;
  // Compact omits the static envelope defaults that full output carried.
  for (const field of ['id', 'source', 'coverage', 'appState', 'issues'])
    assert.equal(field in output, false, field);
  assert.equal(commands.length, 2);
});

test('an empty --allow-jid or search --jid is refused, never treated as no restriction', async (t) => {
  const directory = temporary();
  t.after(async () => {
    await cli(directory, 'stop');
    rmSync(directory, { recursive: true, force: true });
  });
  assert.deepEqual(
    await cli(directory, 'start', '--offline', '--allow-jid', ''),
    {
      ok: false,
      error: '--allow-jid is required',
      code: 'INVALID_ARGUMENT',
    },
  );
  assert.equal(existsSync(join(directory, 'control.sock')), false);
  // Refused before any I/O: with no daemon, an accepted search is NOT_RUNNING.
  assert.equal(
    (await cli(directory, 'search', '--query', 'x')).code,
    'NOT_RUNNING',
  );
  assert.deepEqual(
    await cli(directory, 'search', '--query', 'x', '--jid', ''),
    { ok: false, error: '--jid is required', code: 'INVALID_ARGUMENT' },
  );
});
