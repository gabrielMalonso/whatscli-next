#!/usr/bin/env node
import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { commandOf } from './cli-command.js';
import { help } from './cli-help.js';
import { observability } from './cli-observability.js';
import {
  argumentsBeforeTerminator,
  helpRequested,
  options,
  selectors,
} from './cli-options.js';
import type { Values } from './cli-options.js';
import { start } from './cli-start.js';
import { CommandError, errorResponse, runtimeExitCode } from './errors.js';
import { expectedAccount } from './identity.js';
import { commandFields, resultFields } from './observability-context.js';
import { Observability, obsAction, obsCode } from './observability.js';
import type { ObsFields } from './observability.js';
import { dataDirectory } from './paths.js';
import type { Command } from './protocol.js';
import { formatResponse } from './response.js';
import { rpc, RpcError } from './rpc.js';

process.umask(0o077);

const started = performance.now();
const root = randomBytes(16).toString('hex');
let observer: Observability | undefined;
const fields: ObsFields = { action: 'unknown' };
let suppress = false;
// --foreground exits with runtime statuses that supervisors can act on, even for option errors.
const foreground = argumentsBeforeTerminator.includes('--foreground');
if (selectors.length === 1) {
  try {
    observer = new Observability(dataDirectory(selectors[0]), 'cli');
  } catch {
    // Invalid selectors are reported as JSON by main, without touching another account.
  }
}
const call = (
  directory: string,
  command: Command,
  timeout?: number,
  expectAccount?: string,
) =>
  rpc(
    directory,
    command,
    timeout,
    observer && !suppress ? { observer, root } : undefined,
    true,
    expectAccount,
  );

async function main(): Promise<Record<string, unknown>> {
  if (helpRequested) {
    // Answer before option parsing, so a help flag never becomes INVALID_ARGUMENT.
    fields.action = 'help';
    return help();
  }
  const { values, positionals } = options();
  const hasCliSelector =
    values['data-dir'] !== undefined || values.account !== undefined;
  const envDataDir = hasCliSelector ? undefined : process.env.WHATSCLI_DATA_DIR;
  const envAccount = hasCliSelector ? undefined : process.env.WHATSCLI_ACCOUNT;
  if (envDataDir !== undefined && envAccount !== undefined)
    throw new CommandError(
      'INVALID_ARGUMENT',
      'Set only one of WHATSCLI_ACCOUNT or WHATSCLI_DATA_DIR',
    );
  const directory = dataDirectory({
    path: values['data-dir'] ?? envDataDir,
    account: values.account ?? envAccount,
  });
  if (observer?.directory !== directory)
    observer = new Observability(directory, 'cli');
  fields.action = obsAction(positionals[0] ?? 'help');
  suppress = positionals[0] === 'observability' && positionals[1] === 'query';
  let maxText: number | undefined;
  const rawMaxText = values['max-text'] ?? process.env.WHATSCLI_MAX_TEXT;
  if (rawMaxText !== undefined) {
    if (
      !/^\d+$/.test(rawMaxText) ||
      Number(rawMaxText) < 1 ||
      !Number.isSafeInteger(Number(rawMaxText))
    )
      throw new CommandError(
        'INVALID_ARGUMENT',
        '--max-text must be a positive integer',
      );
    maxText = Number(rawMaxText);
  }
  const action = positionals[0] ?? 'help';
  const response = await execute(values, positionals, directory);
  Object.assign(fields, resultFields(response.data));
  const omitJid =
    action === 'messages' || action === 'search' ? values.jid : undefined;
  return formatResponse(action, response, { maxText, omitJid });
}

async function execute(
  values: Values,
  positionals: string[],
  directory: string,
): Promise<Record<string, unknown>> {
  const action = positionals[0] ?? 'help';
  if (
    positionals.length >
    (['pair', 'observability', 'media'].includes(action) ? 2 : 1)
  )
    throw new CommandError(
      'INVALID_ARGUMENT',
      'Unexpected positional arguments; use named options',
    );
  if (action === 'help') return help();
  // Validated before any I/O. Local-only commands cannot check the linked account.
  const rawExpectAccount =
    values['expect-account'] ??
    (action === 'start' || action === 'observability'
      ? undefined
      : process.env.WHATSCLI_EXPECT_ACCOUNT);
  const expectAccount =
    rawExpectAccount === undefined
      ? undefined
      : expectedAccount(rawExpectAccount);
  if (
    expectAccount !== undefined &&
    (action === 'start' || action === 'observability')
  )
    throw new CommandError(
      'INVALID_ARGUMENT',
      `--expect-account is not valid for ${action}; check the account with status --expect-account`,
    );
  if (action === 'observability') {
    return observability(directory, positionals, values, fields);
  }
  if (action === 'start') {
    return start(directory, values, call);
  }
  const command = commandOf(action, positionals, values);
  if (observer)
    Object.assign(fields, commandFields(observer, command), {
      action: obsAction(action),
    });
  let response: Record<string, unknown>;
  try {
    response = await call(directory, command, undefined, expectAccount);
  } catch (error) {
    if (
      error instanceof RpcError &&
      error.code === 'NOT_RUNNING' &&
      ['status', 'stop'].includes(action)
    )
      return {
        ok: true,
        running: false,
        data: {
          running: false,
          alreadyStopped: action === 'stop',
          ...(action === 'status' ? { next: 'start' } : {}),
        },
      };
    throw error;
  }
  if (
    command.command === 'messages' &&
    (command.has !== undefined || command.beforeId !== undefined) &&
    Array.isArray(response.data)
  )
    throw new CommandError(
      'PRECONDITION_FAILED',
      'The running runtime is older than this CLI and does not know --has or --before; it needs a stop and a start with the new build',
    );
  if (action === 'stop' && response.ok === true) {
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      try {
        await call(directory, { command: 'status' }, 500);
      } catch (error) {
        if (error instanceof RpcError && error.code === 'NOT_RUNNING')
          return { ...response, running: false };
      }
      await delay(100);
    }
    throw new CommandError(
      'PRECONDITION_FAILED',
      'Stop was requested, but shutdown has not completed; no process was killed',
    );
  }
  return response;
}

function finish(result: Record<string, unknown>, error?: unknown): void {
  const line = JSON.stringify(result) + '\n';
  process.stdout.write(line);
  if (result.ok === false)
    process.exitCode = foreground ? runtimeExitCode(error) : 1;
  if (!suppress && observer) {
    observer.record('command', {
      ...fields,
      correlation: observer.opaque('correlation', root),
      durationMs: performance.now() - started,
      stdoutBytes: Buffer.byteLength(line),
      ok: result.ok === true,
      code: result.ok === true ? 'OK' : obsCode(result.code),
    });
    if (!observer.enabled) observer.maintain();
  }
}
main()
  .then(finish)
  .catch((error: unknown) => finish(errorResponse(error), error));
