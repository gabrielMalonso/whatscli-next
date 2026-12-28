import { only as onlyOptions } from './cli-options.js';
import type { Values } from './cli-options.js';
import { CommandError, errorResponse } from './errors.js';
import {
  configureObservability,
  Observability,
  obsCode,
  queryObservability,
} from './observability.js';
import type { ObsFields, ObsQuery } from './observability.js';
import { object } from './protocol.js';
import { rpc } from './rpc.js';

/** The observability commands, which work on local files and need no runtime. */
export async function observability(
  directory: string,
  positionals: string[],
  values: Values,
  fields: ObsFields,
): Promise<Record<string, unknown>> {
  const only = (...allowed: string[]): void =>
    onlyOptions(values, 'observability', allowed);
  const subcommand = positionals[1] ?? 'status';
  if (subcommand === 'query') {
    only(
      'from',
      'to',
      'command',
      'origin',
      'code',
      'correlation',
      'limit',
      'cursor',
    );
    const query: ObsQuery = {};
    for (const field of [
      'from',
      'to',
      'origin',
      'code',
      'correlation',
      'cursor',
    ] as const)
      if (values[field] !== undefined) query[field] = values[field];
    if (values.command !== undefined) query.action = values.command;
    if (values.limit !== undefined) query.limit = Number(values.limit);
    return { ok: true, data: queryObservability(directory, query) };
  }
  only();
  if (!['enable', 'disable', 'status'].includes(subcommand))
    throw new CommandError(
      'INVALID_ARGUMENT',
      'Use observability enable, disable, status or query',
    );
  fields.operation = subcommand;
  if (subcommand !== 'status')
    configureObservability(directory, subcommand === 'enable');
  const local = new Observability(directory, 'cli').status();
  try {
    // Configuration is already durable. Legacy/refusing/unreachable daemons cannot be claimed effective.
    const response = await rpc(
      directory,
      { command: 'observability' },
      1000,
      undefined,
      false,
    );
    return {
      ok: true,
      data: {
        ...local,
        effective:
          response.ok === true
            ? (object(response.data).effective ?? 'unknown')
            : 'unknown',
        daemon:
          response.ok === true
            ? response.data
            : { effective: 'unknown', code: obsCode(response.code) },
      },
    };
  } catch (error) {
    const code = errorResponse(error).code;
    return {
      ok: true,
      data: {
        ...local,
        effective: code === 'NOT_RUNNING' ? false : 'unknown',
        daemon: {
          effective: code === 'NOT_RUNNING' ? false : 'unknown',
          code,
        },
      },
    };
  }
}
