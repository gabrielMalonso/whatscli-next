import makeWASocket, { ALL_WA_PATCH_NAMES } from 'baileys';
import type { AuthenticationCreds, BinaryNode, WASocket } from 'baileys';
import { hasLinkedCredentials, sqliteAuth } from './auth.js';
import { groupView } from './group-view.js';
import {
  CLIENT_VERSION_REJECTED,
  disconnectCode,
  disconnectReason,
  HANDSHAKE_TIMEOUT_MS,
  issueOrigin,
  reconnectDelay,
  retryDelay,
  transportClosed,
} from './health.js';
import { writeDiagnostic } from './diagnostics.js';
import type { LogValue } from './diagnostics.js';
import type {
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
  recipientJid,
  sameBrazilMobile,
} from './identity.js';
import type { RecipientCheck } from './identity.js';
import { ReadReceiptsSetting } from './read-receipts-setting.js';
import { appStateEvidence } from './runtime-app-state.js';
import { recordChatEvents } from './runtime-chat-events.js';
import { chatWrites } from './runtime-writes.js';
import { ackWaits } from './runtime-ack-waits.js';
import { eventWaits } from './runtime-event-waits.js';
import { issueHistory } from './runtime-issues.js';
import { sdkLogger } from './runtime-sdk-log.js';
import { watchSilence } from './silence.js';
import { Observability } from './observability.js';
import type { ObsFields } from './observability.js';
import {
  commandFields,
  resultFields,
  timing,
} from './observability-context.js';
import { observeProcess } from './observability-runtime.js';
import { CommandError, errorResponse } from './errors.js';
import { createBackup } from './backup.js';
import type { KeeperIO } from './media-keeper.js';
import { MediaService } from './media-service.js';
import { showPairingQr, unlinkDevice } from './pairing.js';
import { decodeAuth, encode, Store } from './store.js';
import { FOLLOWS_PLAYS } from './voice-plays.js';
import { formatVersion, sameVersion } from './wa-version.js';
import type { VersionResolution, VersionResolver } from './wa-version.js';
import { tagOf } from './frame-census.js';
import {
  awaitedReply,
  demandedAckClass,
  handlesTag,
  OFFLINE_SYNC_STALL_MS,
  offlinePreviewCount,
} from './protocol-signals.js';
import type { FrameSink } from './frame-census.js';
import { ackWaitOf } from './protocol.js';
import type { Command } from './protocol.js';

// pnpm build stamps this literal into the emitted runtime, never a separate mutable sidecar.
// Plain tsc/source execution stays unknown; status does no disk or Git inspection.
const buildFingerprint: string | null = /* @build-fingerprint */ null;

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
  /** Downloads and keeps the account's media by itself. The daemon does; embedders and tests ask. */
  keepMedia?: boolean | Partial<KeeperIO>;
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
  /** Rolled back whole on a failure; no details, never blocks the start, retried on the next one. */
  const repair = (failed: string, work: () => void) => {
    try {
      work();
    } catch {
      store.event(failed, {});
    }
  };
  repair('accepted-archives-repair-failed', () =>
    store.repairAcceptedArchives(),
  );
  const auth = sqliteAuth(store);
  store.voicePlays.device = () => auth.state.creds.me?.id;
  repair('own-read-receipts-repair-failed', () =>
    store.repairOwnReadReceipts(auth.state.creds.me),
  );
  repair('envelope-arrivals-repair-failed', () =>
    store.repairEnvelopeArrivals(),
  );
  repair('accepted-reads-repair-failed', () =>
    store.cliReads.repairAcceptedReads(),
  );
  repair('unread-bases-seed-failed', () => {
    store.unreadNumber.seed();
    // After the seed, which reads activity as a chat's newest known message: a
    // send there only makes a lower bound weaker, as when it seeds again.
    store.ownSendActivity.fill();
  });
  const observability = new Observability(store.directory, 'runtime');
  const processObservation = observeProcess(observability);
  type ExecutionState = {
    invoked: boolean;
    replay: boolean;
    envelope?: Record<string, unknown>;
    /** Ends a streamed answer whose client left. */
    cancel?: AbortSignal | undefined;
  };
  let socket: WASocket | undefined;
  let socketClosed: Promise<void> | undefined;
  let connection = 'offline';
  let receivedPendingNotifications = false;
  let attempts = 0;
  let stopped = false;
  const media = new MediaService(store, {
    network: options.connect,
    ready: () =>
      !stopped &&
      connection === 'open' &&
      !isClosing() &&
      receivedPendingNotifications,
    connected,
    me: () => auth.state.creds.me,
    keep: Boolean(options.keepMedia),
    io: typeof options.keepMedia === 'object' ? options.keepMedia : undefined,
  });
  const readReceipts = new ReadReceiptsSetting(() =>
    note('read-receipts-setting', {}),
  );
  let started = false;
  let owner: object | undefined;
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
  const { settleAckWaits, waitForAck } = ackWaits({
    store,
    clock,
    interrupted: () => stopped || connection !== 'open',
  });
  const journal = eventWaits({ store, clock });
  const { issues, issue, issueActive, issueDetail } = issueHistory({
    store,
    clock,
    fatal,
    connection: () => ({
      recovery,
      interventionOrigin,
      offlineSyncStalled,
      stallOrigin,
    }),
  });
  const { logger, census } = sdkLogger({
    issue,
    observability,
    stopped: () => stopped,
    frames: options.frameCensus,
  });
  /** What the SDK does not tell of, so that who follows the journal hears it too. */
  function note(kind: string, value: object): void {
    if (stopped) return;
    try {
      store.event(kind, value);
    } catch {
      fatal();
    }
  }
  function noteConnection(disconnectCode: number | null, reason?: string) {
    note('connection', {
      ...FOLLOWS_PLAYS,
      connection,
      receivedPendingNotifications,
      disconnectCode,
      ...(reason ? { reason } : {}),
    });
  }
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
    noteConnection(null, 'handshake-timeout');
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
  /**
   * Refuse a request meant for another account before any read, persist or
   * SDK call. Compares only the PN user part of the linked account's own JID.
   */
  function checkAccount(expected: string): void {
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
  }
  /** The SDK writes nothing any more, and tells it only when the closing ends, up to 30 s later. */
  const isClosing = () => connection === 'open' && !!socket?.ws?.isClosing;
  function connected(): WASocket {
    if (stopped || !socket || connection !== 'open' || isClosing())
      throw new CommandError(
        'PRECONDITION_FAILED',
        'WhatsApp connection is not open; nothing was sent or changed. Check status for recovery and retry once connection is open',
        {
          details: {
            reason: 'connection-not-open',
            connection: isClosing() ? 'close' : connection,
            recovery: recovery.state,
            next: 'status',
          },
        },
      );
    return socket;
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
    media.wake();
    changes.wake();
  }
  const { observeAppState, sendChatPatch, sendChanges, withDeletionAuthors } =
    appStateEvidence({ store, persistAs, connected, owner: () => owner });
  const { write, changes, groupForSend } = chatWrites({
    store,
    clock,
    allowedJid,
    requireAllowedJid: options.requireAllowedJid,
    me: () => auth.state.creds.me,
    connected,
    owner: () => owner,
    persistAs,
    sendChatPatch,
    sendChanges,
    link: () =>
      owner && connection === 'open' && !isClosing() && !stopped
        ? {
            token: owner,
            settled: receivedPendingNotifications,
            closedAt: lastInterruption?.at ?? 0,
          }
        : undefined,
    comesBack: () =>
      (isClosing() ||
        ['connecting', 'waiting-retry'].includes(recovery.state)) &&
      !stopped,
    fatal,
    media,
  });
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
          creds: decodeAuth<AuthenticationCreds>(encode(auth.state.creds)),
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
        cachedGroupMetadata: async (jid) => groupForSend(socket, jid),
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
          const name = tagOf(tag);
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
      readReceipts.follow(current, () => owner === token);
      watchSilence(current, clock, () => owner === token);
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
    recordChatEvents(current, {
      store,
      persist,
      issue,
      isOwner: () => owner === token,
      me: () => auth.state.creds.me,
      observability,
      media,
      withDeletionAuthors: (event) => withDeletionAuthors(token, event),
    });
    current.ev.on('creds.update', (update) =>
      persist(() => {
        // Keep explicit undefined clears while detaching every mutable field from the SDK.
        auth.save({
          ...update,
          ...decodeAuth<Partial<AuthenticationCreds>>(encode(update)),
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
        noteConnection(disconnectCode(update.lastDisconnect?.error) ?? null);
        if (update.connection === 'open') {
          qr = undefined;
          attempts = 0;
          versionRetried = false;
          armOfflineWatch();
          void readReceipts.ask(current);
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
        backupWork = media.backup(command, backupDatabase);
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
          readReceipts: readReceipts.value,
          media: media.summary(),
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
        const { include = [] } = command;
        const views = (messages: Parameters<Store['messageViews']>[0]) => {
          const rows = store.messageViews(messages, {
            mediaPreview: include.includes('media-preview'),
          });
          media.pictures.meet(rows.map(({ participant }) => participant));
          return include.includes('receipt-people')
            ? store.messageReceipts.withPeople(rows)
            : rows;
        };
        if (command.has !== undefined || command.beforeId !== undefined) {
          const { messages, next } = store.messagesBefore(
            command.jid,
            command.beforeId ?? null,
            command.limit,
            command.has,
          );
          return {
            jid: command.jid,
            messages: views(messages),
            truncated: next !== null,
            next,
            coverage: 'local',
          };
        }
        if (command.afterId === undefined)
          return views(
            store.messages(command.jid, command.limit, command.offset),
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
          messages: views(messages),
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
      case 'starred':
        return store.messageViews(
          store.stars.list(command.limit, command.offset, command.jid),
        );
      case 'pinned-messages':
        return store.messageViews(store.messagePins.list(command.jid));
      case 'group': {
        const { me } = auth.state.creds;
        const view = await groupView(connected(), store, me, command);
        media.pictures.meet(
          (view.members ?? []).flatMap(({ jid, pn }) => [jid, pn]),
        );
        return view;
      }
      case 'profile-pictures':
        return media.pictures.ask(command.jids);
      case 'events':
        return journal.answer(command, state);
      case 'request':
        return store.request(command.key) ?? null;
      case 'pair-qr':
        return showPairingQr(
          () =>
            socket && !hasLinkedCredentials(auth.state.creds) ? qr : undefined,
          store.directory,
          command.inline === true,
        );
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
      case 'unlink': {
        checkAccount(command.phone);
        const isOut = () => recovery.reason === 'logged-out';
        if (isOut()) return { unlinked: true, alreadyUnlinked: true };
        const jid = auth.state.creds.me!.id;
        await unlinkDevice(connected(), jid, socketClosed!, isOut);
        return { unlinked: true };
      }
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
          throw new CommandError('PRECONDITION_FAILED', 'Runtime is stopping', {
            details: { reason: 'runtime-stopping' },
          });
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
      case 'download':
        return media.download(command, state.cancel);
      case 'stickers':
        return media.stickers(command);
      case 'media':
        return media.command(command);
      case 'send':
      case 'react':
      case 'delete':
      case 'edit':
      case 'pin':
      case 'star':
      case 'favorite-sticker':
      case 'pin-message':
      case 'send-contact':
      case 'send-file':
      case 'send-media':
      case 'send-sticker':
      case 'forward':
      case 'archive':
      case 'mark-read':
        return write(command, state);
      case 'stop':
        return { stopping: true };
    }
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
      noteConnection(null, 'manual-reconnect');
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
    media.stop();
    changes.stop();
    journal.stop();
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
    /** `envelope`, when given, receives envelope fields beside `data`. */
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
      try {
        result = await execute(command, state);
        // A concurrent same-key call may already be waiting on this record.
        // perform() commits its final state outside persist(), so wake waiters here.
        if ('key' in command) {
          settleAckWaits();
          const wait = ackWaitOf(command);
          if (wait && result) result = await waitForAck(command.key, wait);
        }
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
          ...timing(started, state.envelope?.waitedMs),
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
      media.start();
      changes.wake();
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
    checkAccount,
    stop: shutdown,
    close() {
      closing ??= (async () => {
        await shutdown();
        // SQLite's native backup is asynchronous and still owns the source handle.
        // A disconnected/timed-out client never cancels it or releases ownership early.
        await backupWork?.catch(() => {});
        await media.close();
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
