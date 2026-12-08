import { CommandError, errorResponse } from './errors.js';
import { obsAction } from './observability.js';
import type { ObsFields } from './observability.js';
import { commandFields, wireFields } from './observability-context.js';
import { parseRequest, RequestError } from './protocol.js';
import type { Command } from './protocol.js';
import type { createRuntime } from './runtime.js';

export type DispatchOutcome = {
  response: Record<string, unknown>;
  parsed: boolean;
  capture: boolean;
  fields: ObsFields;
  command?: Command;
};

/**
 * Shared request dispatch for daemon (Unix socket) and probe (JSONL stdin/stdout):
 * parse, account check, runtime execution, envelope attachment, and error boundary.
 */
export async function dispatchRequest(
  runtime: ReturnType<typeof createRuntime>,
  line: string,
  options: {
    extraEnvelope?: Record<string, unknown>;
    beforeExecute?: (command: Command) => void;
  } = {},
): Promise<DispatchOutcome> {
  let id: string | null = null;
  let fields: ObsFields = { action: 'unknown' };
  let capture = true;
  let parsed = false;
  try {
    const request = parseRequest(line);
    parsed = true;
    id = request.id;
    const wire = wireFields(runtime.observability, id);
    fields = {
      ...commandFields(runtime.observability, request.command),
      ...wire,
    };
    capture = request.command.command !== 'observability';
    // Before anything else: a request for another account does nothing here.
    if (request.expectAccount !== undefined)
      runtime.checkAccount(request.expectAccount);
    options.beforeExecute?.(request.command);
    const envelope: Record<string, unknown> = {};
    const data = await runtime.execute(request.command, wire, envelope);
    return {
      response: {
        id,
        ok: true,
        data,
        ...envelope,
        ...options.extraEnvelope,
        ...runtime.snapshot(),
      },
      parsed,
      capture,
      fields,
      command: request.command,
    };
  } catch (error) {
    if (error instanceof RequestError)
      fields = {
        action: obsAction(error.action),
        ...wireFields(runtime.observability, error.id),
      };
    return {
      response: {
        id: error instanceof RequestError ? error.id : id,
        ...errorResponse(error),
      },
      parsed,
      capture,
      fields,
    };
  }
}

export function stoppingGuard(
  isStopping: () => boolean,
): (command: Command) => void {
  return (command) => {
    if (isStopping() && command.command !== 'status')
      throw new CommandError('PRECONDITION_FAILED', 'Daemon is stopping');
  };
}
