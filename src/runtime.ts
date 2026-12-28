import { Writable } from 'node:stream';
import makeWASocket, {
  ALL_WA_PATCH_NAMES,
  areJidsSameUser,
  assertMediaContent,
  chatModificationToAppPatch,
  normalizeMessageContent,
  toNumber,
  USyncQuery,
  USyncUser,
} from 'baileys';
import { basename } from 'node:path';
import type {
  AuthenticationCreds,
  BinaryNode,
  BaileysEventMap,
  ChatUpdate,
  WAMessageKey,
  WAPatchCreate,
  WASocket,
} from 'baileys';
import { pino } from 'pino';
import { chatAppStateAction, patchResponse } from './app-state.js';
import type { AppStateNotice, AppStatePatchResponse } from './app-state.js';
import { hasLinkedCredentials, sqliteAuth } from './auth.js';
import {
  CLIENT_VERSION_REJECTED,
  diagnosticIssue,
  diagnosticScope,
  disconnectReason,
  HANDSHAKE_TIMEOUT_MS,
  issueOrigin,
  MESSAGE_SCOPED_ISSUES,
  RECENT_ISSUE_WINDOW_MS,
  reconnectDelay,
  retryDelay,
} from './health.js';
import { sdkDiagnostic, writeDiagnostic } from './diagnostics.js';
import type { LogValue } from './diagnostics.js';
import type {
  DiagnosticScope,
  IssueOrigin,
  ReceiveInterruption,
  Recovery,
  RecoveryClock,
  RecoveryState,
  RetryReason,
} from './health.js';
import {
  accountUser,
  brazilMobileJids,
  isLid,
  recipientJid,
  sameBrazilMobile,
} from './identity.js';
import type { RecipientCheck } from './identity.js';
import { perform as performOperation } from './operations.js';
import { Observability } from './observability.js';
import type { ObsFields } from './observability.js';
import { commandFields, resultFields } from './observability-context.js';
import { observeProcess } from './observability-runtime.js';
import { CommandError, errorResponse } from './errors.js';
import { createBackup } from './backup.js';
import { peerRecipientAttributes, unprovenRoute } from './send-route.js';
import type { SendRoute } from './send-route.js';
import { contactCard } from './contact-card.js';
import { prepareQuote, quotedMessage } from './quoted-text.js';
import { checkReactionGroup, reactionKey, reactionTarget } from './reaction.js';
import {
  MAX_FILE_BYTES,
  MAX_MEDIA_STREAMS,
  MediaStream,
  prepareFile,
  saveMedia,
} from './media.js';
import { savePairingQr } from './pairing.js';
import { decode, encode, Store } from './store.js';
import type { PendingChatState, RequestRecord } from './store.js';
import { isUnreadCount, isViewOnce } from './output.js';
import { ownRead } from './own-read.js';
import { withoutDerivedMessageEdit } from './message-edits.js';
import { formatVersion, sameVersion } from './wa-version.js';
import type { VersionResolution, VersionResolver } from './wa-version.js';
import { frameCensus, protocolTag } from './frame-census.js';
import {
  awaitedReply,
  demandedAckClass,
  handlesTag,
  OFFLINE_SYNC_STALL_MS,
  offlinePreviewCount,
} from './protocol-signals.js';
import type { FrameSink } from './frame-census.js';

import { object } from './protocol.js';
import type { Command } from './protocol.js';

// pnpm build stamps this literal into the emitted runtime, never a separate mutable sidecar.
// Plain tsc/source execution stays unknown; status does no disk or Git inspection.
const buildFingerprint: string | null = /* @build-fingerprint */ null;

export type AckWait = {
  requestedMs: number;
  waitedMs: number;
  /** What ended the wait. Only `accepted` and `error` reflect request evidence. */
  outcome: 'accepted' | 'error' | 'timeout' | 'interrupted';
};

export type RuntimeOptions = {
  dataDir: string;
  connect: boolean;
  allowedJid?: string;
  requireAllowedJid?: boolean;
  /** Daemon lifecycle log sink; safe scalar fields only. Embedders and tests default to silence. */
  lifecycle?: (record: Record<string, LogValue>) => void;
  /**
   * Looks up the WhatsApp Web version to announce before startup and each automatic retry.
   * Without it the SDK's bundled constant is used (offline runs, embedders and tests).
   */
  resolveVersion?: VersionResolver;
  /** Temporary stanza-envelope census for diagnosing stalled sessions; off unless given. */
  frameCensus?: FrameSink;
};

/** The one Baileys connection and the one database writer shared by both transports. */
export function createRuntime(
  options: RuntimeOptions,
  socketFactory = makeWASocket,
  clock: RecoveryClock = {
    now: Date.now,
    schedule(callback, delay) {
      const timer = setTimeout(callback, delay);
      return () => clearTimeout(timer);
    },
  },
  backupDatabase = createBackup,
) {
  const allowedJid =
    options.allowedJid === undefined
      ? undefined
      : recipientJid(options.allowedJid);
  const store = new Store(options.dataDir);
  try {
    store.repairAcceptedArchives();
  } catch {
    // Rolled back whole; no details, never blocks the start, retried on the next one.
    store.event('accepted-archives-repair-failed', {});
  }
  const auth = sqliteAuth(store);
  try {
    store.repairOwnReadReceipts(auth.state.creds.me);
  } catch {
    // Rolled back whole, like the archive repair above.
    store.event('own-read-receipts-repair-failed', {});
  }
  try {
    store.repairEnvelopeArrivals();
  } catch {
    // Rolled back whole, like the archive repair above.
    store.event('envelope-arrivals-repair-failed', {});
  }
  try {
    store.repairAcceptedReads();
  } catch {
    // Rolled back whole, like the archive repair above.
    store.event('accepted-reads-repair-failed', {});
  }
  try {
    store.seedUnreadBases();
    // After the seed, which reads activity as a chat's newest known message.
    try {
      store.fillOwnSendActivity();
    } catch {
      store.event('own-send-activity-fill-failed', {});
    }
  } catch {
    // Rolled back whole, like the archive repair above.
    store.event('unread-bases-seed-failed', {});
  }
  const observability = new Observability(store.directory, 'runtime');
  const processObservation = observeProcess(observability);
  type ExecutionState = {
    invoked: boolean;
    replay: boolean;
    envelope?: Record<string, unknown>;
    /** Ends a streamed answer whose client left. */
    cancel?: AbortSignal | undefined;
  };
  function perform(
    state: ExecutionState,
    ...args: Parameters<typeof performOperation>
  ): ReturnType<typeof performOperation> {
    args[6] = (phase) => {
      if (phase === 'invoke') state.invoked = true;
      else state.replay = true;
    };
    return performOperation(...args);
  }
  let socket: WASocket | undefined;
  let socketClosed: Promise<void> | undefined;
  let connection = 'offline';
  let receivedPendingNotifications = false;
  let attempts = 0;
  let stopped = false;
  /** Ends media transfers, which would otherwise hold the shutdown. */
  const mediaStop = new AbortController();
  let mediaStreams = 0;
  let started = false;
  let owner: object | undefined;
  /** The CLI's own app-state patches, matched to the SDK's notices by identity. */
  const ownPatches = new WeakMap<
    WAPatchCreate,
    { key: string; response?: AppStatePatchResponse }
  >();
  let cancelTimer: (() => void) | undefined;
  let retryToken: object | undefined;
  let cancelWatchdogTimer: (() => void) | undefined;
  let watchdogToken: object | undefined;
  let replacing: Promise<void> | undefined;
  let ending: Promise<void> | undefined;
  let closing: Promise<void> | undefined;
  let backupWork: ReturnType<typeof createBackup> | undefined;
  let recovery: Recovery = {
    state: 'offline',
    reason: null,
    code: null,
    attempt: 0,
    nextRetryAt: null,
    since: clock.now(),
  };
  /** Every recovery transition goes through here so `since` always matches the current state. */
  const enterRecovery = (next: RecoveryState): void => {
    recovery = { ...next, since: clock.now() };
  };
  let lastInterruption =
    store.get<ReceiveInterruption>('runtime', 'receive-interruption') ?? null;
  /** State, fixed reason label, numeric code and attempt only; never SDK errors or JIDs. */
  const logConnection = (disconnect: number | null): void => {
    try {
      options.lifecycle?.({
        level: 'lifecycle',
        event: 'connection',
        state: connection,
        recovery: recovery.state,
        reason: recovery.reason,
        disconnectCode: disconnect,
        attempt: recovery.attempt,
      });
    } catch {
      /* Logging never changes connection handling. */
    }
  };
  // Signals that WhatsApp sent something the pinned SDK does not handle (protocol-signals.ts).
  const unhandledStanzas = new Map<string, number>();
  const demandedAcks = new Map<string, number>();
  let offlinePending: number | null = null;
  let offlineSyncStalled = false;
  // Set when the server ends this socket's stream naming a missing ack, which is really a
  // WhatsApp-side change (Baileys #2858). Baileys 7.2 maps such code-less stream errors to
  // connection-lost (408) and retries; an explicit bad-session (500) still stops.
  let demandedAckOnSocket = false;
  let unhandledOnSocket = false;
  let stallOrigin: IssueOrigin = 'session-sync';
  let interventionOrigin: IssueOrigin = 'unknown';
  let cancelOfflineWatch: (() => void) | undefined;
  // Each lifecycle line is written once per process; status and issue history keep counting.
  const loggedSignals = new Set<string>();
  const logSignal = (record: Record<string, LogValue>): void => {
    const key = `${String(record.signal)}:${String(record.tag ?? record.class ?? '')}`;
    if (loggedSignals.has(key)) return;
    loggedSignals.add(key);
    try {
      options.lifecycle?.({
        level: 'lifecycle',
        event: 'protocol-signal',
        ...record,
      });
    } catch {
      /* Logging never changes connection handling. */
    }
  };
  const countSignal = (
    seen: Map<string, number>,
    key: string,
    code: string,
    record: Record<string, LogValue>,
  ): void => {
    const count = (seen.get(key) ?? 0) + 1;
    seen.set(key, count);
    // Record and log the first occurrence per process; later ones only count.
    if (count > 1) return;
    issue(code, true);
    logSignal(record);
  };
  /**
   * Once the server has announced pending offline items and the connection is open, expect
   * the end of offline delivery within OFFLINE_SYNC_STALL_MS. Delivery that never ends
   * holds every later message and send ack behind it.
   *
   * Callers must own the current socket. Whatever ends the wait (completion, an empty
   * preview, close, reconnect, intervention, shutdown) cancels the timer, so its callback
   * runs only while the wait still holds.
   */
  function armOfflineWatch(): void {
    if (
      cancelOfflineWatch ||
      offlineSyncStalled ||
      offlinePending === null ||
      offlinePending <= 0 ||
      connection !== 'open' ||
      receivedPendingNotifications
    )
      return;
    cancelOfflineWatch = clock.schedule(() => {
      cancelOfflineWatch = undefined;
      offlineSyncStalled = true;
      // A stall alone is a missed local deadline; with an unhandled stanza or a demanded
      // ack on the same socket it is the shape of a WhatsApp-side change.
      stallOrigin =
        unhandledOnSocket || demandedAckOnSocket
          ? 'whatsapp-change'
          : issueOrigin('offline-sync-stalled');
      issue('offline-sync-stalled', true);
      logSignal({
        signal: 'offline-sync-stalled',
        pending: offlinePending,
        waitedMs: OFFLINE_SYNC_STALL_MS,
      });
    }, OFFLINE_SYNC_STALL_MS);
  }
  function stopOfflineWatch(): void {
    cancelOfflineWatch?.();
    cancelOfflineWatch = undefined;
    offlineSyncStalled = false;
  }
  let qr: string | undefined;
  let waVersion: VersionResolution | undefined;
  let versionLookup: Promise<void> | undefined;
  /** One version retry per recovery sequence; reset when a connection opens or on manual reconnect. */
  let versionRetried = false;
  /**
   * Refresh the announced version. A live answer always wins; a failed lookup keeps the last
   * live version rather than regressing to the bundled constant. Concurrent calls share one lookup.
   */
  function refreshVersion(): Promise<void> {
    const resolve = options.resolveVersion;
    if (!resolve) return Promise.resolve();
    versionLookup ??= (async () => {
      try {
        const next = await resolve();
        if (stopped || (next.source !== 'live' && waVersion?.source === 'live'))
          return;
        const changed =
          !sameVersion(next.version, waVersion?.version) ||
          next.source !== waVersion?.source;
        waVersion = next;
        if (changed)
          options.lifecycle?.({
            level: 'lifecycle',
            event: 'wa-version',
            version: formatVersion(next.version),
            source: next.source,
          });
      } catch {
        /* Lookup and logging failures never block connecting; the SDK constant remains. */
      } finally {
        versionLookup = undefined;
      }
    })();
    return versionLookup;
  }
  // Response-only waits for locally observed acceptance of an already persisted send.
  // Each settles from committed store state after observed events, never by polling or resending.
  const ackWaiters = new Set<(interrupted: boolean) => void>();
  function settleAckWaits(): void {
    if (ackWaiters.size === 0 || store.db.isTransaction) return;
    const interrupted = stopped || connection !== 'open';
    for (const settle of [...ackWaiters]) settle(interrupted);
  }
  function waitForAck(key: string, requestedMs: number): Promise<unknown> {
    const startedAt = clock.now();
    return new Promise((resolve, reject) => {
      let cancel = () => {};
      const settle = (ended: false | 'timeout' | 'interrupted'): void => {
        // The same projection request --key returns at this moment. perform()
        // persisted it before this wait, and requests are never deleted.
        let latest: RequestRecord;
        try {
          latest = store.request(key)!;
        } catch (cause) {
          // Never throw into SDK event delivery or a timer; the committed intent stays authoritative.
          ackWaiters.delete(waiter);
          cancel();
          reject(
            new CommandError(
              'LOCAL_STATE',
              'Request state could not be read during the acceptance wait; inspect the original idempotency key',
              { cause },
            ),
          );
          return;
        }
        const outcome =
          latest.acceptance === 'server-ack'
            ? 'accepted'
            : latest.errorObserved
              ? 'error'
              : ended;
        if (!outcome) return;
        ackWaiters.delete(waiter);
        cancel();
        const wait: AckWait = {
          requestedMs,
          waitedMs: Math.max(0, clock.now() - startedAt),
          outcome,
        };
        resolve({ ...latest, wait });
      };
      const waiter = (interrupted: boolean): void => {
        settle(interrupted ? 'interrupted' : false);
      };
      ackWaiters.add(waiter);
      cancel = clock.schedule(() => settle('timeout'), requestedMs);
      waiter(stopped || connection !== 'open');
    });
  }
  // `issues` keeps every code ever recorded; `issue-log` adds timing from its build onward.
  const issues = new Set(store.get<string[]>('probe', 'issues') ?? []);
  const issueLog = readIssueLog(store.get<unknown>('probe', 'issue-log'));
  // The `diagnostic` journal holds every occurrence since the first build: it supplies
  // the first time and total of codes recorded before the issue log kept timing, and
  // the occurrences inside the recent window.
  const journal = store.diagnosticJournal(clock.now() - RECENT_ISSUE_WINDOW_MS);
  for (const code of issues) {
    const logged = issueLog.get(code);
    const total = journal.totals.get(code);
    if (!total || (logged && logged.firstAt !== null)) continue;
    const lastAt = Math.max(total.lastAt, logged?.lastAt ?? 0);
    issueLog.set(code, {
      count: Math.max(total.count, logged?.count ?? 0),
      firstAt: Math.min(total.firstAt, lastAt),
      lastAt,
    });
  }
  const recentIssues = journal.recent;
  // Codes observed by this runtime process; nothing here is ever cleared by elapsed time.
  const sessionIssues = new Set<string>();
  /**
   * `bestEffort` is for diagnostic-only observations: a persistence failure must not end the
   * runtime. `scope` is a fixed label for where a message-level diagnostic happened.
   */
  const issue = (
    name: string,
    bestEffort = false,
    scope?: DiagnosticScope,
  ): void => {
    const now = clock.now();
    const previous = issueLog.get(name);
    issueLog.set(
      name,
      previous
        ? { ...previous, count: previous.count + 1, lastAt: now }
        : // Without a journal entry, a code recorded before timing has an unknown first time and total.
          { count: 1, firstAt: issues.has(name) ? null : now, lastAt: now },
    );
    issues.add(name);
    sessionIssues.add(name);
    recentIssues.push({ code: name, at: now, scope: scope ?? null });
    try {
      store.transaction(() => {
        store.set('probe', 'issues', [...issues]);
        store.set('probe', 'issue-log', Object.fromEntries(issueLog));
        store.event(
          'diagnostic',
          { issue: name, ...(scope ? { scope } : {}) },
          now,
        );
      });
    } catch {
      if (!bestEffort) fatal();
    }
  };
  /**
   * Occurrences in the last 24 hours. Message-scoped codes split them by where they happened;
   * `unknown` counts occurrences recorded without a scope (before scopes were kept, or with no chat).
   */
  const recentIssue = (code: string) => {
    const since = clock.now() - RECENT_ISSUE_WINDOW_MS;
    while (recentIssues.length > 0 && recentIssues[0]!.at < since)
      recentIssues.shift();
    const window = recentIssues.filter(
      (entry) => entry.code === code && entry.at >= since,
    );
    if (!MESSAGE_SCOPED_ISSUES.has(code)) return { count: window.length };
    const scoped = (scope: string | null) =>
      window.filter((entry) => entry.scope === scope).length;
    const conversations = scoped('conversation');
    const status = scoped('status');
    const other = scoped('other');
    return {
      count: window.length,
      conversations,
      status,
      other,
      unknown: window.length - conversations - status - other,
    };
  };
  /** Conservative: active means current state or an observation by this process, never inferred recovery. */
  const issueActive = (code: string): boolean =>
    code === 'connection-stopped-review-required'
      ? recovery.state === 'intervention-required'
      : code === 'offline-sync-stalled'
        ? offlineSyncStalled
        : sessionIssues.has(code);
  const issueDetail = (code: string) => {
    const logged = issueLog.get(code);
    return {
      code,
      // The review-required stop takes the origin of what stopped the connection.
      origin:
        code === 'connection-stopped-review-required'
          ? interventionOrigin
          : code === 'offline-sync-stalled'
            ? stallOrigin
            : issueOrigin(code),
      count: logged?.count ?? null,
      firstAt: logged?.firstAt ?? null,
      lastAt: logged?.lastAt ?? null,
      last24h: recentIssue(code),
    };
  };
  const diagnostics = new Writable({
    write(chunk: Buffer, _encoding, next) {
      try {
        const record = object(decode<unknown>(chunk.toString()));
        const message =
          typeof record.msg === 'string' ? record.msg : 'SDK diagnostic';
        const problem = diagnosticIssue(message);
        if (problem && !stopped)
          issue(
            problem,
            false,
            MESSAGE_SCOPED_ISSUES.has(problem)
              ? diagnosticScope(
                  record.key !== null && typeof record.key === 'object'
                    ? (record.key as Record<string, unknown>).remoteJid
                    : undefined,
                )
              : undefined,
          );
        // msg can itself interpolate identifiers/errors; fields and arbitrary text stay private.
        const level =
          typeof record.level === 'number' ? record.level : undefined;
        observability.record('diagnostic', {
          label: 'sdk',
          ...(problem ? { issue: problem } : {}),
        });
        writeDiagnostic({ level, message: sdkDiagnostic(message, problem) });
        next();
      } catch (error) {
        next(
          error instanceof Error ? error : new Error('Diagnostic write failed'),
        );
      }
    },
  });
  // Once its budget is spent, the census returns the SDK logger to `warn`, which also
  // stops the SDK from serializing every stanza for its trace.
  const census =
    options.frameCensus &&
    frameCensus(options.frameCensus, undefined, () => {
      logger.level = 'warn';
    });
  const logger = census
    ? pino(
        {
          // The census reads the SDK's `xml send` trace; every other sub-warn record is dropped.
          level: 'trace',
          hooks: {
            logMethod(args, method, level) {
              if (level >= 40) return method.apply(this, args);
              const first: unknown = args[0];
              if (
                first &&
                typeof first === 'object' &&
                (first as { msg?: unknown }).msg === 'xml send'
              )
                census.outbound((first as { xml?: unknown }).xml);
            },
          },
        },
        diagnostics,
      )
    : pino({ level: 'warn' }, diagnostics);
  // From the persisted intent: the operator's PN and the route pinned before invocation.
  const peerRecipient = (record: RequestRecord) =>
    peerRecipientAttributes(record.operation.jid, record.route);
  const sendPreparation = {
    pending: new Map<string, Promise<void>>(),
    async route(jid: string): Promise<SendRoute> {
      const current = connected();
      let result: Awaited<ReturnType<WASocket['executeUSyncQuery']>>;
      try {
        result = await current.executeUSyncQuery(
          new USyncQuery()
            .withLIDProtocol()
            .withContext('background')
            .withUser(new USyncUser().withId(jid)),
        );
      } catch {
        return unprovenRoute(jid, clock.now(), 'query-failed');
      }
      const entry =
        result && Array.isArray(result.list) && result.list.length === 1
          ? result.list[0]
          : undefined;
      if (
        entry?.id !== jid ||
        typeof entry.lid !== 'string' ||
        !isLid(entry.lid)
      )
        return unprovenRoute(jid, clock.now(), 'invalid-response');
      const observedAt = clock.now();
      try {
        // The server's exact PN -> LID answer is identity evidence like any other
        // association: retained beside contradictions, never last-write-wins, so
        // mapping status stays computed from all evidence. Only this proven pair.
        store.transaction(() => {
          store.observeMapping(
            jid,
            entry.lid,
            'baileys.executeUSyncQuery/lid',
            observedAt,
          );
          store.event('route-mapping', {
            pn: jid,
            lid: entry.lid,
            source: 'baileys.executeUSyncQuery/lid',
          });
        });
      } catch (cause) {
        throw new CommandError(
          'LOCAL_STATE',
          'Route evidence could not be persisted; no send was attempted',
          { cause },
        );
      }
      return {
        status: 'proven',
        jid: entry.lid,
        source: 'baileys.executeUSyncQuery/lid',
        observedAt,
        limit: 'server-association-at-query-time',
      };
    },
  };
  function interrupt(reason: ReceiveInterruption['reason']): void {
    lastInterruption = { at: clock.now(), reason };
    try {
      store.set('runtime', 'receive-interruption', lastInterruption);
    } catch {
      fatal();
    }
  }
  function cancelRetry(): void {
    retryToken = undefined;
    cancelTimer?.();
    cancelTimer = undefined;
  }
  function cancelWatchdog(): void {
    watchdogToken = undefined;
    cancelWatchdogTimer?.();
    cancelWatchdogTimer = undefined;
  }
  function cancelRecoveryTimers(): void {
    stopOfflineWatch();
    cancelRetry();
    cancelWatchdog();
  }
  /** Count the attempt, publish its deadline and reconnect through the shared replacement path. */
  function scheduleRetry(
    reason: RetryReason,
    code: number | null,
    delay: number,
  ): void {
    attempts++;
    // Look up during the backoff so the retry announces a current version without delaying it.
    // A version retry keeps the version that justified it.
    if (reason !== 'client-version-rejected') void refreshVersion();
    enterRecovery({
      state: 'waiting-retry',
      reason,
      code,
      attempt: attempts,
      nextRetryAt: clock.now() + delay,
    });
    const pending = {};
    retryToken = pending;
    cancelTimer = clock.schedule(() => {
      if (stopped || retryToken !== pending) return;
      cancelRetry();
      enterRecovery({
        state: 'connecting',
        reason,
        code,
        attempt: attempts,
        nextRetryAt: null,
      });
      void reconnect(false).catch(() => {
        writeDiagnostic({
          error: 'Socket cleanup failed; recovery requires intervention',
        });
      });
    }, delay);
  }
  /**
   * Bound the connecting phase of one socket. The SDK may never report open or close
   * (observed after a 503 retry), which would otherwise leave recovery connecting forever.
   */
  function armWatchdog(current: WASocket): void {
    cancelWatchdog();
    const pending = {};
    watchdogToken = pending;
    cancelWatchdogTimer = clock.schedule(() => {
      if (watchdogToken !== pending) return;
      cancelWatchdog();
      handshakeTimedOut(current);
    }, HANDSHAKE_TIMEOUT_MS);
  }
  function handshakeTimedOut(current: WASocket): void {
    // Invalidating ownership first keeps the close event that end() emits (and any
    // late open) from owning recovery again.
    owner = undefined;
    receivedPendingNotifications = false;
    connection = 'close';
    try {
      store.event('connection', {
        connection,
        receivedPendingNotifications,
        disconnectCode: null,
        reason: 'handshake-timeout',
      });
    } catch {
      fatal();
    }
    interrupt('connection-closed');
    scheduleRetry('handshake-timeout', null, retryDelay(attempts));
    logConnection(null);
    observability.record('diagnostic', {
      label: 'connection',
      connection,
      recovery: recovery.state,
    });
    // The handle stays in `socket`; the retry's replacement repeats end(), awaits SDK and
    // transport closure and reports cleanup failure.
    void current.end(new Error('Handshake timed out')).catch(() => undefined);
  }
  function intervention(
    reason: Extract<Recovery, { state: 'intervention-required' }>['reason'],
    code: number | null,
  ): void {
    cancelRecoveryTimers();
    connection = 'close';
    interventionOrigin =
      reason === 'bad-session' && demandedAckOnSocket
        ? 'whatsapp-change'
        : issueOrigin(reason);
    enterRecovery({
      state: 'intervention-required',
      reason,
      code,
      attempt: attempts,
      nextRetryAt: null,
    });
    issue('connection-stopped-review-required');
  }
  /**
   * A 405 means WhatsApp refused the announced version. Look it up again and retry only when
   * WhatsApp now advertises a different one, so a rejection of the current version still stops.
   * Anything else that happens meanwhile (reconnect, stop, another close) keeps precedence.
   */
  function retryNewerVersion(
    rejected: VersionResolution['version'] | undefined,
  ): void {
    if (!options.resolveVersion || versionRetried) return;
    const stoppedAt = recovery;
    void refreshVersion().then(() => {
      if (
        stopped ||
        recovery !== stoppedAt ||
        waVersion?.source !== 'live' ||
        sameVersion(waVersion.version, rejected)
      )
        return;
      versionRetried = true;
      scheduleRetry(
        'client-version-rejected',
        CLIENT_VERSION_REJECTED,
        retryDelay(attempts),
      );
      logConnection(CLIENT_VERSION_REJECTED);
    });
  }
  function connected(): WASocket {
    if (stopped || !socket || connection !== 'open')
      throw new CommandError(
        'PRECONDITION_FAILED',
        'WhatsApp connection is not open; nothing was sent or changed. Check status for recovery and retry once connection is open',
        {
          details: {
            reason: 'connection-not-open',
            connection,
            recovery: recovery.state,
            next: 'status',
          },
        },
      );
    return socket;
  }
  function validateTarget(named: string, sending = false): void {
    if (
      (options.requireAllowedJid || allowedJid !== undefined) &&
      named !== allowedJid
    )
      throw new CommandError(
        'PRECONDITION_FAILED',
        'Mutation requires the exact --test-jid / allowed recipient JID',
        { details: { reason: 'recipient-not-allowed' } },
      );
    // A send goes by the exact JID named. A mark needs the person's conversation,
    // which can be under the other JID.
    const jid = sending ? named : store.activeHalf(named);
    // A conversation known only from our acknowledged send on a proven route
    // is markable, not a new send target, and rests on that PN/LID pair.
    const existence = store.chatExistence(jid);
    if (store.chat(jid) && !(sending && existence)) {
      if (existence && store.hasMappingConflict(existence.routeFrom, jid))
        throw new CommandError(
          'PRECONDITION_FAILED',
          'Conversation is known only from a send route whose PN/LID association is now conflicting; inspect it with details.next',
          {
            details: {
              reason: 'mapping-conflict',
              next: `contact --jid ${shellArg(jid)}`,
            },
          },
        );
    } else {
      if (!sending || store.recipientCheck(jid)?.status !== 'confirmed') {
        // Only a PN JID carries its own phone number; never derive one from a LID.
        const phone = sending
          ? /^(\d+)@s\.whatsapp\.net$/.exec(jid)?.[1]
          : undefined;
        throw new CommandError(
          'PRECONDITION_FAILED',
          'Recipient requires an observed conversation or, for sending, persisted WhatsApp verification via resolve --phone',
          {
            details: {
              reason: 'recipient-not-observed',
              ...(phone ? { next: `resolve --phone +${phone}` } : {}),
            },
          },
        );
      }
      if (store.contactView(jid).mapping.status === 'conflict')
        throw new CommandError(
          'PRECONDITION_FAILED',
          'Recipient has conflicting PN/LID associations; inspect them with details.next',
          {
            details: {
              reason: 'mapping-conflict',
              next: `contact --jid ${shellArg(jid)}`,
            },
          },
        );
    }
    connected();
  }
  /** Writes what a socket observed, unless another one already replaced it. */
  function persistAs(token: object, action: () => void): void {
    if (owner !== token) return;
    try {
      action();
    } catch {
      fatal();
    }
    settleAckWaits();
  }
  /**
   * The SDK's app-state notices, before the chat events of the same actions.
   * Only projections reach the store: a notice carries raw SDK data.
   */
  function observeAppState(token: object, notice: AppStateNotice): void {
    if (notice.kind === 'patch-response') {
      const sent = ownPatches.get(notice.patch);
      if (!sent) return;
      const { patch, version, reply } = notice;
      const response = patchResponse(patch, version, reply, sent.key);
      if (!response) return;
      sent.response = response;
      persistAs(token, () =>
        store.transaction(() => store.recordAppStateResponse(response)),
      );
      return;
    }
    const { collection, version, initialSync, mutations } = notice;
    const context = {
      source: 'sync',
      collection,
      version,
      initialSync,
    } as const;
    // Projected before persisting: only a local write failure is fatal.
    const actions = mutations.flatMap(
      (mutation) => chatAppStateAction(mutation, context) ?? [],
    );
    persistAs(token, () =>
      store.transaction(() => {
        for (const action of actions) store.recordAppStateChatAction(action);
      }),
    );
  }
  /**
   * Sends one read/archive patch. The SDK resolving is not enough: without a
   * usable server reply the outcome is uncertain, so this rejects. Then the
   * committed patch itself is the SDK's local evidence (`sdk-local-echo`).
   */
  async function sendChatPatch(
    key: string,
    patch: WAPatchCreate,
  ): Promise<void> {
    const current = connected();
    const token = owner;
    const sent: { key: string; response?: AppStatePatchResponse } = { key };
    ownPatches.set(patch, sent);
    await current.appPatch(patch);
    const { response } = sent;
    if (!response) throw new Error('No usable app-state response');
    const echo = chatAppStateAction(
      { index: patch.index, syncAction: { value: patch.syncAction } },
      {
        source: 'local-echo',
        collection: patch.type,
        version: response.version,
        requestId: key,
      },
    );
    if (token && echo)
      persistAs(token, () =>
        store.transaction(() => store.recordAppStateChatAction(echo)),
      );
  }
  function open(): void {
    if (stopped || socket) return;
    connection = 'connecting';
    const token = {};
    owner = token;
    const announced = waVersion?.version;
    let current: WASocket;
    try {
      current = socketFactory({
        ...(announced ? { version: announced } : {}),
        // The SDK mutates its creds object before emitting/handling updates. Isolate each
        // socket, and copy only updates from the current owner into durable auth state.
        auth: {
          creds: decode<AuthenticationCreds>(encode(auth.state.creds)),
          keys: {
            get(category, ids) {
              if (owner !== token)
                throw new Error('Socket no longer owns authentication storage');
              try {
                return auth.state.keys.get(category, ids);
              } catch {
                fatal();
              }
            },
            set(data) {
              if (owner !== token)
                throw new Error('Socket no longer owns authentication storage');
              try {
                return auth.state.keys.set(data);
              } catch {
                fatal();
              }
            },
            // Lets the SDK reach persisted message secrets of cleared or deleted chats.
            async *listIds(category) {
              if (owner !== token)
                throw new Error('Socket no longer owns authentication storage');
              const ids: string[] = [];
              try {
                for await (const id of auth.state.keys.listIds?.(category) ??
                  [])
                  ids.push(id);
              } catch {
                fatal();
              }
              yield* ids;
            },
          },
        },
        logger,
        markOnlineOnConnect: false,
        emitOwnEvents: false,
        syncFullHistory: false,
        enableRecentMessageCache: false,
        // The SDK can re-relay outgoing messages on retry receipts. Withhold that content
        // to prevent automatic resend of uncertain requests. Inbound decryption retries remain enabled.
        getMessage: async (key) =>
          owner !== token || key.fromMe === true
            ? undefined
            : (store.message(key)?.message ?? undefined),
        onAppState: (notice) => observeAppState(token, notice),
      });
    } catch (error) {
      // The factory may fail after allocating resources, without returning a handle to end.
      // Do not retry it or classify configuration/authentication/persistence failures as outages.
      owner = undefined;
      intervention('socket-creation-failed', disconnectCode(error) ?? null);
      logConnection(recovery.code);
      return;
    }
    socket = current;
    if (census) current.ws.on('frame', census.inbound);
    offlinePending = null;
    demandedAckOnSocket = false;
    unhandledOnSocket = false;
    if (typeof current.ws?.on === 'function') {
      // Computed once per tag per socket, after every handler for this socket is registered.
      const handled = new Map<string, boolean>();
      current.ws.on('frame', (frame: unknown) => {
        if (owner !== token) return;
        if (!frame || typeof frame !== 'object') return;
        const tag = (frame as BinaryNode).tag;
        if (typeof tag !== 'string') return;
        // A reply to one of our queries is consumed by its TAG:<id> waiter.
        if (awaitedReply(current.ws, frame as BinaryNode)) return;
        let known = handled.get(tag);
        if (known === undefined) {
          known = handlesTag(current.ws, tag);
          handled.set(tag, known);
        }
        if (!known) {
          unhandledOnSocket = true;
          const name = protocolTag(tag);
          countSignal(unhandledStanzas, name, 'unhandled-stanza', {
            signal: 'unhandled-stanza',
            tag: name,
          });
        }
      });
      current.ws.on('CB:ib,,offline_preview', (node: BinaryNode) => {
        if (owner !== token) return;
        offlinePending = offlinePreviewCount(node);
        // A later preview announcing nothing (or unreadable) withdraws a pending watch.
        if (offlinePending === null || offlinePending <= 0) {
          cancelOfflineWatch?.();
          cancelOfflineWatch = undefined;
        }
        armOfflineWatch();
      });
      current.ws.on('CB:stream:error', (node: BinaryNode) => {
        if (owner !== token) return;
        const ackClass = demandedAckClass(node);
        if (ackClass) demandedAckOnSocket = true;
        if (ackClass)
          countSignal(demandedAcks, ackClass, 'server-demanded-ack', {
            signal: 'server-demanded-ack',
            class: ackClass,
          });
      });
    }
    armWatchdog(current);
    let closed!: () => void;
    socketClosed = new Promise<void>((resolve) => {
      closed = resolve;
    });
    const persist = (action: () => void): void => persistAs(token, action);
    const persistAll = (action: () => void): void =>
      persist(() => store.transaction(action));
    // The SDK's app-state notices (observeAppState) precede these chat events.
    // Apply accepted state before buffering can sum absolute actions with deltas.
    const emit = current.ev.emit.bind(current.ev);
    const latestCaptures = new Map<
      string,
      Partial<Record<keyof PendingChatState, number>>
    >();
    let captureOrder = 0;
    const captureChat = (
      chat: ChatUpdate,
      source: 'history' | 'snapshot' | 'update',
      failedReplayTimes?: ReadonlySet<number>,
    ): void => {
      if (!chat.id) return;
      const jid = chat.id;
      const pendingKeys = {
        unread: store.readIntentKey(jid),
        archived: store.archiveIntentKey(jid),
      };
      // A conditional capture can activate later; a PN intent persisted after
      // this capture must not be superseded by it.
      const peerPendingKeys = store.peerPendingKeys(jid);
      const order = ++captureOrder;
      const raw = { ...chat };
      delete raw.conditional;
      const activate = (): void => {
        persistAll(() => {
          const latest = latestCaptures.get(jid) ?? {};
          const accepted = { ...raw };
          if (
            isUnreadCount(raw.unreadCount) ||
            typeof raw.markedAsUnread === 'boolean'
          ) {
            if (order > (latest.unread ?? 0)) latest.unread = order;
            else {
              delete accepted.unreadCount;
              delete accepted.markedAsUnread;
            }
          }
          if (typeof raw.archived === 'boolean') {
            if (order > (latest.archived ?? 0)) latest.archived = order;
            else delete accepted.archived;
          }
          latestCaptures.set(jid, latest);
          store.observeChat(
            accepted,
            source,
            pendingKeys,
            failedReplayTimes,
            peerPendingKeys,
          );
        });
      };
      const conditional = chat.conditional;
      if (source === 'update' && conditional && current.ev.isBuffering())
        chat.conditional = (data) => {
          const matched = conditional(data);
          if (matched === true) activate();
          return matched;
        };
      else activate();
    };
    const projectChat = (chat: ChatUpdate): void => {
      const metadata = { ...chat };
      // State was already applied at capture, or its condition was not accepted.
      // A consolidated callback cannot apply it again or resolve a newer intent.
      delete metadata.unreadCount;
      delete metadata.markedAsUnread;
      delete metadata.archived;
      store.observeChat(metadata, 'buffered');
    };
    current.ev.emit = (event, value) => {
      if (event === 'messages.update')
        return emit(
          'messages.update',
          (value as BaileysEventMap['messages.update']).map(
            withoutDerivedMessageEdit,
          ),
        );
      if (event === 'chats.update' || event === 'chats.upsert') {
        const chats = value as BaileysEventMap['chats.update' | 'chats.upsert'];
        persistAll(() => {
          for (const chat of chats)
            captureChat(chat, event === 'chats.upsert' ? 'snapshot' : 'update');
        });
      }
      if (event === 'messaging-history.set') {
        const history = value as BaileysEventMap['messaging-history.set'];
        persistAll(() => {
          const replayTimes = store.failedReplayTimes(history.messages);
          for (const chat of history.chats)
            if (chat.id) captureChat(chat, 'history', replayTimes.get(chat.id));
          store.announceMessages(history.messages);
        });
      }
      if (event === 'messages.upsert') {
        const { messages } = value as BaileysEventMap['messages.upsert'];
        persistAll(() => store.announceMessages(messages, true));
      }
      return emit(event, value);
    };
    current.ev.on('creds.update', (update) =>
      persist(() => {
        // Keep explicit undefined clears while detaching every mutable field from the SDK.
        auth.save({
          ...update,
          ...decode<Partial<AuthenticationCreds>>(encode(update)),
        });
      }),
    );
    current.ev.on('connection.update', (update) => {
      // Observe SDK cleanup separately from the transport: the SDK can emit this while
      // ws.isClosing, or return early from end() while another end is still running.
      const admitted = owner === token;
      if (update.connection === 'close') closed();
      persist(() => {
        // Open, close or a pairing QR all end the handshake phase this watchdog bounds.
        if (
          update.connection === 'open' ||
          update.connection === 'close' ||
          typeof update.qr === 'string'
        )
          cancelWatchdog();
        if ('qr' in update) qr = update.qr;
        if (update.receivedPendingNotifications !== undefined)
          receivedPendingNotifications = update.receivedPendingNotifications;
        if (
          receivedPendingNotifications &&
          (cancelOfflineWatch || offlineSyncStalled)
        ) {
          if (offlineSyncStalled)
            logSignal({
              signal: 'offline-sync-completed',
              pending: offlinePending,
            });
          stopOfflineWatch();
        }
        if (update.connection) connection = update.connection;
        store.event('connection', {
          connection,
          receivedPendingNotifications,
          disconnectCode: disconnectCode(update.lastDisconnect?.error) ?? null,
        });
        if (update.connection === 'open') {
          qr = undefined;
          attempts = 0;
          versionRetried = false;
          armOfflineWatch();
          enterRecovery({
            state: 'open',
            reason: null,
            code: null,
            attempt: 0,
            nextRetryAt: null,
          });
        }
        if (update.connection === 'close') {
          qr = undefined;
          receivedPendingNotifications = false;
          stopOfflineWatch();
          // Retain the handle until replacement/shutdown proves transport closure too.
          // Invalidating ownership prevents duplicate/late events from owning recovery.
          owner = undefined;
          interrupt('connection-closed');
          const code = disconnectCode(update.lastDisconnect?.error);
          const reason = disconnectReason(code);
          const delay = reconnectDelay(code, attempts);
          if (delay === undefined || code === undefined) {
            intervention(reason, code ?? null);
            if (code === CLIENT_VERSION_REJECTED) retryNewerVersion(announced);
          } else scheduleRetry(reason, code, delay);
        }
      });
      if (admitted && update.connection)
        logConnection(disconnectCode(update.lastDisconnect?.error) ?? null);
      if (admitted)
        observability.record('diagnostic', {
          label: 'connection',
          connection,
          recovery: recovery.state,
        });
    });
    current.ev.on('messaging-history.set', (history) =>
      persistAll(() => {
        for (const chat of history.chats) projectChat(chat);
        for (const contact of history.contacts)
          store.observeContact(contact, 'messaging-history.set');
        for (const mapping of history.lidPnMappings ?? [])
          store.observeMapping(
            mapping.pn,
            mapping.lid,
            'messaging-history.set',
          );
        for (const message of history.messages) store.observeMessage(message);
        store.event('history-chunk', {
          chats: history.chats.length,
          messages: history.messages.length,
          progress: history.progress ?? null,
          isLatest: history.isLatest ?? null,
          syncType: history.syncType ?? null,
        });
      }),
    );
    current.ev.on('messaging-history.status', (status) =>
      persist(() => {
        store.event('history-status', status);
        if (status.status === 'paused' || !status.explicit)
          issue('history-completion-not-explicit');
      }),
    );
    current.ev.on('chats.upsert', (chats) =>
      persistAll(() => {
        for (const chat of chats) projectChat(chat);
        store.event(
          'chats.upsert',
          chats.map((chat) => ({ id: chat.id })),
        );
      }),
    );
    current.ev.on('chats.update', (chats) =>
      persistAll(() => {
        for (const chat of chats) projectChat(chat);
        store.event('chats.update', chats);
      }),
    );
    current.ev.on('chats.delete', (jids) =>
      persistAll(() => {
        // Keep historical records, but signal that their current existence is no longer known.
        for (const jid of jids) store.observeChatDeletion(jid);
        store.event('chats.delete', jids);
      }),
    );
    current.ev.on('messages.upsert', (event) =>
      persistAll(() => {
        for (const message of event.messages)
          store.observeMessage(message, true, event.type);
        // A receipt absorbed into A cannot cover an untracked B later in this batch.
        for (const message of event.messages) {
          for (const receipt of message.userReceipt ?? [])
            observeOwnRead(message.key, receipt);
        }
        store.event('messages.upsert', {
          type: event.type,
          keys: event.messages.map((message) => message.key),
        });
      }),
    );
    current.ev.on('messages.update', (updates) => {
      persistAll(() => {
        for (const { key, update } of updates) {
          store.updateMessage({ key, update });
        }
        store.event(
          'messages.update',
          updates.map(({ key, update }) => ({
            key,
            status: update.status ?? null,
          })),
        );
      });
      if (owner !== token) return;
      for (const { key, update } of updates)
        if (update.status !== undefined) observeMessageKey(key, update.status);
    });
    current.ev.on('contacts.upsert', (contacts) =>
      persistAll(() => {
        for (const contact of contacts)
          store.observeContact(contact, 'contacts.upsert');
      }),
    );
    current.ev.on('contacts.update', (contacts) =>
      persistAll(() => {
        for (const contact of contacts)
          store.observeContact(contact, 'contacts.update');
      }),
    );
    current.ev.on('lid-mapping.update', (mapping) =>
      persistAll(() => {
        store.observeMapping(mapping.pn, mapping.lid, 'lid-mapping.update');
        store.event('lid-mapping', { pn: mapping.pn, lid: mapping.lid });
      }),
    );
    current.ev.on('message-receipt.update', (receipts) =>
      persistAll(() => {
        store.event('participant-receipts', receipts);
        for (const { key, receipt } of receipts) {
          observeOwnRead(key, receipt);
          store.observeGroupSendReceipt(key);
          observeMessageKey(key);
        }
      }),
    );
    function observeOwnRead(
      key: WAMessageKey,
      receipt: BaileysEventMap['message-receipt.update'][number]['receipt'],
    ): void {
      const read = ownRead(auth.state.creds.me, { key, receipt });
      if (read) store.observeOwnReadReceipt(read.key, read.readAt);
    }
    current.ev.on('messages.delete', (event) =>
      persist(() => store.deleteMessages(event)),
    );
  }
  /**
   * Adds the envelope's `linkedPeer` and, for the listings, `joined`, read in
   * the same synchronous step as the command's data.
   */
  function linkPeer(jid: string, state: ExecutionState, listing = true): void {
    const linkedPeer = store.linkedPeer(jid);
    const joined = listing ? store.joined(jid) : undefined;
    if (linkedPeer)
      state.envelope = { linkedPeer, ...(joined ? { joined } : {}) };
  }
  async function execute(
    command: Command,
    state: ExecutionState,
  ): Promise<unknown> {
    switch (command.command) {
      case 'observability':
        return processObservation.status();
      case 'backup': {
        if (stopped || backupWork)
          throw new CommandError(
            'PRECONDITION_FAILED',
            'Runtime is stopping or another backup is in progress',
          );
        backupWork = backupDatabase(store.db, command.path);
        try {
          return await backupWork;
        } finally {
          backupWork = undefined;
        }
      }
      case 'status':
        return {
          build: { fingerprint: buildFingerprint },
          observability: processObservation.status(),
          hasLinkedCredentials: hasLinkedCredentials(auth.state.creds),
          registered: auth.state.creds.registered,
          accountJid: auth.state.creds.me?.id ?? null,
          accountLid: auth.state.creds.me?.lid ?? null,
          allowedJid: allowedJid ?? null,
          networkEnabled: options.connect,
          qrAvailable: qr !== undefined,
          protocol: {
            unhandledStanzas: Object.fromEntries(unhandledStanzas),
            demandedAcks: Object.fromEntries(demandedAcks),
            offlinePending,
            offlineSyncStalled,
          },
          waVersion: waVersion
            ? {
                version: formatVersion(waVersion.version),
                source: waVersion.source,
              }
            : null,
          issueHistory: [...issues].map((code) => ({
            ...issueDetail(code),
            active: issueActive(code),
          })),
        };
      case 'chats':
        return store.chats(
          command.limit,
          command.offset,
          command,
          command.include,
        );
      case 'chat':
        linkPeer(command.jid, state, false);
        return store.chatView(command.jid);
      case 'contact':
        return store.contactView(command.jid);
      case 'contacts':
        return store.contactSearch(
          command.query,
          command.limit,
          command.offset,
        );
      case 'resolve': {
        const { phone } = command;
        const current = connected();
        let jid = `${phone.slice(1)}@s.whatsapp.net`;
        let status: RecipientCheck['status'] = 'unknown';
        let reason = 'missing-or-partial-response';
        try {
          const result = await current.onWhatsApp(phone);
          const entry = result?.length === 1 ? result[0] : undefined;
          // Exact PN, or the Brazilian ninth-digit spelling WhatsApp returned for this
          // exact query. Missing, other alternate, ambiguous, malformed or non-affirmative
          // responses confer no authority. The SDK drops negative answers, so a number
          // without WhatsApp arrives as an empty list.
          if (
            entry !== undefined &&
            entry.jid !== jid &&
            !sameBrazilMobile(phone, entry.jid)
          ) {
            reason = 'alternate-jid-not-accepted';
          } else if (entry?.exists === true) {
            status = 'confirmed';
            reason =
              entry.jid === jid
                ? 'whatsapp-confirmed'
                : 'whatsapp-confirmed-brazil-ninth-digit';
            jid = entry.jid;
          }
        } catch {
          reason = 'sdk-query-failed';
        }
        const check: RecipientCheck = {
          status,
          source: 'baileys.onWhatsApp',
          observedAt: Date.now(),
        };
        store.set('recipient-check', jid, check);
        // The other Brazilian spelling is never what WhatsApp just vouched for.
        for (const spelling of brazilMobileJids(phone))
          if (spelling !== jid)
            store.set('recipient-check', spelling, {
              ...check,
              status: 'unknown',
            });
        const contact = store.contactView(jid);
        const conflict = contact.mapping.status === 'conflict';
        return {
          phone,
          status: conflict ? 'unknown' : status,
          reason: conflict ? 'conflicting-pn-lid-associations' : reason,
          jid: status === 'confirmed' && !conflict ? jid : null,
          source: 'whatsapp',
          observedAt: check.observedAt,
          contact,
        };
      }
      case 'incoming':
        linkPeer(command.jid, state);
        return store.incomingView(command.jid, command.afterId, command.limit);
      case 'messages': {
        linkPeer(command.jid, state);
        const preview = { mediaPreview: command.include !== undefined };
        if (command.afterId === undefined)
          return store.messageViews(
            store.messages(command.jid, command.limit, command.offset),
            preview,
          );
        const { messages, truncated, afterStored } = store.messagesAfter(
          command.jid,
          command.afterId,
          command.limit,
        );
        return {
          jid: command.jid,
          after: command.afterId,
          afterStored,
          messages: store.messageViews(messages, preview),
          truncated,
          coverage: 'local',
        };
      }
      case 'search':
        return store.messageViews(
          store.search(
            command.query,
            command.limit,
            command.offset,
            command.jid,
          ),
        );
      case 'group': {
        const metadata = await connected().groupMetadata(command.jid);
        const self = [auth.state.creds.me?.id, auth.state.creds.me?.lid].filter(
          (id) => id !== undefined,
        );
        const onlyThisAccount =
          metadata.participants.length === 0
            ? null
            : metadata.participants.every((participant) =>
                [participant.id, participant.lid, participant.phoneNumber].some(
                  (id) => id && self.some((own) => areJidsSameUser(id, own)),
                ),
              );
        return {
          jid: metadata.id,
          subject: metadata.subject,
          participantCount: metadata.participants.length,
          onlyThisAccount,
        };
      }
      case 'events':
        return store.events(command.after, command);
      case 'request':
        return store.request(command.key) ?? null;
      case 'pair-qr': {
        if (!socket || !qr || hasLinkedCredentials(auth.state.creds))
          throw new CommandError(
            'PRECONDITION_FAILED',
            'Wait for qrAvailable on an unpaired connection',
          );
        const payload = qr;
        const imagePath = await savePairingQr(payload, store.directory);
        if (qr !== payload || hasLinkedCredentials(auth.state.creds))
          throw new CommandError(
            'PRECONDITION_FAILED',
            'QR changed during rendering; request a fresh pair-qr',
          );
        return { imagePath, sensitive: true, generatedAt: Date.now() };
      }
      case 'pair-code':
        if (!socket || !qr || hasLinkedCredentials(auth.state.creds))
          throw new CommandError(
            'PRECONDITION_FAILED',
            'Wait for qrAvailable on an unpaired connection',
          );
        return {
          code: await socket.requestPairingCode(command.phone),
          sensitive: true,
        };
      case 'resync':
        await connected().resyncAppState([...ALL_WA_PATCH_NAMES], false);
        store.event('resync-call-returned', { verification: 'unknown' });
        return { sdkReturned: true, verification: 'unknown' };
      case 'drop-connection':
        // Exercise the normal close/reconnect path without explicitly reopening the socket.
        await connected().ws.close();
        return { socketClosed: true, recovery: 'automatic-close-handler' };
      case 'reconnect':
        if (!options.connect)
          throw new CommandError(
            'PRECONDITION_FAILED',
            'Network access is disabled; restart without --offline (probe: use --connect)',
          );
        if (stopped)
          throw new CommandError('PRECONDITION_FAILED', 'Runtime is stopping');
        if (
          recovery.state === 'intervention-required' &&
          (recovery.reason === 'socket-creation-failed' ||
            recovery.reason === 'socket-end-failed')
        ) {
          throw new CommandError(
            'PRECONDITION_FAILED',
            'Socket creation/cleanup failed; investigate and restart the runtime',
          );
        }
        await reconnect();
        return { reconnecting: true };
      case 'send': {
        const quote = command.quote;
        return perform(
          state,
          store,
          command.key,
          {
            kind: 'send',
            jid: command.jid,
            text: command.text,
            ...(quote ? { quote } : {}),
          },
          () => validateTarget(command.jid, true),
          async (messageId, destination, record) => {
            if (!messageId) throw new Error('Missing persisted message ID');
            return connected().sendMessage(
              destination,
              { text: command.text, linkPreview: null },
              {
                messageId,
                ...(record.quote
                  ? { quoted: quotedMessage(record.quote) }
                  : {}),
                ...peerRecipient(record),
              },
            );
          },
          quote
            ? {
                ...sendPreparation,
                quote: () =>
                  prepareQuote(
                    store,
                    command.jid,
                    quote,
                    auth.state.creds.me?.id,
                  ),
              }
            : sendPreparation,
        );
      }
      case 'react': {
        const { jid } = command;
        const operation = {
          kind: 'react' as const,
          jid,
          target: command.target,
          ...('emoji' in command
            ? { emoji: command.emoji }
            : { remove: command.remove }),
        };
        const target = () => reactionTarget(store, jid, command.target);
        return perform(
          state,
          store,
          command.key,
          operation,
          () => validateTarget(jid, true),
          async (messageId, destination, record) => {
            if (!messageId) throw new Error('Missing persisted message ID');
            if (!record.target) throw new Error('Missing persisted target');
            return connected().sendMessage(
              destination,
              {
                react: {
                  // WhatsApp's removal is an empty text.
                  text: 'emoji' in command ? command.emoji : '',
                  key: reactionKey(record.target),
                },
              },
              { messageId },
            );
          },
          {
            ...sendPreparation,
            target,
            ...(jid.endsWith('@g.us')
              ? {
                  prepare: async () => {
                    target();
                    await checkReactionGroup(connected(), jid);
                    return operation;
                  },
                }
              : {}),
          },
        );
      }
      case 'send-contact': {
        const card = contactCard(command.name, command.phone);
        return perform(
          state,
          store,
          command.key,
          {
            kind: 'send-contact',
            jid: command.jid,
            name: command.name,
            phone: command.phone,
            vcard: card.vcard,
          },
          () => validateTarget(command.jid, true),
          async (messageId, destination, record) => {
            if (!messageId) throw new Error('Missing persisted message ID');
            return connected().sendMessage(
              destination,
              { contacts: { displayName: card.displayName, contacts: [card] } },
              { messageId, ...peerRecipient(record) },
            );
          },
          sendPreparation,
        );
      }
      case 'send-file': {
        let prepared: Buffer | undefined;
        const placeholder = {
          kind: 'send-file' as const,
          jid: command.jid,
          path: command.path,
          mime: command.mime,
          caption: command.caption,
          bytes: 0,
          sha256: '',
        };
        return perform(
          state,
          store,
          command.key,
          placeholder,
          () => validateTarget(command.jid, true),
          async (messageId, destination, record) => {
            if (!messageId) throw new Error('Missing persisted message ID');
            if (!prepared) throw new Error('Missing prepared file buffer');
            return connected().sendMessage(
              destination,
              {
                document: prepared,
                mimetype: command.mime,
                fileName: basename(command.path),
                caption: command.caption,
              },
              { messageId, ...peerRecipient(record) },
            );
          },
          {
            ...sendPreparation,
            prepare: async () => {
              const { buffer, bytes, sha256 } = await prepareFile(command.path);
              prepared = buffer;
              return { ...placeholder, bytes, sha256 };
            },
          },
        );
      }
      case 'download': {
        if (!options.connect)
          throw new CommandError(
            'PRECONDITION_FAILED',
            'Media download requires network access; restart without --offline',
          );
        const message = store.mediaMessage({
          ...command,
          id: command.messageId,
        });
        let media: ReturnType<typeof assertMediaContent>;
        try {
          const content = normalizeMessageContent(message.message);
          // downloadMediaMessage takes a video note; the SDK's check omits it.
          media = content?.ptvMessage ?? assertMediaContent(content);
        } catch {
          throw new CommandError(
            'PRECONDITION_FAILED',
            'Message has no downloadable media',
          );
        }
        if (toNumber(media.fileLength ?? 0) > MAX_FILE_BYTES)
          throw new CommandError(
            'PRECONDITION_FAILED',
            'Media exceeds the 64 MiB limit',
          );
        const open = (
          reupload: boolean,
          cancel: AbortSignal,
          onEnd?: () => void,
        ) =>
          MediaStream.open(message, {
            data: {
              mimetype: media.mimetype ?? null,
              bytes:
                media.fileLength == null ? null : toNumber(media.fileLength),
            },
            logger,
            cancel,
            ...(reupload
              ? {
                  reupload: async (item) =>
                    connected().updateMediaMessage(item),
                }
              : {}),
            ...(onEnd ? { onEnd } : {}),
          });
        if (!('stream' in command))
          return saveMedia(command.path, async () =>
            (await open(true, mediaStop.signal)).chunks(),
          );
        if (isViewOnce(message.message))
          throw new CommandError(
            'PRECONDITION_FAILED',
            'This message can be seen once, on the phone only',
            { details: { reason: 'view-once' } },
          );
        if (mediaStreams >= MAX_MEDIA_STREAMS)
          throw new CommandError(
            'PRECONDITION_FAILED',
            `Already streaming ${MAX_MEDIA_STREAMS} files; try again when one ends`,
            { details: { reason: 'too-many-media-streams' } },
          );
        mediaStreams++;
        return open(
          command.reupload === true,
          state.cancel
            ? AbortSignal.any([state.cancel, mediaStop.signal])
            : mediaStop.signal,
          () => mediaStreams--,
        );
      }
      case 'archive':
      case 'mark-read': {
        const guard = command.ifLatestIncoming;
        const operation = {
          kind: command.command,
          jid: command.jid,
          value: command.value,
          ...(guard === undefined ? {} : { ifLatestIncoming: guard }),
        };
        // read/unread cite WhatsApp Web's range, or it discards the mark
        // (docs/decisions.md). Archive keeps the newest-second boundary.
        const messageRange = (jid: string) =>
          (command.command === 'mark-read' ? store.chatReadRange(jid) : null) ??
          store.chatArchiveRange(jid);
        const request = await perform(
          state,
          store,
          command.key,
          operation,
          // Runs for a new key only, synchronously before the intent is persisted
          // and the patch is built: nothing can be stored between check and use.
          () => {
            validateTarget(command.jid);
            if (guard !== undefined) {
              const latestIncoming = store.latestIncoming(command.jid);
              const newer = (latestIncoming?.id ?? null) !== guard;
              // Content still pending anywhere in the chat could be a reply the
              // caller has not read, even before the one it names.
              const unavailable = store.unavailableIncoming(command.jid);
              if (newer || unavailable.messages.length > 0) {
                const listed = store.newerIncoming(command.jid, guard);
                throw new CommandError(
                  'PRECONDITION_FAILED',
                  newer
                    ? 'Incoming messages were stored after the one this command names (stored order, not timestamp order); nothing was changed. Read them with details.next, then retry as details.retry'
                    : 'An incoming message in this chat has no readable content yet; nothing was changed. Wait for its content, then retry as details.retry',
                  {
                    details: {
                      precondition: 'if-latest-incoming',
                      reason: newer ? 'newer-incoming' : 'unavailable-incoming',
                      expected: guard,
                      expectedStored: listed.expectedStored,
                      latestIncoming,
                      newerIncoming: listed.messages,
                      truncated: listed.truncated,
                      unavailableIncoming: unavailable.messages,
                      unavailableTruncated: unavailable.truncated,
                      coverage: 'local',
                      // The key is unused, so the same key retries; <last-listed-id> is the last ID
                      // that next (paged while truncated) printed. With no incoming message, none.
                      ...(newer
                        ? {
                            next: `incoming --jid ${shellArg(command.jid)} --after ${shellArg(guard ?? 'none')}`,
                          }
                        : {}),
                      retry: `${mutationAction(command.command, command.value)} --jid ${shellArg(command.jid)} --key${command.key.startsWith('-') ? '=' : ' '}${shellArg(command.key)} --if-latest-incoming ${
                        latestIncoming === null
                          ? 'none'
                          : newer
                            ? '<last-listed-id>'
                            : shellArg(guard ?? 'none')
                      }`,
                    },
                  },
                );
              }
            }
            const half = store.activeHalf(command.jid);
            const last = store.chatMutationMessages(half)[0];
            if (!last || toNumber(last.messageTimestamp ?? 0) === 0)
              throw new CommandError(
                'PRECONDITION_FAILED',
                'A stored last message with timestamp is required',
                { details: { reason: 'no-timestamped-message' } },
              );
            // Refuses a group range with an incoming message of unknown author.
            messageRange(half);
          },
          async (_messageId, half) => {
            const lastMessages = messageRange(half);
            if (owner && command.command === 'mark-read' && command.value)
              persistAs(owner, () =>
                store.trackReadRange(command.key, half, {
                  lastMessageTimestamp: lastMessages.lastMessageTimestamp,
                  ids: (lastMessages.messages ?? []).flatMap(
                    ({ key }) => key?.id ?? [],
                  ),
                }),
              );
            const modification =
              command.command === 'archive'
                ? { archive: command.value, lastMessages }
                : { markRead: command.value, lastMessages };
            await sendChatPatch(
              command.key,
              chatModificationToAppPatch(modification, half),
            );
          },
          {
            ...sendPreparation,
            patchJid: () => store.activeHalf(command.jid),
          },
        );
        const localChat = store.chatView(command.jid);
        const field = command.command === 'archive' ? 'archived' : 'unread';
        const pending = localChat?.pending[field];
        const basis =
          field === 'archived'
            ? localChat?.archivedBasis
            : localChat?.unreadBasis;
        const guardFeedback = () => {
          if (guard === undefined) return {};
          if ((localChat?.latestIncoming?.id ?? null) === guard)
            return { latestIncomingChanged: false };
          const listed = store.newerIncoming(command.jid, guard);
          return {
            latestIncomingChanged: true,
            newerIncoming: listed.messages,
            truncated: listed.truncated,
          };
        };
        return {
          request,
          feedback: {
            // The SDK may resync over the network before sending the patch built
            // at the check; report a reply stored since, without claiming its effect.
            ...guardFeedback(),
            serverResponse: request.appStateResponse?.status ?? 'unknown',
            stateObservation: pending
              ? pending.key === request.key
                ? 'pending'
                : 'superseded'
              : basis
                ? basis.key === request.key
                  ? 'accepted'
                  : 'superseded'
                : typeof localChat?.[field] === 'boolean'
                  ? 'available'
                  : 'unknown',
          },
          localChat,
        };
      }
      case 'stop':
        return { stopping: true };
    }
  }
  function observeMessageKey(
    key: {
      id?: string | null;
      remoteJid?: string | null;
      fromMe?: boolean | null;
      participant?: string | null;
    },
    status?: number | null,
  ): void {
    if (!observability.enabled) return;
    observability.record('diagnostic', {
      label: 'receipt',
      message: observability.opaque('message', key.id ?? ''),
      destination: observability.opaque('resource', key.remoteJid ?? ''),
      participant: observability.opaque('resource', key.participant ?? ''),
      fromMe: key.fromMe ?? undefined,
      // The SDK's status is evidence only; participant receipt events remain separate and unclassified.
      acceptance: status === 2 ? 'server-ack' : undefined,
      delivery: status === 3 ? 'delivered' : undefined,
      read: status === 4 ? 'read' : undefined,
      errorObserved: status === 0 ? true : undefined,
    });
  }
  function fatal(): never {
    observability.record('diagnostic', {
      label: 'fatal',
      code: 'LOCAL_STATE',
      build: buildFingerprint,
    });
    writeDiagnostic({ error: 'Fatal persistence failure' });
    // Do not keep operating with failed credential/event persistence.
    process.exit(1);
  }
  function reconnect(manual = true): Promise<void> {
    if (replacing) return replacing;
    cancelRecoveryTimers();
    const previous = socket;
    const previousClosed = socketClosed;
    socket = undefined;
    socketClosed = undefined;
    owner = undefined;
    qr = undefined;
    receivedPendingNotifications = false;
    connection = 'connecting';
    settleAckWaits();
    if (manual) {
      attempts = 0;
      versionRetried = false;
      enterRecovery({
        state: 'connecting',
        reason: 'manual-reconnect',
        code: null,
        attempt: 0,
        nextRetryAt: null,
      });
      interrupt('manual-reconnect');
    }
    replacing = (async () => {
      try {
        // end() removes transport listeners synchronously, so subscribe after invoking it.
        const sdkEnd = previous?.end(new Error('Reconnect requested'));
        await Promise.all([
          sdkEnd,
          previousClosed,
          previous && transportClosed(previous.ws),
        ]);
      } catch {
        socket = previous; // Retain the handle for shutdown, but never authorize another connection.
        socketClosed = previousClosed;
        if (!stopped) intervention('socket-end-failed', null);
        throw new Error(
          'Socket cleanup failed; investigate and restart the runtime',
        );
      }
      if (!stopped) open();
    })().finally(() => {
      replacing = undefined;
    });
    return replacing;
  }
  function shutdown(): Promise<void> {
    if (ending) return ending;
    stopped = true;
    mediaStop.abort(
      new CommandError('PRECONDITION_FAILED', 'Daemon is stopping'),
    );
    processObservation.stop();
    cancelRecoveryTimers();
    enterRecovery({
      state: 'stopping',
      reason: null,
      code: null,
      attempt: 0,
      nextRetryAt: null,
    });
    qr = undefined;
    receivedPendingNotifications = false;
    if (started && options.connect) interrupt('runtime-stop');
    settleAckWaits();
    const current = socket;
    const currentClosed = socketClosed;
    socket = undefined;
    socketClosed = undefined;
    owner = undefined;
    ending = (async () => {
      const sdkEnd = current?.end(new Error('Runtime stopped'));
      await Promise.all([
        sdkEnd,
        currentClosed,
        current && transportClosed(current.ws),
      ]);
      await replacing;
    })();
    return ending;
  }
  return {
    directory: store.directory,
    build: buildFingerprint,
    observability,
    /**
     * `envelope`, when given, receives response envelope fields beside `data`
     * (currently `linkedPeer` for chat, messages and incoming).
     */
    async execute(
      command: Command,
      context: ObsFields = {},
      envelope?: Record<string, unknown>,
      cancel?: AbortSignal,
    ) {
      processObservation.reconcile();
      const state: ExecutionState = { invoked: false, replay: false, cancel };
      if (command.command === 'observability') return execute(command, state);
      const started = performance.now();
      const fields = commandFields(observability, command);
      let result: unknown;
      let code = 'OK';
      const sending =
        command.command === 'send' ||
        command.command === 'send-file' ||
        command.command === 'send-contact' ||
        command.command === 'react';
      try {
        result = await execute(command, state);
        // A concurrent same-key call may already be waiting on this record.
        // perform() commits its final state outside persist(), so wake waiters here.
        if (sending) settleAckWaits();
        if (sending && command.waitAckMs && result)
          result = await waitForAck(command.key, command.waitAckMs);
        if (envelope && state.envelope) Object.assign(envelope, state.envelope);
        return result;
      } catch (error) {
        code = errorResponse(error).code;
        throw error;
      } finally {
        observability.record('execution', {
          ...fields,
          ...context,
          ...resultFields(result, observability),
          ...('key' in command && command.command !== 'request'
            ? { invoked: state.invoked, replay: state.replay }
            : {}),
          durationMs: performance.now() - started,
          code,
          ok: code === 'OK',
          connection,
          recovery: recovery.state,
          build: buildFingerprint,
          coverage: 'partial',
          appState: 'unknown',
        });
      }
    },
    start() {
      if (started || stopped) return;
      started = true;
      observability.record('lifecycle', {
        label: 'startup',
        build: buildFingerprint,
        connection,
        recovery: recovery.state,
      });
      if (options.connect) {
        interrupt('runtime-start');
        enterRecovery({
          state: 'connecting',
          reason: 'startup',
          code: null,
          attempt: 0,
          nextRetryAt: null,
        });
        if (!options.resolveVersion) open();
        // Stop and an explicit reconnect during the lookup keep precedence; open() refuses a second socket.
        else
          void refreshVersion().then(() => {
            if (!stopped && !replacing && recovery.reason === 'startup') open();
          });
      }
    },
    snapshot() {
      return {
        connection,
        recovery: { ...recovery },
        receiveContinuity: {
          status: 'unproven' as const,
          lastInterruption: lastInterruption && { ...lastInterruption },
        },
        source: 'local' as const,
        coverage: 'partial' as const,
        appState: 'unknown' as const,
        receivedPendingNotifications,
        issues: [...issues],
        activeIssues: [...issues].filter(issueActive).map(issueDetail),
      };
    },
    /**
     * Refuse a request meant for another account before any read, persist or
     * SDK call. Compares only the PN user part of the linked account's own JID.
     */
    checkAccount(expected: string): void {
      if (!hasLinkedCredentials(auth.state.creds))
        throw new CommandError(
          'ACCOUNT_MISMATCH',
          'No WhatsApp account is linked in this data directory; nothing was done',
        );
      if (accountUser(auth.state.creds.me?.id) !== expected)
        throw new CommandError(
          'ACCOUNT_MISMATCH',
          'The linked WhatsApp account is not the expected account; nothing was done',
        );
    },
    stop: shutdown,
    close() {
      closing ??= (async () => {
        await shutdown();
        // SQLite's native backup is asynchronous and still owns the source handle.
        // A disconnected/timed-out client never cancels it or releases ownership early.
        await backupWork?.catch(() => {});
        auth.save({});
        observability.record('lifecycle', {
          label: 'shutdown',
          build: buildFingerprint,
          connection,
          recovery: recovery.state,
        });
        await observability.close();
        store.close();
      })();
      return closing;
    },
  };
}

/** One shell word: plain IDs and JIDs stay bare, anything else is single-quoted. */
function shellArg(value: string): string {
  return /^[\w@.:+-]+$/.test(value)
    ? value
    : `'${value.replaceAll("'", `'\\''`)}'`;
}

/** The CLI action that sends this chat mutation, for command templates in refusals. */
function mutationAction(kind: 'archive' | 'mark-read', value: boolean): string {
  if (kind === 'archive') return value ? 'archive' : 'unarchive';
  return value ? 'read' : 'unread';
}

type IssueRecord = { count: number; firstAt: number | null; lastAt: number };

/** Malformed or unfamiliar entries are treated as untimed history rather than guessed. */
function readIssueLog(value: unknown): Map<string, IssueRecord> {
  const log = new Map<string, IssueRecord>();
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    return log;
  const time = (value: unknown): value is number =>
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
  for (const [code, entry] of Object.entries(value)) {
    if (entry === null || typeof entry !== 'object') continue;
    const { count, firstAt, lastAt } = entry as Record<string, unknown>;
    if (
      typeof count === 'number' &&
      Number.isSafeInteger(count) &&
      count > 0 &&
      time(lastAt) &&
      (firstAt === null || (time(firstAt) && firstAt <= lastAt))
    )
      log.set(code, { count, firstAt, lastAt });
  }
  return log;
}

function transportClosed(ws: WASocket['ws']): Promise<void> {
  if (ws.isClosed) return Promise.resolve();
  return new Promise<void>((resolve) => {
    ws.once('close', resolve);
  });
}

function disconnectCode(error: unknown): number | undefined {
  if (!error || typeof error !== 'object' || !('output' in error))
    return undefined;
  const output = object(error.output);
  return typeof output.statusCode === 'number' &&
    Number.isSafeInteger(output.statusCode)
    ? output.statusCode
    : undefined;
}
