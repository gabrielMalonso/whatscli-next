import { CallAudio } from './call-sound.js';
import { CommandError, errorResponse } from './errors.js';
import { MediaStream } from './media.js';
import type { MediaTransfer } from './media-upload.js';
import type { SendMediaCommand } from './send-media.js';
import { obsAction } from './observability.js';
import type { ObsFields } from './observability.js';
import { commandFields, wireFields } from './observability-context.js';
import { parseRequest, RequestError } from './protocol.js';
import type { Command } from './protocol.js';
import type { createRuntime } from './runtime.js';

type DispatchOutcome = {
  response: Record<string, unknown>;
  parsed: boolean;
  capture: boolean;
  fields: ObsFields;
  command?: Command;
  /** The rest of the answer, for the caller to send or close. */
  stream?: MediaStream;
  /** After the answer the connection has only sound. */
  audio?: CallAudio;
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
    /** The caller can send a streamed answer, which this ends when its client leaves. */
    streamUntil?: AbortSignal;
    /** The caller can read a file that comes after the request. Called at once. */
    transfer?: (id: string, file: SendMediaCommand) => MediaTransfer;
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
    if ('stream' in request.command && !options.streamUntil)
      throw new CommandError(
        'INVALID_ARGUMENT',
        'A streamed download needs the runtime socket',
      );
    if ('waitMs' in request.command && !options.streamUntil)
      throw new CommandError(
        'INVALID_ARGUMENT',
        'Waiting for events needs the runtime socket',
      );
    // Elsewhere the answer goes to stdout, and the image is a secret.
    if (
      ('inline' in request.command || request.command.command === 'unlink') &&
      !options.streamUntil
    )
      throw new CommandError(
        'INVALID_ARGUMENT',
        'An inline QR and unlink need the runtime socket',
      );
    if (request.command.command === 'call-audio' && !options.streamUntil)
      throw new CommandError(
        'INVALID_ARGUMENT',
        'The sound of a call needs the runtime socket',
      );
    if (request.command.command === 'send-media' && options.transfer)
      request.command.transfer = options.transfer(id, request.command);
    const envelope: Record<string, unknown> = {};
    const data = await runtime.execute(
      request.command,
      wire,
      envelope,
      options.streamUntil,
    );
    if (typeof envelope.waitedMs === 'number')
      fields.waitedMs = envelope.waitedMs;
    const stream = data instanceof MediaStream ? data : undefined;
    const audio = data instanceof CallAudio ? data : undefined;
    return {
      response: {
        id,
        ok: true,
        data: (stream ?? audio)?.data ?? data,
        ...envelope,
        ...options.extraEnvelope,
        ...runtime.snapshot(),
      },
      parsed,
      capture,
      fields,
      command: request.command,
      ...(stream ? { stream } : {}),
      ...(audio ? { audio } : {}),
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
