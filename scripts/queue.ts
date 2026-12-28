import { spawn } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * Runs a heavy command through this machine's own queue, if it has one:
 *
 *   node scripts/queue.ts KIND [--suite] COMMAND [ARGS...]
 *
 * The queue is an optional executable, ~/.config/whatscli-dev/queue, called with KIND (`verify`
 * or `e2e`) and the command. It waits for its turn, then runs the command. Without it, or in CI,
 * the command runs at once. `--suite` also runs at once when ARGS name one test file.
 *
 * A command that already had its turn never waits again, not even for the other kind: two
 * commands that each hold one kind and wait for the other would wait forever.
 */
const [kind, ...rest] = process.argv.slice(2);
const suite = rest[0] === '--suite';
const [command, ...args] = suite ? rest.slice(1) : rest;
if (!command || (kind !== 'verify' && kind !== 'e2e'))
  throw new Error('Expected verify|e2e [--suite] COMMAND [ARGS...]');

function machineQueue(): string | undefined {
  if (process.env.CI === 'true' || process.env.WHATSCLI_QUEUED) return;
  if (suite && args.some((arg) => arg.includes('.test.'))) return;
  const path = join(homedir(), '.config/whatscli-dev/queue');
  try {
    accessSync(path, constants.X_OK);
    return path;
  } catch {
    return;
  }
}

const shell = ['sh', '-c', `${command} "$@"`, 'sh', ...args];
const queue = machineQueue();
const [file, ...parameters] = queue ? [queue, kind, ...shell] : shell;
const child = spawn(file!, parameters, {
  stdio: 'inherit',
  env: { ...process.env, WHATSCLI_QUEUED: '1' },
});
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const)
  process.on(signal, () => child.kill(signal));
child.on('error', (error) => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
child.on('close', (code) => (process.exitCode = code ?? 1));
