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
| `joined` (`messages`, `incoming`)                       | The other half of the person has no chat and no messages, or is not proven                                              |
| `linkedPeer`                                            | `mapping === "unknown"` (when `"known"`: `activity` → `activityAt`, nulls and `latestIncoming.available: true` omitted) |
| `running`, `connection`, `receivedPendingNotifications` | `true` / `"open"` / `true` (or offline) on non-health commands (always kept on `status`/`start`)                        |
| `pid`, `receiveContinuity`, `inactiveIssues`            | Non-health commands (kept on `status`/`start`; `inactiveIssues` omitted when `0`)                                       |

## Per-command compaction

- **`chats`, `chat`, `contacts`**: `joined: {jid, jids: [LID, PN]}` is present only when the row covers both halves of a [proven person](identity.md#one-person-one-conversation); `messages` and `incoming` carry it beside `data`.
- **`chats`, `chat`**: `existence` (present only while the conversation is known solely from a server-acknowledged send on a proven route, see [sending](sending.md)) and `archivedBasis` (present only while `archived` is in effect from an accepted CLI patch or an acknowledged CLI send, see [archive answer](chat-state.md#archive-answer); also on a known `linkedPeer`) are kept unchanged, and so is `unreadBasis` (present only while `unread: false` comes from an accepted CLI `read`, see [read answer](chat-state.md#read-answer); also on a known `linkedPeer`); `matchedBy.archived` is `"pending-intent"`, `"server-accepted"` or `"own-send"`, and `matchedBy.unread` is `"pending-intent"` or `"server-accepted"`; omit `observedAt`, `name: null`, `unreadCount: null`, empty `pending: {}`, `latestIncoming.available: true`; `latestIncoming.notNewestByTimestamp: true` (also on `incoming`, `linkedPeer` and guard refusals) is present only when another stored incoming message has a newer timestamp ([guard](chat-state.md#guard-against-new-incoming-messages)); `activity` → `activityAt`; `lastMessage` omits plain-text `contentType`, and with [`--include last-message-text`](history.md#listing-and-filtering-chats-chats) it also has `text`, `textTruncated`, `mentions`, `deletion` and `media`, with the [defaults of a message](#omitted-message-defaults); `contact.labels` omit `observedAt`, `source`, and own `jid`.
  - `unreadMessages: {count, atLeast?: true}` is present only on an unread chat whose number is known, and is kept unchanged ([how many unread messages](chat-state.md#how-many-unread-messages)).
- **`messages`, `search`**: omit `jid` on rows when filtered by `--jid` (or `messages --after`), except on rows stored under the person's other JID; apply message defaults below.
  - `messages --has` and `messages --before` return `{jid, messages, truncated, next, coverage: "local"}` instead of an array. `next` is the value for the next `--before`, `null` at the end ([pages](history.md#reading-messages-messages-search)).
  - `messages --since` returns `{jid, since, messages, truncated, next, before, coverage: "local"}`, oldest first. `next` is the value for `--after`, and `before` for `--before`; each is `null` when there is nothing more on that side. `--after` with such a `next` also answers the following `next`; with a message ID it has no `next`, as before.
  - `messages --days` returns `{timeZone, days: [1, 17, 18], coverage: "local"}`: the numbers of the days, without repeating the chat and the month asked for, and `[]` when nothing of that month is stored.
  - `mentions: ["<jid>", …]` (also on `incoming`) is present only when the message mentions someone, and is kept unchanged ([message fields](history.md#message-fields)). `quote.mentions` is the same for the quoted message: only what its embedded copy carries, never those of a quote inside it, and absent when the quote is hidden. The sender's app can leave them out of that copy, and a quote sent by this CLI never has them. `mentionsEveryone: true` follows the same rules, for a message that mentions everyone in its group.
  - `receipts: {delivered, read}` is present only on your own messages in a group, once someone was seen to receive them ([evidence](sending.md#durable-keys-evidence-and-retries)). Absent is not zero: messages from before this field have none, or only what came later. With `--include receipt-people` it also has [`people: [{jid, read}]`](history.md#who-received-a-message-of-a-group), always with both fields. On your own messages in a direct chat it is `receipts: {deliveredAt?, readAt?, playedAt?}` instead, in milliseconds: when the person received, read and played it. Each is there only when its receipt was seen.
  - `heard: true | false` (also on `incoming`) is present only on a voice message you received, when it is known whether the account played it ([message fields](history.md#message-fields)). Absent is unknown, never "not heard".
  - `forwarded: true` and `edited: true` (also on `incoming`) are present only when seen ([message fields](history.md#message-fields)). So is `starred: true`, for a message that the account [starred](../internals/overview.md#starred-messages), and `pinned: {at, until}`, for one [pinned](../internals/overview.md#pinned-messages) in its chat. The notice that someone pinned or unpinned a message has `pin: {value, target: {id, fromMe, participant?}}`, with `value: false` for an unpin.
  - `viewOnce: true` (also on `incoming` and on the `lastMessage` of `chats --include last-message-text`) is present only on a message to be seen once whose content did not come ([message fields](history.md#message-fields)); with its content, `media.viewOnce` says it.
  - `disappearing: {seconds}` (also on `incoming`) is present only on a message that WhatsApp takes away after some time, and `seconds` is `null` when that time is not known ([message fields](history.md#message-fields)).
- **`incoming`**: listing object; omit `jid` (hoisted, except on rows stored under the person's other JID), `fromMe: false`, and `available: true` on rows; apply message defaults below.
- **`contact`, `resolve.contact`**: omit top-level `source` if equal to envelope; metadata omits `source`/`observedAt` when equal to enclosing entry.
- **`contacts`**: `contact.labels` omit `observedAt`, `source`, and own `jid`.
- **`status`, `start`**: `data.readReceipts` (`true`, `false`, or `null` when not observed) is [the account's setting](../operations/runtime.md), always present; omit `data.issueHistory`; keep `data.media` (`{keeping, paused, files, bytes, queued}`) only when the keeping of [media](sending.md#kept-media) paused by itself; `status` with no runtime returns `{running: false, data: {running: false, alreadyStopped: false, next: "start"}}`; summarize `data.observability` to `{configured, enabled, effective, degraded, dropped, captureCompleteness}` (+ `preferenceWatchDegraded` if `!== false`).
- **`archive`, `unarchive`, `read`, `unread`**: compact `data.localChat`. `data.request.patchJid` is present only when the patch went to the person's other JID, not the one named. `data.request.queue` is present only while WhatsApp has not confirmed the change, or when it ended without that ([changes that wait](chat-state.md#changes-that-wait-for-whatsapp)); `request` has it too.
- **`chats`, `chat`**: `pinnedAt` (milliseconds) only while the account has the chat, not archived, [pinned](../internals/overview.md#pinned-chats).
- **`request`** of a chat pinned by a client of the socket: `operation: {kind: "pin", jid, value}`, `messageId: null`, and `appStateResponse` and `patchJid` as a mark has.
- **`react`** and its `request`: the send record, with `operation: {kind: "react", jid, target, emoji}` (or `remove: true` instead of `emoji`) and `target: {jid, id, fromMe, participant}`, the message key the reaction named (`participant` is the author of another person's group message, else `null`).
- **`request`** of a message forwarded by a client of the socket: `operation: {kind: "forward", jid, source, text, score}`, with `mentions` when the text has any, and `media`, `bytes` and `sha256` for a file. `source` names the message, and `score` is how many times it was forwarded.
- **`request`** of a text sent by a client of the socket: `operation: {kind: "send", jid, text}`, with `quote` when it answers a message and `mentions: ["<jid>", …]` when it [mentions people](../internals/overview.md#mentioning-someone) of its group, and `mentionsEveryone: true` when it mentions all of them.
- **`request`** of a message edited by a client of the socket: `operation: {kind: "edit", jid, target, text, at}`, with `media` for a caption, `mentions` when the text keeps any, and `target`, as in `react`. `at` orders it among other edits.
- **`request`** of a message deleted for everyone by a client of the socket: `operation: {kind: "delete", jid, target, for: "everyone"}` and `target`, as in `react`. One deleted only for the account has `operation: {kind: "delete-for-me", jid, target}`, `messageId: null`, and `appStateResponse` and `patchJid` as a mark has.
- **`request`** of a message starred by a client of the socket: `operation: {kind: "star", jid, target, value}`, `messageId: null`, `target`, as in `react`, and `appStateResponse` and `patchJid` as a mark has.
- **`request`** of a message pinned in its chat by a client of the socket: `operation: {kind: "pin-message", jid, target, value, duration, at}`, without `duration` for an unpin, and `target`, as in `react`.
- **`send-sticker`**, and **`request`** of a sticker or of a file sent by a client of the socket: `operation: {kind: "send-media", jid, media, mime, caption, bytes, sha256}` with `fileName`, `gif`, `voice` (`true` for a voice message), `mentions` and `mentionsEveryone` (whom the caption mentions) and `quote` when given. A sticker has `media: "sticker"`, `path` when it came from `--file`, and `sound: {sha256, bytes}` when it went with one or `withoutSound: true` when that was asked for; `notSent` only when the message [certainly never left](sending.md#durable-keys-evidence-and-retries).
- **`notSent`** (`"connection-lost"` or `"upload-failed"`) can be in the record of any command that sends a message, with `attempt: "uncertain"`. It is [proof that the message never left](sending.md#durable-keys-evidence-and-retries), and it is absent when nobody knows.
- **`request`** of a contact saved by a client of the socket: `operation: {kind: "save-contact", jid, firstName, lastName, onPhone, was}`, `messageId: null`, and `appStateResponse` as a mark has. Its `notSent` is `"contact-changed"` or `"contacts-busy"` ([saving a contact](../internals/overview.md#saving-a-contact)).
- **`stickers`**: `data` unchanged: `{list, source, known, items, truncated}`, where each item has `sound` (`{kept, seconds}`, `false` for none, `null` for not known), and for `--favorites` also `reading`, `reason`, `coming` and `unavailable` ([fields](sending.md#stickers-the-account-has-stickers)). `items: null` is "not known", never "none".
- **`favorite-sticker`**, and **`request`** of one: `operation: {kind: "favorite-sticker", value, sha256}`, with `jid` and `target` when a message named the sticker (`sha256` is then its [name](sending.md#stickers-the-account-has-stickers), and otherwise the one that was asked for), `messageId: null`, and `appStateResponse` as a mark has. `value: false` takes it out.
- **`group`**: `data` unchanged, with `communityAnnouncements` (`null` when it is not known) and with [its members](history.md#a-group-group) only with `--members`; their `contact.labels` omit `observedAt`, `source`, and own `jid`.
- **`media delete-all`**: `data.deletedFiles`, `data.deletedBytes` and `data.deletedProfilePictures` beside the fields of `media status`.
- **`relink`**: `{relink}`, and with `--cancel` also `cancelled`. `status.data.relink` has the [same value](../operations/runtime.md#linking-the-account-again), and is omitted for an account that is not out (`null` over the socket).
- **`request`** of a call made by a client of the socket: `operation: {kind: "call", jid}`, `messageId: null`, and `callId`, the `id` of its row in `calls`. `notSent: "call-failed"` proves that nobody was called, and `callId` alone proves nothing ([calls](../internals/calls.md#the-key)).
- **`calls`**: `data` unchanged, an array in which every row has every field: `null` is "not known", and in `outcome` also "not over yet" ([fields](history.md#calls-calls)). Whether a call is muted is not there: only a client that [has its sound](../internals/calls.md#the-sound) is told.
- **All other commands** (`send*`, `request`, `download`, `media`, `backup`, `events`, `pair`, `observability`): `data` unchanged.

### `media`

Always `mimetype`, `bytes` and, for a document, `fileName`. The other fields say what the sender's phone declared, and appear only when it did:

| Field             | Meaning                                                                                                                    |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `width`, `height` | Pixels of an image, video or sticker                                                                                       |
| `seconds`         | Length of an audio or video                                                                                                |
| `pages`           | Pages of a document                                                                                                        |
| `voice: true`     | A voice message, not an audio file                                                                                         |
| `animated: true`  | An animated sticker, or a video that plays as a GIF                                                                        |
| `viewOnce: true`  | A message to be seen once; its content belongs on the phone. Without `media`, the message itself has `viewOnce: true`      |
| `sound`           | Only of a sticker with a sound: `{kept, seconds}`, whether that file is here and how long the sender says it is, or `null` |

An absent field is unknown or does not apply. A client of the socket can also ask `messages` for the thumbnail and the waveform ([overview](../internals/overview.md#media-over-the-socket)), and for its link preview, location or poll ([cards](../internals/message-content.md#cards-message-cardsts)); the CLI never prints them.

### Omitted message defaults

Read optional message fields with defaults (`row.status ?? null`):

| Omitted field                                      | Default meaning                                                                                                                                                                                  |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `jid`                                              | Caller's `--jid` / listing `jid` (present in unfiltered `search`)                                                                                                                                |
| `fromMe`, `available` (`incoming` only)            | `false`, `true`                                                                                                                                                                                  |
| `contentType`                                      | Plain text (`conversation` / `extendedTextMessage`) when `text` is string                                                                                                                        |
| `participant`                                      | `null` (never inferred from chat)                                                                                                                                                                |
| `reactions`                                        | `[]` (present entries omit `sender: null`, `fromMe: false`; a reaction this CLI sent appears once [accepted](sending.md#reactions-react))                                                        |
| `status`                                           | `null` (`0` and all numbers kept; an observed `2` or higher never goes back)                                                                                                                     |
| `deletion`                                         | `{status: "unknown", source: null, observedAt: null}`                                                                                                                                            |
| `quote`, `contacts`, `media`, `stubType`, `editOf` | `null` (present `media` omits `fileName: null`; present `quote` omits parent `reference.jid`, null `fromMe`/`participant`, `source: "embedded"`, `state: "available"`, plain-text `contentType`) |

## Issues

Each `activeIssues` entry is `{code, origin, count, firstAt, lastAt, last24h}`. An issue is active when this runtime process observed it (or, for `connection-stopped-review-required` and `offline-sync-stalled`, while that state holds).

- `count`, `firstAt`, `lastAt`: totals since the data directory's first recorded occurrence, from the `diagnostic` journal; not a recent rate. `firstAt` and `count` are `null` only for a code recorded by an old build with no journal entry; then `count` covers only occurrences since timing began.
- `last24h.count`: occurrences in the 24 hours before the response.
- For `decryption-or-integrity-failure`, `last24h` adds where they happened: `conversations` (person and group chats), `status` (`status@broadcast` stories), `other` (newsletters, broadcast lists), `unknown` (recorded before scopes were kept, or with no chat). Compact output keeps `count` and `conversations` and omits the others at `0`.

## `--max-text N` (`WHATSCLI_MAX_TEXT`)

Truncates `text` (and `quote.text`) to `N` Unicode code points with `textTruncated: true` on `messages`, `incoming`, and `search`, and on the `lastMessage` of `chats --include last-message-text`, which is never longer than 160. Never truncates IDs, JIDs, keys, or phone numbers.

## Error codes

Failures return `{ok: false, error, code, details?}` and exit `1` (`start --foreground` uses classified exit codes; see [systemd](../operations/systemd.md)). Branch on `code`:

| Code                  | Meaning                                                                                                             |
| --------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `INVALID_ARGUMENT`    | Bad flags, input, key, JID, card, missing file to send, file size, or socket path                                   |
| `KEY_CONFLICT`        | `--key` reused with different kind, recipient, content, quote, target, or guard                                     |
| `PRECONDITION_FAILED` | Connection, pairing, allowlist, identity, media, privacy, guard, existing download output, or shutdown check failed |
| `ACCOUNT_MISMATCH`    | `--expect-account` differs from linked account (nothing touched; key unused)                                        |
| `LOCAL_STATE`         | Local persistence, config, or backup failure                                                                        |
| `NOT_RUNNING`         | No runtime: socket `ENOENT`/`ECONNREFUSED`; run `start` (`status`/`stop` return `ok: true, running: false`)         |
| `TIMEOUT`             | Wait expired without cancelling runtime work                                                                        |
| `PROTOCOL`            | Invalid, oversized, cut or no RPC response: the result is not known; with `--key`, inspect `request --key`          |
| `UNKNOWN`             | Unclassified error; `details.reason` names an unreadable file to send or a missing output directory                 |

### Error details

`details.reason` is a stable machine-readable cause. `details.next`, when present, is the command to run next, written after the program and your `--account`/`--data-dir` (plus `--expect-account`, which `start` does not accept), shell-quoted where needed, with any `<placeholder>` to replace with one shell word. For `next: "start"`, keep the options the runtime last ran with (`--allow-jid`, `--offline`). Guard refusals also carry `details.retry`, the same mutation with its key to run after reading (`--if-latest-incoming none` when the chat has no incoming message). See the [agent runbook](agents.md#6-follow-refusals) for each reason.
