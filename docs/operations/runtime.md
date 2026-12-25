# Runtime and recovery

One runtime owns each data directory. Never start a second connection against an active session.

## Inspect connection and events

```sh
node dist/src/cli.js status
node dist/src/cli.js events --tail 20 --kind connection
node dist/src/cli.js events --after 0
node dist/src/cli.js reconnect
node dist/src/cli.js resync
```

- `events` returns up to 100 entries in ascending `sequence` order (`--after SEQUENCE`, `--tail 1-100`, `--kind KIND`). Never open SQLite directly while the runtime is running.
- On its first start after the upgrade, the runtime repairs contacts' encrypted edits stored unresolved by the Baileys 7.2 regression fixed in #79: it replays each one through the normal edit checks, so an edit from the original's own author in the same chat now replaces it. Check `events --kind message-edits-repaired` (absent when there was nothing to repair): `repaired` counts edits now applied (or already superseded by a newer edit), `unresolved` those that still fail and keep their envelope, with a `message-edit-unavailable` event giving the reason and `--kind message-edited`. It runs once per data directory, offline, and never sends or marks anything read; see [message content](../internals/message-content.md#edit-projection-message-editsts-storets).
- On its first start after the upgrade, the runtime also repairs messages that first arrived undecryptable ("Waiting for this message") and whose content came later, but which still counted as `available: false`, so `read`/`archive --if-latest-incoming` refused with `unavailable-incoming` although `messages` showed their text. Check `events --kind ciphertext-stubs-repaired` (absent when there were no such placeholders): `repaired` counts messages that now have `available: true` and moved to the newest storage position, `undecrypted` the undecryptable messages that stay unavailable (no content yet, or only part of it decrypted). A `ciphertext-stubs-repair-failed` event means it rolled back and runs again on the next start. It runs once per data directory, offline, and never sends, marks read or archives; see [message content](../internals/message-content.md#undecrypted-placeholders-store-classifyts-storets).
- On its first start after the upgrade, the runtime also establishes the LID conversation of every send on a proven route (`route.status: "proven"`) whose `server-ack` arrived before #81, when `chat --jid <route.jid>` still returned `data: null` and `archive`/`read` refused that LID as not observed. Check `events --kind route-chats-repaired` (absent when no stored send on a proven route had an ack): `established` counts LID conversations now returned by `chat` with `existence.source: "send-route-server-ack"` (each also has a `route-chat-established` event), `conflicting` the sends whose PN/LID pair now conflicts (a `route-chat-not-established` event each), `deleted` those whose LID chat had a `chats.delete` after the send started (the journal cannot always place the ack itself), and `existing` those whose LID already had a chat row, left untouched. `existence.establishedAt` is the ack time recorded in the journal, or the repair time when the journal has no `messages.update` for that ack. A `route-chats-repair-failed` event means it rolled back and runs again on the next start. It runs once per data directory, offline, and never sends, marks read, archives or changes archive/unread state; see [read/unread](../internals/read-unread.md).
- `drop-connection` (diagnostic) closes the WebSocket and lets normal reconnect logic recover.
- A successful `resync` does not guarantee complete app state; the SDK can skip failed collections.

## Recovery states

`status` and `start` always include `receiveContinuity` in the envelope; other commands omit it. Steady `recovery` (`open` or `offline`, `attempt: 0`, no reason/code/retry) is omitted everywhere; see [JSON output](../user/output.md#envelope-defaults-omitted-when-healthystatic).

| `recovery.state`        | Meaning and next step                                                                                            |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `offline`               | Intentionally offline (`start --offline`). Local queries work; stop and restart without `--offline` for network. |
| `connecting`            | Initial connect, retry, or socket replacement in progress (4-minute handshake timeout).                          |
| `open`                  | Socket reported open. Still rely on receipts and observations for delivery/receive evidence.                     |
| `waiting-retry`         | Automatic retry scheduled at `nextRetryAt` (Unix ms). Let automatic recovery run.                                |
| `intervention-required` | Automatic retries stopped. Inspect `reason` and `code` before reconnecting or restarting.                        |
| `stopping`              | Ordered shutdown in progress. Wait for exit before starting a new runtime.                                       |

`recovery` fields: `state`, `reason`, `code`, `attempt` (`0` for initial/manual connects), `nextRetryAt` (Unix ms while waiting), and `since` (Unix ms of last transition).

## Automatic retries vs intervention

- **Auto-retry codes**: `408` (timeout or connection lost, including a server `<stream:error>` without a code), `428` (closed), `503` (unavailable), `515` (restart required, min 1s delay). Backoff: `1, 2, 4, 8, 16, 30s` (capped at `30s`, unlimited attempts). Never resets credentials or requests new pairing.
- **Handshake timeout**: sockets that do not report `open`, `close`, or a pairing QR within **4 minutes** are ended with `reason: "handshake-timeout"` and retried with normal backoff.
- **Intervention-required codes** (stop auto-retry): `401` (`logged-out`), `403` (`forbidden`), `405` (`client-version-rejected`), `411` (`multidevice-mismatch`), `440` (`session-replaced`), `500` (`bad-session`), or any unknown/missing code (`unknown-disconnect`).
- **WhatsApp Web version (`405`)**: before connecting and during retry backoff, the daemon fetches the live version from `https://web.whatsapp.com/sw.js` (10s timeout), falling back to the last live or bundled version (`status.data.waVersion`). On `405`, it re-fetches and schedules one retry only if WhatsApp advertises a newer version.
- **Manual `reconnect`**: cancels pending retries, waits for full transport cleanup, and shares one replacement across concurrent calls. Refused in `offline`/`stopping` mode or after `socket-creation-failed`/`socket-end-failed` (restart required).

## Receive continuity and protocol signals

`receiveContinuity: {status: "unproven", lastInterruption: {at, reason} | null}` records the most recent interruption (`runtime-start`, `runtime-stop`, `connection-closed`, `manual-reconnect`). An open connection or `receivedPendingNotifications: true` never proves no messages were missed.

- **Contact statuses**: the SDK (Baileys 7.2) answers top-level `<status>` stanzas itself, like messages (a `class="status"` delivery receipt once decrypted, otherwise an ack or nack); the runtime no longer sends its own ack. Status posts arrive as `status@broadcast` messages (chat kind `broadcast`). A stalled offline queue shows as `offline-sync-stalled` below.
- **Protocol signals** (`status.data.protocol`, `issueHistory`, and `protocol-signal` lifecycle lines):
  - `unhandled-stanza`: stanza type with no SDK root listener.
  - `offline-sync-stalled`: server announced pending offline items (`offline_preview`) and delivery did not finish within 2 minutes.
  - `server-demanded-ack`: server ended the stream naming an unreceived ack class.
- **Issue `origin`**: each `activeIssues`/`issueHistory` entry classifies likely source as `whatsapp-change`, `account`, `local`, `session-sync`, or `unknown` (evidence classification, not proof).
- **Issue recency**: `count`/`firstAt`/`lastAt` are all-time totals; `last24h` is the recent window, split by chat scope for decryption failures ([issues](../user/output.md#issues)). Failures only on `status@broadcast` are contacts' status stories, not conversations.
- **Not running**: the runtime does not start by itself after a reboot unless a supervisor starts it. Clients then get `NOT_RUNNING` with `details: {reason: "runtime-not-running", next: "start"}`, and `status` returns `running: false` with `data.next: "start"`.
- **Stanza census**: set `WHATSCLI_FRAME_CENSUS=1` in the daemon environment and restart to log safe `level: "frame"` stanza metadata (max 3,000 lines/process, no content/JIDs/keys) when diagnosing stalled sessions.

## Daemon log

Background `start` appends stderr to private `daemon.log` (no rotation/cap). [`start --foreground`](systemd.md) writes the same JSON lines to stderr instead. Lifecycle lines carry `level: "lifecycle"` and `event`: `startup`, `ready`, `wa-version`, `connection`, `signal`, `shutdown-started`, `shutdown-complete`, `shutdown-failed`, `exit`. After `shutdown-failed` (SDK or SQLite cleanup failed) the process stops serving requests and exits with code `1` within seconds, which frees the writer lock. A log ending without `exit` indicates an abrupt kill (`SIGKILL`/OOM).

## Shutdown and upgrades

1. Run `stop` (keeps the socket answering with `recovery.state: "stopping"` until SDK cleanup, SQLite close, and lock release complete). If the 10s CLI wait times out, do not kill the process — check `status` and wait for PID exit.
2. Confirm the old PID has exited before starting a new build. `start` with `alreadyRunning: true` never upgrades a running daemon.
3. Verify `status.data.build.fingerprint`; see [builds and upgrades](release.md) and [systemd](systemd.md). Never delete credentials or locks as recovery shortcuts.
