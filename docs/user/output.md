# JSON output contract

Every CLI command writes one minified JSON object to stdout; diagnostics go to stderr.

- `--output full` (default): complete public projection.
- `--output compact` (or `WHATSCLI_OUTPUT=compact`): omits healthy/static defaults and repeated fields to minimize agent token usage without changing semantics, pagination, errors, or exit codes.
- `--max-text N` (or `WHATSCLI_MAX_TEXT=N`): opt-in Unicode code-point truncation for `chats`, `messages`, `incoming`, and `search` (works in both `full` and `compact` modes).

Formatting runs in the CLI after the daemon responds; the Unix socket payload is unchanged. Neither mode exposes raw SDK objects, credentials, cryptographic material, or private deletion audit data. Errors (`ok: false`) are never compacted.

```sh
node dist/src/cli.js --output compact messages --jid '12025550101@s.whatsapp.net' --limit 10 --max-text 400
node dist/src/cli.js --output full request --key 'example-message-001'
```

## Envelope compaction

In `--output compact`, successful responses omit healthy or static defaults:

| Field                          | Omitted in `compact` when                                                                                     | Meaning of absence                                                           |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `id`                           | Always                                                                                                        | Internal RPC correlation ID (available in `full`).                           |
| `source`                       | `"local"`                                                                                                     | Data is from local SQLite state.                                             |
| `coverage`                     | `"partial"`                                                                                                   | Local coverage is partial.                                                   |
| `appState`                     | `"unknown"`                                                                                                   | App-state completeness is unknown.                                           |
| `recovery`                     | Steady `open` or `offline` (`reason: null`, `code: null`, `attempt: 0`, `nextRetryAt: null`, numeric `since`) | No retry, intervention, or cleanup in progress.                              |
| `issues`                       | When `activeIssues` is present and consistent                                                                 | Replaced by `activeIssues` (and `inactiveIssues` on `status`/`start`).       |
| `activeIssues`                 | `[]`                                                                                                          | No issue is active.                                                          |
| `linkedPeer`                   | `mapping === "unknown"`                                                                                       | No known PN/LID peer (when `known`, compacted as below; `conflict` kept).    |
| `running`                      | `true` (non-health commands only)                                                                             | Daemon is running (`status` and `start` always keep it).                     |
| `pid`, `receiveContinuity`     | Always on non-health commands                                                                                 | Kept on `status` and `start` only.                                           |
| `connection`                   | `"open"` (non-health commands only)                                                                           | Connection is open (`status` and `start` always keep it).                    |
| `receivedPendingNotifications` | `true`, or when `connection === "offline"` (non-health commands only)                                         | Kept on `status` and `start` only.                                           |
| `inactiveIssues`               | Count is `0`, or non-health commands                                                                          | Only added on `status`/`start` when recorded historical issues are inactive. |

For an older daemon that does not emit `activeIssues`, `compact` keeps `issues` unchanged except omitting `[]`.

### Compact `linkedPeer`

When `linkedPeer.mapping === "known"`, `compact` applies:

- `activity` (`{timestamp, source}`) collapses to scalar `activityAt` (omitted when timestamp is null).
- `unread: null`, `archived: null`, and `latestIncoming: null` are omitted.
- `latestIncoming.available: true` is omitted.

## Per-command compact projections

| Command                                                                                               | Compact differences                                                                                                                                                                                                                                                                                                                                                                                                            |
| ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `chats`, `chat`                                                                                       | Omit `observedAt`, `name: null`, `unreadCount: null`, and empty `pending: {}`. Collapse `activity` to `activityAt`. Omit `latestIncoming.available: true`. In `lastMessage`, omit plain-text `contentType` and `text: null`. In `contact.labels`, omit `observedAt`, `source`, and `jid` when equal to the row's `jid`. Keep `contact: null`, `lastMessage: null`, non-empty `pending` (with `superseded`), and `sdkReported`. |
| `messages`, `search`                                                                                  | Keep the same array (or listing object for `messages --after`) and order. Omit `jid` on each row when the command already filtered by `--jid` (or `messages --after`). Apply message defaults below.                                                                                                                                                                                                                           |
| `incoming`                                                                                            | Keep the listing object and oldest-first `data.messages`. Omit `jid` (hoisted in `data.jid`), `fromMe: false`, and `available: true` on each row. Apply message defaults below.                                                                                                                                                                                                                                                |
| `contact`, nested `resolve.contact`                                                                   | Omit top-level `source` when it matches the envelope `source`. Metadata `{value}` omits `source`/`observedAt` only when both match its enclosing `contacts` entry. Mappings, conflicts, and verification stay complete.                                                                                                                                                                                                        |
| `contacts`                                                                                            | Keep result order and identity fields; in `contact.labels`, omit `observedAt`, `source`, and `jid` when equal to the result's `jid`.                                                                                                                                                                                                                                                                                           |
| `status`, `start`                                                                                     | Summarize `data.observability` to `{configured, enabled, effective, degraded, dropped, captureCompleteness}` plus `preferenceWatchDegraded` only if `!== false`. Omit `data.issueHistory`.                                                                                                                                                                                                                                     |
| `archive`, `unarchive`, `read`, `unread`                                                              | Apply chat compaction to `data.localChat` and omit `data.note`. Preserve `request` and `feedback`.                                                                                                                                                                                                                                                                                                                             |
| `resync`                                                                                              | Omit `data.note`.                                                                                                                                                                                                                                                                                                                                                                                                              |
| Other commands (`send*`, `request`, `download`, `backup`, `events`, `group`, `pair`, `observability`) | `data` is unchanged.                                                                                                                                                                                                                                                                                                                                                                                                           |

### Compact message defaults

In `compact` mode, read optional message fields with a default (`row.status ?? null`). Absent fields expand back to these exact defaults:

| Omitted field                                      | Full value                                            | Meaning of absence                                                                     |
| -------------------------------------------------- | ----------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `jid`                                              | Caller's `--jid` / listing `jid`                      | Row belongs to the requested chat (still present in unfiltered `search`).              |
| `fromMe` (`incoming` only)                         | `false`                                               | Incoming message from another party.                                                   |
| `available` (`incoming` only)                      | `true`                                                | Message content is locally readable.                                                   |
| `contentType`                                      | `"conversation"` or `"extendedTextMessage"`           | Plain text message when `text` is a string.                                            |
| `participant`                                      | `null` or `""`                                        | Neither key nor message carried a participant (never inferred from the chat).          |
| `reactions`                                        | `[]`                                                  | No current local reactions. Present entries omit `sender: null` and `fromMe: false`.   |
| `status`                                           | `null`                                                | No SDK message status (`0` and all other numbers are kept).                            |
| `deletion`                                         | `{status: "unknown", source: null, observedAt: null}` | No local deletion or boundary evidence. Any observed deletion evidence stays complete. |
| `quote`, `contacts`, `media`, `stubType`, `editOf` | `null`                                                | Component absent. Present `media` omits `fileName: null`.                              |

Present `quote` objects are also compacted: `reference.jid` (when equal to parent message `jid`), `reference.fromMe: null`, `reference.participant: null`, `source: "embedded"`, `state: "available"`, and plain-text `contentType` (when `quote.text` is a string) are omitted.

There is no general omission of `false`, `0`, `null`, or `"unknown"`: null chat states, pending values, `status: 0`, unknown receipts, and `request.data: null` keep their meanings.

## Truncating long text (`--max-text`)

Pass `--max-text N` (positive integer) or set `WHATSCLI_MAX_TEXT=N` on `chats`, `messages`, `incoming`, or `search`:

- Truncates `text` (and `quote.text`, or `lastMessage.text` if present) to `N` Unicode code points and sets `textTruncated: true` on the truncated object.
- Applies in both `compact` and `full` modes.
- Never silently truncates IDs, JIDs, keys, phone numbers, or short strings (`<= N` chars).

## Issue history and activity

- `issues` (in `full` output) lists every issue code ever recorded in this data directory, never cleared across restarts.
- `activeIssues` lists currently active codes as `{code, count, firstAt, lastAt, origin}`:
  - `connection-stopped-review-required` is active only while `recovery.state === "intervention-required"`.
  - `offline-sync-stalled` is active while the stall lasts.
  - Other codes (`decryption-or-integrity-failure`, `app-state-sync-incomplete`, `initial-sync-timed-out`, `history-completion-not-explicit`, `unhandled-stanza`, `server-demanded-ack`) stay active for the lifetime of the current daemon process; use `lastAt` to judge recency.
- `status` adds `data.issueHistory` (in `full` output) with every code in `issues` and `active: true|false`.

## Build identity and backups

- `status.data.build: {fingerprint: "sha256:..." | null}` identifies the responding daemon's build (never the CLI client's). See [builds and upgrades](../operations/release.md).
- `backup` data is identical in `full`, `compact`, and JSONL output. See [backup and recovery](../operations/backup.md).

## Error codes

Failures return `ok: false`, a safe `error` string, a `code`, and optional structured `details` (e.g., `details.latestIncoming` on a failed guard). Branch on `code`, not English text. CLI exits `0` on success and `1` on failure (`start --foreground` uses classified exit codes; see [systemd](../operations/systemd.md)).

| Code                  | Reporting boundary                                                                                                 |
| --------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `INVALID_ARGUMENT`    | Invalid options, identity/card/key input, request/file shape or size, or socket path.                              |
| `KEY_CONFLICT`        | Durable `--key` reused with a different recipient, kind, content, or arguments.                                    |
| `PRECONDITION_FAILED` | Unsatisfied connection, pairing/recovery, allowlist, identity/message/media, privacy, guard, or shutdown check.    |
| `ACCOUNT_MISMATCH`    | `--expect-account` differs from the daemon's linked account (or unlinked). Nothing touched; key unused.            |
| `LOCAL_STATE`         | Classified local persistence, configuration, or backup failure.                                                    |
| `NOT_RUNNING`         | Socket connection returned `ENOENT`/`ECONNREFUSED` (does not alone prove cleanup finished).                        |
| `TIMEOUT`             | Response wait expired without cancelling runtime work.                                                             |
| `PROTOCOL`            | Invalid, mismatched, oversized, or incomplete RPC response, or an older daemon rejected a guarded/checked command. |
| `UNKNOWN`             | Unclassified error at this boundary.                                                                               |

Error responses exclude raw exception text, parser excerpts, supplied option values, causes, and stacks. Unsafe state/socket paths fail with `PRECONDITION_FAILED` before sending RPC bytes. `status` and `stop` with no socket return `ok: true, running: false`.
