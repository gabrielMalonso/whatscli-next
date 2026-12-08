# Agent quick reference

Run `node dist/src/cli.js ...` from the checkout. Every command prints one JSON object to stdout; diagnostics go to stderr. All examples use fictional identifiers.

## Recommended agent defaults (environment variables)

Set environment defaults once in the shell instead of repeating flags on every call:

```sh
export WHATSCLI_ACCOUNT=example          # or WHATSCLI_DATA_DIR=/absolute/private/path (never both)
export WHATSCLI_EXPECT_ACCOUNT=12025550199
export WHATSCLI_OUTPUT=compact
export WHATSCLI_MAX_TEXT=400             # optional: truncates long bodies/quotes with textTruncated: true
```

- CLI flags always override env vars.
- Setting both `WHATSCLI_ACCOUNT` and `WHATSCLI_DATA_DIR` without a CLI selector fails with `INVALID_ARGUMENT`.
- `WHATSCLI_EXPECT_ACCOUNT` is automatically ignored on `start` and `observability` (explicit `--expect-account` is rejected on those commands).
- `WHATSCLI_OUTPUT=compact` trims healthy envelope defaults and repeated fields without changing semantics, errors, or pagination; see [JSON output](output.md).

## Check account and guard multi-account setups

```sh
node dist/src/cli.js status
```

- Require `running: true`, `connection: "open"`, and a confirmed account JID before network operations.
- When changing builds, verify `data.build.fingerprint`; `start` with `alreadyRunning: true` does not upgrade the running daemon.
- `--expect-account DIGITS|PN_JID` (or `WHATSCLI_EXPECT_ACCOUNT`) makes the daemon compare the phone-number part of its linked account JID (ignoring device suffix like `:7`) **before any read, write, or WhatsApp call**:
  - `ACCOUNT_MISMATCH`: wrong or unlinked directory; nothing was touched and any `--key` stays unused. Fix the selector; do not retry with another key.
  - `PROTOCOL`: daemon predates `--expect-account`; restart with the current build.
  - After `start`, verify with `status --expect-account` and require `running: true` (stopped daemons return `running: false` without checking the account).

## Triage and read conversations

```sh
node dist/src/cli.js chats --unread true --archived not-true --kind direct --include contact,last-message --limit 20
node dist/src/cli.js contacts --query 'Example'
node dist/src/cli.js messages --jid '12025550101@s.whatsapp.net' --limit 20 --max-text 400
node dist/src/cli.js incoming --jid '12025550101@s.whatsapp.net' --after 'FICTIONAL-IN-001' --limit 20
node dist/src/cli.js resolve --phone '+12025550101'
node dist/src/cli.js contact --jid '123450001@lid'
```

- **Triage filters**: use `--archived not-true` (includes `archived: false` and unknown `archived: null`; `--archived false` hides unknown-archive chats) and `--kind direct` (excludes groups and status broadcasts).
- **Enrichment**: `--include contact,last-message` shows contact labels/phone and who sent the newest stored person message (`lastMessage.fromMe`) in one call. Still decide whether a chat needs attention by comparing `latestIncoming.id` against the last incoming message you actually read.
- **Truncation**: when `--max-text N` (or `WHATSCLI_MAX_TEXT`) sets `textTruncated: true`, re-read without `--max-text` if you need the full message body.
- **Exact identity**: address only an exact observed JID or a PN JID from `resolve` with `data.status: "confirmed"` and non-null `data.jid`. Never address or authorize by display name, LID digits, `contacts` lookup alone, or shared contact cards. Investigate `mapping: "conflict"` with `contact --jid` before sending; see [recipient identity](identity.md).
- **Linked PN/LID peer**: `chat`, `messages`, and `incoming` on a PN or LID include an envelope `linkedPeer` hint (omitted in `compact` when `mapping: "unknown"`). If `linkedPeer.mapping` is `"known"` and `hasMessages` is `true`, read the peer explicitly with `--jid <linkedPeer.jid>`; PN and LID histories are never merged.
- **Pending intents in queues**: boolean/`not-true` filters include pending intents (`matchedBy.FIELD: "pending-intent"`). Pass `--observed-only` for observed state only. A PN intent superseded by an independent LID observation carries `pending.FIELD.superseded` and drops out of intent matching; see [chat state](chat-state.md).

## Send safely

Choose a stable `--key` **before** calling `send`, `send-file`, or `send-contact`:

```sh
node dist/src/cli.js send \
  --jid '12025550101@s.whatsapp.net' \
  --key 'example-message-001' \
  --text 'A fictional example message.' \
  --wait-ack-ms 5000

node dist/src/cli.js --output full request --key 'example-message-001'
```

- Use `--wait-ack-ms 5000` instead of sleeping and polling `request`. A `wait.outcome: "timeout"` is not a failure; acceptance remains unknown.
- **Never retry an uncertain send with a new key.** Inspect `request --key ORIGINAL_KEY` (replaying the exact key returns the original record without re-sending).
- Command success (`ok: true`) does not prove delivery. Acceptance, delivery, read, and phone confirmation are separate evidence; see [command results](evidence.md), [sending and media](sending.md), and [quoted replies](quoted-replies.md).

## Mark read or archive without missing a reply

Guard `read`, `unread`, `archive`, and `unarchive` with `--if-latest-incoming ID|none`, passing the ID of the last incoming message **whose content you actually read** (or `none` if there was none; never pass a message with `available: false`):

```sh
node dist/src/cli.js read \
  --jid '12025550101@s.whatsapp.net' \
  --key 'example-read-001' \
  --if-latest-incoming 'FICTIONAL-IN-001'
```

- **`PRECONDITION_FAILED`**: nothing changed and `--key` stays unused. Run `incoming --jid JID --after <guarded-id>` (or `none`), read every listed message, and keep paging with `--after <last-id>` while `truncated: true`. Do not proceed while any listed message has `available: false`. Then retry with the last listed ID (never copy `details.latestIncoming.id` blindly — it may be an older history-sync message).
- **`feedback.latestIncomingChanged: true` on success**: a message arrived during or after the mutation. Run the same `incoming --after` loop from the guarded ID and decide whether to follow up (e.g., `unread` with a new key). Do not repeat the original command.
- **`PROTOCOL`**: daemon predates the guard. Check `request --key` and restart with the current build.

See [chat state](chat-state.md) for what counts as incoming, pending state, and `events --tail`.

## Protect the session

- Never expose private paths, credentials, messages, or logs in reports.
- Follow [normal shutdown](../operations/runtime.md#shutdown-and-upgrades) before upgrading or copying a directory. Never delete sessions, bypass locks, or start a second runtime on an active directory.
- See [backup and recovery](../operations/backup.md) for snapshots and [observability](../operations/observability.md) for opt-in technical logs (never proof of task completion or permission to resend).
