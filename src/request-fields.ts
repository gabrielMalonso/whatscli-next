import { CommandError } from './errors.js';
import { contactJid } from './identity.js';

/** One exact stored message of the command's chat: a quoted or reacted one. */
export type MessageSelector = {
  id: string;
  fromMe: boolean;
  participant?: string;
};

/** The value as a plain JSON object, or undefined for anything else. */
export function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function string(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.length === 0)
    throw new CommandError(
      'INVALID_ARGUMENT',
      `${label} must be a nonempty string`,
    );
  return value;
}

export function boolean(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean')
    throw new CommandError('INVALID_ARGUMENT', `${label} must be a boolean`);
  return value;
}

export function integer(
  value: unknown,
  min: number,
  max: number,
  message = `Expected an integer from ${min} to ${max}`,
): number {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < min ||
    value > max
  )
    throw new CommandError('INVALID_ARGUMENT', message);
  return value;
}

/** A nonempty list of distinct known values, in canonical order. */
export function list<T extends string>(
  value: unknown,
  name: string,
  allowed: readonly T[],
): T[] {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    !value.every((item) => allowed.includes(item as T)) ||
    new Set(value).size !== value.length
  )
    throw new CommandError(
      'INVALID_ARGUMENT',
      `${name} must be a nonempty list of distinct values: ${allowed.join(', ')}`,
    );
  return allowed.filter((item) => value.includes(item));
}

export function exactMessage(value: unknown, label: string): MessageSelector {
  const ref = record(value);
  if (!ref)
    throw new CommandError(
      'INVALID_ARGUMENT',
      `${label} must be an exact message selector`,
    );
  if (
    Object.keys(ref).some(
      (key) => !['id', 'fromMe', 'participant'].includes(key),
    )
  )
    throw new CommandError(
      'INVALID_ARGUMENT',
      `Unknown ${label} selector field`,
    );
  return {
    id: string(ref.id, `${label}.id`),
    fromMe: boolean(ref.fromMe, `${label}.fromMe`),
    ...(ref.participant === undefined
      ? {}
      : {
          participant: contactJid(
            string(ref.participant, `${label}.participant`),
          ),
        }),
  };
}

/** A message ID, or null for none. */
export function messageSelector(value: unknown, label: string): string | null {
  if (
    value !== null &&
    (typeof value !== 'string' || value.length === 0 || value.length > 200)
  )
    throw new CommandError(
      'INVALID_ARGUMENT',
      `${label} must be a message ID (up to 200 characters) or null`,
    );
  return value;
}

/** Part of the intent, like the guard that it loosens. */
export function unavailableAllowed({
  allowUnavailable,
  ifLatestIncoming,
}: Record<string, unknown>): { allowUnavailable?: true } {
  if (allowUnavailable === undefined) return {};
  if (allowUnavailable !== true || ifLatestIncoming === undefined)
    throw new CommandError(
      'INVALID_ARGUMENT',
      'allowUnavailable must be true, with ifLatestIncoming',
    );
  return { allowUnavailable };
}

/** Response option only, like `waitAckMs`: a key repeated without it is the same change. */
export function queuedAnswer({ queued }: Record<string, unknown>): {
  queued?: true;
} {
  if (queued !== undefined && queued !== true)
    throw new CommandError('INVALID_ARGUMENT', 'queued must be true');
  return queued ? { queued } : {};
}

/** Below the time after which the daemon disconnects a client that says nothing. */
const MAX_WAIT_EVENTS_MS = 60000;
export function eventsWait({ waitMs, takesCalls }: Record<string, unknown>): {
  waitMs?: number;
  takesCalls?: true;
} {
  if (takesCalls !== undefined && (takesCalls !== true || waitMs === undefined))
    throw new CommandError(
      'INVALID_ARGUMENT',
      'takesCalls must be true, in a request with waitMs',
    );
  if (waitMs === undefined) return {};
  const message = `waitMs must be an integer from 1 to ${MAX_WAIT_EVENTS_MS}`;
  return {
    waitMs: integer(waitMs, 1, MAX_WAIT_EVENTS_MS, message),
    ...(takesCalls ? { takesCalls } : {}),
  };
}

/** Upper bound for the optional, response-only acceptance wait on sends. */
export const MAX_WAIT_ACK_MS = 30000;
/** Response option only: never part of the immutable operation or its idempotency comparison. */
export type AckWaitOption = { waitAckMs?: number };
export function ackWait(value: Record<string, unknown>): AckWaitOption {
  if (value.waitAckMs === undefined) return {};
  const waitAckMs = integer(
    value.waitAckMs,
    0,
    MAX_WAIT_ACK_MS,
    `waitAckMs must be an integer from 0 to ${MAX_WAIT_ACK_MS}`,
  );
  // Zero keeps the exact immediate response; it is not forwarded as a wait.
  return waitAckMs === 0 ? {} : { waitAckMs };
}
