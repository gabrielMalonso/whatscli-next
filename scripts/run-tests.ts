import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { constants, tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Runs `node --test` with a private temporary directory and removes that
 * directory at the end, also after a failure or a signal. Arguments are passed
 * on; without a test file among them, the whole compiled suite runs.
 */
const args = process.argv.slice(2);
if (!args.some((arg) => arg.endsWith('.test.js')))
  args.push('dist/test/*.test.js');
// Short, and in /tmp on macOS: Unix socket paths below it have a small length limit.
const parent = process.platform === 'darwin' ? '/tmp' : tmpdir();
const directory = mkdtempSync(join(parent, 'wt-'));
const child = spawn(process.execPath, ['--test', ...args], {
  stdio: 'inherit',
  env: { ...process.env, TMPDIR: directory },
});
// Stay alive until the test runner has stopped, then clean up.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const)
  process.on(signal, () => child.kill(signal));
child.on('error', (error) => process.stderr.write(`${error.message}\n`));
child.on('close', (code, signal) => {
  process.exitCode = code ?? (signal ? 128 + constants.signals[signal] : 1);
  try {
    rmSync(directory, { recursive: true, force: true, maxRetries: 5 });
  } catch (error) {
    process.stderr.write(`Could not remove ${directory}: ${String(error)}\n`);
  }
});
