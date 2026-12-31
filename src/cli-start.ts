import { spawn } from 'node:child_process';
import { closeSync, constants, fstatSync, openSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { setFlagsFromString } from 'node:v8';
import { only as onlyOptions, required } from './cli-options.js';
import type { Values } from './cli-options.js';
import { writeDiagnostic } from './diagnostics.js';
import { CommandError, errorSummary } from './errors.js';
import { socketPath } from './paths.js';
import {
  checkPrivatePath,
  ensurePrivateDirectory,
  isMissing,
} from './private-paths.js';
import { object } from './protocol.js';
import type { Command } from './protocol.js';
import { RpcError } from './rpc.js';

/** A runtime is on all day, once for each account: with this, V8 keeps less memory free for itself. */
const LESS_MEMORY = '--optimize-for-size';

/** Starts the runtime of a data directory, in the background or in this process. */
export async function start(
  directory: string,
  values: Values,
  call: (
    directory: string,
    command: Command,
    timeout: number,
  ) => Promise<Record<string, unknown>>,
): Promise<Record<string, unknown>> {
  const only = (...allowed: string[]): void =>
    onlyOptions(values, 'start', allowed);
  only('offline', 'allow-jid', 'foreground');
  // An empty value (an unset shell variable) must not start without the guardrail.
  if (values['allow-jid'] !== undefined)
    required(values['allow-jid'], 'allow-jid');
  socketPath(directory);
  if (values.foreground) {
    // This process has started already, so it cannot come from the command line. It works here
    // because almost all of the code and of the memory of the runtime comes after.
    setFlagsFromString(LESS_MEMORY);
    // The writer lock refuses a second runtime exactly as for the background daemon.
    const { runDaemon } = await import('./daemon.js');
    let stopped: Promise<string>;
    try {
      ({ stopped } = await runDaemon({
        dataDir: directory,
        offline: values.offline === true,
        allowJid: values['allow-jid'],
      }));
    } catch (error) {
      // The same startup error line the background daemon writes to daemon.log.
      writeDiagnostic(errorSummary(error));
      throw error;
    }
    // A cleanup failure is already logged as shutdown-failed.
    const reason = await stopped;
    return {
      ok: true,
      running: false,
      data: { running: false, foreground: true, reason },
    };
  }
  const checkConfiguration = (status: Record<string, unknown>): void => {
    const data = object(status.data);
    if (
      (values.offline && data.networkEnabled !== false) ||
      (values['allow-jid'] && data.allowedJid !== values['allow-jid'])
    ) {
      throw new CommandError(
        'PRECONDITION_FAILED',
        'Daemon is already running with different options; stop it before changing its configuration',
      );
    }
  };
  try {
    const status = await call(directory, { command: 'status' }, 1000);
    checkConfiguration(status);
    return { ...status, alreadyRunning: true };
  } catch (error) {
    if (!(error instanceof RpcError && error.code === 'NOT_RUNNING'))
      throw error;
  }
  ensurePrivateDirectory(directory);
  const log = join(directory, 'daemon.log');
  try {
    checkPrivatePath(log, 'file');
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
  const fd = openSync(
    log,
    constants.O_CREAT |
      constants.O_APPEND |
      constants.O_WRONLY |
      constants.O_NOFOLLOW,
    0o600,
  );
  const logStat = fstatSync(fd);
  if (
    !logStat.isFile() ||
    logStat.uid !== process.getuid?.() ||
    logStat.mode & 0o077
  ) {
    closeSync(fd);
    throw new CommandError(
      'PRECONDITION_FAILED',
      'Existing daemon.log must be an owned private file',
    );
  }
  const args = [
    LESS_MEMORY,
    fileURLToPath(new URL('./daemon.js', import.meta.url)),
    '--data-dir',
    directory,
  ];
  if (values.offline) args.push('--offline');
  if (values['allow-jid']) args.push('--allow-jid', values['allow-jid']);
  const child = spawn(process.execPath, args, {
    detached: true,
    stdio: ['ignore', 'ignore', fd],
  });
  closeSync(fd);
  let launchError: Error | undefined;
  child.once('error', (error) => {
    launchError = error;
  });
  child.unref();
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    try {
      const status = await call(directory, { command: 'status' }, 500);
      checkConfiguration(status);
      // Another start can have won: then this child ends at the writer lock.
      if (status.pid !== child.pid) return { ...status, alreadyRunning: true };
      return { ...status, logPath: log };
    } catch (error) {
      if (!(error instanceof RpcError && error.code === 'NOT_RUNNING'))
        throw error;
    }
    if (launchError || child.exitCode !== null)
      throw new CommandError(
        'UNKNOWN',
        'Daemon could not start; inspect daemon.log in the selected data directory',
      );
    await delay(100);
  }
  throw new CommandError(
    'UNKNOWN',
    'Daemon startup timed out; inspect daemon.log in the selected data directory',
  );
}
