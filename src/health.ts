import { DisconnectReason } from 'baileys';
import type { WASocket } from 'baileys';
import { record } from './request-fields.js';

export function diagnosticIssue(message: string): string | undefined {
  if (/failed to sync|blocked on missing key/i.test(message))
    return 'app-state-sync-incomplete';
  if (/Timeout in AwaitingInitialSync/i.test(message))
    return 'initial-sync-timed-out';
  if (/decrypt|bad mac|invalid.*mac/i.test(message))
    return 'decryption-or-integrity-failure';
  return undefined;
}

/**
 * Where a message-level diagnostic happened, from its chat JID's server only; the JID itself
 * is never kept. `conversation`: a person or group chat. `status`: a contact's status story
 * (`status@broadcast`). `other`: newsletters, broadcast lists and unrecognized servers.
 */
export type DiagnosticScope = 'conversation' | 'status' | 'other';

/** Issue codes whose SDK diagnostics name the message's chat, so occurrences carry a scope. */
export const MESSAGE_SCOPED_ISSUES: ReadonlySet<string> = new Set([
  'decryption-or-integrity-failure',
]);

export function diagnosticScope(jid: unknown): DiagnosticScope | undefined {
  if (typeof jid !== 'string' || !jid.includes('@')) return undefined;
  if (jid === 'status@broadcast') return 'status';
  return /@(s\.whatsapp\.net|c\.us|lid|hosted|hosted\.lid|g\.us)$/.test(jid)
    ? 'conversation'
    : 'other';
}

/** Hours covered by an active issue's `last24h` occurrence summary. */
export const RECENT_ISSUE_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * WhatsApp's `failure` stanza reason when the announced client version is below its current
 * minimum (the SDK surfaces it as "Connection Failure"). It precedes authentication, so it says
 * nothing about the linked device.
 */
export const CLIENT_VERSION_REJECTED = 405;

export function reconnectDelay(
  code: number | undefined,
  attempts: number,
): number | undefined {
  // Our policy: only these four reasons retry with backoff here. Unknown is not transient evidence.
  if (
    code !== DisconnectReason.connectionClosed &&
    code !== DisconnectReason.connectionLost &&
    code !== DisconnectReason.unavailableService &&
    code !== DisconnectReason.restartRequired
  )
    return undefined;
  // Restart-required also waits: repeated 515s must not spin, even across brief opens.
  return retryDelay(attempts);
}

/** Exponential backoff shared by observed disconnects and handshake timeouts. */
export function retryDelay(attempts: number): number {
  return Math.min(1_000 * 2 ** Math.min(attempts, 5), 30_000);
}

/**
 * A socket that emits neither open, close nor a pairing QR within this bound is treated
 * as closed. It sits above the SDK's worst case before open: the 20 s connect timeout,
 * then sequential post-login queries (prekey count up to 60 s, prekey upload up to 30 s,
 * passive IQ up to 60 s) whose timeouts still end in open. A slow but progressing login
 * is never cut short; only a socket that has stopped progressing is.
 */
export const HANDSHAKE_TIMEOUT_MS = 240_000;

export function disconnectReason(code: number | undefined) {
  switch (code) {
    case DisconnectReason.connectionClosed:
      return 'connection-closed';
    case DisconnectReason.connectionLost:
      return 'connection-lost-or-timed-out';
    case DisconnectReason.unavailableService:
      return 'service-unavailable';
    case DisconnectReason.restartRequired:
      return 'restart-required';
    case DisconnectReason.loggedOut:
      return 'logged-out';
    case DisconnectReason.forbidden:
      return 'forbidden';
    case DisconnectReason.multideviceMismatch:
      return 'multidevice-mismatch';
    case DisconnectReason.connectionReplaced:
      return 'session-replaced';
    case DisconnectReason.badSession:
      return 'bad-session';
    case CLIENT_VERSION_REJECTED:
      return 'client-version-rejected';
    default:
      return 'unknown-disconnect';
  }
}

type Reason = ReturnType<typeof disconnectReason>;
/** Reasons that schedule an automatic retry. */
export type RetryReason = Reason | 'handshake-timeout';
export type RecoveryState =
  | {
      state: 'offline' | 'open' | 'stopping';
      reason: null;
      code: null;
      attempt: 0;
      nextRetryAt: null;
    }
  | {
      state: 'connecting';
      reason: RetryReason | 'startup' | 'manual-reconnect';
      code: number | null;
      attempt: number;
      nextRetryAt: null;
    }
  | {
      state: 'waiting-retry';
      reason: RetryReason;
      code: number | null;
      attempt: number;
      nextRetryAt: number;
    }
  | {
      state: 'intervention-required';
      reason: Reason | 'socket-creation-failed' | 'socket-end-failed';
      code: number | null;
      attempt: number;
      nextRetryAt: null;
    };

/** `since` is the local clock time (Unix ms) at which the runtime entered this recovery state. */
export type Recovery = RecoveryState & { since: number };

export type ReceiveInterruption = {
  at: number;
  reason:
    'runtime-start' | 'runtime-stop' | 'connection-closed' | 'manual-reconnect';
};

/** Retry and handshake-watchdog timers never overlap with each other; other callers may schedule concurrently. Tests inject time without a network or real waits. */
export type RecoveryClock = {
  now(): number;
  schedule(callback: () => void, delay: number): () => void;
};

/**
 * Where a problem most likely comes from. `whatsapp-change`: WhatsApp requires or sends
 * something the pinned SDK does not handle: a raised minimum version, a stanza type with no
 * handler, a demanded ack. It may be a new change or a gap the SDK never covered; either way
 * the remedy is upstream. `account`: the link on the phone or the session itself. `local`:
 * this machine or runtime. `session-sync`: SDK sync or decryption observations. `unknown`:
 * not enough evidence to say.
 */
export type IssueOrigin =
  'whatsapp-change' | 'account' | 'local' | 'session-sync' | 'unknown';

const ORIGINS: Record<string, IssueOrigin> = {
  'client-version-rejected': 'whatsapp-change',
  'unhandled-stanza': 'whatsapp-change',
  // Alone, a stall only misses a local deadline; the runtime upgrades it to whatsapp-change
  // when the same socket also saw an unhandled stanza or a demanded ack.
  'offline-sync-stalled': 'session-sync',
  'server-demanded-ack': 'whatsapp-change',
  'logged-out': 'account',
  forbidden: 'account',
  'session-replaced': 'account',
  'multidevice-mismatch': 'account',
  'socket-creation-failed': 'local',
  'socket-end-failed': 'local',
  'app-state-sync-incomplete': 'session-sync',
  'initial-sync-timed-out': 'session-sync',
  'decryption-or-integrity-failure': 'session-sync',
  'history-completion-not-explicit': 'session-sync',
};

/** The likely origin of an issue code or recovery reason; `unknown` when unmapped. */
export function issueOrigin(code: string | null | undefined): IssueOrigin {
  return code && Object.hasOwn(ORIGINS, code) ? ORIGINS[code]! : 'unknown';
}

/** The status code of an error of the SDK, if it has one. */
export function disconnectCode(error: unknown): number | undefined {
  const statusCode = record(record(error)?.output)?.statusCode;
  return Number.isSafeInteger(statusCode) ? Number(statusCode) : undefined;
}

export function transportClosed(ws: WASocket['ws']): Promise<void> {
  if (ws.isClosed) return Promise.resolve();
  return new Promise<void>((resolve) => {
    ws.once('close', resolve);
  });
}
