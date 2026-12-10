# Read/unread internals

Implementation constraints for Baileys `7.2.0` app-state mutations and unread tracking. See [chat-state usage](../user/chat-state.md) for the public contract.

## App-state mutations and local echoes

- `chatModify` submits a `regular_low` patch (`markChatAsReadAction` or archive) with the command's `--key` as `requestId` and every stored message at the chat's maximum timestamp boundary (avoiding equal-second `INSERT OR REPLACE` rowid ties). It does not call `readMessages`.
- **Server response**: the unbuffered `patch-response` event persists into `request.appStateResponse` and an `app-state.response` journal entry in one transaction. Only known non-send `regular_low` requests can acquire it; the first valid response is kept. For read state it never clears `pending` or advances chat state.
- **Accepted archive** (`Store.acceptArchive`): WhatsApp does not send this device's own patch back to it, so no observation follows. A `version-matched` response for an archive request that is still the chat's `pending.archived` key moves the intent to the `archive-basis` value (`source: "server-accepted"`) and journals `chat-archive-effective`. The observed `chats.json.archived` is untouched; the view and the `archived_effective`/`archived_requested` SQL columns read the basis value, and the strictly observed `archived` column is `NULL` while a basis exists.
- **Own send** (`Store.unarchiveForOwnSend`): the runtime sets `emitOwnEvents: false`, so the SDK never runs `processMessage` (and its `unarchiveChats` rule) on our sends. On a send's first `server-ack` (`Store.receipt`), when the stored creds have `accountSettings.unarchiveChats === true` and the destination chat row exists, an `archive-basis` with `source: "own-send"` makes it `false`, retiring any pending archive intent and its `sdkReported`. Skipped when the chat is already `false` (observed or accepted).
- **Basis lifetime**: a newer CLI archive intent clears it (`invalidateChatState`), as does chat deletion. An SDK archive observation clears it only when captured after it: the runtime captures `Store.archiveIntentKey` (pending key, else basis key) as `pendingKeys.archived`, the same newer-than check used for pending intents.
- **Local echo**: the runtime sets `emitOwnEvents: false`. Our Baileys fork emits a typed `local-echo` chat action carrying `requestId`, which populates `sdkReported` (`source: "sdk-local-echo"`) only for a matching active pending key, or the matching `server-accepted` basis (the response precedes the echo). Local echoes never update observed `unread`/`archived` or clear `pending`.
- **Route-established target**: the first `server-ack` of a send on a proven PN→LID route inserts an unknown-state chat row for `route.jid` with a `chat-existence` value (`Store.receipt` → `establishRouteChat`), unless the pair already conflicts. Any SDK chat observation or SDK-observed message in that chat clears the value, and `chats.delete` removes both. While the value is present, `validateTarget` accepts read/archive marks but not sends, and refuses marks once the pair conflicts.
- **Socket ownership**: every SDK listener is bound to its socket's ownership token so a replaced socket cannot write evidence.

## Pre-buffer capture and pending resolution

- Independent read/archive fields and unread increments are captured **before** Baileys' `event-buffer` consolidates them (because buffering can merge increments, absorb `READ` into upserts, or drop negative markers).
- Per-field capture-order watermarks prevent older deferred callbacks from overriding newer accepted fields. Consolidated callbacks persist metadata/content without reapplying read/archive fields.
- Any valid independent counter (`0`, `-1`, positive) or `markedAsUnread: true` establishes state and clears `pending` + `sdkReported` for that field. `null`, missing fields, and `markedAsUnread: false` alone are insufficient.
- **List filtering**: `chats` evaluates boolean/`not-true` filters in SQL against observed state, accepted or derived archive state (`archive-basis`) and active pending intents (`matchedBy`), excluding PN intents whose `superseded` marker points to an independent observation on a `known` linked LID (`supersedeLinkedPending` in `observeChat`). `unknown` uses the shown value; `--observed-only` uses observed state only.

## Own-device receipts and manual-marker qualification

- Direct delivery/read/played receipts expose a separate per-message `userReceipt` with `userJid` and `readAt` in seconds (never overwriting `messageTimestamp`).
- The runtime recognizes an own-device read only when `userJid` matches this account's PN/LID, the exact incoming key exists, and `readAt >= messageTimestamp` (groups, peer receipts, and outgoing keys never clear unread).
- **Tracked incoming range**: starting from an observed zero baseline, the store tracks the exact incoming message keys responsible for validated SDK unread increments. When every tracked key acquires a valid own-device read receipt, the runtime establishes `unread: false` (`readObservation.source: "own-device-receipts"`). Reactions are neutral to unread coverage; unknown/undecryptable payloads, snapshots, or new intents invalidate the range.
- **Manual unread markers (`-1`)**:
  - Over an unknown/unqualified baseline, an own-device receipt cannot prove the manual marker was cleared; the store records `readReconciliation: {status: "insufficient-evidence", reason: "manual-unread-marker-unconfirmed"}` and keeps the chat unread.
  - Over a known observed-zero baseline with a valid noninitial synced patch (version, action timestamp, and frontier covering the local latest boundary), a later complete `notify` increment strictly after that frontier can replace the marker with a tracked range (and record `readObservation.replacedManualMarker` once fully read). Delayed out-of-order arrival of that manual patch can rebase an existing observed-zero range under the same strict guards.
- **Ciphertext replay guard**: once decoded content is stored for an exact message identity, a later contentless `CIPHERTEXT` replay preserves the stored body, timestamp, activity, and read coverage (logging `message-content-unavailable` with `retainedContent: true`).

Cover changes with offline regressions in `test/read-unread.test.ts`, `test/pending.test.ts`, `test/effective-archive.test.ts`, `test/own-read-receipts.test.ts`, and `test/message-replays.test.ts`.
