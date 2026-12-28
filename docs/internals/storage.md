# Storage and queries

SQLite belongs exclusively to the single runtime. Responsibilities are split across:

- `store.ts`: the database, its transactions and journal, observations, changes of chat state, intents, and prepared-statement caching. Callers outside use only this class.
- `store-contacts.ts`: PN/LID mappings, contact names, and the two halves of a person.
- `store-messages.ts`: stored messages: the pages of a chat, visibility, deletion, redaction, and edit targets.
- `store-history.ts`: what is built from them: message views, search, arrivals, and mutation ranges.
- `store-evidence.ts`: what the journal and the stored messages prove, or leave in doubt, about what was read and archived. It writes nothing.
- `store-chats.ts`: what is answered about a chat: the half that answers, its pending or accepted state, and the `chats` list. It writes nothing.
- `store-unread.ts`, `store-unread-journal.ts`: the number of unread messages, and what an older build's journal says about it.
- `store-own-send.ts`: the activity of this CLI's own sends.
- `store-sql.ts`: SQL that the listings share.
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
- **`request_message_id`**: indexes message IDs inside immutable request JSON for receipt matching.
- **Activity of own sends** (`src/store-own-send.ts`): applied when the accepted message is stored, or when the evidence arrives after it. `group-send-receipt/<jid> <id>` keeps a group receipt that came before the SDK's return; the entry stays if the send then fails. Evidence older than the chat's deletion moves nothing. Nor does a send to a chat that has no row yet: the chat stays without activity until its next message. A deletion by a build that did not store `chat-deleted-through` is not known to the fill. `OwnSendActivity.fill` applies it once, at start and after the unread seed, to sends older builds left with recorded acceptance or a journaled `participant-receipts` entry. It only raises activity, journals `own-send-activity-filled` `{sends, chats}` or `own-send-activity-fill-failed`, and does not keep the earlier values.
- **`events` `diagnostic` journal**: one `{issue, scope?}` row per issue occurrence since the first build (`scope` is a fixed label: `conversation`, `status` or `other`; never a JID). At startup the runtime fills the first time and total of codes the `probe/issue-log` value recorded before it kept timing, and loads the last 24 hours for `last24h`.
- **Performance invariants**:
  - `Store.statement(sql)` caches prepared `StatementSync` instances per SQL string.
  - Chat list filtering (`chats`) evaluates observed state, accepted or derived archive state (`archive-basis`), an accepted read (`cli-read`), pending intents, joined PN/LID pairs, and kind filters directly in SQL (no JS SQLite UDF).
  - `messages`, `incoming`, `search` and `chats` pages are at most 100 rows. Each message row reads its reactions, and each chat row its state, latest message and labels, with its own indexed queries.

## Joined PN/LID pairs

A `known` pair is joined when reading; no row is rewritten. `Contacts.knownPeer` resolves the current mapping each time, so a later conflict separates the halves.

- **Active half** (`ChatViews.conversation`): the newest stored message, then the newest activity, then the LID. Marks patch it (`activeHalf`), and the request saves it as `patchJid` before the patch when it is not the JID named.
- **State**: `state-order/<jid>` holds, per field, the position of the half's last read or archive change in one sequence over all chats (`state-order-last`). The later half answers; without positions (rows from older builds) the active half does, unless its state is unknown and the other half is unread or not archived. An SDK observation on a PN whose conversation moved to the LID gets a position only when a message caused it (`observationCounts`), and one captured before a newer PN intent gets none.
- **Listings**: `messages`, `messagesAfter`, `incoming` and `search --jid` read both halves with one `UNION ALL` (`eitherHalf`), so order and pages stay correct. Arrival positions are already one sequence over all chats.
- **Unread number**: `unread-base/<jid>` is kept per half; the one with the newest position starts one count over both ([number of unread messages](read-unread.md#number-of-unread-messages)).
- **`chats`** repeats the rules of `conversation` and `joined` in SQL for every row at once. It reads stored state only for the fields a filter names, which is most of the cost. `joined-conversation` › "chats equals chatView …" compares the two over random pairs; change them together.
- **Deletion**: deleting the LID chat records the newest message of both halves (`chat-deleted-through`), and the PN row stays hidden while it has nothing newer.
- **Name** (`namedByLidSql`): the LID once it has a row and a message, unless only our own acknowledged send established it.

## Schema

Schema version is `PRAGMA user_version=1`. `createSchema()` creates all tables and indexes idempotently on open. Do not edit tables directly; unsupported schema versions fail closed without deleting data.
