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
- The daemon checks `latestIncoming` (the most recently **stored** incoming user message in the chat, in both halves of a [joined person](#a-person-with-two-jids)) immediately before persisting the intent and building the patch.
- Stored order is not timestamp order: history sync can store an older message after a live reply. Then `latestIncoming` carries `notNewestByTimestamp: true`, and `messages` shows newer messages than it. The index is not broken and `latestIncoming.id` is still the ID the guard expects; passing the newest-by-timestamp ID instead is refused with `newer-incoming`.
- The guard is part of the durable intent: exact-key replay returns the original record without re-checking; changing, adding, or dropping the guard on an existing key returns `KEY_CONFLICT`.
- Coverage is local only. It includes the other JID of a person only while the mapping is `known`.

### What counts as incoming

Counts: any `fromMe: false` message in the chat, **except** own messages, protocol/edit/revoke envelopes, reactions, system stubs, and (in groups) call offers or content-free envelopes, but not the notice of a message to be seen once (`viewOnce: true`), which counts. Missed calls, unrecognized types, and undecryptable (`CIPHERTEXT`) messages **count** (fail closed), except a `CIPHERTEXT` row whose content did arrive and is only a reaction or a protocol/edit envelope.

- While any counted incoming message in the chat has `available: false` (undecryptable/missing content), the guard refuses with `reason: "unavailable-incoming"` and lists them in `details.unavailableIncoming`. Without the guard they block nothing. The desktop app [asks in another way](../internals/overview.md#messages-without-content).
- A message with `viewOnce: true` is one of those, and its content [never comes](history.md#message-fields), not even after the person opens it on the phone. So the guard goes on refusing in that chat: do not wait or repeat. `details.unavailableIncoming` does not say which one it is: look for its ID in `messages --jid JID`. Tell the person, who can open it and mark or archive the chat on the phone. Leave the guard out only if they ask for it.
- When an unavailable message later gains content, it moves to the newest storage position so it will not be skipped.

### Handling guard outcomes

1. **`PRECONDITION_FAILED`**: nothing changed and `--key` stays unused. Inspect `details.reason` (`newer-incoming` or `unavailable-incoming`); `details.next` and `details.retry` spell out the commands:
   - `newer-incoming`: run `details.next` (`incoming --jid JID --after <id-you-named>`, or `none`) and read every listed message.
   - Repeat with `--after <last-listed-id>` while `truncated: true`.
   - Wait if any message has `available: false`, except one with `viewOnce: true`; otherwise decide again and run `details.retry` (the same command, key and JID) with `<last-listed-id>` replaced by the last ID the loop listed. Never copy `details.latestIncoming.id` blindly, as history sync can store an older message after a live reply.
   - `unavailable-incoming`: no `details.next`; unless the message has `viewOnce: true`, wait for the content, then run `details.retry` (same guard). Once the content arrives the message moves to the newest storage position, and the retry reports it as `newer-incoming`.
2. **Success with `feedback.latestIncomingChanged: true`**: a reply arrived during or after the mutation and was not covered by the patch. Run the same `incoming --after` loop from the guarded ID and decide whether to follow up (e.g. `unread` with a new key). Do not repeat the original command.

### Read what arrived after a message

```sh
node dist/src/cli.js incoming --jid '12025550101@s.whatsapp.net' --after 'FICTIONAL-IN-002' --limit 20
```

Returns `{jid, after, afterStored, messages, truncated, latestIncoming, coverage: "local"}`, oldest-stored first, with `available` on each message (omitted when `true`).

## A person with two JIDs

While a PN and a LID are [proven to be the same person](identity.md#one-person-one-conversation), they are one conversation, with one guard and one mark:

- Name either JID. The guard covers both halves, so a newer or unreadable incoming message in either one refuses the mark.
- The CLI sends one patch, to the half with the newest stored message (the LID on a tie), citing only that half's message keys. When that is not the JID you named, `request.patchJid` records it.
- `unread` and `archived` each come from the half whose state changed last, whether by an observation or by your mark. For state recorded before this order was kept, the half with the newest message answers; if its state is unknown, the other half still shows the person as unread or not archived, never as read or archived. After the conversation moved to the LID, an old PN record replayed by a resync does not take the answer from the LID. It can still change the answer while the PN half is the one that answers, because nothing was observed on the LID yet.
- Deleting the LID chat on another device also hides the PN half, until a new message arrives there.

Baileys puts the exact JID in the app-state index (`["archive", JID]`, `["markChatAsRead", JID]`) and translates nothing between PN and LID. WhatsApp Web lists a moved conversation only under the LID, so the CLI does not patch its old PN half.

### After a proven-route send

A `send` to a PN with `route.status: "proven"` stores your message under `route.jid` (a LID):

1. Send with `--wait-ack-ms 5000` and require `acceptance: "server-ack"` (otherwise inspect `request --key KEY` later; do not resend).
2. `chat` with either JID now returns the conversation with your message. While `existence.source === "send-route-server-ack"`, its LID half exists locally only because the server acknowledged your message there. If neither half had an observed state, `unread` is unknown (`null`), and so is `archived` unless the account's `unarchiveChats` setting is enabled, in which case that acknowledged send makes it `false` (`archivedBasis.source: "own-send"`, see [archive answer](#archive-answer)). If the PN/LID pair is conflicting, `chat --jid <route.jid>` returns `data: null` and nothing is joined.
3. Read `incoming --after none` (and page) and mark once with `--if-latest-incoming ID|none` as usual.

## Feedback, pending state, and observations

After a mutation, the affected field (`archived` or `unread`) becomes `null` with a `pending` intent until it resolves. Do not repeat a command or resync just because state is pending.

- **`read`**: with `feedback.serverResponse: "version-matched"` the chat counts as read: `unread` is `false`, `unreadBasis` says why, `pending.unread` is gone, and `feedback.stateObservation` is `"accepted"`. WhatsApp often sends no observation afterwards. It holds only for the messages the command covered; see [read answer](#read-answer). Otherwise the intent stays pending until an SDK observation arrives.
- **`unread`**: the intent stays pending until an independent SDK observation arrives.
- **`archive` / `unarchive`**: WhatsApp never echoes this device's own app-state patch back to it, so the server's acceptance is the last evidence that arrives. With `feedback.serverResponse: "version-matched"` the requested value is in effect at once: `archived` shows it, `archivedBasis.source` is `"server-accepted"`, `pending.archived` is gone, and `feedback.stateObservation` is `"accepted"`. Treat the chat as archived (or unarchived); no observation will follow. With `"response-received"` or `"unknown"`, the intent stays pending and is [tried again](#changes-that-wait-for-whatsapp). Archiving a [pinned chat](../internals/overview.md#pinned-chats) then unpins it, as WhatsApp Web does.

| Field                       | Values & meaning                                                                                                                                                                |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `feedback.serverResponse`   | `"version-matched"` (server version matched patch), `"response-received"` (unmatched), or `"unknown"`.                                                                          |
| `feedback.stateObservation` | `"pending"`, `"accepted"` (archive or read patch accepted and in effect), `"superseded"` (newer intent or state replaced it), `"available"` (observed boolean), or `"unknown"`. |
| `archivedBasis`             | Why `archived` is in effect without an SDK observation; see [archive answer](#archive-answer). Absent when `archived` is observed or `null`.                                    |
| `unreadBasis`               | Why `unread: false` is in effect without an SDK observation; see [read answer](#read-answer). Absent when `unread` is observed or `null`.                                       |
| `sdkReported`               | SDK's correlated local echo (`source: "sdk-local-echo"`, `requestKey`, `reportedAt`). Not independent proof.                                                                    |
| `pending`                   | Active requested intent `{key, value}`.                                                                                                                                         |

- `request.appStateResponse` persists the server response metadata and is inspectable via `request --key KEY`; `events --kind chat-archive-effective` lists each accepted or derived archive state, and `events --kind chat-read-effective` each accepted read.
- Boolean and `not-true` `chats` filters include pending intents (`matchedBy.FIELD: "pending-intent"`) and accepted or derived archive state (`matchedBy.archived: "server-accepted" | "own-send"`) and an accepted read (`matchedBy.unread: "server-accepted"`) by default. Use `--observed-only` to match only SDK observations.

## Changes that wait for WhatsApp

`archive`, `unarchive`, `read` and `unread` answer after the first patch, with WhatsApp's confirmation or without it. Without it, the runtime **keeps trying by itself**, so a change you were told is `uncertain` can still take effect later. `request.queue`, in the answer and in `request --key KEY`, says how it stands. A confirmed change has no `queue`: `appStateResponse.status` is `"version-matched"`.

| `queue.status` | Meaning                                                                                                                             |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `"queued"`     | Asked for and **not confirmed**. It is still tried; `nextAttemptAt` (Unix ms) is the next time, when it is known. Do not repeat it. |
| `"observed"`   | WhatsApp showed the requested state before any patch was confirmed. Nothing more is sent.                                           |
| `"superseded"` | A newer change of the same chat and state (`supersededBy`, its key) took its place.                                                 |
| `"stopped"`    | Given up, for `reason`. Read the chat and decide again, with a new key.                                                             |

- `queue.attempts` counts the patches that left, except those WhatsApp said it did not take. With `0`, WhatsApp has nothing of this change. With more, a `superseded` or `stopped` change may still have had its effect: `chat` shows what is known.
- **Reasons**: `expired` (24 hours passed since you asked, without a confirmation), `newer-incoming` (a message arrived after the intent), `state-changed` (another device changed or read the chat, or a message you sent unarchived it), `refused` (WhatsApp refuses this change), `account-relinked` (the account was [linked again](../operations/runtime.md#linking-the-account-again) before it was confirmed), or that of a check that no longer holds, such as `unavailable-incoming`, `recipient-not-allowed`, `mapping-conflict`, `archived-chat` or `too-many-pinned`.
- **The message check is repeated right before every patch.** It uses `--if-latest-incoming`, or without it, the last incoming message stored when you asked.
- **When it tries**: 1 s after the first failure, then twice as long each time, up to 1 h; and on a new connection or after a restart, once the messages that waited while offline arrived. If delivery of those [stalls](../operations/runtime.md#receive-continuity-and-protocol-signals), it waits.
- **When it expires**: 24 hours after you asked, also with no connection or after a restart. Nothing older than that is sent. With `attempts` above `0` it may still have had its effect, so read the chat before you ask again.
- An ended change is never tried again, and its key always returns the same record. Requests recorded before this version have no `queue` and are not tried again.
- `chat` and `chats` show a waiting change as `pending`, never as the state. Once it stops, `pending` is gone, and the state is what was observed before, or `null` when it is no longer certain.
- Messages, reactions and every other send are **never** tried again.

## Archive answer

`archived` is the one archive answer per chat: `true`, `false`, or `null` (unknown, or an intent is pending). `archivedBasis` says when it is not an SDK observation:

| `archivedBasis.source` | `archived` is in effect because                                                                                                                                       |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| (absent)               | An SDK observation: an archive synced from the phone or WhatsApp Web (`app-state.chat-action` `source: "sync"`), or the SDK's own unarchive on a message (see below). |
| `"server-accepted"`    | The server accepted this CLI's `archive`/`unarchive` patch (`key`, `serverVersion`, `at`).                                                                            |
| `"own-send"`           | With `unarchiveChats` enabled, the server acknowledged a message this CLI sent in the chat (`key`, `messageId`, `at`), which unarchives it. Always `archived: false`. |

- **Newer wins**: any later SDK observation of the chat's archive state replaces the accepted or derived value (and drops `archivedBasis`); a newer CLI `archive`/`unarchive` makes it pending again. An observation captured before the accepted intent does not override it.
- **A later message unarchives** (only while `unarchiveChats` is enabled): incoming messages and messages you send from the phone or WhatsApp Web arrive as SDK observations of `archived: false`. A message sent by this CLI (`send`, `send-file`, `send-contact`) does the same at its first `acceptance: "server-ack"` (SDK return alone does not count), for the chat that stores it (`route.jid` on a proven route), unless an archive intent or archive observation in that chat came after the send (that ack can be a delivery receipt long after a reply you then archived). It also retires an earlier pending archive intent in that chat, so the chat stays visible. It never creates a chat row, and leaves an observed `false` as observed.
- **What counts as a message**: the CLI rule covers only its own user messages, so `react` unarchives nothing. The SDK's rule (Baileys' `isRealMessage`) excludes reactions, protocol/edit envelopes and content-free stubs, which matches the `lastMessage` filter except for an unpin, with one WhatsApp exception kept as observed: someone reacting to your own message unarchives too.
- **No backfill**: chats whose archive state was never observed stay `null` until a sync, a message or one of your actions touches them.
- **Older pending intents on the PN half**: an intent an older build left on the PN yields once the runtime observes the same field on the `known` LID, and `chat` shows the LID's state. The stored intent keeps a `superseded` marker (`source: "linked-peer-observation"`) and is pending again if the mapping later becomes `conflict`.

## Read answer

`unread` is the one read answer per chat: `true`, `false`, or `null` (unknown, or an intent is pending). `unreadBasis: {source: "server-accepted", key, serverVersion, at}` appears only when `unread: false` comes from this CLI's `read`, which the server accepted, and not from an SDK observation. `unreadCount` is then `null`.

- **It covers only what the command knew.** The server's acceptance does not prove that the phone applied the mark, so the chat stops counting as read (`unread: true` or `null`) as soon as the CLI sees an incoming message that the command did not cover: a newer one, an older one that arrives late, one that cannot be decrypted, or late content for one that could not.
- **Newer wins**: a manual unread mark on any device, this CLI's `unread`, an unread count or a chat deletion ends it. An SDK observation of the read state replaces it and drops `unreadBasis`.
- **Accepted but still pending**: if such a message arrived before the response, or one was already known but not stored, `serverResponse` is `"version-matched"` and `stateObservation` is `"pending"`. Read what arrived (`incoming --after`), then decide on a new `read` with a new key.

### How many unread messages

`unreadMessages` is on `chats` and `chat` rows with `unread: true`, when the CLI knows where the unread part starts:

- `{count: 3}`: exactly three. `{count: 3, atLeast: true}`: three or more.
- **Absent**: the number is unknown (also when the only unread message was deleted), the chat was marked unread by hand, or it is not `unread: true`. Never read absence as zero; `unread` stays the read answer.
- **Where it starts**: the last message known to be read (an own-device receipt, an observed read, or this CLI's accepted `read`), or the total the phone sent in a history snapshot. The newer one wins. Reading only part of the messages on the phone lowers the number to what is left.
- **What counts**: incoming messages with their own bubble. Your own messages, reactions, edits, pins, poll votes and system notices do not, and a deleted message stops counting. Archiving changes nothing.
- **Why `atLeast`**: something after that start is not certain: a message that could not be decrypted, a missed call, one that was never stored, arrived late, came from history or shares its second with the last read one; part of a phone total was read or deleted; there are more than 1,000; or the start comes from a database an older version wrote. The number is exact again once a read goes past the doubt.
- A [person with two JIDs](#a-person-with-two-jids) has one number, under either JID.
- `unreadCount` is not this number: it stays `0`, `-1` or `null`.

## Reading observations and own-device receipts

- **Unread counters**: `0` establishes read, `-1` establishes manually unread, and any positive counter establishes `unread: true` with `unreadCount: null` (SDK reports deltas, not reliable totals). `markedAsUnread: true` establishes unread; `markedAsUnread: false` only clears the manual marker.
- **Archive preference**: follows the account's synced `unarchiveChats` setting. When enabled, later messages establish `archived: false` ([archive answer](#archive-answer)); when disabled ("keep chats archived"), messages never unarchive, an accepted archive stays `true`, and new chats may stay `archived: null` (why triage should use `--archived not-true`).
- **Own-device message reads** (as WhatsApp Web shows them): when the account's own device reads the newest incoming message the CLI has (on the phone, WhatsApp Web or another linked device), the chat becomes `unread: false` with `readObservation: {source: "own-device-receipts", scope: "newest-incoming", messages, readAt}`, in PN, LID, group and new conversations. Several messages in the newest second each need their own receipt. A later incoming message reopens it. For a [person with two JIDs](#a-person-with-two-jids), a receipt under either JID counts, and only the newest incoming message of both halves reads the chat. Another participant's receipt never reads a chat, and reading through this CLI never sends one. A receipt that arrives before its message is applied when the message is stored.
- **Manual unread markers stay**: a chat marked unread on another device (`-1`, `markedAsUnread`) or with this CLI's `unread` stays unread through receipts for messages at or before the mark; the CLI records `readReconciliation: {status: "insufficient-evidence", reason: "manual-unread-marker-unconfirmed", ...}`. It leaves through a mark-read on any device, or an incoming message newer than the mark, which turns it into an ordinary count that receipts can read (events journal `chat-unread-marker-superseded`).
- **Inspecting SDK evidence**: use `events --tail 20 --kind app-state.chat-action` (or `events --after SEQUENCE`, up to 100 per page, always ascending) to inspect decoded `local-echo` and `sync` actions without touching SQLite directly. A `sync` event is the last action of one kind for the chat in a page the SDK fetched, at the page's version: an earlier action the same page replaced is not listed.
