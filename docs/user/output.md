# JSON output contract

Every CLI command writes one minified, token-efficient JSON object to stdout; diagnostics go to stderr. Healthy/static defaults and repeated fields are omitted without changing semantics, pagination, errors, or exit codes. Raw SDK objects, credentials, cryptographic material, and private deletion audit data are never exposed. Errors (`ok: false`) are never compacted.

```sh
node dist/src/cli.js messages --jid '12025550101@s.whatsapp.net' --limit 10 --max-text 400
node dist/src/cli.js request --key 'example-message-001'
```

## Envelope compaction

Successful responses omit healthy or static defaults:

| Field                          | Omitted when                                                                                                  | Meaning of absence                                                           |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `id`                           | Always                                                                                                        | Internal RPC correlation ID.                                                 |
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

### Compact `linkedPeer`

When `linkedPeer.mapping === "known"`:

- `activity` collapses to scalar `activityAt` (omitted when null).
- `unread: null`, `archived: null`, `latestIncoming: null`, and `latestIncoming.available: true` are omitted.

## Per-command projections

| Command                                                                              | Compact rules                                                                                                                                                                                                                                                                                                           |
| ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `chats`, `chat`                                                                      | Omit `observedAt`, `name: null`, `unreadCount: null`, and empty `pending: {}`. Collapse `activity` to `activityAt`. Omit `latestIncoming.available: true`. In `lastMessage`, omit plain-text `contentType` and `text: null`. In `contact.labels`, omit `observedAt`, `source`, and `jid` when equal to the row's `jid`. |
| `messages`, `search`                                                                 | Array of rows (or listing object for `messages --after`). Omit `jid` on each row when filtered by `--jid` (or `messages --after`). Apply message defaults below.                                                                                                                                                        |
| `incoming`                                                                           | Listing object with oldest-first `data.messages`. Omit `jid` (hoisted in `data.jid`), `fromMe: false`, and `available: true` on each row. Apply message defaults below.                                                                                                                                                 |
| `contact`, nested `resolve.contact`                                                  | Omit top-level `source` when equal to envelope `source`. Metadata `{value}` omits `source`/`observedAt` only when both match its enclosing `contacts` entry. Mappings, conflicts, and verification stay complete.                                                                                                       |
| `contacts`                                                                           | In `contact.labels`, omit `observedAt`, `source`, and `jid` when equal to the result's `jid`.                                                                                                                                                                                                                           |
| `status`, `start`                                                                    | Summarize `data.observability` to `{configured, enabled, effective, degraded, dropped, captureCompleteness}` plus `preferenceWatchDegraded` only if `!== false`. Omit `data.issueHistory`.                                                                                                                              |
| `archive`, `unarchive`, `read`, `unread`                                             | Apply chat compaction to `data.localChat` and omit `data.note`. Preserve `request` and `feedback`.                                                                                                                                                                                                                      |
| `resync`                                                                             | Omit `data.note`.                                                                                                                                                                                                                                                                                                       |
| `send*`, `request`, `download`, `backup`, `events`, `group`, `pair`, `observability` | `data` is unchanged.                                                                                                                                                                                                                                                                                                    |

### Compact message defaults

Read optional message fields with a default (`row.status ?? null`). Absent fields mean:

| Omitted field                                      | Default meaning                                                                                 |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `jid`                                              | Caller's `--jid` / listing `jid` (still present in unfiltered `search`).                        |
| `fromMe` (`incoming` only)                         | `false` (incoming message from another party).                                                  |
| `available` (`incoming` only)                      | `true` (content is locally readable).                                                           |
| `contentType`                                      | Plain text (`"conversation"` or `"extendedTextMessage"`) when `text` is a string.               |
| `participant`                                      | Absent / `null` (neither key nor message carried a participant; never inferred from the chat).  |
| `reactions`                                        | `[]`. Present entries omit `sender: null` and `fromMe: false`.                                  |
| `status`                                           | `null` (`0` and all other numbers are kept).                                                    |
| `deletion`                                         | `{status: "unknown", source: null, observedAt: null}` (no local deletion or boundary evidence). |
| `quote`, `contacts`, `media`, `stubType`, `editOf` | `null`. Present `media` omits `fileName: null`.                                                 |

Present `quote` objects omit `reference.jid` (when equal to parent `jid`), `reference.fromMe: null`, `reference.participant: null`, `source: "embedded"`, `state: "available"`, and plain-text `contentType` (when `quote.text` is a string).

There is no general omission of `false`, `0`, `null`, or `"unknown"`: null chat states, pending values, `status: 0`, unknown receipts, and `request.data: null` keep their meanings.

## Truncating long text (`--max-text`)

Pass `--max-text N` (positive integer) or set `WHATSCLI_MAX_TEXT=N` on `chats`, `messages`, `incoming`, or `search`:

- Truncates `text` (and `quote.text`, or `lastMessage.text` if present) to `N` Unicode code points and sets `textTruncated: true` on the truncated object.
- Never silently truncates IDs, JIDs, keys, phone numbers, or short strings (`<= N` chars).

## Issue activity and build identity

- `activeIssues` lists active codes as `{code, count, firstAt, lastAt, origin}` (`connection-stopped-review-required` while in intervention, `offline-sync-stalled` while stalled, other codes for the current process lifetime). `inactiveIssues` on `status`/`start` counts historical inactive codes.
- `status.data.build: {fingerprint: "sha256:..." | null}` identifies the responding daemon's build; see [builds and upgrades](../operations/release.md).

## Error codes

Failures return `ok: false`, a safe `error` string, a `code`, and optional structured `details`. Branch on `code`, not English text. CLI exits `0` on success and `1` on failure (`start --foreground` uses classified exit codes; see [systemd](../operations/systemd.md)).

| Code                  | Reporting boundary                                                                                              |
| --------------------- | --------------------------------------------------------------------------------------------------------------- |
| `INVALID_ARGUMENT`    | Invalid options, identity/card/key input, request/file shape or size, or socket path.                           |
| `KEY_CONFLICT`        | Durable `--key` reused with a different recipient, kind, content, or arguments.                                 |
| `PRECONDITION_FAILED` | Unsatisfied connection, pairing/recovery, allowlist, identity/message/media, privacy, guard, or shutdown check. |
| `ACCOUNT_MISMATCH`    | `--expect-account` differs from the daemon's linked account (or unlinked). Nothing touched; key unused.         |
| `LOCAL_STATE`         | Classified local persistence, configuration, or backup failure.                                                 |
| `NOT_RUNNING`         | Socket connection returned `ENOENT`/`ECONNREFUSED` (does not alone prove cleanup finished).                     |
| `TIMEOUT`             | Response wait expired without cancelling runtime work.                                                          |
| `PROTOCOL`            | Invalid, mismatched, oversized, or incomplete RPC response.                                                     |
| `UNKNOWN`             | Unclassified error at this boundary.                                                                            |

Error responses exclude raw exception text, parser excerpts, supplied option values, causes, and stacks. Unsafe state/socket paths fail with `PRECONDITION_FAILED` before sending RPC bytes. `status` and `stop` with no socket return `ok: true, running: false`.
