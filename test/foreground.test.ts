import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import { CommandError, runtimeExitCode } from '../src/errors.js';
import { Store } from '../src/store.js';
import { runCli, temporary } from './helpers.js';

const runFile = promisify(execFile);

const invoke = (directory: string, ...args: string[]) =>
  runCli(directory, args);

/** Exactly one JSON object on stdout, as for every other command. */
function single(stdout: string): Record<string, unknown> {
  const lines = stdout.split('\n').filter(Boolean);
  assert.equal(lines.length, 1, stdout);
  return JSON.parse(lines[0]!) as Record<string, unknown>;
}

function lifecycle(stderr: string): Record<string, unknown>[] {
  return stderr
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter((line) => line.level === 'lifecycle')
    .map(({ at: _at, level: _level, ...rest }) => rest);
}

function foreground(
  directory: string,
  hooks: boolean,
  ...args: string[]
): {
  child: ChildProcess;
  output: { stdout: string; stderr: string };
  exited: Promise<unknown[]>;
} {
  const child = spawn(
    process.execPath,
    [
      ...(hooks
        ? ['--import', './dist/test/fixtures/runtime-hooks.js?runtime=delayed']
        : []),
      'dist/src/cli.js',
      '--data-dir',
      directory,
      'start',
      '--foreground',
      ...args,
    ],
    { stdio: ['ignore', 'pipe', 'pipe', ...(hooks ? ['ipc' as const] : [])] },
  );
  const output = { stdout: '', stderr: '' };
  child.stdout?.on('data', (chunk) => {
    output.stdout += String(chunk);
  });
  child.stderr?.on('data', (chunk) => {
    output.stderr += String(chunk);
  });
  const exited = once(child, 'exit', { signal: AbortSignal.timeout(9000) });
  return { child, output, exited };
}

async function until(condition: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!condition()) {
    if (Date.now() > deadline) assert.fail(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test(
  'start --foreground runs the daemon in the CLI process, refuses a second runtime and stops in order on SIGTERM',
  { timeout: 15000 },
  async () => {
    const directory = temporary();
    const { child, output, exited } = foreground(directory, true, '--offline');
    let released = false;
    const release = (): void => {
      if (!released && child.connected) {
        child.send('release-cleanup');
        released = true;
      }
    };
    try {
      assert.deepEqual(
        await once(child, 'message', { signal: AbortSignal.timeout(5000) }),
        ['ready', undefined],
      );
      await until(
        () => output.stderr.includes('"event":"ready"'),
        'the ready line',
      );
      assert.equal(output.stdout, '', 'stdout stays empty while running');
      // systemd's main PID is the process that serves the control socket.
      const status = (await invoke(directory, 'status')).result;
      assert.equal(status.running, true);
      assert.equal(status.pid, child.pid);

      const second = await invoke(directory, 'start', '--foreground');
      assert.equal(second.code, 69, second.stderr);
      assert.deepEqual(second.result, {
        ok: false,
        error:
          'Data directory is locked by another runtime; stop it before starting a new one',
        code: 'PRECONDITION_FAILED',
        details: { reason: 'data-directory-in-use' },
      });
      assert.deepEqual(lifecycle(second.stderr), [
        { event: 'exit', pid: lifecycle(second.stderr)[0]?.pid, code: 69 },
      ]);
      assert.match(second.stderr, /"code":"PRECONDITION_FAILED"/);

      // The detached start still returns the running process unchanged.
      const background = (await invoke(directory, 'start')).result;
      assert.equal(background.alreadyRunning, true);
      assert.equal(background.pid, child.pid);

      await until(
        () => output.stderr.includes('"state":"open"'),
        'the fictional open connection',
      );
      const cleaning = once(child, 'message', {
        signal: AbortSignal.timeout(5000),
      });
      child.kill('SIGTERM');
      assert.deepEqual(await cleaning, ['cleanup-started', undefined]);
      // A repeated signal during cleanup is logged and ignored, never fatal.
      child.kill('SIGINT');
      await until(
        () => output.stderr.includes('"signal":"SIGINT"'),
        'the repeated signal line',
      );
      const stopping = (await invoke(directory, 'status')).result;
      assert.equal(stopping.running, true, 'status stays reachable');
      assert.equal((stopping.recovery as { state: string }).state, 'stopping');
      release();
      const [code, signal] = await exited;
      assert.equal(code, 0, output.stderr);
      assert.equal(signal, null);
    } finally {
      release();
      if (child.exitCode === null && child.signalCode === null)
        child.kill('SIGTERM');
      await exited.catch(() => {});
    }
    assert.deepEqual(single(output.stdout), {
      ok: true,
      running: false,
      data: { running: false, foreground: true, reason: 'SIGTERM' },
    });
    const events = lifecycle(output.stderr);
    assert.deepEqual(events, [
      {
        event: 'startup',
        pid: child.pid,
        build: events[0]?.build ?? null,
        network: false,
      },
      { event: 'ready', pid: child.pid },
      {
        event: 'connection',
        state: 'open',
        recovery: 'open',
        reason: null,
        disconnectCode: null,
        attempt: 0,
      },
      { event: 'signal', signal: 'SIGTERM' },
      { event: 'shutdown-started', reason: 'SIGTERM' },
      { event: 'signal', signal: 'SIGINT', ignored: true },
      { event: 'shutdown-complete', reason: 'SIGTERM' },
      { event: 'exit', pid: child.pid, code: 0 },
    ]);
    assert.doesNotMatch(output.stderr, /@s\.whatsapp\.net|@lid|creds|Error:/);
    // Foreground diagnostics go to stderr only; daemon.log belongs to the background start.
    assert.equal(existsSync(join(directory, 'daemon.log')), false);
    assert.equal(existsSync(join(directory, 'control.sock')), false);
    new Store(directory).close();
  },
);

test('start --foreground exits 0 after the stop command', async () => {
  const directory = temporary();
  const { output, exited } = foreground(directory, false, '--offline');
  await until(
    () => output.stderr.includes('"event":"ready"'),
    'the ready line',
  );
  const stop = await invoke(directory, 'stop');
  assert.equal(stop.code, 0, stop.stderr);
  assert.equal(stop.result.running, false);
  const [code] = await exited;
  assert.equal(code, 0, output.stderr);
  assert.deepEqual(single(output.stdout), {
    ok: true,
    running: false,
    data: { running: false, foreground: true, reason: 'stop-command' },
  });
  assert.deepEqual(
    lifecycle(output.stderr)
      .slice(2)
      .map(({ event }) => event),
    ['shutdown-started', 'shutdown-complete', 'exit'],
  );
});

test('start --foreground asks V8 for less memory, as the background one does', async () => {
  // V8 does not say which flags it has, so this one looks at who asks for them.
  const spy = `
    import v8 from 'node:v8';
    import { syncBuiltinESMExports } from 'node:module';
    const set = v8.setFlagsFromString;
    v8.setFlagsFromString = (flag) => {
      process.stderr.write(JSON.stringify({ flag }) + '\\n');
      set(flag);
    };
    syncBuiltinESMExports();`;
  // It ends at this wrong option, after the flag and before it opens anything.
  const { stderr } = await runFile(process.execPath, [
    '--import',
    `data:text/javascript,${encodeURIComponent(spy)}`,
    'dist/src/cli.js',
    '--data-dir',
    temporary(),
    'start',
    '--foreground',
    '--offline',
    '--allow-jid',
    'not a jid',
  ]).catch((error: { stderr: string }) => error);
  const [first] = stderr.split('\n');
  assert.equal(first, '{"flag":"--optimize-for-size"}', stderr);
});

test('start --foreground exit statuses tell a supervisor when not to restart', async () => {
  const usage = temporary();
  for (const args of [
    ['start', '--foreground', '--jid', 'x'],
    ['start', '--foreground', '--not-an-option'],
    ['start', '--foreground', '--offline', '--allow-jid', 'not a jid'],
  ]) {
    const result = await invoke(usage, ...args);
    assert.equal(result.code, 64, args.join(' '));
    assert.equal(result.result.code, 'INVALID_ARGUMENT');
  }
  const long = await invoke(
    join(usage, 'x'.repeat(100)),
    'start',
    '--foreground',
  );
  assert.equal(long.code, 64);
  // Without --foreground, failures keep the ordinary CLI status.
  assert.equal((await invoke(usage, 'start', '--jid', 'x')).code, 1);

  // A foreign file at the control path is preserved and needs intervention.
  const foreign = temporary();
  writeFileSync(join(foreign, 'control.sock'), '');
  const blocked = await invoke(foreign, 'start', '--foreground', '--offline');
  assert.equal(blocked.code, 77, blocked.stderr);
  assert.deepEqual(blocked.result, {
    ok: false,
    error:
      'Existing control path is not an owned private socket; preserving it',
    code: 'PRECONDITION_FAILED',
  });
  assert.deepEqual(
    lifecycle(blocked.stderr).map(({ event, reason }) => [event, reason]),
    [
      ['startup', undefined],
      ['shutdown-started', 'startup-failed'],
      ['shutdown-complete', 'startup-failed'],
      ['exit', undefined],
    ],
  );
  assert.equal(existsSync(join(foreign, 'control.sock')), true);
});

test('runtime exit codes classify startup failures', () => {
  assert.equal(runtimeExitCode(new Error('fictional')), 1);
  assert.equal(
    runtimeExitCode(new CommandError('UNKNOWN', 'Command failed')),
    1,
  );
  assert.equal(
    runtimeExitCode(new CommandError('LOCAL_STATE', 'fictional')),
    1,
  );
  assert.equal(
    runtimeExitCode(new CommandError('INVALID_ARGUMENT', 'fictional')),
    64,
  );
  assert.equal(
    runtimeExitCode(
      new CommandError('PRECONDITION_FAILED', 'fictional', {
        details: { reason: 'data-directory-in-use' },
      }),
    ),
    69,
  );
  assert.equal(
    runtimeExitCode(new CommandError('PRECONDITION_FAILED', 'fictional')),
    77,
  );
});

test(
  'a cleanup failure ends the daemon with exit status 1 instead of leaving it running',
  { timeout: 20000 },
  async () => {
    const failures = [
      {
        // A write that fails while closing SQLite.
        hooks: false,
        breakCleanup: (directory: string) => {
          const db = new DatabaseSync(join(directory, 'probe.sqlite'));
          db.exec(
            "CREATE TRIGGER fictional_failure BEFORE INSERT ON values_store BEGIN SELECT RAISE(ABORT, 'fictional disk failure'); END",
          );
          db.close();
        },
      },
      {
        // An SDK socket that fails to end and still holds the event loop.
        hooks: true,
        breakCleanup: (_directory: string, child: ChildProcess) =>
          child.send('fail-cleanup'),
      },
    ];
    await Promise.all(
      failures.map(async ({ hooks, breakCleanup }) => {
        const directory = temporary();
        const { child, output, exited } = foreground(
          directory,
          hooks,
          '--offline',
        );
        try {
          await until(
            () => output.stderr.includes('"event":"ready"'),
            'the ready line',
          );
          breakCleanup(directory, child);
          child.kill('SIGTERM');
          const [code, signal] = await exited;
          assert.equal(code, 1, output.stderr);
          assert.equal(signal, null);
        } finally {
          if (child.exitCode === null) child.kill('SIGKILL');
        }
        assert.equal(single(output.stdout).ok, false);
        assert.deepEqual(
          lifecycle(output.stderr)
            .map(({ event }) => event)
            .slice(-3),
          ['shutdown-started', 'shutdown-failed', 'exit'],
        );
        assert.equal(existsSync(join(directory, 'control.sock')), false);
        // The writer lock is free for a supervisor's restart.
        new Store(directory).close();
      }),
    );
  },
);

test('after a complete shutdown, what still holds the event loop does not hold the process', async () => {
  const directory = temporary();
  const child = spawn(
    process.execPath,
    [
      '--import',
      // As a media server that is being dialed.
      'data:text/javascript,setInterval(()=>{},1e6)',
      'dist/src/cli.js',
      ...['--data-dir', directory, 'start', '--foreground', '--offline'],
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );
  const output = { stdout: '', stderr: '' };
  child.stdout.on('data', (chunk) => (output.stdout += String(chunk)));
  child.stderr.on('data', (chunk) => (output.stderr += String(chunk)));
  const exited = once(child, 'exit', { signal: AbortSignal.timeout(14_000) });
  try {
    await until(
      () => output.stderr.includes('"event":"ready"'),
      'the ready line',
    );
    child.kill('SIGTERM');
    assert.deepEqual(await exited, [0, null], output.stderr);
  } finally {
    if (child.exitCode === null) child.kill('SIGKILL');
  }
  assert.equal(single(output.stdout).ok, true);
  assert.deepEqual(
    lifecycle(output.stderr)
      .map(({ event }) => event)
      .slice(-2),
    ['shutdown-complete', 'exit'],
  );
});
