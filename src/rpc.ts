import { randomBytes, randomUUID } from 'node:crypto';
import { connect } from 'node:net';
import { resolve as resolvePath } from 'node:path';
import { object } from './protocol.js';
import type { Command } from './protocol.js';
import { socketPath } from './paths.js';
import { CommandError, errorResponse } from './errors.js';
import {
  checkAncestors,
  checkPrivatePath,
  isMissing,
} from './private-paths.js';
import { Observability, obsCode } from './observability.js';
import {
  commandFields,
  resultFields,
  wireFields,
} from './observability-context.js';

export class RpcError extends CommandError {
  constructor(
    readonly code: 'NOT_RUNNING' | 'TIMEOUT' | 'PROTOCOL',
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(code, message, details ? { details } : undefined);
  }
}

/** No runtime answers on this data directory's socket; the request never reached one. */
function notRunning(): RpcError {
  return new RpcError(
    'NOT_RUNNING',
    'Runtime is not running for this data directory; nothing was done. Run start with the options it last ran with (such as --allow-jid or --offline), then retry',
    { reason: 'runtime-not-running', next: 'start' },
  );
}

/** The runtime left without an answer, so nobody here knows whether the command was done. */
function cut(): RpcError {
  return new RpcError(
    'PROTOCOL',
    'Daemon closed before returning a result; query the idempotency key before resending',
  );
}

/**
 * One command per connection. No command is sent again by itself, whatever happens to it, but a
 * `status` that was cut before any answer: it changes nothing. A runtime cuts who asks in the last
 * moment of its end, and then the second one says that it is not running.
 */
export async function rpc(
  directory: string,
  command: Command,
  timeoutMs = 120000,
  context?: { observer: Observability; root: string },
  capture = true,
  expectAccount?: string,
): Promise<Record<string, unknown>> {
  const id = context
    ? `${context.root}.${randomBytes(16).toString('hex')}`
    : randomUUID();
  const started = performance.now();
  const bytes = { requestBytes: 0, responseBytes: 0 };
  let response: Record<string, unknown> | undefined;
  let code = 'UNKNOWN';
  try {
    const ask = () =>
      exchange(directory, command, timeoutMs, id, bytes, expectAccount);
    response = await ask().catch((error: unknown) => {
      const again =
        command.command === 'status' &&
        error instanceof RpcError &&
        error.code === 'PROTOCOL' &&
        !bytes.responseBytes;
      if (again) return ask();
      throw error;
    });
    code = response.ok ? 'OK' : obsCode(response.code);
    return response;
  } catch (error) {
    code = errorResponse(error).code;
    throw error;
  } finally {
    // Operational endpoint admission happens before optional preference I/O.
    if (capture) {
      const observer = context?.observer ?? new Observability(directory, 'rpc');
      observer.record(
        'transport',
        {
          ...commandFields(observer, command),
          ...wireFields(observer, id),
          ...resultFields(response?.data),
          ...bytes,
          durationMs: performance.now() - started,
          ok: response?.ok === true,
          code,
        },
        'rpc',
      );
    }
  }
}

async function exchange(
  directory: string,
  command: Command,
  timeoutMs: number,
  id: string,
  bytesObserved: { requestBytes: number; responseBytes: number },
  expectAccount?: string,
): Promise<Record<string, unknown>> {
  directory = resolvePath(directory);
  const path = socketPath(directory);
  try {
    checkAncestors(directory);
    checkPrivatePath(directory, 'directory');
    checkPrivatePath(path, 'socket');
  } catch (error) {
    if (isMissing(error)) {
      // Check remaining existing ancestors, but never promote a missing namespace
      // into a requestable endpoint if something appears during that inspection.
      checkAncestors(directory, undefined, true);
      throw notRunning();
    }
    throw error;
  }
  // An absent expectAccount is not serialized.
  const line = JSON.stringify({ ...command, expectAccount, id }) + '\n';
  if (Buffer.byteLength(line) > 131072)
    throw new CommandError('INVALID_ARGUMENT', 'Request exceeds 128 KiB');
  return new Promise((resolve, reject) => {
    const socket = connect(path);
    const chunks: string[] = [];
    let bytes = 0;
    let completed = false;
    const finish = (
      error?: Error,
      response?: Record<string, unknown>,
    ): void => {
      if (completed) return;
      completed = true;
      bytesObserved.responseBytes = socket.bytesRead;
      socket.destroy();
      if (error) reject(error);
      else if (response) resolve(response);
    };
    socket.setEncoding('utf8');
    socket.setTimeout(timeoutMs, () =>
      finish(
        new RpcError(
          'TIMEOUT',
          command.command === 'backup'
            ? 'Backup response timed out; work may continue. Inspect backup.json in the requested directory before choosing a NEW output directory'
            : 'Daemon response timed out; query the idempotency key before considering another send',
        ),
      ),
    );
    socket.once('connect', () => {
      socket.write(line);
      bytesObserved.requestBytes = Buffer.byteLength(line);
    });
    socket.on('data', (chunk: string) => {
      if (completed) return;
      // Inspect each decoded fragment once; flatten the response only when its line is complete.
      bytes += Buffer.byteLength(chunk);
      if (bytes > 8 * 1024 * 1024)
        return finish(
          new RpcError(
            'PROTOCOL',
            'Response exceeds 8 MiB; request fewer results',
          ),
        );
      const end = chunk.indexOf('\n');
      if (end < 0) {
        chunks.push(chunk);
        return;
      }
      chunks.push(chunk.slice(0, end));
      try {
        const response = object(JSON.parse(chunks.join('')));
        if (response.id !== id || typeof response.ok !== 'boolean')
          throw new Error('Unexpected daemon response');
        finish(undefined, response);
      } catch {
        finish(new RpcError('PROTOCOL', 'Invalid daemon response'));
      }
    });
    socket.once('error', (error) => {
      const code = 'code' in error ? String(error.code) : '';
      if (['ENOENT', 'ECONNREFUSED'].includes(code)) finish(notRunning());
      // Linux says so, where macOS can just end the connection.
      else if (['ECONNRESET', 'EPIPE'].includes(code)) finish(cut());
      else finish(error);
    });
    socket.once('end', () => finish(cut()));
  });
}
