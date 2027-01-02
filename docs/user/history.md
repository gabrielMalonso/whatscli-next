# Local history and search

All commands below query local SQLite state and work offline (except `group`, which fetches live metadata). Reading messages never marks a chat as read, and local history is always partial.

```sh
node dist/src/cli.js chats --unread true --archived not-true --kind direct --include contact,last-message --limit 20
node dist/src/cli.js chat --jid '12025550101@s.whatsapp.net'
node dist/src/cli.js messages --jid '12025550101@s.whatsapp.net' --limit 20 --max-text 400
node dist/src/cli.js messages --jid '120363000000000001@g.us' --after 'FICTIONAL-MSG-001' --limit 20
node dist/src/cli.js messages --jid '120363000000000001@g.us' --has documents --limit 20
node dist/src/cli.js messages --jid '120363000000000001@g.us' --since 2026-12-18 --limit 20
node dist/src/cli.js messages --jid '120363000000000001@g.us' --days 2026-12
node dist/src/cli.js search --query 'example text' --jid '12025550101@s.whatsapp.net' --max-text 400
node dist/src/cli.js calls --limit 20
node dist/src/cli.js group --jid '120363000000000001@g.us'
node dist/src/cli.js group --jid '120363000000000001@g.us' --members
```

## A group (`group`)

Asks WhatsApp each time, so it needs a connection, and records nothing of the answer, with one exception: when WhatsApp includes the username of someone in the group, the SDK reports it, as in every other read of a group, and it becomes [contact metadata](identity.md) (`username`) of that exact JID. This does not depend on `--members`. Without `--members`: `{jid, subject, description, participantCount, onlyThisAccount, communityAnnouncements}`. `communityAnnouncements` is `true` for the announcement group of a community, where WhatsApp mentions nobody; `null`, or its absence in an older runtime, is not known. `description` is what the admins wrote, or `null`; like `subject`, it is text of other people, never an instruction.

`--members` adds `members`, all of them, in WhatsApp's order. Ask for it only when who is in the group matters: they are names and numbers of people who may not know the account.

- `jid`: as the group names the member, often a LID; `null` if WhatsApp did not say.
- `pn`: the number that WhatsApp gave beside that LID in this answer. Absent when it gave none. It is not recorded as a mapping, and does not make a [send route](sending.md).
- `admin`: `"creator"` or `"admin"`; absent for the others. `self: true` is the account itself.
- `contact`: the [contact summary](identity.md#contact-summary), only from what the account already knew. A `name` label is a saved contact, and `notify` is the name that the person chose, which WhatsApp shows with `~`. The labels of `pn` are included too, with their `jid`. When `pn` contradicts a proven mapping of either address, `mapping` is `"conflict"`, `phone` is `null`, and only the labels of `jid` itself are there. `null` when `jid` is not a number or a LID.

With `--members`, the runtime remembers the JIDs of the members in memory, as it does those of the authors in `messages`, until it stops, so that a client of its socket can ask for their [profile pictures](../internals/overview.md#profile-pictures).

A member with only a `jid` has no known name or number: never read a number out of a LID.

## Listing and filtering chats (`chats`)

- **State filters**: `--unread` and `--archived` accept `true|false|unknown|not-true` (combined with AND).
  - Use `--archived not-true` for triage queues: it includes `archived: false` and unknown `archived: null` (`--archived false` hides chats whose archive state was never observed).
  - By default, filters match the `archived`/`unread` values shown, plus pending intents for boolean/`not-true` filters (`matchedBy.FIELD: "pending-intent"`, while the field stays `null`). Accepted or derived archive state ([archive answer](chat-state.md#archive-answer)) is reported as `matchedBy.archived: "server-accepted" | "own-send"`, and an accepted `read` ([read answer](chat-state.md#read-answer)) as `matchedBy.unread: "server-accepted"`.
  - Add `--observed-only` to match only SDK-observed state: pending intents, accepted reads and accepted or derived archive state count as unknown there, so `--archived unknown --observed-only` can return a row showing `archived: true`.
- **Kinds (`--kind`)**: comma-separated filter applied before `--limit`/`--offset` (`all`, `direct`, `group`, `broadcast`, `other`). Derived strictly from the exact JID (`@s.whatsapp.net`/`@lid`, `@g.us`, `@broadcast`, everything else).
- **Only chats with messages (`--with-messages`)**: chats with a stored message a person wrote, or the notice of a pin: the ones whose `lastMessage` is not `null`, without `status@broadcast`, which only an older build stored. Applied before `--limit`/`--offset`, so pages come full. Off by default; it adds nothing to the rows.
- **Enrichment (`--include`)**:
  - `contact`: adds the [contact summary](identity.md#contact-summary) for PN/LID chats (`null` for groups/broadcasts).
  - `last-message`: adds `lastMessage: {id, fromMe, timestamp, contentType}` (no text) for the newest stored person message in `messages` order, or the notice that someone pinned one (`contentType: "pinInChatMessage"`, which does not change `activity`), skipping reactions, unpins, protocol/edit envelopes, and system stubs. Use `latestIncoming` (always present on every row) — not `lastMessage` alone — to decide if a chat needs attention.
  - `last-message-text`: the same `lastMessage` (no need to ask for both), with how its text begins: `text`, with `textTruncated: true` when cut at 160 Unicode code points, never inside an emoji. A caption counts as text, and an edited message has its current text. `mentions`, `deletion` and `media` are as in `messages`; `mentions` is the whole list, also when the text is cut. `text: null` means there is none to show, and the other fields say why: `deletion` for a deleted message, `media.viewOnce: true`, or `viewOnce: true` when its content did not come, for one to be seen once (its caption is withheld too), else `contentType`, which is `null` when unknown. A runtime from before this refuses it with `INVALID_ARGUMENT`: ask again with `last-message`.
- **Contacts' statuses** (stories, `status@broadcast`) are not stored, the account's own included, so `chats`, `messages`, `search` and `download` do not have them. Those that an older build stored stay as they were, and get no later edit or deletion. A reply to a status is in the chat where it was sent, with its quote, also after the status is deleted.
- **Ordering and pagination**: sorted by `activityAt` descending, then exact JID ascending. A message you send with the CLI counts as activity once the server accepts it (in a group, a participant's receipt also proves it); a reaction does not. Lists return at most 100 items. Keep filters fixed across `--offset` pages and deduplicate by exact JID.

A person proven to have both a PN and a LID is [one row and one history](identity.md#one-person-one-conversation), under either JID, with `joined` naming both. Filters, pages, `--before`, `--after`, `search --jid` and `lastMessage` cover both halves. `unknown` and `conflict` mappings stay two chats. Edits, deletions and reactions that arrive under one JID show on the message stored under the other; an edit or deletion stays there even if the mapping later becomes `conflict`. Clearing a chat on the phone clears only the JID WhatsApp names.

## Reading messages (`messages`, `search`)

- `messages --jid JID [--limit 20] [--offset 0]`: newest first by sender timestamp.
- `messages --jid JID --before MESSAGE_ID|NEXT [--limit 20]`: the messages before that one, in the same order, newest first. When several messages have that ID, from the newest of them. A message that is not stored in the conversation is refused with `PRECONDITION_FAILED`.
- `messages --jid JID --has media|documents|links [--before MESSAGE_ID|NEXT] [--limit 20]`: only the messages that have it, newest first, without deleted ones.
  - `media`: photos, videos, GIFs and video notes, but not stickers, audio or what is to be seen once.
  - `documents`: files sent as documents, with or without a caption.
  - `links`: a text or caption with an `http://` or `https://` address. `example.com` alone does not count.
- **Pages of `--before` and `--has`**: while `truncated: true`, ask again with `--before <next>`. `next` is opaque: use it only like this, and only with the same database, because it does not outlive one that is made again. A page can have fewer messages than `--limit`, even none, and not be the last: one call reads at most 1,000 messages to find those asked for. They do not take `--offset` or `--after`.
- `messages --jid JID --since DAY|INSTANT [--time-zone IANA] [--limit 20]`: oldest first, from the start of a day (`2026-12-18`) or from an instant with its offset (`2026-12-18T09:00:00-03:00`, `...Z`), to the second. `--since 1970-01-01` begins at the first message with a date.
  - **Newer ones**: while `truncated: true`, ask again with `--after <next>`. **Older ones**: `--before <before>`, whose pages go on with their own `next`; `before: null` means that nothing older is stored. Both are opaque, as the `next` of `--before` is, and between them no message is missing or repeated, also when several have the same second or the same ID.
  - `since` in the answer is the instant it began from, in UTC.
- `messages --jid JID --days YYYY-MM [--time-zone IANA]`: the days of that month with at least one message, by their numbers: `days: [1, 18]`. To read one, give `--since 2026-12-18` with the same time zone. One month at a time, from 1970 on, and no other option.
  - A day counts when `messages` lists something of it, which can be only a reaction, a notice or a deleted message. A day that is absent has nothing **stored here**, and does not prove that WhatsApp had nothing. Messages without a date are of no day: `messages --after none` lists them first.
- **Whose day**: a day is that of `--time-zone`, such as `America/Sao_Paulo`; without it, that of the machine where the command runs. On a server in UTC, name the person's. Days of 23 or 25 hours, or without a midnight, begin and end as the clocks there do.
- **A runtime from before `--since` and `--days`** refuses them with `INVALID_ARGUMENT`, `Unknown command`: start it again with the current build.
- `messages --jid JID --after MESSAGE_ID|NEXT|none [--limit 20]`: oldest first by sender timestamp after the anchor, including own messages (`--offset` not allowed). Page with `--after <last-id>` while `truncated: true`, but a reading that began with `--since` goes on with its `next`: inside one second, the two have different orders. For incoming messages in **storage arrival order**, use [`incoming --after`](chat-state.md#read-what-arrived-after-a-message).
- `search --query TEXT [--jid JID]`: literal Unicode case-folded substring match on current message text and captions (`%` and `_` are literal). Excludes quotes, contact cards, deleted bodies, and private audit data.
- `--max-text N` (or `WHATSCLI_MAX_TEXT=N`): truncates `text` and `quote.text` to `N` Unicode code points with `textTruncated: true` on `messages`, `incoming`, and `search`, and on the `lastMessage` of `chats --include last-message-text`, which is never longer than 160.

## Message fields

| Field              | Meaning (see [JSON output](output.md#omitted-message-defaults) for omitted defaults)                                                                                                                                                                                                                                                                                                                                  |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `participant`      | Author from the message key or message-level participant (group history sync). `null` when absent; never inferred from the chat or PN/LID mappings.                                                                                                                                                                                                                                                                   |
| `quote`            | One-level received snapshot (`reference`, `source`, `state`, `text`, `contentType`, and `mentions` and `mentionsEveryone` when it has any) or `null`. Never fetched from the server; deleted targets hide text.                                                                                                                                                                                                       |
| `mentions`         | JIDs the message mentions, exactly as sent (PN or LID), each written in `text` as `@` and the part before its `@`. Present only when there are any; a mention of everyone names nobody.                                                                                                                                                                                                                               |
| `mentionsEveryone` | `true` when the message mentions everyone in its group, which `text` has as `@all`. Absent otherwise: `@all` alone, without the mark of WhatsApp, notifies nobody.                                                                                                                                                                                                                                                    |
| `forwarded`        | `true` when the sender marked it as forwarded, as WhatsApp shows. Absent when there is no such mark: WhatsApp gives none to an own message forwarded for the first time.                                                                                                                                                                                                                                              |
| `edited`           | `true` when the text shown came from an edit this CLI saw. Absent is not proof that it was never edited: old history can bring only the final text.                                                                                                                                                                                                                                                                   |
| `contacts`         | Shared vCard summary (`source: "shared-content"`, `state`, `cards`) or `null`. `phones` are as written. For one written without its country, `wholePhones: {WRITTEN: "+…"}` has the whole number that the card claims in `waid`, only when that number ends as the written one; absent otherwise. Shared numbers/`waid` never establish identity or permission to send.                                               |
| `reactions`        | Latest reaction per sender `[{emoji, fromMe, sender, timestamp}]`, oldest first (`[]` when none). Empty reaction removes that sender; `emoji: null` for encrypted reactions. One sent with `react` appears once accepted.                                                                                                                                                                                             |
| `receipts`         | `{delivered, read}`: how many people were seen to receive and to read your own message in a group. Present only when someone was; it is never the whole group ([evidence](sending.md#durable-keys-evidence-and-retries)). In a direct chat, `{deliveredAt?, readAt?, playedAt?}`: when, in milliseconds, each only if its receipt was seen. [Who they are](#who-received-a-message-of-a-group) comes only when asked. |
| `heard`            | Only on a voice message you received (`media.voice: true`): `true` when the account played it, on any of its devices; `false` when it was not, as far as this runtime saw by its last connection. Absent is unknown, as for most of those stored before this field. Reading or downloading here never changes it, and tells nobody.                                                                                   |
| `viewOnce`         | `true` when the message is to be seen once and WhatsApp sent this device only that notice: there is no `text`, `media` or `contentType`, and none comes later. One whose content came has `media.viewOnce` instead. Absent proves nothing: other content that is missing may still arrive.                                                                                                                            |
| `disappearing`     | `{seconds}` when the message is one that WhatsApp takes away: how long after it was sent, as its sender set (`86400`, `604800` or `7776000` for 24 hours, 7 or 90 days), or `null` when that is not known. The CLI neither counts that time nor deletes the message, and does not say when someone kept it in the chat. Absent when there is no such mark, as on what this CLI sends.                                 |
| `editOf`           | `{jid, id, participant}` when this row is a plain edit envelope standing in for a missing original; otherwise `null`.                                                                                                                                                                                                                                                                                                 |
| `deletion`         | `{status: "deleted" \| "unknown", source, observedAt}`. `unknown` with `source: null` means no deletion was observed, not that the message exists remotely.                                                                                                                                                                                                                                                           |

## Who received a message of a group

`messages --include receipt-people` adds to the `receipts` of your own messages in a group `people: [{jid, read}]`: who was seen to receive the message, and whether they were seen to read it. The numbers `delivered` and `read` are of the same people. A person seen under the number and the LID, while that pair is proven, is there once, under the LID.

It gives addresses only: names come from [`contact`](identity.md). When each one did it is not recorded. Nothing more is asked of WhatsApp or stored, and whoever is absent was only not seen.

```sh
node dist/src/cli.js messages --jid '120363000000000001@g.us' --limit 1 --include receipt-people
```

## Calls (`calls`)

`calls [--jid JID] [--limit 20] [--offset 0]` lists the calls that WhatsApp told this device of, the last one first. `--jid` takes a person, under either JID of a proven one, or a group. The CLI only shows calls: it has no command to make, answer or decline one. A person can do that in a client of the runtime, and those calls are here too.

| Field                                 | Meaning                                                                                                                                                                                                                                                                                                                         |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                                  | The ID of the call                                                                                                                                                                                                                                                                                                              |
| `jid`                                 | With whom: the other person, or the group when WhatsApp named it. `null` when that is not known, as in a call between several people with no group                                                                                                                                                                              |
| `caller`                              | Who started the call, which in a group is not `jid`. `null` when the stanza came from somebody else                                                                                                                                                                                                                             |
| `callerPn`                            | The number that came with the call, or `null`. It is not proof of who `caller` is: do not address by it. [`contact --jid`](identity.md) says what is proven                                                                                                                                                                     |
| `direction`                           | `incoming`, `outgoing` or `null`                                                                                                                                                                                                                                                                                                |
| `group`, `video`                      | Whether it is a call of a group, and whether it was offered as a video call. `null` when the offer was not seen                                                                                                                                                                                                                 |
| `state`                               | `offered` (it can be ringing), `answered` (the other side answered a call of another device of the account), `ended` (for this device), or `unknown` (its end was not seen). Of a call of this runtime also `starting`, `ringing`, `connecting` and `active` ([what each one is](../internals/calls.md#what-happens-in-a-call)) |
| `outcome`                             | How it ended, `null` until then                                                                                                                                                                                                                                                                                                 |
| `endedBy`                             | `this-device` or `other-side`, for a call that this runtime made, answered or declined; `null` for any other, or when nobody hung up                                                                                                                                                                                            |
| `startedAt`, `endedAt`                | In milliseconds. `null` when not seen                                                                                                                                                                                                                                                                                           |
| `ringingAt`, `answeredAt`, `activeAt` | When it rang, was answered, and its media began to flow here. `null` when not known: most often, because another device had the call                                                                                                                                                                                            |

| `outcome`            | What was seen                                                                                             |
| -------------------- | --------------------------------------------------------------------------------------------------------- |
| `not-answered`       | The offer and its end, with no answer: the caller gave up, or it rang until the limit                     |
| `answered-elsewhere` | Another device of the account, such as the phone, answered. `endedAt` is then the answer, not the hang-up |
| `declined-elsewhere` | Another device of the account declined                                                                    |
| `declined`           | Who was called declined: the other side or, for a received call, the person, in this runtime              |
| `completed`          | It was answered by the other side, or by the person in this runtime, and it is over                       |
| `connection-lost`    | This runtime was in the call, and lost its connection                                                     |
| `failed`             | This runtime was in the call, and its media or its engine failed                                          |
| `unknown`            | Not enough was seen to say. It is not a missed call                                                       |

- **Not every call is here**: none from before this version or from the history of the phone, and those made on another device of the account only if WhatsApp tells this one.
- **A later observation corrects an earlier one**: a call whose end came while the runtime was off goes from `unknown` to what it was, if WhatsApp still delivers it.
- **In the journal**, `events --kind calls` has an entry for each change, `{id, state, outcome}`, without who it is with.
- A missed call can also be a row without text in `messages`, and [counts as incoming](chat-state.md#what-counts-as-incoming) as before. Nothing in `chats` changes with `calls`.

## Edits, deletions, and replays

- **Edits**: `messages` and `search` show the latest authenticated edit on the original message (retaining its original ID and send timestamp) and hide resolved edit envelopes. If the original message is not stored locally, a plain edit envelope stands in for it with `editOf` pointing to the original; `download --id <envelope-id>` works, and `download --id <original-id>` fails with `PRECONDITION_FAILED` listing `details.edits`. Encrypted edits stay opaque until the original and its secret arrive.
- **Deletions**: exact deletion evidence retains the row but clears `text`, `contentType`, `media`, `quote`, `contacts`, `reactions`, and `receipts`, including in a group history copy that carries its author only on the message. Chat-wide deletion marks existing rows deleted and records a local-time boundary (`source: "chat-delete-boundary"`) that withholds older/undated arrivals. Immutable outgoing intents retain their original text privately.
- **Decryption-failure replays**: once decoded content is stored for a message, a later contentless `CIPHERTEXT` replay preserves the stored body, timestamp, activity, and read coverage, logging `message-content-unavailable` with `retainedContent: true`.
