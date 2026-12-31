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
- Kinds without the content of a change: `contacts-changed` (`count`), when a name or the other JID of a person changed, and `read-receipts-setting`. A `connection` entry has `reason` when the runtime itself ended the connection: `handshake-timeout` or `manual-reconnect`.
- `--kind history-chunk` tells how the history of a phone that was just linked comes: `chats` and `messages` of each part, `syncType` and `progress`. In parts with `syncType` 3, `progress` is WhatsApp's own percentage, and 100 is the last one; the parts can come out of order. Those with 0 are the first chats, and say nothing of the rest. After 2 minutes without a part a `history-status` with `status: "paused"` says that no more are waited for, unless the connection ended meanwhile.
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

- **Auto-retry codes**: `408` (timeout or connection lost, including a server `<stream:error>` without a code), `428` (closed), `503` (unavailable), `515` (restart required, min 1s delay). Backoff: `1, 2, 4, 8, 16, 30s` (capped at `30s`, unlimited attempts). It begins again after `open`, and after a pairing QR, so the QRs that follow the last one of a connection come after 1 second. Never resets credentials or requests new pairing: only [`relink`](#linking-the-account-again), asked by a person, does.
- **What waits for a connection**: changes of archive, read and pin that WhatsApp did not confirm are [tried again](../user/chat-state.md#changes-that-wait-for-whatsapp) on the next one, and after a restart. No send is.
- **Silence**: an open connection that brings nothing for 15 seconds is asked for a sign of life, and one that then brings nothing for 15 more is ended with `408` and retried with normal backoff. So a connection that died without a word is noticed in 15 to 30 seconds. The SDK can then take up to 30 seconds more to close it, and until then `status` still says `open`.
- **Handshake timeout**: sockets that do not report `open`, `close`, or a pairing QR within **4 minutes** are ended with `reason: "handshake-timeout"` and retried with normal backoff.
- **Intervention-required codes** (stop auto-retry): `401` (`logged-out`), `403` (`forbidden`), `405` (`client-version-rejected`), `411` (`multidevice-mismatch`), `440` (`session-replaced`), `500` (`bad-session`), or any unknown/missing code (`unknown-disconnect`).
- **WhatsApp Web version (`405`)**: before connecting and during retry backoff, the daemon fetches the live version from `https://web.whatsapp.com/sw.js` (10s timeout), falling back to the last live or bundled version (`status.data.waVersion`). On `405`, it re-fetches and schedules one retry only if WhatsApp advertises a newer version.
- **Manual `reconnect`**: cancels pending retries, waits for full transport cleanup, and shares one replacement across concurrent calls. Refused in `offline`/`stopping` mode or after `socket-creation-failed`/`socket-end-failed` (restart required).

## Linking the account again

When the phone takes this computer out (**Linked devices → Log out**, or 14 days without the phone), `recovery.reason` is `logged-out` and `status.data.relink` is `{"state": "available", "ended": null}`. The history, the kept media and the settings stay. With the person at the phone:

```sh
node dist/src/cli.js relink --phone 12025550100     # the number of this account
node dist/src/cli.js pair qr                        # once status has qrAvailable: true
node dist/src/cli.js relink --phone 12025550100 --cancel
```

`pair code --phone 12025550100` works in place of `pair qr`. An agent runs `relink` only when a person asks for it.

| `data.relink`                 | Meaning                                                                                                                     |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| absent or `null`              | WhatsApp did not say that the account is out. `relink` is refused with `not-logged-out`; an older runtime has no such field |
| `{state: "available", ended}` | It can be asked for. `ended` says why the last try of this run came to nothing                                              |
| `{state: "waiting"}`          | The QR is there, or comes. The next one takes the place of one that ended                                                   |
| `{state: "offline"}`          | WhatsApp was not reached twice in a row. It goes on trying                                                                  |
| `{state: "linking"}`          | The phone confirmed the same number. The account connects next, and `relink` is `null`                                      |

- **Only the same number.** Another one is refused before it is linked: `ended` is `other-number`, and nothing changed. A person who changed the number of their account needs another data directory.
- **Until the phone confirms, nothing changes.** After `--cancel`, a stop or a crash the account is as it was, and `relink` can be asked for again, once the runtime connected and WhatsApp said it again. Too late, `--cancel` answers `cancelled: false`.
- **Other values of `ended`**: `unattended` (nobody asked for the QR for 5 minutes), `socket-creation-failed`, `socket-end-failed` (stop and start the runtime), or a [code that stops the retries](#automatic-retries-vs-intervention).
- **Changes that waited are not sent.** An archive, read or pin of before ends as `stopped`, with `account-relinked`.

[How it works](../internals/overview.md#linking-the-same-account-again).

## Receive continuity and protocol signals

`receiveContinuity: {status: "unproven", lastInterruption: {at, reason} | null}` records the most recent interruption (`runtime-start`, `runtime-stop`, `connection-closed`, `manual-reconnect`). An open connection or `receivedPendingNotifications: true` never proves no messages were missed.

- **Contact statuses**: the SDK (Baileys 7.2) answers top-level `<status>` stanzas itself, like messages (a `class="status"` delivery receipt once decrypted, otherwise an ack or nack); the runtime no longer sends its own ack. Status posts arrive as `status@broadcast` messages, and the runtime [stores none of them](../decisions.md#history-edits-and-deletions); it keeps only who their authors are and the receipts of the account's own. The ones that an older build stored stay (chat kind `broadcast`). A stalled offline queue shows as `offline-sync-stalled` below.
- **Read receipts of the account** (`status.data.readReceipts`): `true` or `false`, as its privacy settings say, and `null` when that was not observed. The runtime asks once when the connection opens, and again when WhatsApp tells of a change in those settings (a notice that was not observed yet on a real account). The last answer stays until the next one, also while offline. A question that fails, as when the connection closes before the answer, gives `null` until the next one, and changes nothing else.
  - With them off, WhatsApp hides the read time and the blue ticks in direct chats, though the receipt still reaches the runtime (both observed on a real account, 2026-12-29). In a group it shows them always, as WhatsApp's own text for the setting says. The CLI hides nothing: `status` and `receipts.readAt` of a message, and `read` of a request, stay as observed, so a screen that shows what WhatsApp shows must hide them itself. Whether the CLI should hide them too is a question the owner has not answered yet.
- **Protocol signals** (`status.data.protocol`, `activeIssues`, and `protocol-signal` lifecycle lines):
  - `unhandled-stanza`: stanza type with no SDK root listener.
  - `offline-sync-stalled`: server announced pending offline items (`offline_preview`) and delivery did not finish within 2 minutes.
  - `server-demanded-ack`: server ended the stream naming an unreceived ack class.
- **Issue `origin`**: each `activeIssues` entry classifies likely source as `whatsapp-change`, `account`, `local`, `session-sync`, or `unknown` (evidence classification, not proof).
- **Issue recency**: `count`/`firstAt`/`lastAt` are all-time totals; `last24h` is the recent window, split by chat scope for decryption failures ([issues](../user/output.md#issues)). Failures only on `status@broadcast` are contacts' status stories, not conversations.
- **Not running**: the runtime does not start by itself after a reboot unless a supervisor starts it. Clients then get `NOT_RUNNING` with `details: {reason: "runtime-not-running", next: "start"}`, and `status` returns `running: false` with `data.next: "start"`.
- **Stanza census**: set `WHATSCLI_FRAME_CENSUS=1` in the daemon environment and restart to log safe `level: "frame"` stanza metadata (max 3,000 lines/process, no content/JIDs/keys) when diagnosing stalled sessions.

## Daemon log

Background `start` appends stderr to private `daemon.log` (no rotation/cap). [`start --foreground`](systemd.md) writes the same JSON lines to stderr instead. Lifecycle lines carry `level: "lifecycle"` and `event`: `startup`, `ready`, `wa-version`, `connection`, `signal`, `shutdown-started`, `shutdown-complete`, `shutdown-failed`, `exit`. After `shutdown-failed` (SDK or SQLite cleanup failed) the process stops serving requests and exits with code `1` within seconds, which frees the writer lock. A log ending without `exit` indicates an abrupt kill (`SIGKILL`/OOM).

## Memory

A runtime is on all day, once for each account, so it is asked to keep little memory for itself:

- **`--optimize-for-size`**, an option of V8, on every way to start one. `start` puts it in the command line of the background process. `start --foreground` turns it on in its own process, because `NODE_OPTIONS` refuses this one and a service has its own command line: a unit file needs no change.
- **The [bundle](release.md#the-bundle) is all ASCII**, so V8 keeps its source in half the memory.

Private memory on Linux, with 60,000 fictional messages, offline, the median of three:

| The bundle                  | Before | `start` | `start --foreground` |
| --------------------------- | ------ | ------- | -------------------- |
| On, with nothing to do      | 78 MB  | 56 MB   | 60 MB                |
| After 90 lists and searches | 86 MB  | 64 MB   | 61 MB                |

The cost is processor time when much is stored at once: a first history of 60,000 messages takes about a quarter more of it, in about the same time on the clock, and its peak goes from 290 MB to 130 MB. Lists, searches and the encryption of a large file take the same. A runtime that is on changes only when it starts again.

## Shutdown and upgrades

1. Run `stop` (keeps the socket answering with `recovery.state: "stopping"` until SDK cleanup, SQLite close, and lock release complete). In its last moment, some milliseconds, it drops who asks: `status` then asks once more and says `running: false`, and any other command fails with [`PROTOCOL`](../user/output.md#error-codes). If the 10s CLI wait times out, do not kill the process — check `status` and wait for PID exit.
2. Confirm the old PID has exited before starting a new build. `start` with `alreadyRunning: true` never upgrades a running daemon.
3. Verify `status.data.build.fingerprint`; see [builds and upgrades](release.md) and [systemd](systemd.md). Never delete credentials or locks as recovery shortcuts.
