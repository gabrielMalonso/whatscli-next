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

- `running: false` (with `data.next: "start"`), or any command failing with `NOT_RUNNING` (`details.reason: "runtime-not-running"`), means no runtime serves this account, for example after a reboot: nothing was done. Run `start` with the options it last ran with (`--allow-jid`, `--offline`), then retry.
- `activeIssues` lists codes this runtime process observed. `count`, `firstAt` and `lastAt` cover the whole data directory's history; judge recency by `last24h.count`. For `decryption-or-integrity-failure`, `last24h.conversations` counts person and group chats; failures only in `last24h.status` (contacts' status stories) do not affect conversations.

## 3. Triage and read

```sh
node dist/src/cli.js chats --unread true --archived not-true --kind direct --include contact,last-message --limit 20
node dist/src/cli.js contacts --query 'Example'
node dist/src/cli.js messages --jid '12025550101@s.whatsapp.net' --limit 20
node dist/src/cli.js messages --jid '12025550101@s.whatsapp.net' --has links --limit 20
node dist/src/cli.js messages --jid '12025550101@s.whatsapp.net' --since 2026-12-18 --time-zone America/Sao_Paulo --limit 20
node dist/src/cli.js incoming --jid '12025550101@s.whatsapp.net' --after 'FICTIONAL-IN-001' --limit 20
node dist/src/cli.js calls --limit 20
node dist/src/cli.js resolve --phone '+12025550101'
node dist/src/cli.js contact --jid '123450001@lid'
```

- Always use `--archived not-true` for triage (`--archived false` hides chats with `archived: null`).
- Triage with `--unread true`. Without it, the first page is ordered by activity and includes chats you have just answered, which can push out one still waiting.
- Decide attention from `latestIncoming.id` vs the last incoming message you actually read (not `lastMessage.fromMe` alone). `latestIncoming` is the latest **stored** incoming message, which the guard checks; with `notNewestByTimestamp: true`, history sync stored it after newer messages. Still guard with its ID, not the newest-by-timestamp one.
- To read from a date, use `messages --since DAY`, not `--offset` guesses; `messages --days YYYY-MM` says which days have something stored. Give the person's `--time-zone` when this machine may be in another one ([reading by date](history.md#reading-messages-messages-search)).
- `calls` shows who called and how it ended. Say that a call was missed only with `outcome: "not-answered"`: `unknown` is not that, and `answered-elsewhere` was answered on the phone. `ringing`, `connecting` or `active` is a call that the person has now in this runtime. You can only see calls: making, answering, declining, muting and hearing one are for the person, also by the socket ([calls](history.md#calls-calls)).
- Re-read without `--max-text` if `textTruncated: true` and you need the full body.
- Address only an exact observed JID or a `resolve` result with `data.status: "confirmed"` and non-null `data.jid`. Never address by name, LID digits, `contacts`, or shared cards. Inspect `mapping: "conflict"` with `contact --jid` before sending ([identity](identity.md)).
- `0@s.whatsapp.net` is WhatsApp's own chat: it can be [read, and nothing else](identity.md). It waits for no answer, and can stay unread here also after the person reads it in WhatsApp.
- `joined` means the answer already covers both JIDs of one person: read, guard and mark it once, with either JID. Do not repeat it under `linkedPeer.jid`. A row's own `jid` is where that message is stored; use it for `--quote-id` and `react`, or name the person's number when the message is under the LID (the only way with `--allow-jid NUMBER`) ([identity](identity.md#one-person-one-conversation)).
- `archived` is the archive answer. With `archivedBasis`, it is in effect from your accepted `archive`/`unarchive` or your acknowledged send; no observation will follow, so do not re-check or repeat it. `archived: null` with `pending.archived` is an unresolved intent: inspect `request --key`, do not repeat ([archive answer](chat-state.md#archive-answer)).
- `unread` is the read answer. With `unreadBasis`, `unread: false` is in effect from your accepted `read`; a later message ends it, so do not re-check or repeat it. `unread: null` with `pending.unread` is an unresolved intent: do not repeat it ([read answer](chat-state.md#read-answer)).
- `unreadMessages: {count, atLeast?}` says how many messages are unread; with `atLeast: true` there may be more, and without the field the number is unknown, not zero ([details](chat-state.md#how-many-unread-messages)). To read them, use `messages` or `incoming`; do not use the number as a guard.
- To see how the last message of each chat begins, use `--include last-message-text` in place of `last-message`. It is at most 160 characters and marks nothing read: with `textTruncated: true`, or before you answer, read the chat with `messages`.
- Add `--observed-only` to `chats` to exclude pending intents, accepted reads and accepted or derived archive state.

## 4. Send safely

Always pick a stable `--key` **before** calling `send`, `send-file`, `send-sticker`, `send-contact`, or `react`:

```sh
node dist/src/cli.js send --jid '12025550101@s.whatsapp.net' --key 'example-msg-001' \
  --text 'Hello' --wait-ack-ms 5000

node dist/src/cli.js request --key 'example-msg-001'
```

- Use `--wait-ack-ms 5000` instead of sleeping/polling (`wait.outcome: "timeout"` is not a failure).
- **Never retry an uncertain send with a new key**, unless its record has `notSent`, which proves that the message never left. Inspect `request --key ORIGINAL_KEY` (replaying the exact key never resends).
- `ok: true` does not prove delivery; acceptance, delivery, and read are separate fields ([sending](sending.md)).
- With `readReceipts: false` in `status`, the account turned its read receipts off, and WhatsApp itself shows no reads in direct chats. The CLI still gives what it observed: do not tell the person that a contact read a message without saying so.
- `group --members` gives names and numbers of everyone in a group: use it only when the task needs to know who is there. A member without `contact.phone` and `pn` has no known number.
- In a group, `receipts` on your own message counts only the people who were seen. Say "2 people read it", never that everyone did. Ask who they are (`--include receipt-people`) only when the task needs it: someone who is absent was only not seen, `read: false` means that the reading was not seen, and the names come from `contact`. In a direct chat it has times in milliseconds (`deliveredAt`, `readAt`, `playedAt`): a missing one is unknown, so never say that the person did not read it.
- `heard` on a received voice message says whether the account played it. When it is absent, say that you do not know, never that it was not heard.
- `disappearing` on a message says that WhatsApp takes it away for the people of the chat after `seconds`. The copy here stays: do not say that the message is still on their phones. What this CLI sends has no such mark.
- **A reaction is visible to the other person** and may notify them. Use `react` only when you would also be allowed to send that person a message, never as a private marker or to test. It names one exact message (`--id`, `--from-me`), takes one `--emoji` or `--remove`, and shows in `reactions` once accepted ([reactions](sending.md#reactions-react)).
- **A sticker is a message like any other**: `send-sticker` with `--file` (a WebP) or `--sticker` (a `sha256` of `stickers`, or the one that `download` answered for one of this account's messages). Send one only when a text would also be allowed ([stickers](sending.md#stickers-send-sticker)).
- **A sticker with a sound goes with it.** When it cannot (`sound-not-brought`, `unsupported-sound`), say so and ask: use `--without-sound` only when the person chose the picture alone. `sound: null` in `stickers` means that it is not known, never that there is none ([sounds](sending.md#stickers-send-sticker)).
- `stickers --favorites` with `known: false` says that the favorites were not read yet: ask again a few seconds later, and never say that there are none. With `reason: "phone-not-answering"`, tell the person that some favorites wait for WhatsApp to be opened on their phone ([stickers of the account](sending.md#stickers-the-account-has-stickers)).
- **`favorite-sticker` changes the person's own favorites**, on their phone too. Use it only when they ask for it. Say that it is done only with `appStateResponse.status: "version-matched"` ([favorites](sending.md#adding-and-removing-a-favorite-favorite-sticker)).
- When a PN send returns `route.status: "proven"`, your message is stored under `route.jid`. After `acceptance: "server-ack"`, read and mark the conversation once, with either JID ([chat state](chat-state.md#after-a-proven-route-send)).

## 5. Mark read or archive safely

Always pass `--if-latest-incoming ID|none` with the last incoming message **you actually read** (never one with `available: false`):

```sh
node dist/src/cli.js read --jid '12025550101@s.whatsapp.net' --key 'example-read-001' \
  --if-latest-incoming 'FICTIONAL-IN-001'
```

- **`PRECONDITION_FAILED`** with `details.precondition: "if-latest-incoming"`: nothing changed (`--key` unused). Run `details.next` (`incoming --jid JID --after <guarded-id>`), read all messages, page with `--after <last-listed-id>` while `truncated: true`, wait if any has `available: false` (but never for one with `viewOnce: true`: see `unavailable-incoming` below), then run `details.retry` with `<last-listed-id>` filled in (never copy `details.latestIncoming.id` blindly).
- **Success with `feedback.latestIncomingChanged: true`**: a reply arrived during/after the mutation. Run the same `incoming --after` loop from the guarded ID and decide whether to follow up (e.g., `unread` with a new key). Do not repeat the original command.
- **`archive`/`unarchive` with `feedback.stateObservation: "accepted"`**: done; `localChat.archived` shows the value with `archivedBasis.source: "server-accepted"`. `"pending"` means the server's acceptance was not confirmed: while `request.queue.status` is `"queued"` the runtime still tries it, so inspect `request --key` later and do not repeat. `"stopped"` says why it was given up ([changes that wait](chat-state.md#changes-that-wait-for-whatsapp)).

- **`read` with `feedback.stateObservation: "accepted"`**: done; `localChat.unread` is `false` with `unreadBasis`. `"pending"` with `serverResponse: "version-matched"` means a message the command did not cover may be unread: run the `incoming --after` loop, then decide on a new `read` with a new key. With any other response it is still tried, as for `archive`: inspect later and do not repeat.

## 6. Follow refusals

Refusals carry a stable `details.reason`, and `details.next` when there is a command to run next (see [error details](output.md#error-details)). `next` is the command after the program and your `--account`/`--data-dir` (plus `--expect-account`, which `start` does not accept), shell-quoted where needed, with placeholders in `<angle brackets>` to replace with one shell word:

| `details.reason`               | Meaning and next step                                                                                                                                                                       |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `runtime-not-running`          | Code `NOT_RUNNING`; `next: "start"`                                                                                                                                                         |
| `connection-not-open`          | `details.connection` and `details.recovery` give the state; `next: "status"`, retry once `connection: "open"`; while a lost connection closes, `status` can say `open` for 30 s more        |
| `not-logged-out`               | `relink`: WhatsApp did not say that this account is out of the phone, and nothing changed; `next: "status"`. Do not insist, unlink or delete anything to get past it                        |
| `relink-active`                | A person is linking the account again; `next: "status"`, and wait                                                                                                                           |
| `runtime-stopping`             | The runtime is being stopped, and nothing was sent; `start` it, then retry the same key                                                                                                     |
| `recipient-not-observed`       | No observed conversation; for a send to a PN JID, `next: "resolve --phone +DIGITS"` (never offered for a LID)                                                                               |
| `mapping-conflict`             | PN/LID associations conflict; `next: "contact --jid JID"`, do not send until resolved                                                                                                       |
| `newer-incoming`               | Guard: `next` lists what arrived, `retry` decides again                                                                                                                                     |
| `unavailable-incoming`         | Guard: wait for content, then `retry`. A message with `viewOnce: true` never brings it: do not wait, tell the person ([guard](chat-state.md#what-counts-as-incoming))                       |
| `recipient-not-allowed`        | Runtime started with `--allow-jid` for another JID; no next step                                                                                                                            |
| `no-timestamped-message`       | The chat has no stored message with a timestamp to build the patch from; no next step                                                                                                       |
| `incomplete-message-key`       | `read`/`unread`/`archive`/`unarchive` or `react` in a group: the message to cite has no recorded author; nothing changed or sent, no next step                                              |
| `target-not-reactable`         | `react`: the ID is a notice, reaction, envelope, unreadable message or refused own send; pick a real message                                                                                |
| `cross-domain-route`           | `react`: the message is stored under a phone number WhatsApp routes to a LID; react only to messages stored in the LID chat                                                                 |
| `community-announcement-group` | `react`: not supported in a community's announcement group                                                                                                                                  |
| `group-not-verified`           | `react`, and `send` or `send-sticker` quoting your own message: the group could not be read, though the connection was not lost (`connection-not-open`); retry the same key later           |
| `file-not-found`               | Code `INVALID_ARGUMENT`; the `--file` of `send-file` or `send-sticker` does not exist: nothing was sent, `--key` unused; fix the path                                                       |
| `file-not-readable`            | Code `UNKNOWN`; `send-file` or `send-sticker` may not read `--file`: nothing was sent, `--key` unused; fix its permissions                                                                  |
| `unsupported-sticker-format`   | Code `INVALID_ARGUMENT`; `send-sticker`: `--file` is not a whole WebP image: nothing was sent, `--key` unused; choose or convert another file                                               |
| `unsupported-sticker-size`     | Code `INVALID_ARGUMENT`; `send-sticker`: the image does not have 512 by 512 pixels (`details.width`, `details.height`): nothing was sent, `--key` unused                                    |
| `sticker-too-large`            | Code `INVALID_ARGUMENT`; `send-sticker`: `--file` has more than 1 MiB: nothing was sent, `--key` unused                                                                                     |
| `sticker-not-kept`             | `send-sticker`, `favorite-sticker`: no message or favorite here has a sticker with that `--sticker` that can go again; use a `sha256` of `stickers`, or `--file` to send                    |
| `not-a-sticker`                | `favorite-sticker`: that message has no sticker: nothing was changed, `--key` unused                                                                                                        |
| `unsupported-sticker`          | `favorite-sticker`: Lottie: nothing was changed, `--key` unused; it can only be done on the phone                                                                                           |
| `sound-not-brought`            | `send-sticker`, `forward`: the sound of the sticker is not here and WhatsApp no longer gives it: nothing was sent, `--key` unused; ask the person before `--without-sound`                  |
| `sound-unknown`                | `send-sticker`, `favorite-sticker`: not known yet whether that favorite has a sound: nothing was sent or changed, `--key` unused; ask `stickers --favorites` and try again                  |
| `unsupported-sound`            | `send-sticker`, `forward`: WhatsApp would not take the sound: nothing was sent, `--key` unused; ask the person before `--without-sound`                                                     |
| `no-sound`                     | `download --sound`: that message is no sticker with a sound: nothing was downloaded                                                                                                         |
| `sticker-link-missing`         | `favorite-sticker`: the link, key or hash of the file is not stored: nothing was changed, `--key` unused; name another message with the same sticker                                        |
| `too-many-uploads`             | `send-sticker`: another file is being sent; nothing was sent, retry the same key when it ends                                                                                               |
| `output-exists`                | Code `PRECONDITION_FAILED`; the `download` `--out` already exists: nothing was downloaded or overwritten; choose a new path                                                                 |
| `output-directory-missing`     | Code `UNKNOWN`; the directory of the `download` `--out` does not exist: nothing was downloaded; choose an existing directory                                                                |
| `confirm-files`                | Code `PRECONDITION_FAILED`; `media delete-all`: `details.files` is the current number of kept files; nothing was deleted. Do not repeat it with that number unless the person confirms it   |
| `media-not-deleted`            | Code `LOCAL_STATE`; `media delete-all`: some files could not be deleted and are in `media-deleted/` or `profile-pictures/` of the data directory; the runtime tries again at its next start |
| `backup-in-progress`           | `media delete-all`: a backup is copying the files; nothing was deleted, try again when it ends                                                                                              |
| `low-disk`                     | `backup --with-media`: not enough free space (`details.neededBytes`, `details.freeBytes`); nothing was written                                                                              |
| `media-reupload-timeout`       | Code `TIMEOUT`; `download`: WhatsApp no longer has the file and the phone did not send it again in 60 s; it may still arrive, so try again later with a new `--out`                         |
| `media-stalled`                | Code `TIMEOUT`; `download`: WhatsApp stopped sending the file for 60 s; try again with a new `--out`                                                                                        |
| `media-unavailable`            | Code `UNKNOWN`; `download`: WhatsApp no longer has the file and the phone could not send it again; no next step                                                                             |

`status` shows `data.media` only when [kept media](sending.md#kept-media) stopped arriving by itself: tell the person, who may need to free disk space.

See [chat state](chat-state.md), [history](history.md), [runtime](../operations/runtime.md), and [backup](../operations/backup.md).
