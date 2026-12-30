# Message content and observations

Implementation notes for contributors. See [sending](../user/sending.md) and [history](../user/history.md) for user-facing behavior.

## Contact-card encoding (`contact-card.ts`)

- Generates deterministic vCard 3.0 bytes: LF-separated unfolded lines (no trailing newline), `N:;NAME;;;`, `FN:NAME`, `TEL;type=CELL;waid=DIGITS:PHONE` (escaping `\`, `,`, `;` in names).
- Changing these bytes changes the persisted intent hash (`KEY_CONFLICT` on replay of older keys).
- Incoming card projection unfolds plain `FN`/`TEL` lines and leaves malformed/unsupported encodings incomplete. Card content never feeds identity mappings or verification.

## Cards (`message-cards.ts`)

`messages` with `"include": ["media-preview"]`, over the socket only, adds to a row what a client draws besides its text. The CLI never asks for it, so its output has none of this. Every value is what the sender's app wrote, cut to a limit; nothing is downloaded or checked. A deleted or view-once message has no card.

| Field         | Present                                                             | Content                                                                                                                                        |
| ------------- | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `linkPreview` | The address is in the text, with a title, a description or an image | `url` (as it is written, so its scheme can be missing; 2,048 characters or no card), `title?` (300), `description?` (500), `thumbnail?`        |
| `location`    | Both coordinates are on Earth                                       | `latitude`, `longitude`, `name?` (200), `address?` (500), `caption?` (500), `thumbnail?`, and `live?: true`, where the point is the stored one |
| `poll`        | It has a question                                                   | `question` (300), `options` (the first 20, of 200), `truncated?: true` when there are more, `multiple?: true` when more than one can be chosen |

- **The address must be written in the text**, whole and of the web: a card with another one, or with a part of a longer one, could show a site and open a different one. It must also be the first with a scheme that the text shows. Letters can still look like others: show the site as `URL` reads it, never as `url` is written.
- **Left out on purpose**: the address that the sender adds to a location, the key that reads a poll's votes, its votes, and the right answer of a quiz.
- **Size**: `thumbnail` is base64, of 16 KiB at most, half of a file's, and a larger one is left out. The cards of a full page of 100 messages, all at their limits, take less than 4 MiB. An answer can have 8, and a message's text has no limit: when the rows take more than 7, that page comes without cards.

## Reactions (`reaction.ts`, `operations.ts`, `store-history.ts`, `store.ts`)

- **Key**: the target key is written from the account's perspective: `remoteJid` is the chat, `fromMe` whether the account wrote the target, and `participant` its author only for another person's group message. The receiving SDK (`cleanMessage`) flips `fromMe` and replaces `remoteJid` with the chat the envelope arrived in, so only the ID and direction (plus the author in a group) identify the target there. The `own-reaction` shape fixture decrypts each stanza on a fictional phone and checks that key.
- **Why a proven PN→LID route is refused**: the envelope arrives in the LID chat, so a device looks for the target there, and the copy for the account's own devices has a key whose chat differs from the envelope's `destinationJid`. Whether a phone joins the two chats cannot be shown offline, so nothing is sent.
- **Community announcement groups**: WhatsApp encrypts reactions there (`encReactionMessage`); the SDK can read them but only sends plain ones. `checkReactionGroup` reads the live metadata before the intent is persisted.
- **Acceptance**: `emitOwnEvents: false` and WhatsApp's own behavior mean no event ever carries the CLI's reaction, so the envelope the SDK returns is stored, with status `PENDING`. `latestReactions` skips an own envelope below `SERVER_ACK`. The server's own answer (`CB:ack,class:message`) makes it `SERVER_ACK`, as for any send. When it was missed, a group has only `message-receipt.update`: `OwnSendActivity.groupReceipt` turns the first one for a `react` request into `SERVER_ACK`; other group sends keep `acceptance: "unknown"`.
- **An own deletion** (`delete-message.ts`) works the same way: the stored envelope waits while the request's `acceptance` is `unknown`, and `Store.applyAccepted` clears the target named in the intent at the first acceptance, so a crash before the SDK returns loses nothing.
- **Chat state**: `invalidateChatState` captures no archive order for a reaction, so its acknowledgment never reaches `unarchiveForOwnSend`. This is narrower than the SDK, which unarchives on any observed reaction to an own message.

## Edit projection (`message-edits.ts`, `store-messages.ts`, `store.ts`)

- Supports both legacy protocol edits and authenticated `secretEncryptedMessage` edits (preserving the original `messageSecret` across replacements and restoring protobuf base64 fields before decryption).
- Validates the edit target against account-relative conversation, direction, and author. A target may arrive in the sender's perspective (`fromMe: true`: plain live edits, our own linked-device edits, encrypted edits stored before Baileys 7.2) or in the account's perspective (`fromMe: false`, author in `participant` for groups: history-sync edits from other authors, and every inbound encrypted edit since 7.2, whose socket `cleanMessage` rewrites the target key before `messages.upsert`). Either way it resolves only to the envelope author's own message in the envelope's chat, and decryption binds that author.
- **A group history copy without author in its key** is stored in a slot that all authors of the chat share. When the edit names that slot, it applies only if the author outside the key of both is the same person, by a `known` pair too. Otherwise the edit counts as one of its own author's message that is not stored, and with no author it names nothing. A deletion recorded in the slot still withholds the edit. Messages that such an edit replaced before this rule are not repaired: their text was overwritten.
- The text and the mentions are those of the edit. An edit can leave out the quote, or bring only a caption; WhatsApp keeps showing the quote and the file, so `editedContent` keeps them from the message it replaces, with the forwarded mark and the wrapper of the file (view-once stays view-once). Messages edited before this rule are not repaired: their quote was overwritten.
- **An own edit** (`edit-message.ts`): the stored envelope is hidden from the listings and never applied itself; `Store.applyAccepted` applies the text named in the intent at the first acceptance. Its time (`at`), taken after the route and right before the intent is saved, orders it, so an edit accepted late does not replace a newer one. The SDK stamps the edit it sends with its own clock; an edit that would be older than the last one is refused, because no device would show it.
- Rewriting an edited body does not re-observe the original key's PN/LID pair: an edit is not identity evidence.
- Strips lossy derived SDK edit bodies before buffering so they cannot overwrite original secrets/timestamps or bypass target validation.
- Resolved edit envelopes are hidden from `messages`/`search`. Plain edit envelopes whose original is missing stand in for the original with `editOf` until the original arrives; encrypted edits stay opaque until original + secret arrive.

## Undecrypted placeholders (`store-classify.ts`, `store-history.ts`, `store.ts`)

- A `CIPHERTEXT` stub (`messageStubType` 2, "Waiting for this message") is stored as a placeholder that counts for the guard with `available: false`. Content that later arrives for the same key replaces it, through `messages.upsert`, `messaging-history.set` or `messages.update`: when the stored row is `CIPHERTEXT` and the new copy has readable content (not only `messageContextInfo` or `senderKeyDistributionMessage`) and no system stub of its own (`replacesPlaceholder`), the merge drops `messageStubType` and `messageStubParameters`. The arrival then moves to a fresh position, as for any row that gains content. A copy without readable content keeps the placeholder unavailable; a deleted message stays deleted. A partial decryption failure can keep content beside its stub: text, media or any other counted content there stays unavailable and keeps blocking. When that content is only a reaction, protocol or edit envelope, which never counts without a stub either, the row does not count, does not block the guard and has no unread weight (`isOnlyEnvelope`).
- Builds before [#38](https://github.com/gabrielMalonso/whatscli-next/pull/38) let a failed replay leave its stub on an already decoded message. `MessageHistory.repairEnvelopeArrivals` (one-off at startup, marker `store-repair/envelope-arrivals`) clears the stored `unavailable` flag of envelopes left that way and journals `envelope-arrivals-repaired` `{excluded}`, or `envelope-arrivals-repair-failed` after a rollback (retried on the next start).
- The pinned SDK delivers some of that content as a decoded protobuf, not a plain object: the placeholder resend response when its cached metadata is gone (`lib/Utils/process-message.js` decodes `webMessageInfoBytes` and emits the instance itself; `lib/Socket/messages-recv.js` drops the in-memory cache entry 8 seconds after the request when the phone does not answer, and a restart loses it) and history sync. A decoded `WebMessageInfo` reads an absent stub type as `null` from its prototype (`protococktail`), and object spread does not copy prototype fields, so a test for `undefined` kept the stored stub while the row showed its text. Test for an absent stub with `== null`, never `=== undefined`.

## Revocation validation (`store-messages.ts`, `store.ts`)

- Validates sender-relative revoke targets against account-relative envelopes. Admin revocations in groups require the original participant; own group echoes preserve single-author identity; inbound direct targets accept self PN/LID only via authenticated self identities.
- Derived `REVOKE` updates require a consistent raw notification; lossy SDK projections cannot authorize cross-direction deletion.
- Explicit `REVOKE` stubs and protocol revocations update body redaction, `message_text`, tombstones, and journals in one transaction.

## Group messages deleted only for the account

A `deleteMessageForMe` record of the app state names the message by `[action, chat, id, fromMe, author]`. The author is a LID (or a number) only for another person's message in a group, and `"0"` otherwise. The SDK's `messages.delete` event leaves it out, so `runtime-app-state.ts` reads it from the notice that comes before the event and puts it back. `StoredMessages.asStored` then finds the stored author: the same person with a device, or under the other JID of a `known` pair. When only other people wrote the stored messages with that ID, or the record names nobody, nothing is deleted and `message-deletion-unknown` is journaled.

- **Limits**: a message that arrives after its deletion is recognized only under the author's JID that the record names. A deletion still in the SDK's buffer when the connection closes is lost, because the SDK already saved the version of the collection. Messages deleted before this rule are not repaired.

## Changes that arrive under the other JID

For a `known` PN/LID pair, a change can arrive under one JID for a message stored under the other.

- **Target** (`StoredMessages.storedHalf`): the other JID is used only when both halves together store exactly one message with that ID, direction and author, and it is there. Otherwise the key stays as given. An embedded `remoteJid` or `participant` may name either JID of the pair; every other authorship check is unchanged.
- **Edits and deletions** are written to the row of the stored message and remain after a later conflict ([decision](../decisions.md#identity-and-lid)). `message-joined-change` journals `{change, jid, id, arrivedJid, envelopeId}`: `jid` stores the message and `arrivedJid` is where the change arrived. A deletion is recorded under both JIDs, so edits and quotes kept where it arrived stay hidden too, also after a conflict.
- **Reactions** are never written across: `reactionEnvelopes` reads both halves, except when the other half stores the same ID.
- **Waiting**: an edit that arrives before its message is applied when the message is stored in either half. A deletion or an own read receipt does not wait for a message of the other half.
- **Limits**: a chat cleared on the phone clears only the JID the event names. Edits, deletions and receipts processed by builds before this rule are not repaired. A deletion that arrives where its message is stored is recorded only there, so an edit or quote kept under the other JID can be readable again after a conflict; such an edit stays out of `search` and `--has links` until its row is written again. A never applied edit that already matched a search for its deleted message before [this rule](storage.md#tables-indexes-and-query-performance) still does, until its row is written again. The same holds for an edit under the other JID when the deletion came before the original was stored, or before the pair was known.

## Activity derivation

- Computes the max safe positive timestamp (seconds) from `conversationTimestamp`, `lastMsgTimestamp`, `lastMessageRecvTimestamp`, embedded chat message, an independently observed `messageTimestamp`, or this CLI's own accepted send (`own-send`, the message's time) (ties break lexically by source name; missing/invalid yields `{timestamp: null, source: null}`).
- Excludes receive times tied to known failed `CIPHERTEXT` replays during history sync. Local observation time (`observedAt`) never substitutes for message activity.
- Excludes the notice that deletes a message for everyone: WhatsApp keeps the chat at the time of its last message. A notice that first arrives undecryptable cannot be told from a message, so it still moves the chat. A pin or an unpin of anyone is excluded too, with the `conversationTimestamp` and the unread count the SDK derives from one that arrives live (`withoutPinArrival`): a pin is the [last message](overview.md#pinned-messages) of the chat, but does not move it.
