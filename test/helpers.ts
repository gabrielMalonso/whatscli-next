import assert from 'node:assert/strict';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import type { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import {
  generateWAMessage,
  generateWAMessageFromContent,
  proto,
} from 'baileys';
import type {
  WAMessage,
  WAMessageKey,
  WAMessageUpdate,
  WASocket,
} from 'baileys';
import { object } from '../src/protocol.js';
import { Store } from '../src/store.js';

const runFile = promisify(execFile);
type Json = Record<string, unknown>;

/**
 * A new temporary directory, which `pnpm test` removes at the end of the run. Its
 * path is short, also from a long worktree: the socket of a daemon must fit in it.
 * Not `tempDir` for a test with a daemon: its hook can run before the one that
 * stops the daemon.
 */
export const temporary = () => mkdtempSync(join(tmpdir(), 'wcn-'));

/** Create a private temporary directory and automatically clean it up when the test finishes. */
export function tempDir(t: TestContext, prefix = 'whatscli-test-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** What the pinned SDK returns for a send without a file, for the account `me`. An upload fails the test. */
export async function sdkMessage(
  me: string,
  ...[destination, content, options]: Parameters<WASocket['sendMessage']>
): Promise<WAMessage> {
  return generateWAMessage(destination, content, {
    userJid: me,
    ...options,
    upload: async () => assert.fail('No real uploads'),
  });
}

/**
 * As `sdkMessage`, for a test that also sends a document: that one gets a stand-in with its file
 * name alone. Only for such a test: any other must notice a send that became a document.
 */
export async function sdkMessageOrDocument(
  me: string,
  ...args: Parameters<WASocket['sendMessage']>
): Promise<WAMessage> {
  const [destination, content, options] = args;
  if (!('document' in content)) return sdkMessage(me, ...args);
  return generateWAMessageFromContent(
    destination,
    { documentMessage: { fileName: content.fileName ?? null } },
    { userJid: me, ...options },
  );
}

/** Read or change the stored state between two runtimes. `use` is done when it returns: no promise. */
export function stored<T>(directory: string, use: (store: Store) => T): T {
  const store = new Store(directory);
  try {
    return use(store);
  } finally {
    store.close();
  }
}

/** Waits until `done` answers yes, and fails when it takes too long. */
export const eventually = async (done: () => unknown) => {
  for (let turn = 0; turn < 500; turn++) {
    if (await done()) return;
    await delay(5);
  }
  assert.fail('Not in time');
};

/** A promise that waits until the test releases it. */
export function gate<T = void>() {
  let release!: (value: T) => void;
  const promise = new Promise<T>((resolve) => (release = resolve));
  return { promise, release };
}

/**
 * What the pinned SDK emits when the author of `target` deletes it for
 * everyone: the raw notification, then an update of the target whose
 * `update.key` names that notification.
 */
export function revocation(
  target: WAMessageKey,
  embedded: WAMessageKey = { id: target.id!, fromMe: true },
): { notification: WAMessage; update: WAMessageUpdate } {
  const key = { ...target, id: `revoke-${target.id}` };
  return {
    notification: {
      key,
      messageTimestamp: 1700000000,
      message: {
        protocolMessage: {
          type: proto.Message.ProtocolMessage.Type.REVOKE,
          key: embedded,
        },
      },
    },
    update: {
      key: target,
      update: {
        message: null,
        messageStubType: proto.WebMessageInfo.StubType.REVOKE,
        key,
      },
    },
  };
}

function parseLine(stdout: string): Json {
  assert.equal(stdout.trim().split('\n').length, 1, 'one JSON line on stdout');
  return object(JSON.parse(stdout));
}

/** Run the compiled CLI against a data directory and parse its one JSON line. */
export async function runCli(
  directory: string | undefined,
  args: readonly string[],
  options: { env?: NodeJS.ProcessEnv } = {},
): Promise<{ code: number; result: Json; stderr: string }> {
  const cliArgs =
    directory === undefined
      ? ['dist/src/cli.js', ...args]
      : ['dist/src/cli.js', '--data-dir', directory, ...args];
  try {
    const { stdout, stderr } = await runFile(process.execPath, cliArgs, {
      timeout: 15000,
      env: options.env ?? process.env,
    });
    return { code: 0, result: parseLine(stdout), stderr };
  } catch (error) {
    const failed = error as { code?: unknown; stdout?: string; stderr: string };
    // A killed or timed-out CLI has no exit code: never report it as a refusal.
    if (typeof failed.code !== 'number' || !failed.stdout?.trim()) throw error;
    return {
      code: failed.code,
      result: parseLine(failed.stdout),
      stderr: failed.stderr,
    };
  }
}

/** The JSON line of one CLI command, for tests that do not read the exit code. */
export const cli = async (directory: string, ...args: string[]) =>
  (await runCli(directory, args)).result;

/** Run JSONL requests (objects or raw lines) through the offline probe. */
export function runProbe(
  directory: string,
  requests: readonly (string | object)[],
): Json[] {
  const child = spawnSync(
    process.execPath,
    ['dist/src/probe.js', '--data-dir', directory],
    {
      encoding: 'utf8',
      timeout: 15000,
      input: requests
        .map((line) =>
          typeof line === 'string' ? `${line}\n` : `${JSON.stringify(line)}\n`,
        )
        .join(''),
    },
  );
  assert.equal(child.status, 0, child.stderr);
  return child.stdout
    .trim()
    .split('\n')
    .map((line) => object(JSON.parse(line)));
}

/**
 * Listen on a directory's control socket as a fictional daemon. A reply object
 * is sent with the request's id; without one, `respond` owns the socket.
 */
export async function fakeDaemon(
  t: TestContext,
  directory: string,
  respond: (
    request: Json,
    socket: Socket,
  ) => Json | void | Promise<Json | void>,
): Promise<{ requests: Json[]; connections: () => number }> {
  const requests: Json[] = [];
  let connections = 0;
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    connections++;
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    socket.on('error', () => {});
    socket.setEncoding('utf8');
    let input = '';
    const answer = async () => {
      const request = object(JSON.parse(input.trim()));
      requests.push(request);
      const reply = await respond(request, socket);
      if (reply)
        socket.end(JSON.stringify({ ...reply, id: request.id }) + '\n');
    };
    socket.on('data', (chunk: string) => {
      input += chunk;
      if (!input.includes('\n')) return;
      answer().catch((error) => {
        socket.destroy();
        t.assert.fail(String(error));
      });
    });
  });
  await new Promise<void>((done) =>
    server.listen(join(directory, 'control.sock'), done),
  );
  t.after(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((done, reject) =>
      server.close((error) => (error ? reject(error) : done())),
    );
  });
  return { requests, connections: () => connections };
}

/** Spawn an offline daemon with the runtime of a test/fixtures file. */
export function spawnDaemon(
  directory: string,
  runtime: 'backup' | 'delayed' | 'error' | 'events',
) {
  const child = spawn(
    process.execPath,
    [
      '--import',
      `./dist/test/fixtures/runtime-hooks.js?runtime=${runtime}`,
      'dist/src/daemon.js',
      '--offline',
      '--data-dir',
      directory,
    ],
    { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] },
  );
  let diagnostics = '';
  child.stderr?.on('data', (chunk) => {
    diagnostics += String(chunk);
  });
  const exited = once(child, 'exit', { signal: AbortSignal.timeout(14000) });
  return { child, exited, diagnostics: () => diagnostics };
}
