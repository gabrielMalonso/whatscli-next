import type { DatabaseSync } from 'node:sqlite';
import { HAS_FILE, HAS_LINK } from './message-has.js';

/**
 * The target message ID of a stored reaction envelope (plain or encrypted).
 * Malformed bodies index as NULL, so the index never blocks a write or an
 * open. Queries must repeat this exact expression to use the partial index.
 */
export const REACTION_TARGET = `(CASE WHEN json_valid(json) THEN COALESCE(json_extract(json,'$.message.reactionMessage.key.id'),json_extract(json,'$.message.encReactionMessage.targetMessageKey.id')) END)`;

/** Whether the stored message itself says that it is starred. Queries must repeat it to use the partial index. */
export const STARRED = `instr(json,'"starred":true')>0`;

/** Whether a stored message can pin another one in its chat. Queries must repeat it to use the partial index. */
export const MESSAGE_PIN = `instr(json,'"pinInChatMessage"')>0`;

/** Whether a message that the account sent can be a sticker, or quote one. Queries must repeat it to use the partial index. */
export const SENT_STICKER = `from_me=1 AND instr(json,'"stickerMessage"')>0`;
/** The same of any message, received too. */
export const ANY_STICKER = `instr(json,'"stickerMessage"')>0`;
/** Whether a message can be a sticker with a sound, or quote one. */
export const SOUND_STICKER = `${ANY_STICKER} AND instr(json,'"audioMessage"')>0`;

/**
 * Notes a message with media, or whose media or link changed, in the transaction that stores it (`media-keeper.ts` takes it from
 * there). In the database, it also works while an older build runs.
 */
const noteNew = `INSERT INTO media_messages(message_rowid,state) SELECT new.rowid,'new'
          WHERE NOT EXISTS (SELECT 1 FROM media_messages WHERE message_rowid=new.rowid);`;
/** The key, whichever way its bytes are written, and the link alone: a receipt changes neither. */
const mediaIdentity = (row: 'old' | 'new'): string => {
  const link = `substr(${row}.json,instr(${row}.json,'"directPath":"')+14,1000)`;
  return `CASE WHEN instr(${row}.json,'"mediaKey"') THEN substr(${row}.json,instr(${row}.json,'"mediaKey"'),57) END
          || CASE WHEN instr(${row}.json,'"directPath":"') THEN substr(${link},1,instr(${link},'"')-1) ELSE '' END`;
};
const NOTE_MEDIA = `
    CREATE TRIGGER IF NOT EXISTS media_noted_insert
      AFTER INSERT ON messages WHEN instr(new.json,'"mediaKey"')
      BEGIN ${noteNew} END;
    DROP TRIGGER IF EXISTS media_noted_update;
    CREATE TRIGGER IF NOT EXISTS media_changed
      AFTER UPDATE OF json ON messages WHEN instr(new.json,'"mediaKey"') AND
        ${mediaIdentity('new')} IS NOT ${mediaIdentity('old')}
      BEGIN
        ${noteNew}
        UPDATE media_messages SET state='new',next_at=0,attempts=0,bad_content=0
          WHERE message_rowid=new.rowid AND state<>'deleted';
      END;`;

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
    CREATE INDEX IF NOT EXISTS message_starred ON messages(timestamp) WHERE ${STARRED};
    CREATE INDEX IF NOT EXISTS message_with_file ON messages(jid,timestamp) WHERE ${HAS_FILE('json')};
    CREATE INDEX IF NOT EXISTS message_pin ON messages(jid,timestamp) WHERE ${MESSAGE_PIN};
    CREATE INDEX IF NOT EXISTS message_sent_sticker ON messages(timestamp) WHERE ${SENT_STICKER};
    CREATE INDEX IF NOT EXISTS message_any_sticker ON messages(timestamp) WHERE ${ANY_STICKER};
    CREATE INDEX IF NOT EXISTS message_sound_sticker ON messages(timestamp) WHERE ${SOUND_STICKER};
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
    CREATE TABLE IF NOT EXISTS message_text (
      message_rowid INTEGER PRIMARY KEY, jid TEXT NOT NULL, timestamp INTEGER NOT NULL, text TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS message_text_order ON message_text(timestamp);
    CREATE INDEX IF NOT EXISTS message_text_jid_order ON message_text(jid,timestamp);
    CREATE INDEX IF NOT EXISTS message_with_link ON message_text(jid,timestamp) WHERE ${HAS_LINK('text')};
    CREATE TABLE IF NOT EXISTS group_receipts (
      jid TEXT NOT NULL, id TEXT NOT NULL, person TEXT NOT NULL, read INTEGER NOT NULL, PRIMARY KEY(jid,id,person)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS direct_receipts (
      jid TEXT NOT NULL, id TEXT NOT NULL, delivered_at INTEGER, read_at INTEGER, played_at INTEGER, PRIMARY KEY(jid,id)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS media_files (
      sha256 TEXT PRIMARY KEY, bytes INTEGER NOT NULL, stored_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS media_messages (
      message_rowid INTEGER PRIMARY KEY, state TEXT NOT NULL, sha256 TEXT, expires_at INTEGER,
      next_at INTEGER NOT NULL DEFAULT 0, attempts INTEGER NOT NULL DEFAULT 0, bad_content INTEGER NOT NULL DEFAULT 0, http_status INTEGER, changed_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS media_message_state ON media_messages(state,next_at);
    CREATE INDEX IF NOT EXISTS media_message_file ON media_messages(sha256) WHERE sha256 IS NOT NULL;
    CREATE TABLE IF NOT EXISTS favorite_stickers (
      sha256 TEXT PRIMARY KEY, favorite INTEGER NOT NULL, version INTEGER NOT NULL, changed_at INTEGER NOT NULL, link TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'queued', animated INTEGER, next_at INTEGER NOT NULL DEFAULT 0, attempts INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS favorite_sticker_links (
      sha256 TEXT PRIMARY KEY, tried TEXT NOT NULL DEFAULT '[]', given TEXT, spent INTEGER NOT NULL DEFAULT 0, asked_for TEXT, asked_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS favorite_sticker_files (
      sha256 TEXT PRIMARY KEY, file TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sticker_sounds (
      sha256 TEXT PRIMARY KEY, state TEXT NOT NULL DEFAULT 'queued', attempts INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL DEFAULT 0, sticker TEXT
    );
    CREATE TABLE IF NOT EXISTS profile_pictures (
      jid TEXT PRIMARY KEY, sha256 TEXT, observed_at INTEGER NOT NULL, changed INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS profile_picture_file ON profile_pictures(sha256) WHERE sha256 IS NOT NULL;
    CREATE TABLE IF NOT EXISTS calls (
      id TEXT PRIMARY KEY, jid TEXT, at INTEGER NOT NULL, open INTEGER NOT NULL, json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS call_order ON calls(at DESC,id);
    CREATE INDEX IF NOT EXISTS call_jid_order ON calls(jid,at DESC,id);
    CREATE INDEX IF NOT EXISTS call_open ON calls(open) WHERE open=1;
    ${NOTE_MEDIA}
    PRAGMA user_version=1;
  `);
}
