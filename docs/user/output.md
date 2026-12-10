# JSON output contract

Every CLI command writes one minified compact JSON object to stdout (diagnostics to stderr). Errors (`ok: false`) are never compacted. Raw SDK objects, credentials, cryptographic material, and private deletion audits are never exposed.

## Envelope defaults (omitted when healthy/static)

| Field                                                   | Omitted when                                                                                                            |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `id`                                                    | Always                                                                                                                  |
| `source`, `coverage`, `appState`                        | `"local"`, `"partial"`, `"unknown"`                                                                                     |
| `recovery`                                              | Steady `open` or `offline` (`attempt: 0`, no reason/code/retry)                                                         |
| `issues`                                                | Replaced by `activeIssues` (and `inactiveIssues` on `status`/`start`)                                                   |
| `activeIssues`                                          | `[]`                                                                                                                    |
| `linkedPeer`                                            | `mapping === "unknown"` (when `"known"`: `activity` → `activityAt`, nulls and `latestIncoming.available: true` omitted) |
| `running`, `connection`, `receivedPendingNotifications` | `true` / `"open"` / `true` (or offline) on non-health commands (always kept on `status`/`start`)                        |
| `pid`, `receiveContinuity`, `inactiveIssues`            | Non-health commands (kept on `status`/`start`; `inactiveIssues` omitted when `0`)                                       |

## Per-command compaction

- **`chats`, `chat`**: `existence` (present only while the conversation is known solely from a server-acknowledged send on a proven route, see [sending](sending.md)) and `archivedBasis` (present only while `archived` is in effect from an accepted CLI patch or an acknowledged CLI send, see [archive answer](chat-state.md#archive-answer); also on a known `linkedPeer`) are kept unchanged; `matchedBy.archived` is `"pending-intent"`, `"server-accepted"` or `"own-send"`; omit `observedAt`, `name: null`, `unreadCount: null`, empty `pending: {}`, `latestIncoming.available: true`; `activity` → `activityAt`; `lastMessage` omits plain-text `contentType` and `text: null`; `contact.labels` omit `observedAt`, `source`, and own `jid`.
- **`messages`, `search`**: omit `jid` on rows when filtered by `--jid` (or `messages --after`); apply message defaults below.
- **`incoming`**: listing object; omit `jid` (hoisted), `fromMe: false`, and `available: true` on rows; apply message defaults below.
- **`contact`, `resolve.contact`**: omit top-level `source` if equal to envelope; metadata omits `source`/`observedAt` when equal to enclosing entry.
- **`contacts`**: `contact.labels` omit `observedAt`, `source`, and own `jid`.
- **`status`, `start`**: omit `data.issueHistory`; summarize `data.observability` to `{configured, enabled, effective, degraded, dropped, captureCompleteness}` (+ `preferenceWatchDegraded` if `!== false`).
- **`archive`, `unarchive`, `read`, `unread`**: compact `data.localChat`, omit `data.note`. **`resync`**: omit `data.note`.
- **All other commands** (`send*`, `request`, `download`, `backup`, `events`, `group`, `pair`, `observability`): `data` unchanged.

### Omitted message defaults

Read optional message fields with defaults (`row.status ?? null`):

| Omitted field                                      | Default meaning                                                                                                                                                                                  |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `jid`                                              | Caller's `--jid` / listing `jid` (present in unfiltered `search`)                                                                                                                                |
| `fromMe`, `available` (`incoming` only)            | `false`, `true`                                                                                                                                                                                  |
| `contentType`                                      | Plain text (`conversation` / `extendedTextMessage`) when `text` is string                                                                                                                        |
| `participant`                                      | `null` (never inferred from chat)                                                                                                                                                                |
| `reactions`                                        | `[]` (present entries omit `sender: null`, `fromMe: false`)                                                                                                                                      |
| `status`                                           | `null` (`0` and all numbers kept)                                                                                                                                                                |
| `deletion`                                         | `{status: "unknown", source: null, observedAt: null}`                                                                                                                                            |
| `quote`, `contacts`, `media`, `stubType`, `editOf` | `null` (present `media` omits `fileName: null`; present `quote` omits parent `reference.jid`, null `fromMe`/`participant`, `source: "embedded"`, `state: "available"`, plain-text `contentType`) |

## `--max-text N` (`WHATSCLI_MAX_TEXT`)

Truncates `text` (and `quote.text` / `lastMessage.text`) to `N` Unicode code points with `textTruncated: true` on `chats`, `messages`, `incoming`, and `search`. Never truncates IDs, JIDs, keys, or phone numbers.

## Error codes

Failures return `{ok: false, error, code, details?}` and exit `1` (`start --foreground` uses classified exit codes; see [systemd](../operations/systemd.md)). Branch on `code`:

| Code                  | Meaning                                                                                   |
| --------------------- | ----------------------------------------------------------------------------------------- |
| `INVALID_ARGUMENT`    | Bad flags, input, key, JID, card, file size, or socket path                               |
| `KEY_CONFLICT`        | `--key` reused with different kind, recipient, content, quote, or guard                   |
| `PRECONDITION_FAILED` | Connection, pairing, allowlist, identity, media, privacy, guard, or shutdown check failed |
| `ACCOUNT_MISMATCH`    | `--expect-account` differs from linked account (nothing touched; key unused)              |
| `LOCAL_STATE`         | Local persistence, config, or backup failure                                              |
| `NOT_RUNNING`         | Socket `ENOENT`/`ECONNREFUSED` (`status`/`stop` return `ok: true, running: false`)        |
| `TIMEOUT`             | Wait expired without cancelling runtime work                                              |
| `PROTOCOL`            | Invalid, mismatched, oversized, or incomplete RPC response                                |
| `UNKNOWN`             | Unclassified error                                                                        |
