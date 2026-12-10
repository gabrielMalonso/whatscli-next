# Agent runbook

Every command prints one compact JSON object to stdout (diagnostics on stderr). See [JSON output](output.md) for omitted defaults and error codes.

## 1. Set session defaults once

```sh
export WHATSCLI_ACCOUNT=example          # or WHATSCLI_DATA_DIR=/abs/private/path (never both)
export WHATSCLI_EXPECT_ACCOUNT=12025550199
export WHATSCLI_MAX_TEXT=400             # optional: truncates long text/quotes with textTruncated: true
```

CLI flags override env vars. `WHATSCLI_EXPECT_ACCOUNT` is auto-ignored on `start`/`observability`.

## 2. Check status

```sh
node dist/src/cli.js status
```

Require `running: true` and `connection: "open"` before network actions. On `ACCOUNT_MISMATCH`, stop and fix the account selector (nothing was touched; `--key` stays unused).

## 3. Triage and read

```sh
node dist/src/cli.js chats --unread true --archived not-true --kind direct --include contact,last-message --limit 20
node dist/src/cli.js contacts --query 'Example'
node dist/src/cli.js messages --jid '12025550101@s.whatsapp.net' --limit 20
node dist/src/cli.js incoming --jid '12025550101@s.whatsapp.net' --after 'FICTIONAL-IN-001' --limit 20
node dist/src/cli.js resolve --phone '+12025550101'
node dist/src/cli.js contact --jid '123450001@lid'
```

- Always use `--archived not-true` for triage (`--archived false` hides chats with `archived: null`).
- Decide attention from `latestIncoming.id` vs the last incoming message you actually read (not `lastMessage.fromMe` alone).
- Re-read without `--max-text` if `textTruncated: true` and you need the full body.
- Address only an exact observed JID or a `resolve` result with `data.status: "confirmed"` and non-null `data.jid`. Never address by name, LID digits, `contacts`, or shared cards. Inspect `mapping: "conflict"` with `contact --jid` before sending ([identity](identity.md)).
- If `linkedPeer.mapping === "known"` and `hasMessages: true`, read the peer explicitly with `--jid <linkedPeer.jid>` (PN and LID histories never merge).
- `archived` is the archive answer. With `archivedBasis`, it is in effect from your accepted `archive`/`unarchive` or your acknowledged send; no observation will follow, so do not re-check or repeat it. `archived: null` with `pending.archived` is an unresolved intent: inspect `request --key`, do not repeat ([archive answer](chat-state.md#archive-answer)).
- Add `--observed-only` to `chats` to exclude pending intents and accepted or derived archive state.

## 4. Send safely

Always pick a stable `--key` **before** calling `send`, `send-file`, or `send-contact`:

```sh
node dist/src/cli.js send --jid '12025550101@s.whatsapp.net' --key 'example-msg-001' \
  --text 'Hello' --wait-ack-ms 5000

node dist/src/cli.js request --key 'example-msg-001'
```

- Use `--wait-ack-ms 5000` instead of sleeping/polling (`wait.outcome: "timeout"` is not a failure).
- **Never retry an uncertain send with a new key.** Inspect `request --key ORIGINAL_KEY` (replaying the exact key never resends).
- `ok: true` does not prove delivery; acceptance, delivery, and read are separate fields ([sending](sending.md)).
- When a PN send returns `route.status: "proven"`, your message lives under `route.jid`. After `acceptance: "server-ack"`, read and mark that conversation with `--jid <route.jid>` and its own guard; mark the PN separately only for PN messages you handled. A PN mark does not cover the LID ([chat state](chat-state.md#after-a-proven-route-send)).

## 5. Mark read or archive safely

Always pass `--if-latest-incoming ID|none` with the last incoming message **you actually read** (never one with `available: false`):

```sh
node dist/src/cli.js read --jid '12025550101@s.whatsapp.net' --key 'example-read-001' \
  --if-latest-incoming 'FICTIONAL-IN-001'
```

- **`PRECONDITION_FAILED`**: nothing changed (`--key` unused). Run `incoming --jid JID --after <guarded-id>` (or `none`), read all messages, page while `truncated: true`, wait if any has `available: false`, then retry with the last listed ID (never copy `details.latestIncoming.id` blindly).
- **Success with `feedback.latestIncomingChanged: true`**: a reply arrived during/after the mutation. Run the same `incoming --after` loop from the guarded ID and decide whether to follow up (e.g., `unread` with a new key). Do not repeat the original command.
- **`archive`/`unarchive` with `feedback.stateObservation: "accepted"`**: done; `localChat.archived` shows the value with `archivedBasis.source: "server-accepted"`. `"pending"` means the server's acceptance was not confirmed: inspect later, do not repeat.

See [chat state](chat-state.md), [history](history.md), [runtime](../operations/runtime.md), and [backup](../operations/backup.md).
