# Local history and search

These commands query locally stored chats and messages and work offline:

```sh
node dist/src/cli.js chats --unread true --archived not-true --limit 50 --offset 0
node dist/src/cli.js chats --unread true --archived false --limit 50 --offset 0
node dist/src/cli.js chats --unread unknown --limit 50 --offset 0
node dist/src/cli.js chats --archived unknown --limit 50 --offset 0
node dist/src/cli.js chats --unread true --archived not-true --kind direct --include contact,last-message --limit 20
node dist/src/cli.js chat --jid '12025550101@s.whatsapp.net'
node dist/src/cli.js messages --jid '12025550101@s.whatsapp.net' --limit 20 --offset 0
node dist/src/cli.js messages --jid '120363000000000001@g.us' --after 'FICTIONAL-MSG-001' --limit 20
node dist/src/cli.js search --query 'example text' --jid '12025550101@s.whatsapp.net'
```

History is partial. An empty local result does not prove that WhatsApp has no conversations or pending messages. Reading stored messages does not mark a chat as read.

## Edited messages

`messages` and `search` return the latest successfully observed edit of a stored message, retaining its original ID and send timestamp. Both legacy protocol edits and `secretEncryptedMessage` edits are supported. Encrypted edits require the original message's private message secret; missing originals/secrets or invalid authentication leave the stored text unchanged and journal `message-edit-unavailable`. The response's partial coverage still applies: unchanged text does not prove that no edit exists.

On upgrade, the runtime recovers previously stored edit envelopes when the required original and secret are available. An edit received before its original is retried when that original arrives. Older edits and original-history replays cannot replace a newer applied edit; deleted content stays hidden. Successfully resolved edit envelopes stay private and do not consume `messages` or `search` pagination slots; only the original message with its current text is listed. Unresolved envelopes remain visible as unavailable content. The same filtering applies to existing history after upgrading. Reading history never fetches a current revision from the server.

## Read messages after one

`messages --after MESSAGE_ID` lists the messages of that exact chat after the named one, oldest first, including the account's own messages. Page with `--after` set to the last listed ID while `truncated` is `true`; `--offset` is not accepted with `--after`. `--after none` starts from the oldest stored message.

```json
{
  "ok": true,
  "data": {
    "jid": "120363000000000001@g.us",
    "after": "FICTIONAL-MSG-001",
    "afterStored": true,
    "messages": [{ "jid": "120363000000000001@g.us", "id": "FICTIONAL-MSG-002", "fromMe": true, "...": "..." }],
    "truncated": false,
    "coverage": "local"
  }
}
```

"After" is sender-timestamp order, the same order `messages` lists newest first, with ties broken by the stored message key, so the order does not change when receipts, edits or re-deliveries rewrite a row. It is not storage order: a message stored later with an earlier timestamp, such as history sync or a late delivery, sorts before the anchor and is not listed after it, and undated messages sort first. For incoming messages in the order they were stored, use [`incoming --after`](chat-state.md#read-what-arrived-after-a-message), which excludes own messages. `afterStored: false` means no message with that ID is stored in this chat, so the listing starts from the oldest. If several stored messages share the ID, the earliest one is the anchor.

Rows are the same as in `messages`: reaction envelopes, unresolved edit envelopes and stubs are listed, resolved edit envelopes are not. A daemon that predates `--after` rejects it, and the CLI reports `PROTOCOL` instead of a newest-first page; restart the daemon with the current build.

## Group metadata

`group` fetches current metadata through the SDK and requires an open connection:

```sh
node dist/src/cli.js group --jid '120363000000000001@g.us'
```

## Search and filters

Search matches literal substrings of current message text and captions using Unicode case normalization. `%` and `_` are literal characters. Omit `--jid` to search all stored conversations. Quoted text, contact cards, deleted bodies, SDK keys, and private audit data are excluded.

`chats` accepts independent `--unread true|false|unknown|not-true` and `--archived true|false|unknown|not-true` filters, combined with AND. Omit a filter to include all its states. `false` matches only explicit false state; `not-true` matches false or unknown state, so it is the recommended `--archived` value for triage queues: `--archived false` omits unread chats whose archive state was never reported. Each row still distinguishes them: `archived: false` is explicit, while `archived: null` without `matchedBy.archived` is unknown. By default boolean filters consider the latest pending intent for each field; matching rows identify those fields in `matchedBy` as `pending-intent`, while their observed values remain null. Add `--observed-only` to restrict boolean filters to known observed state; with it, `not-true` matches observed false or null observed state, including any pending mutation. `unknown` always matches null observed state, including pending mutations, and is distinct from `false`. A pending-intent match can therefore also appear in an unknown query. Inspect both unknown filters separately; a chat may match both.

Verification and SDK send returns alone do not create listed conversations. PN and LID histories remain separate. `chat`, `messages` and `incoming` on a PN or LID add a [`linkedPeer`](identity.md#linked-peer-hint) hint when the other half of the pair is known; read that JID explicitly rather than treating an empty result as the whole conversation.

## Chat kinds

`--kind` keeps only chats of the listed kinds, comma-separated, combined with the state filters. It applies before limits and offsets, so excluded rows do not occupy page slots. Omit it, or pass `all`, to list every kind as before.

| Kind        | Exact JID                                                                 |
| ----------- | ------------------------------------------------------------------------- |
| `direct`    | An exact PN (`@s.whatsapp.net`) or LID (`@lid`) user JID                  |
| `group`     | `@g.us`                                                                   |
| `broadcast` | `@broadcast`, including `status@broadcast` and broadcast lists            |
| `other`     | Anything else, such as `@newsletter` or a malformed or device-suffixed id |

`--kind direct` excludes status updates and groups; `--kind direct,group` excludes only broadcasts. The kind comes from the JID alone, never from names.

With `--kind` or `--include`, the CLI sends the socket command `filtered-chats` (plain `chats` rejects `kinds` and `include`). A daemon built before these options rejects that name, so the CLI fails with `PROTOCOL` and never returns unfiltered or unenriched rows as if the options applied. Restart the daemon with the current build. As a second check, the CLI also fails with `PROTOCOL` if a returned row has another kind or lacks an included field.

## Triage enrichment

`--include contact,last-message` (either or both) adds read-only fields to each `chats` row, so a triage page needs no `contact` or `messages` call per row just to know who wrote last. Rows without `--include` are unchanged.

`contact` is the [contact identity](identity.md#look-up-contacts) summary for a PN or LID chat, and `null` for groups, broadcasts and other kinds:

```json
{
  "phone": "+12025550101",
  "mapping": "known",
  "labels": [
    {
      "field": "name",
      "value": "Example Contact",
      "jid": "12025550101@s.whatsapp.net",
      "source": "contacts.upsert",
      "observedAt": 1700000000000
    },
    {
      "field": "notify",
      "value": "Example",
      "jid": "123450001@lid",
      "source": "contacts.update",
      "observedAt": 1700000000000
    }
  ]
}
```

`lastMessage` is `{id, fromMe, timestamp, contentType}` for the newest stored message a person wrote in that exact chat, in `messages` order (newest sender timestamp, resolved edit envelopes excluded), or `null` when there is none. It skips reactions, protocol and edit envelopes (such as a disappearing-messages change), system stubs and group call offers, from either side. Incoming messages count as for [`latestIncoming`](chat-state.md#guard-against-new-incoming-messages), so missed calls and undecryptable messages count. A deleted message counts by its original content and keeps its author, with `contentType: null`. It carries no text or caption; read `messages` for content.

`fromMe: true` means the newest stored person message is from this account. It does not prove the conversation is answered: history is partial, and a message can arrive after you looked. Decide whether a chat needs attention from `latestIncoming` (the latest stored incoming message, by arrival, also on every row) compared with the last incoming message you actually read, not from `lastMessage` alone. Use `lastMessage` to see who wrote last. A group's `lastMessage` does not identify its sender.

## Ordering and pagination

Chats are sorted by `activity.timestamp` descending, then exact JID in binary ascending order. Chats without activity appear last. Activity uses a safe positive Unix timestamp in seconds; `source` identifies the observed chat field or independent message. `observedAt` records the separate local observation time in milliseconds.

Renames, state changes, receipts, edits, and late-arriving old history do not advance activity based on arrival time. Deleting message bodies does not erase activity or add a preview. See [Activity derivation](../internals/message-content.md#activity-derivation) for field selection and legacy recovery.

Filters apply before limits and offsets. Lists return at most 100 items. Keep filters fixed and request offsets `0`, `limit`, `2*limit`, and so on until a short or empty page.

Pages reflect changing local state, not a snapshot or remote scan. Despite stable tie ordering, additions, removals, and updates can shift offsets. Deduplicate by exact identity and restart at offset 0 for a fresh pass. See [command results](evidence.md) for coverage and uncertainty.

## Message fields

| Field         | Contract                                                                                                                                                                                                                                                                                                                                                                              |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `quote`       | Null without quote evidence. Otherwise contains an available exact `reference` (`jid`, `id`, `participant`, `fromMe: null`), `source: embedded` or null, `state: available/unknown/deleted`, text, and content type. Missing identifiers remain null. The enclosing chat supplies the JID only when no explicit remote JID exists.                                                    |
| `contacts`    | Null without card content. Otherwise contains `source: shared-content`, `state: available/missing`, and `cards` with display name, vCard name, shared phones, and `state: available/incomplete/missing/malformed`.                                                                                                                                                                    |
| `deletion`    | `status: deleted/unknown`, `source: messages.delete/revoke/chat-delete-boundary/null`, and local `observedAt` in milliseconds or null. Unknown with a null source means no deletion was observed, not that the message remains available remotely.                                                                                                                                    |
| `participant` | The author recorded on the message: its key's participant, or, when the key has none, the message's own participant field, which is where group history sync puts it. Null when neither has one, as in 1:1 chats. Never taken from the chat, the key's alternate (`participantAlt`) addressing or a PN/LID mapping, so one person can appear as a LID in one row and a PN in another. |
| `reactions`   | Each sender's current reaction, `[{emoji, fromMe, sender, timestamp}]`, oldest first, or `[]`. See [reactions](#reactions).                                                                                                                                                                                                                                                           |
| `editOf`      | Null, or `{jid, id, participant}` of the original when this row is an edit envelope whose original is not stored. See [edits without the original](#edits-without-the-original).                                                                                                                                                                                                      |

Quotes expose one level of received snapshot, not a fetch, verified author, or current original body. Missing quote text has no lookup fallback. Known deleted targets hide embedded text and type; incomplete references that may cross a deletion remain unknown with content hidden. Exact chats and authors remain separate. Raw context, thumbnails, URLs, nested quotes, and cryptographic fields are excluded.

Shared cards expose supported plain vCard name and phone fields. Unsupported encodings or malformed content may remain incomplete. Phone-number spelling, including local numbers, is preserved; raw cards and extra fields are omitted. Shared numbers and `waid` never establish mappings, recipient verification, or permission to send. Use [recipient identity](identity.md) independently.

Once a message's decoded content is stored, a later decryption-failure replay without new content for that exact identity preserves its content and original timestamp. The diagnostic event `message-content-unavailable` then includes `retainedContent: true`; the replay does not renew chat activity or invalidate read coverage. Identity evidence and status updates remain observable, while content-bearing updates follow the ordinary path. New unknown messages remain insufficient evidence. This rule does not restore previously degraded records or deleted bodies.

## Reactions

`messages`, `search` and `incoming` (and `messages --after`) list each sender's current reaction to a message:

```json
"reactions": [
  { "emoji": "👍", "fromMe": false, "sender": "900000000000201@lid", "timestamp": 1700000010 },
  { "emoji": "🎉", "fromMe": true, "sender": null, "timestamp": 1700000011 }
]
```

The list combines reactions the SDK embedded in the stored message (history sync, and live reactions it buffered with their target) with reaction envelopes stored for that message in the same chat. For each sender it keeps the reaction with the latest sender time; when a time is missing, the one stored later wins. An empty reaction removes that sender's reaction, so the sender is not listed.

- `emoji`: the reaction text. `null` for an encrypted reaction (`encReactionMessage`), whose content this runtime does not read; it still replaces that sender's earlier reaction.
- `fromMe`: `true` for the account's own reaction from any device, `null` when the SDK recorded no direction.
- `sender`: the reacting participant as recorded, or `null` when none was recorded. In a 1:1 chat a reaction with `fromMe: false` and `sender: null` is the other person's. Senders are compared by exact JID: a PN and a LID of the same person are listed separately, and a group reaction with no recorded sender is never merged with another.
- `timestamp`: the sender's clock in seconds, or `null`.

Reaction envelopes keep their own rows, as before: `messages` and `messages --after` list them with `contentType: "reactionMessage"` and `incoming` excludes them. A reaction is matched to its target by message ID in the exact chat; only when several stored messages of the chat share that ID must the target's direction and author match too. A message with deletion evidence (deleted, or withheld by a chat deletion boundary) lists no reactions, like its other content. Reactions to a message stored under another JID of the same person are not combined. Coverage is local: an empty list does not prove nobody reacted.

## Edits without the original

An edit normally replaces its original's content and its own envelope row is hidden. When the original is not stored (sent while the account was offline and absent from history sync, for example), the edit envelope is the only local evidence of that message. A plain edit envelope then stands in for it: `messages` and `search` show the edited `text`, `contentType` and `media`, `id` stays the envelope's own ID, and `editOf` names the original's `jid`, `id` and `participant`. Reactions and deletion evidence recorded for the original apply to this row. `download --id <envelope id>` saves the edited media; `download --id <original id>` fails with `PRECONDITION_FAILED` and lists the envelope IDs in `details.edits`.

Our own phone's history sync records another person's edit from this account's perspective (`fromMe: false`, with the author as participant in a group). Such an edit is accepted only for the envelope author's own message in the same chat. Encrypted edits stay opaque until the original and its secret arrive. When the original arrives later, the edit applies to it and the envelope row is hidden again, as for any resolved edit.

## Deletion and revocation

Exact deletion evidence retains the history row but clears `text`, `contentType`, `media`, `quote`, and `contacts`. Search, downloads, and the SDK content callback withhold deleted bodies. Updates, duplicate history, edits, and restarts cannot restore hidden content. `message: null` alone is not deletion evidence.

Deletion must identify the exact chat, message ID, direction, and incoming participant when required. An incomplete group or broadcast author emits `message-deletion-unknown` without deleting another author's row. PN/LID aliases never merge. See [Revocation validation](../internals/message-content.md#revocation-validation) for SDK target normalization.

The first retained body remains private alongside its deletion marker; no public audit command exists. Immutable outbound intents retain their original supplied text and captions. Previously exported files and responses cannot be recalled, and local deletion handling does not establish remote retention.

### Chat-wide deletion

An SDK observation such as `{"jid":"12025550101@s.whatsapp.net","all":true}` contains no server time or message range. It marks known rows in the exact chat as deleted and persists a local-time boundary. Later arrivals of old or undated messages, and quotes that may cross the boundary, are withheld as `status: unknown, source: chat-delete-boundary`. Newly observed messages timestamped after the boundary are allowed.

Clock skew and missing timestamps leave the cleared range uncertain. Legacy chat-wide deletion journals are recovered during upgrades with the same limitation.
