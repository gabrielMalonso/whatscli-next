import { spawn } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { constants, tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Runs `node --test` with a private temporary directory and removes that
 * directory at the end, also after a failure or a signal. Arguments are passed
 * on; without a test file among them, the whole compiled suite runs. A run past
 * the time limit is stopped and fails: a test that waits for a stuck process
 * would otherwise wait forever, also with `--test-timeout`.
 */
const args = process.argv.slice(2);
if (!args.some((arg) => arg.endsWith('.test.js')))
  args.push('dist/test/*.test.js');
// Short, and in /tmp on macOS: Unix socket paths below it have a small length limit.
const parent = process.platform === 'darwin' ? '/tmp' : tmpdir();
// /tmp is a link on macOS, and the CLI refuses private paths below a link.
const directory = mkdtempSync(join(realpathSync(parent), 'wt-'));
const limitMs = Number(process.env.TEST_RUN_LIMIT_MS ?? 5 * 60_000);
const child = spawn(process.execPath, ['--test', ...args], {
  stdio: 'inherit',
  env: { ...process.env, TMPDIR: directory },
});
const limit = setTimeout(() => {
  process.stderr.write(`Stopped: the tests ran for more than ${limitMs} ms\n`);
  child.kill('SIGTERM');
  setTimeout(() => child.kill('SIGKILL'), 10_000).unref();
}, limitMs);
// Stay alive until the test runner has stopped, then clean up.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const)
  process.on(signal, () => child.kill(signal));
child.on('error', (error) => process.stderr.write(`${error.message}\n`));
child.on('close', (code, signal) => {
  clearTimeout(limit);
  process.exitCode = code ?? (signal ? 128 + constants.signals[signal] : 1);
  try {
    rmSync(directory, { recursive: true, force: true, maxRetries: 5 });
  } catch (error) {
    process.stderr.write(`Could not remove ${directory}: ${String(error)}\n`);
  }
});
