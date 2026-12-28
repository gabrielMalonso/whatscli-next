# Archive and read state

```sh
node dist/src/cli.js archive   --jid '12025550101@s.whatsapp.net' --key 'example-archive-001' --if-latest-incoming 'FICTIONAL-IN-002'
node dist/src/cli.js unarchive --jid '12025550101@s.whatsapp.net' --key 'example-unarchive-001'
node dist/src/cli.js read      --jid '12025550101@s.whatsapp.net' --key 'example-read-001' --if-latest-incoming 'FICTIONAL-IN-002'
node dist/src/cli.js unread    --jid '12025550101@s.whatsapp.net' --key 'example-unread-001'
```

These commands send a WhatsApp app-state patch through Baileys using stored message keys. Marking a chat read does not send separate message read receipts.

## Guard against new incoming messages

Pass `--if-latest-incoming ID|none` on `read`, `unread`, `archive`, or `unarchive` to prevent acting over a reply that arrived after you last looked:

- Pass the ID of the last incoming user message **whose content you actually read** (or `none` if none existed; never pass a message with `available: false`).
- The daemon checks `latestIncoming` (the most recently **stored** incoming user message in that exact JID) immediately before persisting the intent and building the patch.
- Stored order is not timestamp order: history sync can store an older message after a live reply. Then `latestIncoming` carries `notNewestByTimestamp: true`, and `messages` shows newer messages than it. The index is not broken and `latestIncoming.id` is still the ID the guard expects; passing the newest-by-timestamp ID instead is refused with `newer-incoming`.
- The guard is part of the durable intent: exact-key replay returns the original record without re-checking; changing, adding, or dropping the guard on an existing key returns `KEY_CONFLICT`.
- Coverage is local and exact-JID only. If `chat --jid` shows a `linkedPeer` with `mapping: "known"`, inspect and guard the peer JID separately.

### What counts as incoming

Counts: any `fromMe: false` message in that exact JID, **except** own messages, protocol/edit/revoke envelopes, reactions, system stubs, and (in groups) call offers or content-free envelopes. Missed calls, unrecognized types, and undecryptable (`CIPHERTEXT`) messages **count** (fail closed), except a `CIPHERTEXT` row whose content did arrive and is only a reaction or a protocol/edit envelope.

- While any counted incoming message in the chat has `available: false` (undecryptable/missing content), the guard refuses with `reason: "unavailable-incoming"` and lists them in `details.unavailableIncoming`.
- When an unavailable message later gains content, it moves to the newest storage position so it will not be skipped.

### Handling guard outcomes

1. **`PRECONDITION_FAILED`**: nothing changed and `--key` stays unused. Inspect `details.reason` (`newer-incoming` or `unavailable-incoming`); `details.next` and `details.retry` spell out the commands:
   - `newer-incoming`: run `details.next` (`incoming --jid JID --after <id-you-named>`, or `none`) and read every listed message.
   - Repeat with `--after <last-listed-id>` while `truncated: true`.
   - Wait if any message has `available: false`; otherwise decide again and run `details.retry` (the same command, key and JID) with `<last-listed-id>` replaced by the last ID the loop listed. Never copy `details.latestIncoming.id` blindly, as history sync can store an older message after a live reply.
   - `unavailable-incoming`: no `details.next`; wait for the content, then run `details.retry` (same guard). Once the content arrives the message moves to the newest storage position, and the retry reports it as `newer-incoming`.
2. **Success with `feedback.latestIncomingChanged: true`**: a reply arrived during or after the mutation and was not covered by the patch. Run the same `incoming --after` loop from the guarded ID and decide whether to follow up (e.g. `unread` with a new key). Do not repeat the original command.

### Read what arrived after a message

```sh
node dist/src/cli.js incoming --jid '12025550101@s.whatsapp.net' --after 'FICTIONAL-IN-002' --limit 20
```

Returns `{jid, after, afterStored, messages, truncated, latestIncoming, coverage: "local"}`, oldest-stored first, with `available` on each message (omitted when `true`).

## After a proven-route send

A `send` to a PN with `route.status: "proven"` stores your message under `route.jid` (a LID), and the PN and LID conversations stay separate. Mark each conversation by its own JID:

1. Send with `--wait-ack-ms 5000` and require `acceptance: "server-ack"` (otherwise inspect `request --key KEY` later; do not resend).
2. `chat --jid <route.jid>` now returns the conversation. While `existence.source === "send-route-server-ack"`, it exists locally only because the server acknowledged your message there; `unread` is unknown (`null`), and so is `archived` unless the account's `unarchiveChats` setting is enabled, in which case that acknowledged send makes it `false` (`archivedBasis.source: "own-send"`, see [archive answer](#archive-answer)). `data: null` means no ack was observed yet, or the PN/LID pair was already conflicting.
3. Read `incoming --jid <route.jid> --after none` (and page) and mark it with `--if-latest-incoming ID|none` as usual.
4. If you also handled incoming messages in the PN conversation, mark the PN separately with its own key and its own guard.

Why both, and never one for the other: Baileys 7.2 puts the exact `--jid` in the app-state index (`["archive", JID]`, `["markChatAsRead", JID]`), and the message range lists only stored keys from that JID. It does not translate PN and LID in either direction, and incoming phone actions arrive under the JID the phone uses (`pnForLidChatAction` is itself indexed by the LID). A PN patch is therefore a separate app-state record that does not name the LID conversation or the message you sent there. Whether a phone merges it into its LID thread is decided by the phone app and is not observable here; only an independent `archived`/`unread` observation on each JID shows the effect.

## Feedback, pending state, and observations

After a mutation, the affected field (`archived` or `unread`) becomes `null` with a `pending` intent until it resolves. Do not repeat a command or resync just because state is pending.

- **`read`**: with `feedback.serverResponse: "version-matched"` the chat counts as read: `unread` is `false`, `unreadBasis` says why, `pending.unread` is gone, and `feedback.stateObservation` is `"accepted"`. WhatsApp often sends no observation afterwards. It holds only for the messages the command covered; see [read answer](#read-answer). Otherwise the intent stays pending until an SDK observation arrives.
- **`unread`**: the intent stays pending until an independent SDK observation arrives.
- **`archive` / `unarchive`**: WhatsApp never echoes this device's own app-state patch back to it, so the server's acceptance is the last evidence that arrives. With `feedback.serverResponse: "version-matched"` the requested value is in effect at once: `archived` shows it, `archivedBasis.source` is `"server-accepted"`, `pending.archived` is gone, and `feedback.stateObservation` is `"accepted"`. Treat the chat as archived (or unarchived); no observation will follow. With `"response-received"` or `"unknown"`, the intent stays pending.

| Field                       | Values & meaning                                                                                                                                                                |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `feedback.serverResponse`   | `"version-matched"` (server version matched patch), `"response-received"` (unmatched), or `"unknown"`.                                                                          |
| `feedback.stateObservation` | `"pending"`, `"accepted"` (archive or read patch accepted and in effect), `"superseded"` (newer intent or state replaced it), `"available"` (observed boolean), or `"unknown"`. |
| `archivedBasis`             | Why `archived` is in effect without an SDK observation; see [archive answer](#archive-answer). Absent when `archived` is observed or `null`.                                    |
| `unreadBasis`               | Why `unread: false` is in effect without an SDK observation; see [read answer](#read-answer). Absent when `unread` is observed or `null`.                                       |
| `sdkReported`               | SDK's correlated local echo (`source: "sdk-local-echo"`, `requestKey`, `reportedAt`). Not independent proof.                                                                    |
| `pending`                   | Active requested intent `{key, value}` (plus optional `superseded` marker on a linked PN).                                                                                      |

- `request.appStateResponse` persists the server response metadata and is inspectable via `request --key KEY`; `events --kind chat-archive-effective` lists each accepted or derived archive state, and `events --kind chat-read-effective` each accepted read.
- Boolean and `not-true` `chats` filters include pending intents (`matchedBy.FIELD: "pending-intent"`) and accepted or derived archive state (`matchedBy.archived: "server-accepted" | "own-send"`) and an accepted read (`matchedBy.unread: "server-accepted"`) by default. Use `--observed-only` to match only SDK observations.

## Archive answer

`archived` is the one archive answer per chat: `true`, `false`, or `null` (unknown, or an intent is pending). `archivedBasis` says when it is not an SDK observation:

| `archivedBasis.source` | `archived` is in effect because                                                                                                                                       |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| (absent)               | An SDK observation: an archive synced from the phone or WhatsApp Web (`app-state.chat-action` `source: "sync"`), or the SDK's own unarchive on a message (see below). |
| `"server-accepted"`    | The server accepted this CLI's `archive`/`unarchive` patch (`key`, `serverVersion`, `at`).                                                                            |
| `"own-send"`           | With `unarchiveChats` enabled, the server acknowledged a message this CLI sent in the chat (`key`, `messageId`, `at`), which unarchives it. Always `archived: false`. |

- **Newer wins**: any later SDK observation of the chat's archive state replaces the accepted or derived value (and drops `archivedBasis`); a newer CLI `archive`/`unarchive` makes it pending again. An observation captured before the accepted intent does not override it.
- **A later message unarchives** (only while `unarchiveChats` is enabled): incoming messages and messages you send from the phone or WhatsApp Web arrive as SDK observations of `archived: false`. A message sent by this CLI (`send`, `send-file`, `send-contact`) does the same at its first `acceptance: "server-ack"` (SDK return alone does not count), for the chat that stores it (`route.jid` on a proven route), unless an archive intent or archive observation in that chat came after the send (that ack can be a delivery receipt long after a reply you then archived). It also retires an earlier pending archive intent in that chat, so the chat stays visible. It never creates a chat row, and leaves an observed `false` as observed.
- **What counts as a message**: the CLI rule covers only its own user messages, so `react` unarchives nothing. The SDK's rule (Baileys' `isRealMessage`) excludes reactions, protocol/edit envelopes and content-free stubs, which matches the `lastMessage` filter, with one WhatsApp exception kept as observed: someone reacting to your own message unarchives too.
- **No backfill**: chats whose archive state was never observed stay `null` until a sync, a message or one of your actions touches them.
- **Pending intents on a linked PN**: if a person's conversation moved from PN to LID and the runtime independently observes `unread` or `archived` on the known LID, the PN's older pending intent is marked `pending.FIELD.superseded` (with `source: "linked-peer-observation"`). It stops matching `chats` boolean filters as `pending-intent` while the mapping stays `known`, without copying the LID value onto the PN (`unread`/`archived` stay `null`).

## Read answer

`unread` is the one read answer per chat: `true`, `false`, or `null` (unknown, or an intent is pending). `unreadBasis: {source: "server-accepted", key, serverVersion, at}` appears only when `unread: false` comes from this CLI's `read`, which the server accepted, and not from an SDK observation. `unreadCount` is then `null`.

- **It covers only what the command knew.** The server's acceptance does not prove that the phone applied the mark, so the chat stops counting as read (`unread: true` or `null`) as soon as the CLI sees an incoming message that the command did not cover: a newer one, an older one that arrives late, one that cannot be decrypted, or late content for one that could not.
- **Newer wins**: a manual unread mark on any device, this CLI's `unread`, an unread count or a chat deletion ends it. An SDK observation of the read state replaces it and drops `unreadBasis`.
- **Accepted but still pending**: if such a message arrived before the response, or one was already known but not stored, `serverResponse` is `"version-matched"` and `stateObservation` is `"pending"`. Read what arrived (`incoming --after`), then decide on a new `read` with a new key.

## Reading observations and own-device receipts

- **Unread counters**: `0` establishes read, `-1` establishes manually unread, and any positive counter establishes `unread: true` with `unreadCount: null` (SDK reports deltas, not reliable totals). `markedAsUnread: true` establishes unread; `markedAsUnread: false` only clears the manual marker.
- **Archive preference**: follows the account's synced `unarchiveChats` setting. When enabled, later messages establish `archived: false` ([archive answer](#archive-answer)); when disabled ("keep chats archived"), messages never unarchive, an accepted archive stays `true`, and new chats may stay `archived: null` (why triage should use `--archived not-true`).
- **Own-device message reads** (as WhatsApp Web shows them): when the account's own device reads the newest incoming message the CLI has (on the phone, WhatsApp Web or another linked device), the chat becomes `unread: false` with `readObservation: {source: "own-device-receipts", scope: "newest-incoming", messages, readAt}`, in PN, LID, group and new conversations. Several messages in the newest second each need their own receipt. A later incoming message reopens it. Another participant's receipt never reads a chat, and reading through this CLI never sends one. A receipt that arrives before its message is applied when the message is stored.
- **Manual unread markers stay**: a chat marked unread on another device (`-1`, `markedAsUnread`) or with this CLI's `unread` stays unread through receipts for messages at or before the mark; the CLI records `readReconciliation: {status: "insufficient-evidence", reason: "manual-unread-marker-unconfirmed", ...}`. It leaves through a mark-read on any device, or an incoming message newer than the mark, which turns it into an ordinary count that receipts can read (events journal `chat-unread-marker-superseded`).
- **Inspecting SDK evidence**: use `events --tail 20 --kind app-state.chat-action` (or `events --after SEQUENCE`, up to 100 per page, always ascending) to inspect decoded `local-echo` and `sync` actions without touching SQLite directly. A `sync` event is the last action of one kind for the chat in a page the SDK fetched, at the page's version: an earlier action the same page replaced is not listed.
