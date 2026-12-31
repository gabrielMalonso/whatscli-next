-- The database of a runtime of 2026-12-08 (commit 320adc39), the oldest one that can still be opened.
-- That build wrote it from invented messages. It has no credentials: e2e/app-bundle.ts makes them.
CREATE TABLE chats (
  jid TEXT PRIMARY KEY, json TEXT NOT NULL, observed_at INTEGER NOT NULL,
  activity_timestamp INTEGER, activity_source TEXT
);
CREATE TABLE events (sequence INTEGER PRIMARY KEY, at INTEGER NOT NULL, kind TEXT NOT NULL, json TEXT NOT NULL);
CREATE TABLE identity_mappings (
  pn TEXT NOT NULL, lid TEXT NOT NULL, source TEXT NOT NULL, observed_at INTEGER,
  PRIMARY KEY(pn,lid,source)
);
CREATE TABLE message_arrivals (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT, jid TEXT NOT NULL, id TEXT NOT NULL, participant TEXT NOT NULL,
  excluded INTEGER NOT NULL DEFAULT 0, unavailable INTEGER NOT NULL DEFAULT 0, first_sequence INTEGER,
  UNIQUE(jid,id,participant)
);
CREATE TABLE message_deletions (
  jid TEXT, id TEXT, from_me INTEGER, participant TEXT, at INTEGER NOT NULL,
  source TEXT NOT NULL, audit_json TEXT,
  PRIMARY KEY(jid,id,from_me,participant)
);
CREATE TABLE message_text (
  message_rowid INTEGER PRIMARY KEY, jid TEXT NOT NULL, timestamp INTEGER NOT NULL, text TEXT NOT NULL
);
CREATE TABLE messages (
  jid TEXT, id TEXT, from_me INTEGER, participant TEXT, timestamp INTEGER NOT NULL, json TEXT NOT NULL,
  PRIMARY KEY(jid,id,from_me,participant)
);
CREATE TABLE requests (key TEXT PRIMARY KEY, json TEXT NOT NULL);
CREATE TABLE values_store (category TEXT, id TEXT, json TEXT NOT NULL, PRIMARY KEY(category,id));
CREATE INDEX chats_activity ON chats(activity_timestamp DESC,jid);
CREATE INDEX events_kind ON events(kind,sequence);
CREATE INDEX identity_mapping_lid ON identity_mappings(lid);
CREATE INDEX message_arrival_order ON message_arrivals(jid,excluded,sequence);
CREATE INDEX message_arrival_unavailable ON message_arrivals(jid,sequence) WHERE unavailable=1;
CREATE INDEX message_history ON messages(jid,timestamp);
CREATE INDEX message_reaction_target ON messages(jid,(CASE WHEN json_valid(json) THEN COALESCE(json_extract(json,'$.message.reactionMessage.key.id'),json_extract(json,'$.message.encReactionMessage.targetMessageKey.id')) END))
  WHERE (CASE WHEN json_valid(json) THEN COALESCE(json_extract(json,'$.message.reactionMessage.key.id'),json_extract(json,'$.message.encReactionMessage.targetMessageKey.id')) END) IS NOT NULL;
CREATE INDEX message_text_jid_order ON message_text(jid,timestamp);
CREATE INDEX message_text_order ON message_text(timestamp);
CREATE INDEX request_message_id ON requests(json_extract(json,'$.messageId'));

INSERT INTO chats(jid,json,observed_at,activity_timestamp,activity_source) VALUES ('12025550101@s.whatsapp.net','{"id":"12025550101@s.whatsapp.net","name":"Dona Marmota","unreadCount":1,"conversationTimestamp":1796731200,"archived":null,"markedAsUnread":null}',1796731200000,1796731200,'chat.conversationTimestamp');
INSERT INTO chats(jid,json,observed_at,activity_timestamp,activity_source) VALUES ('12025550102@s.whatsapp.net','{"id":"12025550102@s.whatsapp.net","name":"Seu Tatu","unreadCount":0,"archived":true,"conversationTimestamp":1796731100,"markedAsUnread":false}',1796731200000,1796731100,'chat.conversationTimestamp');
INSERT INTO chats(jid,json,observed_at,activity_timestamp,activity_source) VALUES ('120363000000000001@g.us','{"id":"120363000000000001@g.us","name":"Clube do Balão","unreadCount":0,"conversationTimestamp":1796731150,"archived":null,"markedAsUnread":false}',1796731200000,1796731150,'chat.conversationTimestamp');
INSERT INTO message_arrivals(sequence,jid,id,participant,excluded,unavailable,first_sequence) VALUES (1,'12025550102@s.whatsapp.net','FICTIONAL-OLD-1','',0,0,1);
INSERT INTO message_arrivals(sequence,jid,id,participant,excluded,unavailable,first_sequence) VALUES (2,'120363000000000001@g.us','FICTIONAL-OLD-2','12025550101@s.whatsapp.net',0,0,2);
INSERT INTO message_arrivals(sequence,jid,id,participant,excluded,unavailable,first_sequence) VALUES (3,'12025550101@s.whatsapp.net','FICTIONAL-OLD-5','',1,0,3);
INSERT INTO message_arrivals(sequence,jid,id,participant,excluded,unavailable,first_sequence) VALUES (4,'12025550101@s.whatsapp.net','FICTIONAL-OLD-6','',0,0,4);
INSERT INTO message_text(message_rowid,jid,timestamp,text) VALUES (1,'12025550102@s.whatsapp.net',1796731100,'o banco velho ainda abre?');
INSERT INTO message_text(message_rowid,jid,timestamp,text) VALUES (2,'120363000000000001@g.us',1796731140,'quem vem no sábado?');
INSERT INTO message_text(message_rowid,jid,timestamp,text) VALUES (3,'120363000000000001@g.us',1796731150,'eu vou');
INSERT INTO message_text(message_rowid,jid,timestamp,text) VALUES (4,'12025550101@s.whatsapp.net',1796731170,'bom dia do banco antigo');
INSERT INTO message_text(message_rowid,jid,timestamp,text) VALUES (5,'12025550101@s.whatsapp.net',1796731180,'');
INSERT INTO message_text(message_rowid,jid,timestamp,text) VALUES (6,'12025550101@s.whatsapp.net',1796731200,'foto do balão');
INSERT INTO messages(rowid,jid,id,from_me,participant,timestamp,json) VALUES (1,'12025550102@s.whatsapp.net','FICTIONAL-OLD-1',0,'',1796731100,'{"key":{"remoteJid":"12025550102@s.whatsapp.net","id":"FICTIONAL-OLD-1","fromMe":false},"messageTimestamp":1796731100,"message":{"conversation":"O banco velho ainda abre?"}}');
INSERT INTO messages(rowid,jid,id,from_me,participant,timestamp,json) VALUES (2,'120363000000000001@g.us','FICTIONAL-OLD-2',0,'12025550101@s.whatsapp.net',1796731140,'{"key":{"remoteJid":"120363000000000001@g.us","id":"FICTIONAL-OLD-2","fromMe":false,"participant":"12025550101@s.whatsapp.net"},"messageTimestamp":1796731140,"message":{"conversation":"Quem vem no sábado?"}}');
INSERT INTO messages(rowid,jid,id,from_me,participant,timestamp,json) VALUES (3,'120363000000000001@g.us','FICTIONAL-OLD-3',1,'',1796731150,'{"key":{"remoteJid":"120363000000000001@g.us","id":"FICTIONAL-OLD-3","fromMe":true},"messageTimestamp":1796731150,"message":{"extendedTextMessage":{"text":"Eu vou","contextInfo":{"stanzaId":"FICTIONAL-OLD-2","participant":"12025550101@s.whatsapp.net","quotedMessage":{"conversation":"Quem vem no sábado?"}}}}}');
INSERT INTO messages(rowid,jid,id,from_me,participant,timestamp,json) VALUES (4,'12025550101@s.whatsapp.net','FICTIONAL-OLD-4',1,'',1796731170,'{"key":{"remoteJid":"12025550101@s.whatsapp.net","id":"FICTIONAL-OLD-4","fromMe":true},"messageTimestamp":1796731170,"message":{"conversation":"Bom dia do banco antigo"}}');
INSERT INTO messages(rowid,jid,id,from_me,participant,timestamp,json) VALUES (5,'12025550101@s.whatsapp.net','FICTIONAL-OLD-5',0,'',1796731180,'{"key":{"remoteJid":"12025550101@s.whatsapp.net","id":"FICTIONAL-OLD-5","fromMe":false},"messageTimestamp":1796731180,"message":{"reactionMessage":{"key":{"remoteJid":"12025550101@s.whatsapp.net","id":"FICTIONAL-OLD-4","fromMe":true},"text":"👍"}}}');
INSERT INTO messages(rowid,jid,id,from_me,participant,timestamp,json) VALUES (6,'12025550101@s.whatsapp.net','FICTIONAL-OLD-6',0,'',1796731200,'{"key":{"remoteJid":"12025550101@s.whatsapp.net","id":"FICTIONAL-OLD-6","fromMe":false},"messageTimestamp":1796731200,"message":{"imageMessage":{"caption":"Foto do balão","mimetype":"image/jpeg","url":"https://example.invalid/photo","directPath":"/fictional/photo","mediaKey":{"type":"Buffer","data":"AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE="},"fileSha256":{"type":"Buffer","data":"AgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgI="},"fileEncSha256":{"type":"Buffer","data":"AwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwM="},"fileLength":1000}}}');
INSERT INTO values_store(category,id,json) VALUES ('contact','12025550101@s.whatsapp.net','{"jid":"12025550101@s.whatsapp.net","source":"contacts.upsert","observedAt":1796731200000,"metadata":{"name":{"value":"Dona Marmota","source":"contacts.upsert","observedAt":1796731200000}}}');
INSERT INTO values_store(category,id,json) VALUES ('contact','12025550102@s.whatsapp.net','{"jid":"12025550102@s.whatsapp.net","source":"contacts.upsert","observedAt":1796731200000,"metadata":{"name":{"value":"Seu Tatu","source":"contacts.upsert","observedAt":1796731200000}}}');
PRAGMA user_version=1;
