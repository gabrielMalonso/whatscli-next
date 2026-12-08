# Storage and queries

SQLite belongs exclusively to the single runtime. Responsibilities are split across:

- `store.ts`: observations, visibility, identity, intents, and prepared-statement caching.
- `store-schema.ts`: table/index DDL and `PRAGMA user_version=1` upgrade.
- `store-types.ts`: shared public/internal projection types.
- `store-classify.ts`: pure message/incoming/person-message classification helpers.
- `store-codec.ts`: pinned Baileys protobuf JSON serialization and enum recovery.
- `auth.ts`: Signal/auth key persistence (batched `getMany` reads and transactional `set` writes).

## Tables, indexes, and query performance

- **`messages` + `message_deletions`**: `messages.json` holds the current SDK envelope; deleted bodies are redacted while first-body audit data stays private in `message_deletions.audit_json`.
- **`message_text`**: normalized top-level text/captions (`NFKC` + lowercase) for literal `instr()` substring search in descending `(timestamp, rowid)` order before decoding selected rows. Quotes, cards, filenames, and deleted bodies are excluded.
- **`message_history(jid, timestamp)`**: reverse-index ordering with `rowid` tie-breaking.
- **`message_reaction_target`**: partial expression index on `(jid, target message ID)` matching `REACTION_TARGET` in `store-schema.ts` for fast reaction lookup without scanning the chat.
- **`request_message_id`**: indexes message IDs inside immutable request JSON for receipt matching.
- **Performance invariants**:
  - `Store.statement(sql)` caches prepared `StatementSync` instances per SQL string.
  - Chat list filtering (`chats`, `filtered-chats`) evaluates observed state, pending intents, linked-PN superseding, and kind filters directly in SQL (no JS SQLite UDF).
  - Batch queries load reactions, contact summaries, and linked-peer state without per-row N+1 loops.

## Schema and upgrade

`PRAGMA user_version=1` upgrades version-0 databases atomically under the writer lock (recovering identity/deletion/activity state, backfilling `message_text`, and building indexes). A failed upgrade rolls back before socket creation. Do not edit tables directly or run an older writer against schema 1; unsupported future versions fail closed without deleting data.
