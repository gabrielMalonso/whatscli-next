# Runtime and recovery

Use `status` to inspect the responding daemon. Each data directory belongs to one runtime. Never start a second connection against an active session.

## Inspect the connection

```sh
node dist/src/cli.js status
```

To inspect events or request recovery:

```sh
node dist/src/cli.js events --after 0
node dist/src/cli.js events --tail 20
node dist/src/cli.js events --tail 5 --kind connection
node dist/src/cli.js reconnect
node dist/src/cli.js resync
```

Events are paginated by sequence, with up to 100 events per request, and are always returned in ascending `sequence` order:

- `--after SEQUENCE` (default `0`) returns the first 100 events after that sequence. Continue from the last returned `sequence`.
- `--tail N` (1 to 100) returns the latest N events instead of the first page. They are still emitted oldest first, so the last entry is the newest. Combined with `--after`, it returns the latest N events after that sequence.
- `--kind KIND` keeps only events of one kind, such as `connection`, `history-status`, `messages.upsert` or `app-state.chat-action`. It combines with `--after` and `--tail`.

Invalid values fail with `INVALID_ARGUMENT` before contacting the daemon. Use these options instead of opening the SQLite database directly; only the runtime reads and writes it.

The diagnostic `drop-connection` command closes only this daemon's WebSocket and lets its normal reconnect handler recover.

A successful `resync` does not prove that the app state is complete. The SDK can log and skip failed collections.

## Recovery states

`status` and successful daemon/probe responses include `recovery` and `receiveContinuity` in the existing response envelope. `receiveContinuity` has the same structure in full and compact output. Compact output omits a steady `recovery` (open or offline, no retry pending); see [compact envelope defaults](../user/output.md#compact-envelope-defaults). Read it with a default: an absent `recovery` in compact output means the steady state, not an unknown one.

The existing `connection` field retains its coarse connection status. Use `recovery.state` (or its documented compact absence) to determine the current runtime state and next action.

| `recovery.state`        | Meaning and next step                                                                                                |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `offline`               | Intentionally offline. Local queries work. To enable network access, stop normally and restart without `--offline`.  |
| `connecting`            | Initial connection, retry, or replacement/cleanup in progress. Wait for the outcome; a stalled handshake times out.  |
| `open`                  | The SDK reported an open connection. Check independent observations and receipts for receiving or delivery evidence. |
| `waiting-retry`         | A retry is scheduled at `nextRetryAt`. Allow automatic recovery to proceed.                                          |
| `intervention-required` | Automatic recovery stopped. Investigate `reason` and `code` before reconnecting or restarting.                       |
| `stopping`              | Cleanup is in progress. Wait for successful shutdown and process exit before starting new code.                      |

### Recovery fields

In full output, and whenever compact output keeps it, `recovery` includes:

- `reason` and `code` — the current recovery reason and code, or null when unknown or inapplicable.
- `attempt` — the automatic retry count since the last open or manual reconnect.
- `nextRetryAt` — the scheduled retry time, or null when not waiting.
- `since` — when the runtime entered the current recovery state.

For `attempt`:

- While waiting, it identifies the upcoming retry.
- While connecting, it identifies the retry in progress.
- Initial and manual connection attempts use zero.

`nextRetryAt` is a local Unix timestamp in milliseconds and is present only while waiting.

`since` is a local Unix timestamp in milliseconds. It changes on every recovery transition, including each new retry attempt and a manual reconnect, so a stale `since` shows how long the runtime has been in one state.

An open connection resets current recovery state. The `issues` field retains historical entries, including possible `connection-stopped-review-required` entries from earlier failures. `activeIssues` lists the codes that are active as defined in issue activity (some stay active for the whole daemon process, so an active code does not prove a current failure), with their counts and observation times; see [issue history and activity](../user/output.md#issue-history-and-activity).

## Automatic retries

For pinned rc14, these disconnect codes trigger automatic retries:

| Code | Meaning                      |
| ---- | ---------------------------- |
| 408  | Lost or timed-out connection |
| 428  | Closed connection            |
| 503  | Service unavailable          |
| 515  | Restart required             |

Retry delays are 1, 2, 4, 8, 16, then 30 seconds, capped at 30 seconds without an attempt limit.

### Handshake timeout

Every new socket (startup, automatic retry, or manual reconnect) must report open, close, or a pairing QR within 4 minutes. The bound sits above the SDK's own worst case before open (connect timeout plus post-login queries that still end in open), so a slow login is never cut short. Otherwise the runtime ends that socket and handles it like an observed close with reason `handshake-timeout` and code null: `attempt` increases and the next retry uses the same backoff. This prevents a socket that never reports an outcome from leaving recovery in `connecting` indefinitely.

Open, close, a pairing QR, stop, manual reconnect, and a disconnect requiring intervention cancel the timeout. It applies only to the socket that started it; it never ends a replacement. Waiting for a QR scan or pairing code is not bounded by this timeout. Cleanup of a previous socket during replacement is also not bounded.

Code 515 can complete the SDK's pairing restart. It also waits at least one second to prevent repeated-restart spin.

Automatic retries do not reset credentials or request new pairing.

### Disconnects requiring intervention

These codes stop automatic retries:

| Code | Reported reason           |
| ---- | ------------------------- |
| 401  | `logged-out`              |
| 403  | `forbidden`               |
| 411  | `multidevice-mismatch`    |
| 440  | `session-replaced`        |
| 500  | `bad-session`             |
| 405  | `client-version-rejected` |

Unknown or missing codes report `unknown-disconnect` and stop retries. The runtime does not assume an unknown disconnect is transient.

### Announced WhatsApp Web version

WhatsApp refuses a client whose announced WhatsApp Web version is below its current minimum, with code 405, before it checks the linked device. A 405 therefore does not mean the account was unlinked. The SDK's bundled version goes stale whenever WhatsApp raises that minimum.

The daemon looks up the current version from `https://web.whatsapp.com/sw.js` (10-second bound) before its first connection, and again during the backoff before each automatic retry. If a lookup fails, the last live version is kept; with none, the bundled constant is used. The lifecycle log records each change as a `wa-version` event, and `status` reports `waVersion` with `source` `live` or `bundled` (`null` when the runtime does not look it up, as in offline mode).

After a 405, the runtime enters intervention with reason `client-version-rejected` and looks the version up again. Only when WhatsApp now advertises a different version does it schedule one automatic retry with it. A 405 for the version WhatsApp currently advertises stays in intervention.

## Reconnect explicitly

Use `reconnect` after investigating a failure. It retries with the same credentials or replaces an active connection.

Concurrent reconnect calls share one replacement. A reconnect cancels any pending retry and waits for SDK cleanup and actual transport closure.

### Transport cleanup

In rc14, another `end()` call can return before cleanup finishes. The SDK close event can also arrive before physical closure if the transport is already `CLOSING`.

Explicit reconnect, automatic recovery, and shutdown all use the same closure checks.

Each socket receives an isolated copy of credentials. Only credential updates from the current socket owner are copied into durable authentication state.

`reconnect` cannot enable an offline or stopping runtime.

### Reconnect failures

- `socket-creation-failed` — a synchronous socket factory exception. The SDK may have allocated resources without returning a cleanup handle, so further reconnects are refused until runtime restart.
- `socket-end-failed` — manual cleanup failed. Investigate and restart the runtime.
- Persistence failures — fail closed rather than entering an outage retry loop.

Restarting is an explicit new attempt using the same data directory. Intervention decisions belong to the current process; they are not a persisted lockout.

Preserve the directory and diagnose terminal or authentication failures before retrying.

## Receive continuity

The runtime retains one small local observation across restarts:

```text
receiveContinuity: {status: "unproven", lastInterruption: {at, reason} | null}
```

Possible `reason` values are:

- `runtime-start`
- `runtime-stop`
- `connection-closed`
- `manual-reconnect`

`at` records the local observation time in milliseconds. It is not a remote gap boundary.

Each interruption replaces the previous observation. This is not an interval ledger.

A null observation means this version recorded no interruption, including for a fresh, offline, or upgraded directory.

### Contact statuses

WhatsApp can deliver contacts' statuses (stories) as top-level `<status>` stanzas. The pinned rc14 SDK has no handler for them, so the runtime acks each one with class `status`. It does not decode, store, or expose them. Without the ack, production accounts saw the server hold the offline queue after the first batch, so no later message or send ack arrived. [Baileys #2858](https://github.com/WhiskeySockets/Baileys/issues/2858) also reports the server ending the stream about 50 minutes later.

### Protocol signals

WhatsApp sometimes changes what it sends before the pinned SDK learns to handle it. These signals are always on, log only protocol terms and counters, and never change connection handling. Each appears in `status.data.protocol`, as an issue in `issueHistory` (best effort: a failure to record it never stops the runtime), and once per process as a `protocol-signal` lifecycle line:

| Signal                 | Issue                                          | Meaning                                                                                                                                                                                                                                                                                                                                        |
| ---------------------- | ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `unhandled-stanza`     | `unhandled-stanza`                             | WhatsApp sent a stanza type with no root listener in the SDK (no `CB:<tag>` event of any scope), so it is neither processed nor acked. Replies to our own queries are excluded. `tag` is the type, or `unknown` when it is not a known protocol term. `protocol.unhandledStanzas` counts each type.                                            |
| `offline-sync-stalled` | `offline-sync-stalled` (active while it lasts) | The server announced a positive number of pending offline items (`offline_preview`), and offline delivery has not ended 2 minutes after the connection opened. Later messages and send acks wait behind it. `pending` is the total the server announced in `offline_preview`, or null. `offline-sync-completed` follows if delivery then ends. |
| `server-demanded-ack`  | `server-demanded-ack`                          | The server ended the stream naming an ack it never received (`class`, such as `status`). `protocol.demandedAcks` counts each class.                                                                                                                                                                                                            |

### Issue origin

Every entry in `issueHistory` and `activeIssues` carries an `origin`, the likely source of the problem:

| `origin`          | Issues and stop reasons                                                                                                                                                                                                                   |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `whatsapp-change` | `client-version-rejected`, `unhandled-stanza`, `server-demanded-ack`, an `offline-sync-stalled` on a socket that also saw an unhandled stanza or a demanded ack, and a `bad-session` stop that followed a demanded ack on the same socket |
| `account`         | `logged-out`, `forbidden`, `session-replaced`, `multidevice-mismatch`                                                                                                                                                                     |
| `local`           | `socket-creation-failed`, `socket-end-failed`                                                                                                                                                                                             |
| `session-sync`    | `app-state-sync-incomplete`, `initial-sync-timed-out`, `decryption-or-integrity-failure`, `history-completion-not-explicit`, and an `offline-sync-stalled` with no other protocol signal on the socket                                    |
| `unknown`         | anything else, including `unknown-disconnect` and other `bad-session` stops                                                                                                                                                               |

`connection-stopped-review-required` takes the origin of the reason that stopped the connection in this process. After a restart, before any new stop, it is `unknown`. An origin is a classification of the evidence, not proof. `whatsapp-change` means WhatsApp requires or sends something the pinned SDK does not handle. That may be a new change or a gap the SDK never covered; either way, check upstream before changing sessions or devices. The issue's `firstAt` is the first occurrence recorded locally by this data directory, when available (it can be null), not when WhatsApp's behaviour began. Transient disconnects retry automatically and never become issues, so they carry no origin.

An `unhandled-stanza` followed by `offline-sync-stalled` is the shape of the `<status>` change: inspect it with the [stanza census](#stanza-census) and check upstream before changing sessions.

### What continuity does not establish

Network startup records interruption risk before creating a socket. Even an abrupt exit therefore leaves evidence for a later offline restart.

Neither an open connection nor `receivedPendingNotifications: true` clears this risk or proves that every message arrived and was decrypted.

The runtime provides no lost-message counts, catch-up verdicts, or automatic resync claims.

During outages:

- Local queries and existing request keys remain usable.
- New sends fail the connection precondition.
- Uncertain send intents are never resent automatically.

## Daemon log

A background `start` appends the daemon's stderr to the private `daemon.log` in the data directory. [`start --foreground`](systemd.md) writes the same lines to its own stderr instead and does not use `daemon.log`. Each line is one JSON object whose first field, `at`, is an ISO-8601 UTC timestamp. Lifecycle lines carry `level: "lifecycle"` and one `event`:

| `event`             | Fields                                                     | Meaning                                                                                                                                           |
| ------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `startup`           | `pid`, `build` (fingerprint or null), `network`            | The process holds the writer lock for this data directory.                                                                                        |
| `ready`             | `pid`                                                      | The control socket is listening and the runtime has started.                                                                                      |
| `wa-version`        | `version`, `source` (`live` or `bundled`)                  | The WhatsApp Web version the runtime will announce changed.                                                                                       |
| `connection`        | `state`, `recovery`, `reason`, `disconnectCode`, `attempt` | The SDK reported a connection state change, or the runtime timed out a stalled handshake (`reason: handshake-timeout`), with the recovery result. |
| `signal`            | `signal` (`SIGINT` or `SIGTERM`)                           | A termination signal was received; shutdown follows.                                                                                              |
| `shutdown-started`  | `reason` (`stop-command`, a signal, or `startup-failed`)   | Cleanup began.                                                                                                                                    |
| `shutdown-complete` | `reason`                                                   | SDK cleanup, database closure and socket removal finished.                                                                                        |
| `shutdown-failed`   | `code`                                                     | Cleanup failed; the process exits with code 1.                                                                                                    |
| `exit`              | `pid`, `code`                                              | The process is exiting with that code.                                                                                                            |

A startup failure writes one error line (`ok: false`, `error`, `code`) before `exit`. A data directory held by another runtime is refused before any connection with `Data directory is locked by another runtime; stop it before starting a new one`. The background daemon exits with code 1 for every failure; `start --foreground` uses the classified [exit statuses](systemd.md#exit-status).

Lines without `level: "lifecycle"` are the existing diagnostics and errors described in [Privacy](privacy.md#diagnostics). A log that ends without an `exit` line means the process was killed without running its exit handlers, for example by `SIGKILL` or an out-of-memory or cgroup kill. A `signal` line followed by `shutdown-complete` and `exit` shows an orderly signal-driven stop rather than a crash.

```sh
tail -n 20 "$DATA_DIR/daemon.log"
```

`daemon.log` has no rotation or size cap. Lifecycle lines contain no message content, SDK objects, credentials or JIDs.

### Stanza census

For diagnosing a session that connects but stops receiving, set `WHATSCLI_FRAME_CENSUS=1` in the daemon's environment (for a systemd unit, a drop-in with `Environment=`) and restart. The daemon then writes one `level: "frame"` line per inbound stanza and per stanza the SDK sends: `dir` (`in` or `out`), `tag`, the attributes `type`, `class`, `xmlns`, `count`, `offline` and `code`, and `children`, the direct child tags with those attributes (plus numeric counters under `ib`, such as the `offline_preview` and `offline` counts). Tags and `type`, `class` and `xmlns` values are written only when they belong to fixed protocol vocabularies; other tags appear as `unknown` and other values are dropped. Counters must be short numbers. Content, JIDs, message IDs, names and keys are never written. The census stops after 3000 lines per process with one `census-limit-reached` line. It is off by default; remove the variable and restart to turn it off.

## Shutdown and upgrades

`stop` keeps the control socket available with `recovery.state: stopping` until SDK cleanup and database closure release the writer lock.

A successful stop allows the next runtime to start.

If shutdown exceeds the CLI's 10-second wait, the command returns an error without killing the process. Inspect `status` and wait for cleanup.

### Upgrading a running daemon

Older daemons may close their control socket before cleanup finishes. During an upgrade, confirm that the previously reported PID has exited normally before starting new code.

`start` with `alreadyRunning: true` returns the existing daemon. It does not replace or upgrade it.

Compare `status.data.build.fingerprint` with the intended build. See [builds and upgrades](release.md).

To run one daemon per account under `systemd --user`, see [running under a supervisor](systemd.md).

### Preserve session data

Stopping preserves credentials.

Keep the entire data directory private. Do not delete credentials, remove locks, or kill unfamiliar processes as recovery shortcuts.

See [Privacy](privacy.md) and [Backup and recovery](backup.md).
