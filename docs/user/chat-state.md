# Archive and read state

```sh
node dist/src/cli.js archive   --jid '12025550101@s.whatsapp.net' --key 'example-archive-001' --if-latest-incoming 'FICTIONAL-IN-002'
node dist/src/cli.js unarchive --jid '12025550101@s.whatsapp.net' --key 'example-unarchive-001'
node dist/src/cli.js read      --jid '12025550101@s.whatsapp.net' --key 'example-read-001' --if-latest-incoming 'FICTIONAL-IN-002'
node dist/src/cli.js unread    --jid '12025550101@s.whatsapp.net' --key 'example-unread-001'
```

These commands send a Baileys `chatModify` app-state patch using stored message keys. Marking a chat read does not send separate message read receipts.

## Guard against new incoming messages

Pass `--if-latest-incoming ID|none` on `read`, `unread`, `archive`, or `unarchive` to prevent acting over a reply that arrived after you last looked:

- Pass the ID of the last incoming user message **whose content you actually read** (or `none` if none existed; never pass a message with `available: false`).
- The daemon checks `latestIncoming` (the most recently **stored** incoming user message in that exact JID) immediately before persisting the intent and building the patch.
- The guard is part of the durable intent: exact-key replay returns the original record without re-checking; changing, adding, or dropping the guard on an existing key returns `KEY_CONFLICT`.
- Coverage is local and exact-JID only. If `chat --jid` shows a `linkedPeer` with `mapping: "known"`, inspect and guard the peer JID separately.

### What counts as incoming

Counts: any `fromMe: false` message in that exact JID, **except** own messages, protocol/edit/revoke envelopes, reactions, system stubs, and (in groups) call offers or content-free envelopes. Missed calls, unrecognized types, and undecryptable (`CIPHERTEXT`) messages **count** (fail closed).

- While any counted incoming message in the chat has `available: false` (undecryptable/missing content), the guard refuses with `reason: "unavailable-incoming"` and lists them in `details.unavailableIncoming`.
- When an unavailable message later gains content, it moves to the newest storage position so it will not be skipped.

### Handling guard outcomes

1. **`PRECONDITION_FAILED`**: nothing changed and `--key` stays unused. Inspect `details.reason` (`newer-incoming` or `unavailable-incoming`):
   - Run `incoming --jid JID --after <id-you-named>` (or `none`) and read every listed message.
   - Repeat with `--after <last-listed-id>` while `truncated: true`.
   - Wait if any message has `available: false`; otherwise decide again and retry with the last listed ID (never copy `details.latestIncoming.id` blindly, as history sync can store an older message after a live reply).
2. **Success with `feedback.latestIncomingChanged: true`**: a reply arrived during or after the mutation and was not covered by the patch. Run the same `incoming --after` loop from the guarded ID and decide whether to follow up (e.g. `unread` with a new key). Do not repeat the original command.

### Read what arrived after a message

```sh
node dist/src/cli.js incoming --jid '12025550101@s.whatsapp.net' --after 'FICTIONAL-IN-002' --limit 20
```

Returns `{jid, after, afterStored, messages, truncated, latestIncoming, coverage: "local"}`, oldest-stored first, with `available` on each message (omitted in `compact` when `true`).

## After a proven-route send

A `send` to a PN with `route.status: "proven"` stores your message under `route.jid` (a LID), and the PN and LID conversations stay separate. Mark each conversation by its own JID:

1. Send with `--wait-ack-ms 5000` and require `acceptance: "server-ack"` (otherwise inspect `request --key KEY` later; do not resend).
2. `chat --jid <route.jid>` now returns the conversation. While `existence.source === "send-route-server-ack"`, it exists locally only because the server acknowledged your message there; `archived`/`unread` are unknown (`null`). `data: null` means no ack was observed yet, or the PN/LID pair was already conflicting.
3. Read `incoming --jid <route.jid> --after none` (and page) and mark it with `--if-latest-incoming ID|none` as usual.
4. If you also handled incoming messages in the PN conversation, mark the PN separately with its own key and its own guard.

Why both, and never one for the other: Baileys 7.2's `chatModify` puts the exact `--jid` in the app-state index (`["archive", JID]`, `["markChatAsRead", JID]`), and the message range lists only stored keys from that JID. It does not translate PN and LID in either direction, and incoming phone actions arrive under the JID the phone uses (`pnForLidChatAction` is itself indexed by the LID). A PN patch is therefore a separate app-state record that does not name the LID conversation or the message you sent there. Whether a phone merges it into its LID thread is decided by the phone app and is not observable here; only an independent `archived`/`unread` observation on each JID shows the effect.

## Feedback, pending state, and observations

After a mutation, the affected observed field (`archived` or `unread`) becomes `null` with a `pending` intent until an independent SDK observation arrives. Do not repeat a command or resync just because state is pending.

| Field                       | Values & meaning                                                                                             |
| --------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `feedback.serverResponse`   | `"version-matched"` (server version matched patch), `"response-received"` (unmatched), or `"unknown"`.       |
| `feedback.stateObservation` | `"pending"`, `"superseded"` (newer intent replaced it), `"available"` (observed boolean), or `"unknown"`.    |
| `sdkReported`               | SDK's correlated local echo (`source: "sdk-local-echo"`, `requestKey`, `reportedAt`). Not independent proof. |
| `pending`                   | Active requested intent `{key, value}` (plus optional `superseded` marker on a linked PN).                   |

- `request.appStateResponse` persists the server response metadata and is inspectable via `request --key KEY`.
- Boolean and `not-true` `chats` filters include pending intents by default (`matchedBy.FIELD: "pending-intent"`). Use `--observed-only` to exclude them.
- **Pending intents on a linked PN**: if a person's conversation moved from PN to LID and the runtime independently observes `unread` or `archived` on the known LID, the PN's older pending intent is marked `pending.FIELD.superseded` (with `source: "linked-peer-observation"`). It stops matching `chats` boolean filters as `pending-intent` while the mapping stays `known`, without copying the LID value onto the PN (`unread`/`archived` stay `null`).

## Reading observations and own-device receipts

- **Unread counters**: `0` establishes read, `-1` establishes manually unread, and any positive counter establishes `unread: true` with `unreadCount: null` (SDK reports deltas, not reliable totals). `markedAsUnread: true` establishes unread; `markedAsUnread: false` only clears the manual marker.
- **Archive preference**: follows the account's synced `unarchiveChats` setting. When enabled, incoming messages establish `archived: false`; when disabled, new chats may stay `archived: null` (why triage should use `--archived not-true`).
- **Own-device message reads**: when the account's own device reads every tracked incoming unread message since an observed read baseline, the CLI can establish `unread: false` (`readObservation.source: "own-device-receipts"`). If a prior manual unread marker cannot be confirmed cleared, `readReconciliation` records `status: "insufficient-evidence", reason: "manual-unread-marker-unconfirmed"` and the chat remains unread locally.
- **Inspecting SDK evidence**: use `events --tail 20 --kind app-state.chat-action` (or `events --after SEQUENCE`, up to 100 per page, always ascending) to inspect decoded `local-echo` and `sync` actions without touching SQLite directly.
