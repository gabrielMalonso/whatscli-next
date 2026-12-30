# Sending, replies, reactions, media, and evidence

Every send requires a stable `--key`. Intents and generated `messageId`s commit to SQLite **before** calling Baileys.

```sh
node dist/src/cli.js send --jid '12025550101@s.whatsapp.net' --key 'msg-001' --text 'Hello' --wait-ack-ms 5000
node dist/src/cli.js send --jid '123450001@lid' --key 'reply-001' --text 'Reply' --quote-id 'ORIG_ID' --quote-from-me false --wait-ack-ms 5000
node dist/src/cli.js send-file --jid '12025550101@s.whatsapp.net' --key 'file-001' --file ./doc.pdf --mime application/pdf --caption 'Doc' --wait-ack-ms 5000
node dist/src/cli.js send-sticker --jid '12025550101@s.whatsapp.net' --key 'sticker-001' --file ./robot.webp --wait-ack-ms 5000
node dist/src/cli.js send-contact --jid '12025550101@s.whatsapp.net' --key 'card-001' --name 'Example' --phone '+12025550103' --wait-ack-ms 5000
node dist/src/cli.js react --jid '123450001@lid' --key 'react-001' --id 'MSG_ID' --from-me false --emoji '👍' --wait-ack-ms 5000
node dist/src/cli.js react --jid '123450001@lid' --key 'react-002' --id 'MSG_ID' --from-me false --remove --wait-ack-ms 5000
node dist/src/cli.js request --key 'msg-001'
node dist/src/cli.js download --jid '12025550101@s.whatsapp.net' --id 'MSG_ID' --out ./file.pdf
```

## Durable keys, evidence, and retries

| Field                                     | Meaning                                                                                                                                                                                              |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ok: true`                                | Command processed (not delivery)                                                                                                                                                                     |
| `attempt: "sdk-returned"` / `"uncertain"` | Baileys returned vs unknown completion (`errorObserved` may be `true`)                                                                                                                               |
| `notSent: "connection-lost"`              | Proof that the message never left, although `attempt` is `"uncertain"`: the connection was lost before the message was written to it. The key still never sends again; a new one cannot duplicate it |
| `notSent: "upload-failed"`                | The same proof, only for `send-sticker`, `send-media` and `forward`: the file did not get to WhatsApp                                                                                                |
| `acceptance: "server-ack"`                | The server took the message, also in a group                                                                                                                                                         |
| `delivery: "delivered"` / `read: "read"`  | Matching delivery/read receipt observed (missing stays `"unknown"`)                                                                                                                                  |

A receipt can name one device of the person (WhatsApp Web, for example); it counts for the conversation, whether the send named the number or the LID.

In a group `delivery` and `read` stay `"unknown"`, because each member answers alone. The message's row in `messages` has `receipts: {delivered, read}` instead: how many people were seen to receive and to read it. The account's own devices do not count, and a person seen under the number and the LID counts once while the pair is proven. The group's size is not in it, so never say that everyone received or read a message.

In a direct chat that row has the times instead: `receipts: {deliveredAt?, readAt?, playedAt?}`, in milliseconds, as WhatsApp gave them in the receipts this runtime saw. With several devices, the first time of each stays. A missing one is unknown and is never guessed: `readAt` alone means that the delivery was not seen, not that it did not happen. A person who turned read receipts off gives no `readAt`, and messages from before this version have only what arrives later.

- **Replay**: reusing the exact `--key` with identical args returns the stored record without re-sending (even offline or after restart). Changing any argument fails with `KEY_CONFLICT`.
- **Timeouts/errors**: never cancel runtime work and never authorize a new `--key`, except with `notSent` in the record. Inspect `request --key ORIGINAL_KEY`. Outgoing retry cache is disabled so Baileys cannot silently resend.
- **`--wait-ack-ms MS`** (`0`–`30000`, recommended `5000`): waits for `server-ack` or error without resending; not part of the intent. Adds `wait: {requestedMs, waitedMs, outcome: "accepted"|"error"|"timeout"|"interrupted"}`.

## Quoted replies (`send --quote-id`)

`send-sticker` takes the same options, and only `send` takes text.

- Pass `--quote-id ID --quote-from-me true|false` (in a group, add `--quote-participant JID`, the author, unless the message is your own). The reply goes to a message of the same conversation: `--jid` is the JID that stores it, or the person's number when the LID stores it and the route is `proven` to that LID.
- The target can be text (`<= 64 KiB` UTF-8), a photo, video, audio, document, sticker or contact card, with or without a caption. Without text, the quote carries only what its preview shows: the length of an audio or video, a document's name, a contact's name, or that the media is view-once. It never carries the file, its key, a thumbnail or the card itself; the other person's WhatsApp shows the original it already has. Deleted messages, other kinds (a location or a poll, for example), and cross-chat PN→LID routed targets fail with `PRECONDITION_FAILED`. When the message is stored under the person's other JID, `details.storedIn` names it.
- Your own messages can be quoted too, without naming the author. As in WhatsApp, the quote names the account by its number, or by its LID in a group that uses LIDs. For a group the runtime asks WhatsApp which one it uses, and refuses with `group-not-verified` when that fails, or with `connection-not-open` when the connection was lost before the answer.

## Reactions (`react`)

A reaction is a send: the other person sees it and may be notified. It has the same `--key`, allowlist, first-contact, account and connection checks, the same evidence fields and `--wait-ack-ms`, and an uncertain one is never resent.

- **Target**: `--id ID --from-me true|false` names one stored message of that exact chat. `--participant JID` (its author, in a group) is needed only when the ID is ambiguous; leave it out for own messages.
- **Emoji**: `--emoji` takes exactly one emoji (skin tones, joined sequences, keycaps and flags count as one). Text, several emoji and an empty value are `INVALID_ARGUMENT`. A new emoji replaces the account's earlier one, as on the phone.
- **Removal**: only `--remove` takes the account's reaction back. It is a send too, with its own key, and is accepted even when no own reaction is stored, because local history is partial.
- **Refused before sending** (`PRECONDITION_FAILED`, `--key` unused):

| `details.reason`               | Why                                                                                                                                                                                    |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| (none)                         | The target is not stored in that chat, is ambiguous, or is deleted                                                                                                                     |
| `target-not-reactable`         | A system notice, missed call, reaction, edit, vote or other envelope, content not readable yet, or an own message WhatsApp refused                                                     |
| `incomplete-message-key`       | A group message whose author is not recorded                                                                                                                                           |
| `cross-domain-route`           | The message is stored under a phone number that WhatsApp routes to its LID (`proven`). Devices look for the target only in the chat the reaction arrives in, so this one could be lost |
| `community-announcement-group` | Reactions there need an encryption the SDK does not send                                                                                                                               |
| `group-not-verified`           | The group's metadata could not be read, so the check above is not possible                                                                                                             |

Naming the number also reaches a message stored in the LID chat, when the route is `proven` to that LID; without that proof the refusal names the LID in `details.storedIn`, or is `mapping-conflict` when the number answers with another LID. A message stored only under the phone number cannot be reacted to from here once the conversation moved to the LID.

**What the CLI shows.** WhatsApp does not send a device its own reaction back, so the CLI stores what it sent. The target's `reactions` changes only once the server's acceptance is known (`acceptance: "server-ack"`); until then, or after an error, the earlier reaction stays. Acceptance arrives with the server's own answer. When that answer was missed, the first receipt counts; in a group it can come from any participant's device, and proves that the server accepted the reaction, not that everyone got it. The reaction also has its own row in `messages` from the SDK's return, like any own send (`contentType: "reactionMessage"`, `status: 1` until accepted). If the runtime stopped before the SDK returned, a later receipt still updates `request --key`, but the reaction is not shown.

**What it does not change.** It is not a message: `unread`, `archived` (also with `unarchiveChats`), `latestIncoming`, `lastMessage`, chat activity and the `--if-latest-incoming` guard stay as they were, and `read`/`unread` do not cite it. As with a reaction made on the phone, `archive` cites it when it is the newest row of the chat.

## Stickers (`send-sticker`)

A sticker is a send like any other: the same `--key`, checks, evidence, `--wait-ack-ms` and [quote options](#quoted-replies-send---quote-id). Use exactly one of:

- **`--file PATH`**: a WebP file, still or animated, of 512 by 512 pixels and at most 1 MiB. The runtime reads the structure of the file, not its name, and converts nothing. What it refuses, with nothing recorded, says why: `unsupported-sticker-format`, `unsupported-sticker-size` or `sticker-too-large`. As with `send-file`, the same key and path return the first record, also when the file changed or is gone.
- **`--sticker SHA256`**: a sticker that [`stickers`](#stickers-the-account-has-stickers) lists, or of a stored message of this account, received or sent, in any chat. The hash is the `sha256` of the list, or the one that `download` answers for it. It goes as it was received, whatever its size, without the "Forwarded" mark. Without the [kept file](#kept-media) it is brought again. `sticker-not-kept` means that no favorite here and no message shows a sticker with that file: it was never kept (as after `media off`, although `download` still answers a hash), every message with it was deleted, or it is of a kind that cannot go again.

**A sticker with a sound** is two files, the picture and a short audio, and goes with both. Without the kept sound it is brought first. It never goes mute without saying so. These refuse the send, with nothing recorded and the key still free:

- `sound-not-brought`: the sound is not here, and WhatsApp no longer gives it. The phone cannot send it again for a message.
- `unsupported-sound`: WhatsApp would not take it: it must be Ogg Opus or MP4, up to 1 MB and 30 seconds.
- `sound-unknown`: a favorite whose sound no reading told of yet. The send begins that reading and waits for it, up to 10 seconds. Try again, or see `reason` in [`stickers --favorites`](#stickers-the-account-has-stickers).

`--without-sound`, only with `--sticker`, sends the picture alone, when the person chose it. It is part of the request: the same key with and without it is a `KEY_CONFLICT`. The record has `operation.sound: {sha256, bytes}` when it went with one, or `operation.withoutSound: true`.

Stickers in Lottie (`lottieStickerMessage`) are not sent: they are of another format. One file goes at a time per runtime (`too-many-uploads`): the same key works when the other ends.

The record has `operation.kind: "send-media"` with `media: "sticker"`, the size and the SHA-256 (with `--sticker`, the one that was asked for), and `notSent: "upload-failed"` when the message certainly never left.

### Stickers the account has (`stickers`)

```sh
node dist/src/cli.js stickers --recent --limit 20
node dist/src/cli.js stickers --favorites
```

It only reads: nothing of the account changes. `--recent` is the default, and `--limit` goes up to 200. `data` has:

- **`list`**, **`source`** and **`items`**: `[{sha256, animated, bytes, kept, label, sound}]`, the last one first, each file once. Every one of them can go again with `send-sticker --sticker`. `kept`: the file is on this machine; otherwise the send brings it, if WhatsApp or the phone still has it. `label` is what the sender says that it shows, or `null`. `truncated: true`: there are more than `--limit`.
- **`sha256`** names the sticker. That of a favorite, in both lists, is the one that WhatsApp's record has, and the file under it can have another: use it to name the sticker, never to check the file. The hash that `download` answers is that of the file, and it names the same sticker.
- **`sound`** of each: `{kept, seconds}` when it has one, `false` when it has none, and `null` while that is not known, which only happens to a favorite. `kept` is about that second file; `seconds` is what the sender says, or `null`. The same picture can come with a sound and without one: it has one if the favorite or any message that still shows here has it, and it goes with that of the favorite, or else of the newest message.
- **Recent** (`source: "messages"`): what the account sent, also from the phone, in the messages stored here. It is not WhatsApp's own list of recent stickers, and it knows nothing from before the stored history.
- **Favorites** (`source: "app-state"`): the favorites of WhatsApp.
  - **`known: false`** means that they were not all read yet, never that there are none. `items` is then `null`, or only those known so far. Without favorites the answer is `known: true` with `items: []`, `coming: 0` and `unavailable: 0`.
  - The first request with an open connection begins the reading (`reading: true`) and answers at once: ask again a few seconds later. It is done once; later changes come by themselves, but without saying whether the sticker has a sound: the next request then reads again, with the list still there.
  - **`reason`** says why something is missing: `not-connected`, `read-failed` (a later request tries again, after 1 minute, then 10, then an hour), `not-keeping` (the disk is [full or in trouble](#kept-media); `media off` does not hold the favorites) or `phone-not-answering` (WhatsApp no longer has some files, and the account's phone did not answer when asked for them, or the request could not be sent: open WhatsApp on it). Otherwise it is `null`.
  - Only favorites whose file is here are in `items`. `coming` counts those still on their way, also from the phone, which can take hours: when WhatsApp no longer gives a file, the runtime asks the account's phone for it, once and a few at a time. `unavailable` counts those that cannot be shown: neither WhatsApp nor the phone gave the file, it is in Lottie, or `media delete-all` came. It stays so until somebody adds it to the favorites again, or a message brings the file.
  - The phone is asked in the same way for the sound of a favorite whose picture is here. Until it comes, `sound.kept` is `false`; it changes neither `coming` nor `unavailable`.

### Adding and removing a favorite (`favorite-sticker`)

```sh
node dist/src/cli.js favorite-sticker --key 'favorite-001' --sticker SHA256
node dist/src/cli.js favorite-sticker --key 'favorite-002' --jid '12025550101@s.whatsapp.net' --id MESSAGE_ID --from-me false
node dist/src/cli.js favorite-sticker --key 'favorite-003' --sticker SHA256 --remove
```

It changes the favorites of WhatsApp itself, on the phone too. No message is sent, nobody is told, and no file goes up: the record points to the upload that a message or the favorite already has.

- **Which sticker**: `--sticker` with a `sha256` of `stickers`, or one exact message, received or sent, named as in [`react`](#reactions-react).
- **The answer** is the record of the request. `appStateResponse.status: "version-matched"` says that WhatsApp took it, and only then the list here changes. Anything else is uncertain: the runtime never tries again by itself, and the same key never does. When the answer was lost and WhatsApp had taken it, the next sync brings it to the list, while the record stays uncertain. After `response-received` the list here may never show it. Ask `stickers --favorites`; if it is still not as wanted, a new key is safe, because it only asks for the same state again.
- **One that is a favorite already** can be added again: it goes to the top of the list.
- **One with a sound** is added and taken out with it.
- **Refused, with nothing recorded**: `sticker-not-kept`, `not-a-sticker`, `unsupported-sticker` (Lottie), `sound-unknown` (adding again a favorite that may have a sound: ask `stickers --favorites` and try again), `view-once`, `sticker-link-missing` (the link, key or hash of its file, or of its sound, is not stored) and `connection-not-open`. With `--allow-jid`, only a message of that chat can name the sticker (`recipient-not-allowed`).

## Files, contact cards, routes, and downloads

- **`send-file`**: sent as WhatsApp document preserving filename; default MIME `application/octet-stream`; limit 64 MiB. Size/SHA-256 manifest committed before send.
- **Photos, videos, audio and voice messages** are sent by clients of the runtime's socket, such as the desktop app, with [`send-media`](../internals/overview.md#sending-a-file); the CLI has a command only for [stickers](#stickers-send-sticker). Its record has `operation.kind: "send-media"`. They can also [forward](../internals/overview.md#forwarding-a-message) a message (`"forward"`).
- **Editing** a text of the account is only for clients of the socket too ([`edit`](../internals/overview.md#editing-a-message)). It is a send, with the same evidence, and is never repeated.
- **Deleting for everyone** is also only for clients of the socket ([`delete`](../internals/overview.md#deleting-a-message)). It is a send: it has the same evidence and is never repeated. Deleting only for the account is not a send, and the other person does not see it.
- **`send-contact`**: one explicit vCard (`--phone` `+` + 8–15 digits; `--name` nonblank `<= 256` UTF-8 bytes). Never verifies membership or creates identity mappings.
- **Direct PN routes**: new PN sends query USync for a canonical LID (`route.status: "proven"` routes to LID and records `baileys.executeUSyncQuery/lid` identity evidence; `"unproven"` stays on PN). Authorization and `--allow-jid` always check the original PN. The sent message is stored under `route.jid`, not the PN; reading the PN lists it too ([one conversation](identity.md#one-person-one-conversation)).
- **Other devices learn the PN**: a `proven` send carries `peer_recipient_pn=<the PN you named>` on the stanza, as WhatsApp Web does, so WhatsApp Web and the phone show the number on the LID conversation instead of "unknown user". Only `send`, `send-file`, `send-sticker`, `send-media`, `forward`, `send-contact`, `react`, `edit` and `delete` with a `proven` route carry it: an `unproven` route, a direct send to a LID and a group send name no PN. A conversation already shown as unknown gets the number on the next proven send to that PN. Nothing in the output changes ([decision](../decisions.md#identity-and-lid)).
- **Conversation after a proven route**: the first `server-ack` for that message establishes the `route.jid` conversation locally, so `chat`, `read`, `unread`, `archive`, and `unarchive` accept `--jid <route.jid>`. Its `unread` stays `null`, and so does `archived` unless `unarchiveChats` is enabled, in which case that acknowledged send makes it `false` with `archivedBasis.source: "own-send"` ([archive answer](chat-state.md#archive-answer)); `chat` shows `existence: {source: "send-route-server-ack", key, messageId, routeFrom, routeSource, establishedAt}` until an SDK observation establishes the conversation independently. Nothing is established without the ack, when the PN/LID pair is already in `conflict`, or again after an observed `chats.delete`; marks are refused while existence rests on a pair that later becomes conflicting. Under `--allow-jid PN`, naming the LID stays refused (a mark naming the PN reaches it), and such a conversation is not a direct send target (keep sending to the PN). See [chat state](chat-state.md#after-a-proven-route-send) for what to mark.
- **`download`**: finds the message under either JID of a proven person. Add `--from-me` / `--participant` if ambiguous. Uses the [kept file](#kept-media) when there is one, also with `--offline`; otherwise asks WhatsApp. `--sound` writes the sound of a sticker in place of its picture (`no-sound` when it has none). Writes `0600` (max 64 MiB), never overwrites (`PRECONDITION_FAILED`, `details.reason: "output-exists"`), preserves partial file on failure. When WhatsApp no longer has the file, it asks the phone to send it again and waits at most 60 s (`TIMEOUT`, `details.reason: "media-reupload-timeout"`): the file may still arrive, so a later attempt, with a new `--out`, can work. A transfer that gets no byte for 60 s ends with `media-stalled`. For orphan edits, pass the envelope ID. Video notes (`ptvMessage`) download only while the server still has the file: unlike other media, the SDK cannot ask the phone to upload an expired one again; animated stickers (`lottieStickerMessage`) show `media` but cannot be downloaded (`PRECONDITION_FAILED`).

### Kept media

WhatsApp stops giving a file out some weeks after it was sent ([measured](../internals/storage.md#kept-media)). The runtime therefore downloads each photo, video, audio, document and sticker once, received or sent, of people and groups, and each [favorite sticker](#stickers-the-account-has-stickers) once they were asked for, and keeps it in the account's data directory. The sound of a sticker is a second file, kept by the same rules and counted in `files` and `bytes`, not in `queued`. It is **on by default**.

```sh
node dist/src/cli.js media status
node dist/src/cli.js media off
node dist/src/cli.js media on
node dist/src/cli.js media delete-all --confirm-files 97
```

- **Never kept**: status (also one posted in a group), broadcast lists, channels, view-once messages, and files over 64 MiB.
- **Older messages**: those whose link is still good are brought one at a time, the ones that expire first before the others. The phone is never asked for a file by itself, except for a [favorite sticker](#stickers-the-account-has-stickers); when a `download` you ask for gets one through the phone, it is kept too.
- **Disk**: below 5 GiB free the keeping pauses (`paused: "low-disk"`) and goes on from 6 GiB. Nothing is ever deleted to make room.
- **Deleted messages**: a kept file stays on disk, and `download` refuses it like the rest of the message. A file not yet here is not brought any more.
- **`media off`** holds over restarts. What is already here stays and is still served. What arrives meanwhile is brought after `media on`, if WhatsApp still has it. The files of the [favorite stickers](#stickers-the-account-has-stickers) still come and are kept, and count in `media status`.
- **`media delete-all`** deletes every kept file for good, also one no message names any more, and turns the keeping off. `--confirm-files` must be the exact number of `files` in `media status`; otherwise nothing is deleted (`confirm-files`). With `media off` only favorite stickers still change it: wait until `coming` is 0, or read the number again. The messages stay, and their files are not brought again by themselves, also after `media on`; a `download` still asks WhatsApp and the phone. The favorite stickers go too, also those whose file had not come yet. The copies of [profile pictures](../internals/storage.md#profile-pictures) are erased with them, not counted in `files`, and `deletedProfilePictures` says how many. Agents: run it only when the person asked for it and confirmed the number.
- **`media status`**: `keeping` (the setting; with `--offline` nothing arrives), `paused` (`null`, `"low-disk"` or `"storage-error"`; always `null` with `media off`, when `not-keeping` in [`stickers --favorites`](#stickers-the-account-has-stickers) tells of the disk), `files` and `bytes` on disk, `queued`, `expired`, `refused` (of the expired, how many WhatsApp refused by HTTP status, although the link had no date or was not past it), `tooLarge`, `failed` (given up after repeated attempts, or without a link), `deleted` (by `media delete-all`), `freeBytes` and `retryAt` (set, in milliseconds, while everything waits because WhatsApp or the network failed several files). These are totals only.

A [backup](../operations/backup.md) includes these files only with `--with-media`.
