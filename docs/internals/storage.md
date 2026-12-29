# Storage and queries

SQLite belongs exclusively to the single runtime. Responsibilities are split across:

- `store.ts`: the database, its transactions and journal, observations, changes of chat state, intents, and prepared-statement caching. Callers outside use only this class.
- `store-contacts.ts`: PN/LID mappings, contact names, and the two halves of a person.
- `store-messages.ts`: stored messages: the pages of a chat, visibility, deletion, redaction, and edit targets.
- `store-history.ts`: what is built from them: message views, search, and arrivals.
- `store-ranges.ts`: the messages that archiving a chat, or marking it as read or unread, cites.
- `store-evidence.ts`: what the journal and the stored messages prove, or leave in doubt, about what was read and archived. It writes nothing.
- `store-chats.ts`: what is answered about a chat: the half that answers, its pending or accepted state, and the `chats` list. It writes nothing.
- `store-cli-reads.ts`: the reads this CLI asks for: the range one covers, its acceptance by the server, and what ends it.
- `store-unread.ts`, `store-unread-journal.ts`: the number of unread messages, and what an older build's journal says about it.
- `store-own-send.ts`: the activity of this CLI's own sends.
- `voice-plays.ts`: which received voice messages the account played.
- `store-stars.ts`: the messages the account starred.
- `store-chat-pins.ts`: which chats the account pinned.
- `store-message-pins.ts`: the messages pinned in each chat.
- `message-receipts.ts`: how many people received and read an own message in a group, who they are when asked, and when the person did in a direct chat.
- `store-sql.ts`: SQL that the listings share.
- `message-has.ts`: what `messages --has` lists, and the SQL that its indexes and queries share.
- `store-schema.ts`: table/index DDL and the `PRAGMA user_version=1` check.
- `store-types.ts`: shared public/internal projection types.
- `store-classify.ts`: pure message/incoming/person-message classification helpers.
- `store-codec.ts`: pinned Baileys protobuf JSON serialization and enum recovery.
- `auth.ts`: Signal/auth key persistence (batched `getMany` reads and transactional `set` writes).

The classes in these files receive only the functions they need, never the `Store` itself.

## Tables, indexes, and query performance

- **`messages` + `message_deletions`**: `messages.json` holds the current SDK envelope; deleted bodies are redacted while first-body audit data stays private in `message_deletions.audit_json`.
- **`message_text`**: normalized top-level text/captions (`NFKC` + lowercase) for literal `instr()` substring search in descending `(timestamp, rowid)` order before decoding selected rows. Quotes, cards, filenames, and deleted bodies are excluded.
- **`message_history(jid, timestamp)`**: reverse-index ordering with `rowid` tie-breaking. A row written again (redelivery, receipt, edit) keeps its `rowid`.
- **`message_reaction_target`**: partial expression index on `(jid, target message ID)` matching `REACTION_TARGET` in `store-schema.ts` for fast reaction lookup without scanning the chat.
- **Pinned messages** (`src/store-message-pins.ts`): not kept apart. The stored `pinInChatMessage` envelopes answer, found by the partial index `message_pin`: the last one of each target, by its time, until `messageAddOnDurationInSecs` is over. Those stored by older builds count too.
- **Starred messages** (`src/store-stars.ts`): `star/[jid, id, fromMe, author]` holds the last star or unstar in each app-state collection, of another device (from the app-state notice) or accepted from this CLI, with its version and time. WhatsApp writes stars in `regular_high`, and other clients of the SDK in `regular_low`, whose versions do not compare: between the two the time decides. The author is only for another person's group message. The SDK's `messages.update` of a star is not stored: it does not name that author. In one collection the highest version wins, whatever the order of arrival, and it can come before the message. Without a record, `starred` of the stored message answers, as the history gives it; the partial index `message_starred` finds those.
- **`message_with_file(jid, timestamp)`, `message_with_link(jid, timestamp)`**: partial indexes for `messages --has`, over the messages with a `mediaKey` and the texts with `http://` or `https://`. They only narrow the search: the exact kind is decided after decoding, and a page decodes at most 1,000 rows.
- **Changes that wait** (`src/chat-changes.ts`, in `values_store`): `chat-change/<key>` holds what was known of the chat when an archive, read or pin was asked for, while its request has `queue.status: "queued"`; the requests without it are never tried again. `chat-change-sent/<action> <jid>` holds the times of the patches that got no answer, without those that WhatsApp said it did not take. Older builds ignore both.
- **`request_message_id`**: indexes message IDs inside immutable request JSON for receipt matching.
- **Pinned chats** (`src/store-chat-pins.ts`): `chats.json.pinned` is what WhatsApp said, in seconds from the history and milliseconds from the app state. `chat-pin/<jid>` holds the last pin or unpin, of another device (from the app-state notice) or accepted from this CLI, with the version of the app state that brought it (0 for the history), and answers first. The highest version wins, whatever the order of arrival. A change of this CLI also keeps where the last one of another device stood (`others`), so that it does not count as one for a change that still waits. Both JIDs of a person get it, and only one with a chat, the LID first, keeps the time of the pin.
- **Activity of own sends** (`src/store-own-send.ts`): applied when the accepted message is stored, or when the evidence arrives after it. `group-send-receipt/<jid> <id>` keeps a group receipt that came before the SDK's return; the entry stays if the send then fails. Evidence older than the chat's deletion moves nothing. Nor does a send to a chat that has no row yet: the chat stays without activity until its next message. A deletion by a build that did not store `chat-deleted-through` is not known to the fill. `OwnSendActivity.fill` applies it once, at start and after the unread seed, to sends older builds left with recorded acceptance or a journaled `participant-receipts` entry. It only raises activity, journals `own-send-activity-filled` `{sends, chats}` or `own-send-activity-fill-failed`, and does not keep the earlier values.
- **`group_receipts(jid, id, person, read)`** (`src/message-receipts.ts`): one row for each person seen to receive an own group message; `read` never goes back to `0`. It has no names and no times. Receipts journaled by older builds are not brought in, and neither are those inside a history snapshot.
- **`direct_receipts(jid, id, delivered_at, read_at, played_at)`** (`src/message-receipts.ts`): the first time of each receipt of an own message in a direct chat, in milliseconds, under the JID the receipt came with, taken before the SDK's buffer, which keeps only the last one. The message is found under either JID of a proven person. What older builds journaled and what a history snapshot carries are not brought in either.
- **`voice-play/<jid> <id>`** (`src/voice-plays.ts`, in `values_store`): `true` once the account played a voice message; before that, the watch under which it was known as not played. Older builds ignore it, so there is no migration ([rules](read-unread.md#voice-messages-the-account-played)).
- **`events` `diagnostic` journal**: one `{issue, scope?}` row per issue occurrence since the first build (`scope` is a fixed label: `conversation`, `status` or `other`; never a JID). At startup the runtime fills the first time and total of codes the `probe/issue-log` value recorded before it kept timing, and loads the last 24 hours for `last24h`.
- **Performance invariants**:
  - `Store.statement(sql)` caches prepared `StatementSync` instances per SQL string.
  - Chat list filtering (`chats`) evaluates observed state, accepted or derived archive state (`archive-basis`), an accepted read (`cli-read`), pending intents, joined PN/LID pairs, and kind filters directly in SQL (no JS SQLite UDF).
  - `messages`, `incoming`, `search` and `chats` pages are at most 100 rows. Each message row reads its reactions, and each chat row its state, latest message and labels, with its own indexed queries.

## Joined PN/LID pairs

A `known` pair is joined when reading; no row is rewritten. `Contacts.knownPeer` resolves the current mapping each time, so a later conflict separates the halves.

- **Active half** (`ChatViews.conversation`): the newest stored message, then the newest activity, then the LID. Marks patch it (`activeHalf`), and the request saves it as `patchJid` before the patch when it is not the JID named.
- **State**: `state-order/<jid>` holds, per field, the position of the half's last read or archive change in one sequence over all chats (`state-order-last`). The later half answers; without positions (rows from older builds) the active half does, unless its state is unknown and the other half is unread or not archived. An SDK observation on a PN whose conversation moved to the LID gets a position only when a message caused it (`observationCounts`), and one captured before a newer PN intent gets none.
- **Listings**: `messages`, `messagesBefore`, `messagesAfter`, `incoming` and `search --jid` read both halves with one `UNION ALL` (`eitherHalf`), so order and pages stay correct. Arrival positions are already one sequence over all chats.
- **Unread number**: `unread-base/<jid>` is kept per half; the one with the newest position starts one count over both ([number of unread messages](read-unread.md#number-of-unread-messages)).
- **`chats`** repeats the rules of `conversation` and `joined` in SQL for every row at once. It reads stored state only for the fields a filter names, which is most of the cost. `joined-conversation` › "chats equals chatView …" compares the two over random pairs; change them together.
- **Deletion**: deleting the LID chat records the newest message of both halves (`chat-deleted-through`), and the PN row stays hidden while it has nothing newer.
- **Name** (`namedByLidSql`): the LID once it has a row and a message, unless only our own acknowledged send established it.

## Schema

Schema version is `PRAGMA user_version=1`. `createSchema()` creates all tables and indexes idempotently on open. Do not edit tables directly; unsupported schema versions fail closed without deleting data.

## Kept media

- **Files** (`media-library.ts`): `media/<2 digits>/<SHA-256>`. A file comes in at `media/incoming/<random>` and gets its name only after the SDK checked its MAC, its SHA-256 is the one the message declares, if it declares one, and it is synced. Leftovers in `incoming/` are removed at the start. Reading checks the whole file first; a damaged one is downloaded again.
- **`media_files`**: hash, size and time. **`media_messages`**: per message `rowid`, its state, hash, link date, attempts and last HTTP status. The disk is the truth: at each start, files that are missing go back to the queue. The message remembers the hash, so a file that comes back is found at the next start or `download`, without WhatsApp.
- **Queue** (`media-keeper.ts`): the triggers `media_noted_insert` and `media_changed` note a message with a `mediaKey`, or one whose key or link changed, in the transaction that stores it. Receiving does nothing else, a crash loses nothing, and an older build that opens the database keeps noting. Messages from before the triggers are noted once, in slices of `rowid`.
- **Downloads** run only while connected and after the offline messages arrived: two for what arrives, one for what expires first. HTTP 403, 404 and 410 end as `expired`. Other failures wait 1 min, 10 min, 1 h, 6 h and then a day each; content that does not match its message is given up after 3 tries. HTTP 429, or 3 failures in a row, make the whole queue rest: first 1 min, then 10 min, and after HTTP 429 up to 6 h. Files with fewer attempts go first, so bad ones do not hold the others.
- **Link date**: the `oe` parameter of the link, in hexadecimal seconds. One before the message or more than a year after it is ignored. A link past its date is not tried. The date is no promise: WhatsApp also refuses links that are still good, which `refused` in `media status` counts.
- **How long WhatsApp has a file**: measured once, on 2026-12-28, with the 725 media of two accounts whose link was still good or had no date. This is what was seen then, not a rule of WhatsApp.

  | Full days since it was sent      | Kept | 404 | 410 | 403 |
  | -------------------------------- | ---- | --- | --- | --- |
  | 0 to 14                          | 411  | 0   | 0   | 0   |
  | 15 and 16 (no media of that age) | –    | –   | –   | –   |
  | 17 to 19                         | 21   | 96  | 0   | 0   |
  | 20 or more                       | 27   | 1   | 164 | 0   |
  | 20 or more, link without a date  | 0    | 0   | 0   | 5   |

  The refusals began somewhere between 15 and 17 days. The 48 kept after that were all images, really downloaded and not copies of a file already here. All was tried on one day, so age and date of sending cannot be told apart. The link date is about 30 days after sending and so follows the age, but it promises nothing: files were refused with up to 14 days left on it.

- **`media delete-all`**: renames `media/` to `media-deleted/<random>` in one step, marks the messages `deleted`, forgets the hashes, empties `media_files` and turns the keeping off. Only then are the files in `media-deleted/` unlinked, by name, and nothing else. What an interrupted or failed deletion leaves there goes at the next start. A file kept after the deletion is in a new `media/`, so it is never among them.
- **Same file twice**: a message whose hash, encrypted hash and key all equal those of a kept one needs no download. The hash alone is only what the sender says.

## Favorite stickers

`favorite_stickers` has one row for each sticker that the account ever favorited while it was followed, by the SHA-256 of its file: whether it is a favorite now, the version and time of the last change, its link and key, and the state of its file.

- **The record**, measured on 2026-12-29 with a real account, by adding a favorite in WhatsApp Web and taking it out: in `regular_low`, index `["favoriteSticker", <base64 of the SHA-256 of the open file>]`, with a `stickerAction`: `fileEncSha256`, `mediaKey`, `mimetype`, `width`, `height`, `directPath`, `isFavorite` and `deviceIdHint`, and a `timestamp`. It had no `url` or `fileLength`. Both changes are a `SET`; taking out is `isFavorite: false`, not a `REMOVE`. The file is that of a message the account already had: nothing goes up again.
- **Later changes** come in the notices of the app state (`noteFavorites`). The version of the collection orders them, so an old one never undoes a newer one.
- **Own changes** (`sticker-favorite.ts`): the pinned SDK has no function for a favorite, so the record above goes with its `appPatch`, as a star does: a sync of the collection, and then one request, never repeated. `apiVersion` is 7, as in all the 79 favorites of a real account, and `deviceIdHint` is the number of this linked device, because the one measured was that of the WhatsApp Web that wrote it. The link is that of the message named. For a hash, to add, it is that of the newest message with the sticker, or else that of the row; to take out, the other way round. The intent never has the link or the key. WhatsApp does not send the change back, so the notice of its answer goes through `noteFavorites` when the version matches. When the answer is lost, the SDK keeps the old version, and the next sync brings the change as that of any device. With an answer that does not match, it keeps the new one, and no sync brings it. **Not proven yet with a real account**: that the phone and WhatsApp Web show what this device adds and takes out, also when the link of the message has expired, and that `deviceIdHint` does no harm.
- **Those from before** passed before anybody kept them. `readFavorites` asks WhatsApp for the whole collection from version 0, as a new device does. The query carries no patch, and neither the account nor the SDK's own state changes. It runs once, when a client first asks. Every record must open, with its MACs, or the reading fails. A missing record shows in the hash of the collection, which [some changes declare wrongly](baileys.md#favorite-stickers): the reading is complete once one hash agrees, of the snapshot or of a change, with every change after it whole and in sequence. When none agrees, what was found is kept and shown, still with `known: false`, and a later request reads again.
- **Checking a reading** with a real account, in totals alone: `stickers --favorites`, and then `events --kind stickers --tail 100`. The entry with `read` says `complete: true` with `records` (all of the collection), `mismatches` (changes, or the snapshot, whose declared hash is not that of the collection) and `favorites`, or `complete: false` with a `cause`: `missing-key` (this device has no key for a record), `hash-mismatch` (with the same totals), `code-<number>` (WhatsApp's answer) or `other`.
- **Seen in one real account** on 2026-12-29: 79 favorites among more than 1,480 records, all `image/webp`, 8 of them without a link or key. Later that day, of 80 favorites WhatsApp gave the file of 5. Of the 74 `unavailable`, 7 had no link, 7 had one past its date (`oe`), and 60 had one that was still good by its date and was refused all the same. Half of the changes were more than 726 days old. WhatsApp Web showed 57 favorites of the same account.
- **The files** are kept with the media, in `media_files`: they count in `media status`, go in a backup with media and are erased by `media delete-all`. `media off` does not hold them (`MediaKeeper.resting`); a disk that is full or in trouble does. `media delete-all` also marks `deleted` those without a file yet, so that no link and no phone brings them, and one on its way is dropped. A `deleted` one comes back only when somebody takes it out and adds it again, or when a message brings its file; a new link alone does not. This is only for those already in the table: a first reading that ends after the deletion brings what it finds. One that a message brought is used as it is. Otherwise its links are tried, one at a time (`sticker-links.ts`): that of the account, and then those of the 5 newest messages here with the same sticker whose link is not known to be gone. 403, 404 and 410 give a link up for good. Other failures try the next link, and wait 1 min, 10 min, 1 h, 6 h and a day; after that every link is given up. Three failures in a row, or HTTP 429, make all of them wait 10 min. A file that is not the one its record names gives its link up too.
- **The phone** is asked when no link is left ([how](baileys.md#a-sticker-from-the-phone)). `favorite_sticker_links` has the links that failed, the one that the phone gave, and for which link of the account, and when, the phone was asked. That, and the rest after it, is written before the request leaves, so a crash or a quick restart neither asks twice nor sooner. A request that the SDK refuses to send is not repeated, because it may have left. A request has up to 5 stickers and waits 2 min for its answer. The next one goes 1 min after an answer that brought something, and 1 h after one that did not or never came. An answer that comes later still counts, also after a restart. A new link of the account allows one more request, and so does another form of the request (`FORM`), in case the present one proves wrong.
- **Sound**: the core of the pinned SDK drops the `audio` of the record, so only a stored message tells that a favorite has one.

## Profile pictures

`profile-pictures.ts` answers the [request of a client](overview.md#profile-pictures). It is a cache, apart from the kept media: no count or status includes it.

- **Files**: `profile-pictures/<SHA-256 of the content>`, `0600`, written under a random name first. Two people with the same picture share one, which goes with the last of them. Reading checks the hash; a damaged or missing file is as if it had not come. Files that no row names are removed at each start.
- **`profile_pictures`**: one row per JID that WhatsApp was asked about: the hash, or `NULL` for none to see, the time of the answer, and whether WhatsApp said since that it changed. It never has the address or the privacy token. An answer replaces the rows of both halves of a proven person.
- **How long**: 7 days for a picture and 3 for none, because WhatsApp normally says when one changes. A notice can be lost, or name the person by a hash that is not resolved, and nothing tells that a person began to show it to this account. After that the old one is still served while a new one is asked for.
- **Notices**: the SDK's `contacts.update` with `imgUrl` `"changed"` or `"removed"`, taken before its buffer. `changed` brings nothing by itself. `removed` erases the copy at once. A notice about the one being asked for drops its answer. A change of the account's own picture can come as an `account_sync` notification with `picture`, which the SDK does not tell of: the runtime listens to it on the socket, as `changed`, because it does not say whether there is another one or none. That form is from [whatsmeow](https://github.com/tulir/whatsmeow/blob/main/notification.go), and was not observed with a real account yet.
- **From WhatsApp**: `profilePictureUrl(jid, 'preview')`, which leaves the privacy token out of the account's own, and then the file, only from `https://*.whatsapp.net`, without redirects, up to 64 KiB and only a JPEG. 401, 403 and 404 to the question mean none to see. Only the runtime's memory has the queue, the pace and the rests.
- **Erased with** `media delete-all`, after the number of kept files is confirmed. They come back only if a client asks for them again.
- **Backup**: never included, and `excluded` says so. The rows are in the database; the runtime of a restored copy finds no files, and asks again when a client does.
