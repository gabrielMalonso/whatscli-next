# Architecture overview

```text
agent → CLI → private Unix socket → daemon → dispatch → runtime → Baileys
                                                            ↓
                                                          SQLite
```

## Ownership and transport

- **Single writer**: only the daemon (or standalone JSONL `probe`) owns the WhatsApp connection and SQLite handle, enforced by a lifetime SQLite writer lock. Never run two runtimes against one data directory.
- **Account selection**: the CLI resolves `--account NAME` / `WHATSCLI_ACCOUNT` to `accounts/<lowercase-name>` under the platform state dir (or `--data-dir` / `WHATSCLI_DATA_DIR`), passing only the resolved directory to the daemon. Socket paths must be `<= 100` bytes.
- **Lean CLI startup**: each CLI invocation runs without loading Baileys, SQLite, or the runtime. RPC is one newline-delimited JSON request/response per call (8 MiB response cap). Compact formatting and `--max-text` run in the CLI after the response arrives; socket payloads are unchanged.
- **Unified dispatch**: `dispatch.ts` handles parsing, `--expect-account` verification (via `expectAccount` on the request before any read/write/SDK call), the caller's `beforeExecute` refusal (the daemon refuses all but `status` while stopping), runtime execution, envelope assembly, and the error boundary for both `daemon.ts` and `probe.ts`. Observability recording runs **post-response** without `AsyncLocalStorage`.
- **Wire correlation**: `id` is reserved for RPC correlation; `download` uses `messageId`.

## Media over the socket

Any client of the socket can receive a file without writing it to its own disk. The CLI has no command for it: its stdout is JSON.

- **Request**: `{"command": "download", "jid", "messageId", "stream": true}` in place of `path`. `"reupload": true` lets the runtime ask the phone for a file WhatsApp no longer has; without it the answer is `PRECONDITION_FAILED`, `media-expired`, and the phone is not asked. WhatsApp's servers say that they no longer have a file with HTTP 404, 410 or, for older ones, 403. The phone is asked once at most: when WhatsApp still does not have the file after its answer, the reason is `media-unavailable`.
- **Answer**: the usual JSON line, with `data: {mimetype, bytes}` as the sender declared them, or a refusal and nothing else. After an `ok: true` line come blocks: a 4-byte big-endian length and that many bytes. An empty block ends them, and one last JSON line follows: `{id, ok: true, data: {bytes, sha256}}`, or an error.
- **Only the last line vouches for the file.** WhatsApp's integrity check covers the whole file, so it can fail after every byte was sent. A connection closed without that line also means the file is not whole.
- **Limits**: 3 streams at once per runtime (`too-many-media-streams`), 64 MiB per file, 60 s for the phone, 60 s without a byte from WhatsApp (`media-stalled`). View-once messages are refused (`view-once`).
- **Pace and end**: the runtime reads from WhatsApp only as fast as the client reads, and holds a few blocks at most. Closing the connection cancels the transfer and nothing else; stopping the runtime ends them all. A client that reads nothing for 150 s is disconnected, as in any command.
- **What is kept**: a [kept file](storage.md#kept-media) is served first, and a file that comes from WhatsApp is copied to the kept ones on its way. No content, thumbnail or file name goes to the log or to observability.
- **Previews**: `messages` with `"include": ["media-preview"]` adds `thumbnail` (base64 JPEG, or PNG for a sticker, up to 32 KiB) and `waveform` (base64, one level per byte) to `media`, never for a view-once message. It also adds [cards](message-content.md#cards-message-cardsts) to the row. `"receipt-people"`, alone or beside it, says [who received a message](../user/history.md#who-received-a-message-of-a-group).

### Sending a file

`send-media` is a send like the others, with the bytes after the request. The CLI has no command for it; `send-file` stays as it is, and [`send-sticker`](#sending-a-sticker) sends a sticker without its bytes.

- **Request**: `{"id", "command": "send-media", "jid", "key", "kind", "mime", "bytes", "sha256"}`, with `kind` `image`, `video`, `audio`, `document` or `sticker`. Optional: `caption` (not for audio or a sticker; it can [mention people](#mentioning-someone)), `quote` (as in `send`), `waitAckMs`; `width` and `height` together and `thumbnail` (JPEG in base64, up to 32 KiB) for an image or video; `seconds` for a video or audio; `gif: true` for a video. A document needs `fileName`, without a path. A field of another kind is refused.
- **Types**: images are JPEG or PNG; videos are MP4; audio is MP4, MPEG, AAC, OGG or AMR; a sticker is `image/webp`. For any other the reason is `unsupported-media-type`: send it as a document.
- **A voice message**: `kind: "audio"` with `voice: true`, `seconds`, and `waveform`, 64 bytes from 0 to 100 in base64. The type is exactly `audio/ogg; codecs=opus`, with one channel, which is read from the file's own header once it arrived. For anything else the reason is `unsupported-voice-format`, and nothing is recorded. An audio without `voice` goes as a sound file, also in that type.
- **An older runtime** ignores `voice` and would send a sound file. The `ready` line of one that knows it says `voice: true` too: without that, close the connection before the bytes, and nothing is sent.
- **The bytes**: wait for `{id, ok: true, ready: true}`, then write blocks as above, of 1 MiB at most, and the empty one. Do not close the writing side before the answer. A refusal, or the record of a key already used, comes in place of `ready`, and then no byte is wanted.
- **Progress**: `{id, phase: "received"}`, `{id, phase: "recorded", messageId}` and `{id, phase: "uploaded"}` lines, then the last line, the same as that of `send`. While the send goes on, a line comes every 30 s: `{id, phase: "uploading"}` before `uploaded`, and `{id, phase: "sending"}` after it. Ignore a phase you do not know.
- **What is certain**: the intent is recorded only after the whole file arrived with the size and SHA-256 announced. Closing the connection before the empty block cancels the send. After `received`, closing it changes nothing: ask `request` for the key. While the record is `null` the send may still be on its way, waiting for the recipient's route, so never use a new key: the **same** key waits for it and returns its record, or asks for the file again if nothing was recorded.
- **Refusals before anything is recorded**: `upload-incomplete`, `upload-mismatch`, `upload-stalled` (60 s without a byte), and `too-many-uploads`: one file at a time per runtime, because it stays in memory. The limit is 64 MiB. A quote is checked before `ready`, except for the route: when WhatsApp routes the number to its LID and the quoted message is stored under the number, the refusal comes after the file.
- **`notSent: "upload-failed"`** in the record is proof that the message never left: the upload to WhatsApp's servers failed or the runtime stopped during it, and the SDK builds the message only from a finished upload. `attempt` stays `uncertain`, and the key never sends again; sending the file again needs a new key. After the upload, [a lost connection](#a-message-that-never-left) can prove it too. Any other failure has no `notSent`: the message may have left.
- **On disk**: the plain file is written only to the [kept media](storage.md#kept-media), once sent. The SDK writes an encrypted copy to the system's temporary directory during its upload. It measures nothing itself: what the client leaves out goes unmeasured, because measuring would write a plain copy there.

### Sending a sticker

A client sends one in three ways, and each has the record of `send-media`, with `media: "sticker"`:

- **One the account already has**: `{"id", "command": "send-sticker", "jid", "key", "sticker"}`, with the lowercase hexadecimal SHA-256 of its file. No byte goes over the socket. `messageSticker` finds a message that still shows it, or else the [favorites](#stickers-of-the-account) do, and its file, size and marks go as they came, without the mark of a forward. It goes with its [sound](#the-sound-of-a-sticker), unless the request has `"withoutSound": true`.
- **A file of the runtime's machine**: `path`, absolute, in place of `sticker`. This is `--file`.
- **A file of the client's machine**: `send-media` with `kind: "sticker"`, `mime: "image/webp"` and at most 1 MiB, with no other field but `quote` and `waitAckMs`.

`send-sticker` also takes `quote` and `waitAckMs`, and answers one line, without progress. A file is checked by its own bytes (`stickerSize`): a whole WebP, still or animated, of 512 by 512 pixels. Otherwise the reason is `unsupported-sticker-format`, `unsupported-sticker-size` or `sticker-too-large`, and nothing is recorded. The check reads the structure and draws nothing, so damage inside the compressed picture is not found. The pinned SDK sees whether it moves.

**An older runtime** refuses all of it with `INVALID_ARGUMENT` before anything is sent: `send-sticker` is an unknown command, `sticker` an unknown `kind`, and a forward of a sticker is `not-forwardable`.

### Stickers of the account

- **Request**: `{"id", "command": "stickers", "list": "favorites"}` or `"recent"`, with an optional `limit` of 1 to 200 (20). The answer is that of the [CLI](../user/sending.md#stickers-the-account-has-stickers).
- **The picture of one**: `{"id", "command": "download", "stream": true, "sticker": "<sha256>"}`, with an optional `reupload`: the answer, blocks, limits and reasons of a [stream](#media-over-the-socket), without a message to name. A hash that no list has is `PRECONDITION_FAILED`, `sticker-not-kept`.
- **The sound of one**: [below](#the-sound-of-a-sticker).
- **When to ask again**: the journal has a `stickers` entry, `{"list": "favorites"}`, when a favorite changed, its file or its sound came, or the file was given up, when the reading ended, and when the phone answered or did not. For the recent ones, the entries of messages.
- **An older runtime** refuses both with `INVALID_ARGUMENT`, without a reason.
- **Adding and removing a favorite**: `{"id", "command": "favorite-sticker", "key", "value": true, "sticker": "<sha256>"}`, or `jid` with `target: {"id", "fromMe"}` in place of `sticker`; `"value": false` takes it out. The answer, evidence and refusals are those of the [CLI](../user/sending.md#adding-and-removing-a-favorite-favorite-sticker). An older runtime refuses it with `INVALID_ARGUMENT`.
- **Whether the sticker of a message is a favorite**: with `"include": ["media-preview"]`, `messages` adds `sticker: {"sha256", "favorite"}` to `media`. `favorite` is `null` while nobody knows: the whole list was not read yet, which `stickers` with `favorites` begins. Without `sticker` it cannot be a favorite from here: Lottie, to be seen once, deleted, or without a link. After a `stickers` entry in the journal, ask for the messages on screen again: the entry does not say which one changed.
- **How the favorites are known**: see [favorite stickers](storage.md#favorite-stickers).

### The sound of a sticker

A sticker with a sound is two files: the picture, whose SHA-256 names the sticker everywhere, and an audio, usually Ogg Opus. In a message, `audioStickerMessage` wraps a `stickerMessage` with an `audioMessage` inside.

- **What tells of it**: `sound` in each item of [`stickers`](../user/sending.md#stickers-the-account-has-stickers), and `sound: {"kept", "seconds"}` in the `media` of a message, which is of that very message. Without the field, the runtime is older or the message has none.
- **Bringing it**: `download` with `"stream": "sound"` in place of `true`, with `sticker` or with a message. The answer and blocks are those of a [stream](#media-over-the-socket), with the type and size of the sound, and it takes one of the 3 places. `reupload` is refused: the phone sends again only the picture of a message. Reasons: `no-sound` (it has none, or none is known), `media-expired`, and those of any stream. An older runtime refuses the value with `INVALID_ARGUMENT`; on the same machine, `soundPath` in place of `path` does the same.
- **Playing both**: the picture and the sound are two requests. Bring both whole, and only then start them together. Their lengths can differ, and `seconds` can be rounded or `null`: the audio itself says when it ends.
- **Sending**: the pinned SDK takes the second file in `sound`, uploads both and wraps them. It refuses what WhatsApp Web would drop (`canSendSound` has the same limits) only after the intent is recorded, so the runtime checks first. With one upload that failed, `notSent: "upload-failed"` still holds: the SDK builds the message from both.
- **How it is known and kept**: [storage](storage.md#sounds-of-stickers).

### Forwarding a message

`forward` sends the content of a stored message again, to any chat the runtime may send to. The CLI has no command for it.

- **Request**: `{"id", "command": "forward", "jid", "key", "source": {"jid", "id", "fromMe"}}`, with `participant` in `source` when a group has the same ID from two people. `jid` receives it; `source.jid` is the chat of the message, under either JID of a proven person. Optional: `waitAckMs`.
- **What goes**: text; or a photo, video, audio (a voice message stays one) or document, with its caption, preview, size, length and pages; or a sticker, still or animated, with what its sender said of it (such as made with AI, and its description). The mentions go with the text, as in WhatsApp; the quote and the preview of a link do not. The file goes up again from the [kept copy](storage.md#kept-media); without one it comes from WhatsApp first, or from the phone, and is kept.
- **The mark**: as in WhatsApp, the message says "Forwarded" and carries how many times it was. An own message that was not forwarded before gets no mark.
- **Recorded**: the source, the text or caption, the mentions, the count, and the kind, size and SHA-256 of the file, once the file is here. The same key returns that record, also when the source was edited or deleted since. A source deleted or edited (`source-changed`) while its file or the route comes is refused, and nothing is recorded. One deleted later, while the file goes up to WhatsApp, still goes out.
- **Refusals before anything is recorded**: `not-forwardable` (stickers in Lottie, video notes, contacts, polls and everything else not listed above, or a file whose type is not known), `view-once`, `too-many-uploads`, and for a file that cannot be brought the reason of the [download](#media-over-the-socket), or `media-not-brought`. A sticker with a sound goes with it, or not at all: `sound-not-brought` or `unsupported-sound`. A message that is deleted or not stored has no reason.
- **Time**: there are no progress lines. A client that hears nothing for 150 s is disconnected and the forward goes on: the same key waits for it and returns its record.
- **`notSent: "upload-failed"`** means the same as in [sending a file](#sending-a-file).

### Mentioning someone

A message to a group can mention people of it. The CLI has no option for it.

- **Request**: in `send`, `"text": {"text", "mentions": ["<jid>", …]}` in place of the string, and the same in `text` of [`edit`](#editing-a-message) and in `caption` of [`send-media`](#sending-a-file). Each JID is the `jid` of a member in [`group`](../user/history.md#a-group-group) with `members`, and the text has it as `@` and the part before its `@`: `@900000000000202` for `900000000000202@lid`.
- **Everyone**: `"mentionsEveryone": true` in the same object, alone or beside `mentions`, and `@all` in the text. It goes as WhatsApp Web sends it: the words `@all` in any language, and the mark `nonJidMentions: 1` in place of JIDs. Not in an `edit`: WhatsApp Web offers it in none, and its edits leave the mark out.
- **An older runtime** refuses it with `INVALID_ARGUMENT`, and sends nothing. That is why the mentions are not a field beside the text: it would ignore the field and send the digits alone.
- **What goes**: the text as it is, and the JIDs in `mentionedJid`, as WhatsApp Web sends them. For a text the group is asked for once, also when it answers a message of the account; for a file, again after its upload.
- **Recorded**: `mentions` beside `text` or `caption` in the operation. The same key with other mentions is `KEY_CONFLICT`.
- **Refusals before anything is recorded**: `mentioned-not-in-group`, with the JIDs in `details.mentions` (somebody left, or the group now names its people in another way: read the members again), `community-announcement-group` (WhatsApp Web mentions nobody there) and `group-not-verified`. For a file they come before `ready`. A list that is empty, repeats somebody, names a JID that the text does not have, or goes to a direct chat is `INVALID_ARGUMENT`.
- **Who may mention everyone**, as in WhatsApp Web: anyone in a group of fewer than 33 people, and from there on only administrators. The number is the default of a property (`admin_only_mention_everyone_group_size`) that WhatsApp can change without notice, and the runtime does not read it. Refusals before anything is recorded: `only-admins-mention-everyone`, and `administrator-unknown` when the group does not say which member is this account.
- **Not covered**: a mention of another group. A [forward](#forwarding-a-message) of a message that mentions everyone takes only its words.

### Editing a message

`edit` changes the text of one message of the account, or the caption of its photo or video, for everyone in the chat. The CLI has no command for it.

- **Request**: `{"id", "command": "edit", "jid", "key", "target": {"id", "fromMe": true}, "text"}`. In a group `text` can also [mention people](#mentioning-someone). Optional: `waitAckMs`. `jid` is the chat, or the person's number for a message stored under the LID.
- **What goes**: the new text or caption, and the mentions. With a plain `text` they are those of the message whose `@` is still in it; with `{"text", "mentions"}` they are exactly the ones named, old and new. Only who the message did not mention yet has to be in the group. A mention of everyone is lost. The quote and the file do not go, as in WhatsApp Web: every device keeps them. A caption cannot be emptied.
- **When it shows here**: once the server accepts it or, in a group, at the first receipt of a participant. The message keeps its ID, place and time, and gets `edited: true`. Until then, or after an error, it stays as it was. A newer edit from the phone wins over one accepted late.
- **Refusals before anything is recorded**: `not-own-message`, `not-editable` (anything else, also the caption of a document, a photo or video without a caption, and a view-once one), `forwarded-message`, `same-text` (unless an earlier edit may be out there), `edited-later` (the last edit has a later time than the clock of the runtime, so no device would show this one: try again after it), `too-old-to-edit` (more than 15 minutes, when WhatsApp stops offering it), `cross-domain-route`. A deleted or not stored message has no reason.

### Deleting a message

`delete` with `"for": "everyone"` asks WhatsApp to delete one message of the account for everyone in the chat. With `"for": "me"` it deletes a message only [on the account's own devices](#only-for-the-account). The CLI has no command for it, and there is no undo.

- **Request**: `{"id", "command": "delete", "jid", "key", "target": {"id", "fromMe": true}, "for": "everyone"}`. Optional: `waitAckMs`. `jid` is the chat, or the person's number for a message stored under the LID, as in [`react`](../user/sending.md#reactions-react).
- **When it shows here**: once the server accepts it (`acceptance: "server-ack"`) or, in a group, at the first receipt of a participant. The message keeps its place and time, with `deletion: {"status": "deleted", "source": "revoke"}` and no content. Until then, or after an error, it stays as it was. That says nothing about each person's device: one that was offline, or an old version, can still show the message.
- **Refusals before anything is recorded**: `not-own-message`, `not-deletable` (a reaction, notice, edit or other envelope, or a message WhatsApp refused), `too-old-to-delete` (more than 2 days: it is better to refuse than to show as deleted what the other person still sees), `cross-domain-route`. A message already deleted or not stored has no reason.
- **What it does not change**: the archive state, the unread count and the chat's activity. A [kept file](storage.md#kept-media) of the message stays on the disk, as when the phone deletes it.

#### Only for the account

- **Request**: the same, with `"for": "me"` and without `waitAckMs`. `target` can also be another person's message, of any age, with `participant` when a group has the same ID from two people. The other person is not told and keeps the message.
- **How it goes**: as a `deleteMessageForMe` record in the app state, like `archive` and `read`, not as a message. Files that a phone saved in its gallery are left alone (`deleteMedia: false`).
- **When it shows here**: once the server's response matches (`appStateResponse.status: "version-matched"`), with `deletion.source: "messages.delete"`. With another response, or none, the message stays. A new key can then ask again: doing it twice changes nothing.
- **Refusals before anything is recorded**: `not-deletable`, `no-timestamped-message`, and `incomplete-message-key`: in a group the record names another author by LID, and that LID is not recorded.

### Pinned chats

- **Reading**: a pinned chat has `pinnedAt` in `chats` and `chat`: when the account pinned it, in milliseconds. Without the field the chat is not pinned, is archived, or WhatsApp did not say. For a person with a number and a LID, the last change on either answers. The order of `chats` does not change. A client of the socket can ask for them alone with `{"command": "chats", "limit", "offset", "pinned": true}`, the last one pinned first, as WhatsApp shows them.
- **Pinning**: `{"id", "command": "pin", "jid", "key", "value": true}`, or `false` to unpin. The CLI has no command for it. It is a record of the app state, like `archive`: nothing is sent to the chat, and the same key never acts twice. The record names the LID of a person when it is known. Without a confirmation it is [tried again](#a-queued-answer).
- **When it shows here**: once the server's response matches (`appStateResponse.status: "version-matched"`). With another response, or none, nothing changes yet, and `queue` in the record says that it is still tried or how it ended.
- **Archiving** a pinned chat, also with the CLI, unpins it, as in WhatsApp Web: a second record follows that of the archive, so the chat does not come back pinned. It goes only after the archive is confirmed, and the answer to the archive does not wait for it. The request does not name it; the `archived-chat-unpin` event in the journal has its key and result. When it fails, or the runtime stops before it, nothing repeats it: the chat stays archived and comes back pinned.
- **Refusals before anything is recorded**: `too-many-pinned` (WhatsApp keeps three, and none is unpinned to make room; one that is still tried counts too) and `archived-chat`.

### A person in the contacts

`saved-contact` says what WhatsApp has of a person in the account's contacts, for a client that is about to change it. The CLI has no command for it.

- **Request**: `{"id", "command": "saved-contact", "jid"}`, with the JID of the number.
- **Answer**: `{jid, saved: false}`, or `{jid, saved: true, firstName, lastName, onPhone}`. `onPhone` says whether the phone's own contacts have it too, and is `null` when the record does not say. `lastName` is empty when the whole name does not begin with the first one.
- **It asks WhatsApp every time**, for [all the contacts or only for what changed](storage.md#the-accounts-contacts). It needs the connection, and changes nothing.
- **Refusals**: `contacts-not-read`, with a `cause` (`incomplete`, `missing-key`, `code-<number>` or `other`); `unknown-contact-fields`, when the record has something that this version would lose if it wrote it again; `saved-without-number`, for a person who is in the contacts by the LID only; `mapping-conflict`.

### Saving a contact

`save-contact` puts a person in the account's contacts, or changes one who is there. It is the contact of WhatsApp, and with `onPhone` it goes to the phone's own contacts too. The CLI has no command for it, and none takes a contact out.

- **Request**: `{"id", "command": "save-contact", "jid", "key", "firstName", "lastName", "onPhone", "was"}`. `jid` is that of the number, `lastName` can be empty, and `was` is what [`saved-contact`](#a-person-in-the-contacts) answered, without its `jid`. `onPhone` can be `null` only when it was `null` there, and the record then goes on not saying it.
- **What goes**: the whole record that WhatsApp has, with only the names and the switch changed. Names that are the same are left as they were written. A new one has the LID too, when it is known.
- **Never over another change.** The contact is read again before anything is recorded, and right before each patch, of which one leaves at a time, the version is compared. WhatsApp refuses a patch for an older version; then nothing was written, and the contact is read and compared again, three times at most.
- **When it shows here**: once the server's response matches (`appStateResponse.status: "version-matched"`), by the name that was written. That is WhatsApp's acceptance. Nothing tells whether the phone put it in its own contacts. Known limit: the SDK holds its notices for a moment, so when the phone renames the same contact right before, that older name can come after and show here until the contact changes again. WhatsApp has the right one.
- **Without a usable answer** it stays `uncertain` and is not tried again. `saved-contact` tells later what became of it.
- **`notSent`** proves that nothing was written: `contact-changed`, when somebody changed that contact meanwhile, or `contacts-busy`, when the contacts could not be compared again.
- **Refusals before anything is recorded**: those of `saved-contact`; `contact-changed`; `recipient-not-observed`, for a number that WhatsApp neither gave beside a LID nor confirmed with `resolve`; `recipient-not-allowed`.

### A queued answer

`archive`, `mark-read` and `pin` take `"queued": true` over the socket. The answer then comes once the intent is saved, and does not wait for WhatsApp. The CLI has no option for it.

- **Request**: `{"id", "command": "archive", "jid", "key", "value": true, "queued": true}`. It is not part of the intent: the same key without it is the same change.
- **Answer**: in the usual shape (`data.request` for `archive` and `mark-read`, `data` itself for `pin`), with `queue: {"status": "queued", "attempts": 0}`, `attempt: "uncertain"` and no `appStateResponse`. That means asked for, not accepted. `localChat` shows it as `pending`.
- **Its result**: ask `request` for the key. Confirmed: no `queue`, and `appStateResponse.status: "version-matched"`. Otherwise `queue` says that it is still tried, or [how it ended](../user/chat-state.md#changes-that-wait-for-whatsapp).
- **Refusals before anything is recorded** are the same, except that a lost connection which the runtime opens again by itself (`recovery.state` `connecting` or `waiting-retry`) refuses nothing: the change waits for it.
- **Pins** that wait count for the limit of three, and an unpin that waits frees its place: the pin after it waits for it.

#### Messages without content

`archive` and `mark-read` with `ifLatestIncoming` take `"allowUnavailable": true` over the socket. The messages without content that are already there then do not refuse the change. Only the desktop app sends it, and the CLI has no option for it ([decision](../decisions.md#chat-state-archive-and-read)).

- **What still refuses it**: anything stored after the message named, with or without content, and an earlier one that gained its content, which moves to the newest place. Both are `newer-incoming`.
- **While it waits**, the same is checked before each request, also after a restart. If the message named had no content, its content ends the change too, as `newer-incoming`.
- **It is part of the intent**, as the guard is: the same key with and without it is a `KEY_CONFLICT`. Without `ifLatestIncoming`, or with a value other than `true`, it is `INVALID_ARGUMENT`.
- **An older runtime** ignores it, and refuses with `unavailable-incoming`.

#### How changes wait

- **One place sends** (`sendChanges` in `runtime-app-state.ts`): it takes a list of changes of one collection and sends it in one request, with the SDK's `appPatches`. Only one request is on its way at a time, so all that is asked for meanwhile goes together in the next one, and a newer change replaces those still waiting. The unpin of an archive goes the same way, after the request that confirmed the archive.
- **Before each request** (`chat-change-queue.ts`) the queue checks, for each change, the newest incoming message, stored or only announced (not for a pin), the state of the chat, its age, and everything that was checked when the change was asked for. It also names the JID the person's conversation has at that moment.
- **No sync goes before a change just asked for.** WhatsApp refuses a request over a change that this device does not know (a conflict): it takes nothing of it, and the SDK brings that change. Then everything is checked again, and what still holds goes at once, up to three requests in all. After that, or when the collection cannot be synced, it waits like any failure.
- **A change expires** 24 hours after it was asked for (`queue.reason: "expired"`). The time is saved with the intent, so it goes on through restarts, and also counts for what an older build left waiting. The runtime checks it at the start, before each request and with a timer that needs no connection, but not while a request is on its way: an answer that comes in time counts. When the clock is before the moment it was asked for, the 24 hours start again from now. A clock that jumps forward expires it early, and nothing is sent.
- **WhatsApp takes all of a request or nothing.** A list above its limit (100 changes or 10,000 bytes, about 40 archives) goes in halves. So does one that it refuses, until only the change it does not take is stopped.
- **Without an answer** every change of the request is uncertain. A change that was twice in that place goes alone, because it may be what fails the others.
- **Before trying again** it syncs the collection, so a change of another device is seen first. An own patch whose answer was lost comes back in that sync, and is known by its time: the change ends as `observed`, and does not count as another device over a newer change.
- **A connection that ends within 5 s of a failed patch** may have ended because of it, so that change keeps its wait on the next one.

### Starred messages

- **Reading**: a starred message has `starred: true` wherever messages are listed. Without the field it is not starred, or WhatsApp did not say. A client of the socket can ask for them alone, the newest message first: `{"command": "starred", "limit", "offset"}`, with an optional `jid` for one chat. Not listed: a message that is deleted, was in a chat deleted since, or is not stored here, also when only an edit of it is. The stars given in a group before this version can be missing, because the runtime did not keep them.
- **Starring**: `{"id", "command": "star", "jid", "key", "target": {"id", "fromMe"}, "value": true}`, or `false` to unstar. The CLI has no command for it. It is a record of the app state, like `archive`: nothing is sent to the chat, nobody is told, and the same key never acts twice.
- **When it shows here**: once the server's response matches (`appStateResponse.status: "version-matched"`). With another response, or none, nothing changes, and a new key can ask again.
- **Refusals before anything is recorded**: `not-starrable` (a reaction, notice, edit or other envelope, or a message WhatsApp refused) and `incomplete-message-key`, as in a [deletion only for the account](#only-for-the-account). A deleted or not stored message has no reason.

### Pinned messages

A message pinned in a chat shows at its top for everyone in it. It is not a [pinned chat](#pinned-chats), which only the account sees.

- **Reading**: a pinned message has `pinned: {"at", "until"}` in `messages`, `incoming`, `search` and `starred`, in milliseconds; `until` is `null` for a pin without an end. A client of the socket can ask for those of a chat, the newest message first, as WhatsApp shows them: `{"command": "pinned-messages", "jid"}`. A pin counts whoever made it, until its time is over or someone unpins it. A message that is deleted, or not stored here, is not listed.
- **Pinning**: `{"id", "command": "pin-message", "jid", "key", "target": {"id", "fromMe"}, "value": true, "duration": "7d"}`, with `24h`, `7d` or `forever`. To unpin, `"value": false` without `duration`. Optional: `waitAckMs`. The CLI has no command for it. It is a message to the chat, with the intent and evidence of any send: the others see that the account pinned it. A message stored only under the number of a person whose LID is in use cannot be pinned from here, as in a [reaction](../user/sending.md#reactions-react).
- **Its notice in the chat**: the row of a pin or an unpin in `messages` has `pin: {"value", "target": {"id", "fromMe"}}`, with `value: false` for an unpin, and the author as `participant` for another person's message in a group. The target is as this account sees it. When it is not stored here, that comes from the pin alone, and `fromMe` is `null` if the pin does not tell, as for one received in a direct chat. An own pin has it before the server accepts it too: `status` tells.
- **In the list of chats**: a pin of anyone is the `lastMessage` of the chat, with its own `timestamp` and `contentType: "pinInChatMessage"`, as in WhatsApp ("You pinned a message"); one of the account, once accepted. It does not change `activity`, which orders the chats, nor `unread` or `latestIncoming`, and `incoming` does not list it. So the time to show in the row is `lastMessage.timestamp`, later than `activity.timestamp` after a pin. An unpin changes nothing there; one by another person was not observed in WhatsApp. What an older build made of a pin stays until something newer changes it: the place of the chat and its unread state.
- **When it shows here**: once the server accepts it or, in a group, at the first receipt of a participant.
- **Refusals before anything is recorded**: `not-pinnable` (a reaction, notice, edit or other envelope, or a message WhatsApp refused), `only-admins-can-pin` (a group whose settings only administrators change), `group-not-verified`, `incomplete-message-key`, `cross-domain-route`, and `too-many-pinned-messages`: WhatsApp keeps four in a chat. `details.oldest` then names the one WhatsApp would replace, the oldest message. None is unpinned to make room: a client can ask the person, unpin it, wait until the server accepts that, and pin the new one. A pinned message that is not stored here takes a place too, and so does a pin sent less than a minute ago, without an answer yet. `details.oldest` is chosen among the stored ones.

### Profile pictures

The small picture of people, groups and the account itself, for a client that draws a list. The CLI has no command for it: a picture says nothing that an agent acts on.

- **Request**: `{"id", "command": "profile-pictures", "jids": [...]}`, with 1 to 50 JIDs. Ask for those on screen, not for the whole list.
- **Answer**: at once, `data: {pictures, paused, retryAt?}`, with one row for each distinct JID, in the order asked:
  - `{jid, state: "kept", at, mimetype: "image/jpeg", data}`: the picture in base64, up to 64 KiB, and when WhatsApp gave it, in milliseconds. `outdated: true`: WhatsApp said that there is another one now.
  - `{jid, state: "none", at}`: at that time the person or group had none, or did not show it to this account. WhatsApp does not always say which.
  - `{jid, state: "unknown"}`: nothing is known. `reason: "not-observed"`: this account has no chat, contact or mapping of that JID, and since the runtime started no client read a group with it among the `members`, or a message that it wrote with `messages`, and no `resolve` confirmed its number. WhatsApp is not asked about a stranger. The JIDs of the account itself, from its credentials, never have this reason. A runtime from before 2026-12-29 can give it for them: there, do not ask again until the next connection.
- **`pending: true`** on any row: WhatsApp is being asked, or will be. Ask again in a few seconds for those still on screen. Without it nothing is on its way: use what came.
- **`paused`** says why nothing can be asked now, or `null`: `offline` (no connection, or what waited while offline is still arriving), `low-disk` (less than 1 GiB free), `storage-error` or `resting`. The last two have `retryAt`, in milliseconds, when it is known. What is here is still served.
- **Pace**: one question at a time, 1 s apart and 20 a minute at most. WhatsApp publishes no limit: the dozen or so chats of a screen come in seconds, and going down a long list never asks faster than that. The last request goes first, and the queue keeps 100. A person asked for twice, or under both JIDs, is one question. For a number whose LID is not known the SDK looks the LID up first, which is one more small query outside this count.
- **When it fails**: the person waits 10 minutes. After three failures in a row nothing is asked for 1 minute, then 10. When WhatsApp says that it is too much (429), for 10 minutes, then 1 hour, then 6. An answer ends the count. A failure is `unknown`, or the old picture, never `none`.
- **Two JIDs**: a [proven person](../user/identity.md#one-person-one-conversation) has the same picture under both, and so has the account when its credentials name both. A picture is never shown under a JID that is not proven to be of that person.
- **What is kept**: see [profile pictures on disk](storage.md#profile-pictures).

### Pairing and unlinking

For a client of the socket that shows a person their accounts. The CLI has no command for the QR itself nor for unlinking: `pair qr` still writes a private file and answers its path, so no image reaches the output of an agent.

- **The QR itself**: `{"id", "command": "pair-qr", "inline": true}` answers `data: {png, sensitive: true, generatedAt}`, with the image in base64, and writes no file. Whoever scans it links the account: keep it in memory, and never in a log. It changes after 60 s and then every 20 s, so ask again every few seconds while it is on screen; the same one gives the same image. Without one yet, or once linked, it is `PRECONDITION_FAILED`: `status` has `qrAvailable` and `hasLinkedCredentials`. An older runtime ignores `inline`, writes the file and answers `imagePath`. The probe refuses it, because it answers on stdout.
- **Unlinking**: `{"id", "command": "unlink", "phone": "12025550100"}` takes this device out of the linked devices of the account, as "Log out" does in WhatsApp Web. `phone` must be the number of the linked account, or it is `ACCOUNT_MISMATCH` and nothing is asked. It needs an open connection.
  - `data: {unlinked: true}` only when WhatsApp answered, or ended the connection because the device is out (`401`). `alreadyUnlinked: true`: it was out before, also when the phone did it. Without either it is `UNKNOWN` with `details.reason: "unlink-unconfirmed"`: once connected again, `status` tells, and asking again is safe.
  - The runtime then stays in `intervention-required` with `logged-out`. It erases nothing: the history, the kept media and the old credentials stay in the data directory.
  - Tested only against a fictional SDK. What WhatsApp answers was not observed on a real account yet.

### Linking the same account again

After the phone takes this device out, `relink` links the account again in the same data directory ([for a person](../operations/runtime.md#linking-the-account-again)). `src/relink.ts` does it.

- **When.** Only while `status.data.relink` is `{state: "available"}`: WhatsApp itself said, to the last connection of this process, that the device is out. That is a `<failure reason="401">` or a `<stream:error>` that means 401, or the confirmation of an `unlink`. The SDK also calls `logged-out` an HTTP 401 of the handshake, which a proxy can give, so that code alone is no proof. A new connection forgets it. Otherwise it is refused with `not-logged-out`.
- **A connection of its own.** It has new credentials for each try, in memory only, no key store, no history and no presence. The runtime has no other connection meanwhile: `reconnect` and `unlink` are refused with `relink-active`.
- **The same number**, as WhatsApp gives it in `pair-success`, never the one that was typed. The new credentials then take the place of the old ones in one transaction with the end of the [changes that waited](#how-changes-wait), or nothing changes. Out go the keys of the device before: `pre-key`, `session`, `sender-key`, `sender-key-memory`, `app-state-sync-key`, `app-state-sync-version`, `device-list` and `identity-key`. All else stays. That is before the SDK answers WhatsApp, so a failure there links nothing.
- **Another number, or none.** The SDK tells the number (`creds.update`) before it answers `pair-success`, and only that answer links the device. The runtime writes an `error` to WhatsApp in its place, and ends the connection at once, so the SDK cannot answer. Nothing of that account is written, shown or logged, and `ended` is `other-number`. A test holds the pinned SDK to this order. What the phone shows was not observed on a real account yet.
- **The history comes once more**, as for any device that was just linked. It adds what is missing. A chat of it does not change read or archive when something newer is here: a later message, or a change of that state after the link (`src/relinked-history.ts`). Pins already go by [their version](#pinned-chats).
- **It ends by itself** when 5 minutes go by without anybody asking for the QR or a code: `ended` is `unattended`.
- **The journal** has `relink` with each new state, and `relinked` once the credentials changed. Neither has a number.

## Reading by date

`messages --since` and `messages --days` are commands of their own over the socket, with the answers of the [CLI](../user/output.md#per-command-compaction).

- **Requests**: `{"id", "command": "messages-since", "jid", "since": "2026-12-18", "timeZone": "America/Sao_Paulo", "limit": 50}`, with the `include` of `messages`, and `{"id", "command": "message-days", "jid", "month": "2026-12", "timeZone"}`. `timeZone` is always needed: the runtime does not guess it from its machine.
- **Going on**: `messages` with `afterId: next` or `beforeId: before`. The order inside one second is that of the plain listing, which `afterId` with a message ID does not follow.
- **An older runtime** refuses both with `INVALID_ARGUMENT`, without a reason. A time zone that the runtime does not know has the reason `unknown-time-zone`.

## Hearing of a change

A client of the socket can ask to be answered when something changes, instead of asking again and again. The CLI has no option for it: an agent asks once and gets what there is.

- **Request**: `{"id", "command": "events", "after": 812, "tail": 1, "waitMs": 25000}`, with the last `sequence` the client knows. `waitMs` is 1 to 60000; `kind` and `tail` mean what they always did. One request and one answer for each connection, as in any command.
- **`takesCalls: true`**, only with `waitMs`, also says that [this client takes calls](calls.md#a-client-that-takes-calls). An older runtime ignores it.
- **Answer**: the usual one, `data` with the entries after `after`. With something there already it comes at once. Otherwise it comes when the first entry that matches is committed, or with `data: []` when the time ends. The entry says that something changed; read again what is on screen.
- **`waitedMs`** in the envelope says how long it waited, `0` when it did not. It is there whenever the request had `waitMs`. **An older runtime** ignores the field and answers at once without `waitedMs`: ask that one at intervals, or an empty answer would be asked for again without a pause.
- **Nothing is missed.** What is committed between two requests is after the position the client gives, so the next one answers at once. After a lost connection the same position still holds. Another `pid` means another run: read the position again with `after: 0, tail: 1`.
- **Nothing is told early.** An entry is told once its transaction is committed, and everything that was done together with it is in place by then. One that is rolled back is never told.
- **Pace**: the first answer is immediate, so wait about 200 ms before asking again, and longer while nobody looks at the screen. What came meanwhile is one answer. A client that asks again at once gets one answer for each commit: during a history sync or a busy group that is dozens a second, at about 1 ms of the runtime's processor each (measured on 2026-12-29 with 25 commits a second), and every one makes the client read its lists again. The runtime adds no delay of its own.
- **Limits**: 16 waits at once per runtime. One more is `PRECONDITION_FAILED`, `too-many-event-waits`; without `waitMs`, or with something there already, it is answered as always. The daemon disconnects a silent client after 150 s, which is why the maximum is lower.
- **Its end**: closing the connection ends the wait and frees its place. A runtime that stops answers every wait at once, with `data: []` and `recovery.state: "stopping"`; the next request is refused with `runtime-stopping`, or finds no socket.
- **How it works** (`runtime-event-waits.ts`): `Store.event`, the only place that writes the journal, wakes the waits, and they read it in the next microtask. Transactions are synchronous, so none is open by then.

### What has an entry

- **A change of archive, read or pin**: asked for (`operation-attempt`), answered (`app-state.response`, `operation-sdk-returned` or `operation-uncertain`), tried again (`chat-change-retry`), and ended as `observed`, `superseded` or `stopped` (`chat-change-ended`). The unpin after an archive is `archived-chat-unpin`.
- **The connection**: `connection`, when it opens, closes, times out, has a QR or is replaced by `reconnect`. A stop ends the waits instead.
- **`unreadMessages`** changes only with a message, a receipt, a change of another device, the history or a deletion, and each has its entry.
- **Calls**: `calls`, with the ID, the state and the outcome of a call, and not with whom it is ([calls](calls.md#how-the-calls-are-seen)).
- **Favorite stickers**: `stickers` ([what it tells](#stickers-of-the-account)).
- **Names**: `contacts-changed`, with how many, when a name or the other JID of a person is another one now. The setting of read receipts: `read-receipts-setting`. Neither says who or what.
- **Without an entry**: a new [profile picture](#profile-pictures), the end of a [pinned message](#pinned-messages), which is a time the client knows, what the [kept media](storage.md#kept-media) has, and when a change will be tried again (`queue.nextAttemptAt`), which changes nothing in the lists.

## Persistence and evidence

- All durable state (auth keys, messages, tombstones/audits, immutable operation intents, pending chat state, identity mappings, calls, events) lives in `probe.sqlite`, **unencrypted at rest**.
- Send/mutation intents and generated message IDs commit before SDK invocation. Exact-key replay returns the original record without another SDK call. Body/search/tombstone/journal updates commit atomically.
- **One reading of a group per send**: a reaction, a pin, a mention and an answer to an own message read their group before the intent, to refuse in time. The SDK then takes the members from that reading ([group-for-send.ts](../../src/group-for-send.ts)) and does not ask again. Only that send can take them, on the same connection, within 50 ms, and not after WhatsApp told of a change in any group. Any other send has the SDK ask, because a member that a send misses can never read the message: nothing is sent again.

### A message that never left

`notSent: "connection-lost"` rests on the order of the pinned SDK: `sendMessage` asks WhatsApp for the members of the group, the devices of each person and their keys, and writes the message last. `neverWritten` (`src/not-sent.ts`) takes only the errors that come before that:

- a question without an answer, which the SDK gives up after 60 s and names in the error (`msgId`);
- a connection that is not open. The SDK refuses to write to one that it is closing, up to 30 s before it tells anybody that it closed. The runtime looks at that before each command: a new send is then refused with `connection-not-open` and nothing is recorded, and a [queued change](#how-changes-wait) waits for the next connection;
- a connection that closed while a question waited.

An answer to an own message in a group, a reaction and a pin read the group before anything is recorded. The same errors there refuse the command with `connection-not-open`, and its key stays free.

**What stays in doubt**: a writing that fails or never ends, a broken connection that the SDK reports in the same way for a question and for the message (`ECONNRESET`), and a message that was written to a connection that was already dead. The last one happens to a person who got a message some minutes before, because the SDK then knows the devices and asks nothing: the record is `sdk-returned`, without an acceptance.

**The SDK has no hook at the writing itself**, so there is no direct proof. `connection-lost` › "the SDK asks nothing after it writes a …" fails if a new SDK changes that order. A change of the app state is never judged this way: its question is the change.

## Source map

- **CLI & response formatting**: [cli.ts](../../src/cli.ts), [cli-options.ts](../../src/cli-options.ts), [cli-command.ts](../../src/cli-command.ts), [cli-start.ts](../../src/cli-start.ts), [cli-observability.ts](../../src/cli-observability.ts), [cli-help.ts](../../src/cli-help.ts), [response.ts](../../src/response.ts), [paths.ts](../../src/paths.ts), [private-paths.ts](../../src/private-paths.ts).
- **Daemon, probe & RPC**: [daemon.ts](../../src/daemon.ts), [probe.ts](../../src/probe.ts), [dispatch.ts](../../src/dispatch.ts), [rpc.ts](../../src/rpc.ts), [protocol.ts](../../src/protocol.ts), [message-days.ts](../../src/message-days.ts), [message-pages.ts](../../src/message-pages.ts), [request-fields.ts](../../src/request-fields.ts).
- **Runtime & operations**: [runtime.ts](../../src/runtime.ts), [not-sent.ts](../../src/not-sent.ts), [pairing.ts](../../src/pairing.ts), [pairing-request.ts](../../src/pairing-request.ts), [pairing-commands.ts](../../src/pairing-commands.ts), [relink.ts](../../src/relink.ts), [runtime-chat-events.ts](../../src/runtime-chat-events.ts), [status-posts.ts](../../src/status-posts.ts), [read-receipts-setting.ts](../../src/read-receipts-setting.ts), [runtime-app-state.ts](../../src/runtime-app-state.ts), [favorite-stickers.ts](../../src/favorite-stickers.ts), [favorite-read.ts](../../src/favorite-read.ts), [app-state-read.ts](../../src/app-state-read.ts), [saved-contacts.ts](../../src/saved-contacts.ts), [contact-request.ts](../../src/contact-request.ts), [favorite-file.ts](../../src/favorite-file.ts), [sticker-links.ts](../../src/sticker-links.ts), [sticker-sounds.ts](../../src/sticker-sounds.ts), [app-state.ts](../../src/app-state.ts), [runtime-writes.ts](../../src/runtime-writes.ts), [chat-change-queue.ts](../../src/chat-change-queue.ts), [chat-changes.ts](../../src/chat-changes.ts), [runtime-message-writes.ts](../../src/runtime-message-writes.ts), [group-for-send.ts](../../src/group-for-send.ts), [runtime-issues.ts](../../src/runtime-issues.ts), [runtime-sdk-log.ts](../../src/runtime-sdk-log.ts), [runtime-ack-waits.ts](../../src/runtime-ack-waits.ts), [runtime-event-waits.ts](../../src/runtime-event-waits.ts), [runtime-calls.ts](../../src/runtime-calls.ts), [runtime-call-control.ts](../../src/runtime-call-control.ts), [call-start.ts](../../src/call-start.ts), [call-request.ts](../../src/call-request.ts), [call-sound.ts](../../src/call-sound.ts), [operations.ts](../../src/operations.ts), [health.ts](../../src/health.ts), [silence.ts](../../src/silence.ts), [call-engine.ts](../../src/call-engine.ts), [call-servers.ts](../../src/call-servers.ts), [wa-version.ts](../../src/wa-version.ts), [protocol-signals.ts](../../src/protocol-signals.ts), [frame-census.ts](../../src/frame-census.ts).
- **Storage & auth**: [store.ts](../../src/store.ts), [store-contacts.ts](../../src/store-contacts.ts), [store-messages.ts](../../src/store-messages.ts), [store-history.ts](../../src/store-history.ts), [relinked-history.ts](../../src/relinked-history.ts), [store-calls.ts](../../src/store-calls.ts), [store-ranges.ts](../../src/store-ranges.ts), [store-evidence.ts](../../src/store-evidence.ts), [store-chats.ts](../../src/store-chats.ts), [store-cli-reads.ts](../../src/store-cli-reads.ts), [store-unread.ts](../../src/store-unread.ts), [store-unread-journal.ts](../../src/store-unread-journal.ts), [store-own-send.ts](../../src/store-own-send.ts), [message-receipts.ts](../../src/message-receipts.ts), [voice-plays.ts](../../src/voice-plays.ts), [store-stars.ts](../../src/store-stars.ts), [store-message-pins.ts](../../src/store-message-pins.ts), [store-chat-pins.ts](../../src/store-chat-pins.ts), [store-sql.ts](../../src/store-sql.ts), [store-dated.ts](../../src/store-dated.ts), [message-has.ts](../../src/message-has.ts), [store-schema.ts](../../src/store-schema.ts), [store-types.ts](../../src/store-types.ts), [store-classify.ts](../../src/store-classify.ts), [store-codec.ts](../../src/store-codec.ts), [auth.ts](../../src/auth.ts), [backup.ts](../../src/backup.ts), [media-library.ts](../../src/media-library.ts), [media-keeper.ts](../../src/media-keeper.ts).
- **Identity, routing & content**: [output.ts](../../src/output.ts), [identity.ts](../../src/identity.ts), [own-jids.ts](../../src/own-jids.ts), [own-read.ts](../../src/own-read.ts), [phone-check.ts](../../src/phone-check.ts), [send-route.ts](../../src/send-route.ts), [quoted-text.ts](../../src/quoted-text.ts), [mentions.ts](../../src/mentions.ts), [forward.ts](../../src/forward.ts), [voice-message.ts](../../src/voice-message.ts), [sticker.ts](../../src/sticker.ts), [sticker-sound.ts](../../src/sticker-sound.ts), [sent-stickers.ts](../../src/sent-stickers.ts), [sticker-favorite.ts](../../src/sticker-favorite.ts), [reaction.ts](../../src/reaction.ts), [delete-message.ts](../../src/delete-message.ts), [edit-message.ts](../../src/edit-message.ts), [star-message.ts](../../src/star-message.ts), [pin-message.ts](../../src/pin-message.ts), [group-view.ts](../../src/group-view.ts), [contact-card.ts](../../src/contact-card.ts), [message-cards.ts](../../src/message-cards.ts), [message-edits.ts](../../src/message-edits.ts), [media.ts](../../src/media.ts), [media-service.ts](../../src/media-service.ts), [media-facts.ts](../../src/media-facts.ts), [media-request.ts](../../src/media-request.ts), [profile-pictures.ts](../../src/profile-pictures.ts), [media-upload.ts](../../src/media-upload.ts), [send-media.ts](../../src/send-media.ts).
- **Observability & diagnostics**: [observability.ts](../../src/observability.ts), [observability-runtime.ts](../../src/observability-runtime.ts), [observability-context.ts](../../src/observability-context.ts), [diagnostics.ts](../../src/diagnostics.ts), [errors.ts](../../src/errors.ts).

See [storage](storage.md), [message content](message-content.md), [read/unread internals](read-unread.md), [observability architecture](observability-architecture.md), and [Baileys dependency](baileys.md).
