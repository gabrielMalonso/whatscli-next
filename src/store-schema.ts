import type { DatabaseSync } from 'node:sqlite';

/**
 * The target message ID of a stored reaction envelope (plain or encrypted).
 * Malformed bodies index as NULL, so the index never blocks a write or an
 * open. Queries must repeat this exact expression to use the partial index.
 */
export const REACTION_TARGET = `(CASE WHEN json_valid(json) THEN COALESCE(json_extract(json,'$.message.reactionMessage.key.id'),json_extract(json,'$.message.encReactionMessage.targetMessageKey.id')) END)`;

/** Schema v1: SDK bodies and private audit stay outside the narrow search table. */
export function createSchema(db: DatabaseSync): void {
  const version = Number(db.prepare('PRAGMA user_version').get()?.user_version);
  if (version !== 0 && version !== 1)
    throw new Error(
      'Unsupported Store schema; use a compatible version or a NEW --data-dir. Existing state was preserved.',
    );
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS values_store (category TEXT, id TEXT, json TEXT NOT NULL, PRIMARY KEY(category,id));
    CREATE TABLE IF NOT EXISTS chats (
      jid TEXT PRIMARY KEY, json TEXT NOT NULL, observed_at INTEGER NOT NULL,
      activity_timestamp INTEGER, activity_source TEXT
    );
    CREATE INDEX IF NOT EXISTS chats_activity ON chats(activity_timestamp DESC,jid);
    CREATE TABLE IF NOT EXISTS messages (
      jid TEXT, id TEXT, from_me INTEGER, participant TEXT, timestamp INTEGER NOT NULL, json TEXT NOT NULL,
      PRIMARY KEY(jid,id,from_me,participant)
    );
    CREATE INDEX IF NOT EXISTS message_history ON messages(jid,timestamp);
    CREATE INDEX IF NOT EXISTS message_reaction_target ON messages(jid,${REACTION_TARGET})
      WHERE ${REACTION_TARGET} IS NOT NULL;
    CREATE TABLE IF NOT EXISTS message_deletions (
      jid TEXT, id TEXT, from_me INTEGER, participant TEXT, at INTEGER NOT NULL,
      source TEXT NOT NULL, audit_json TEXT,
      PRIMARY KEY(jid,id,from_me,participant)
    );
    CREATE TABLE IF NOT EXISTS events (sequence INTEGER PRIMARY KEY, at INTEGER NOT NULL, kind TEXT NOT NULL, json TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS events_kind ON events(kind,sequence);
    CREATE TABLE IF NOT EXISTS requests (key TEXT PRIMARY KEY, json TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS request_message_id ON requests(json_extract(json,'$.messageId'));
    CREATE TABLE IF NOT EXISTS identity_mappings (
      pn TEXT NOT NULL, lid TEXT NOT NULL, source TEXT NOT NULL, observed_at INTEGER,
      PRIMARY KEY(pn,lid,source)
    );
    CREATE INDEX IF NOT EXISTS identity_mapping_lid ON identity_mappings(lid);
    CREATE TABLE IF NOT EXISTS message_arrivals (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT, jid TEXT NOT NULL, id TEXT NOT NULL, participant TEXT NOT NULL,
      excluded INTEGER NOT NULL DEFAULT 0, unavailable INTEGER NOT NULL DEFAULT 0, first_sequence INTEGER,
      UNIQUE(jid,id,participant)
    );
    CREATE INDEX IF NOT EXISTS message_arrival_order ON message_arrivals(jid,excluded,sequence);
    CREATE INDEX IF NOT EXISTS message_arrival_unavailable ON message_arrivals(jid,sequence) WHERE unavailable=1;
    CREATE TABLE IF NOT EXISTS message_text (
      message_rowid INTEGER PRIMARY KEY, jid TEXT NOT NULL, timestamp INTEGER NOT NULL, text TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS message_text_order ON message_text(timestamp);
    CREATE INDEX IF NOT EXISTS message_text_jid_order ON message_text(jid,timestamp);
    PRAGMA user_version=1;
  `);
}
