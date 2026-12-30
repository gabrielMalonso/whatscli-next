//! What the owner does on the phone, and what others do to messages they already sent.

use serde_json::{Value, json};

use crate::{Chat, World, now};

/// The runtime says none of these of a deleted message.
pub(crate) fn unmark(message: &mut Value) {
    for gone in ["receipts", "starred", "pinned", "disappearing"] {
        message.as_object_mut().and_then(|row| row.remove(gone));
    }
}

impl World {
    fn chat_mut(&mut self, jid: &str) -> Option<&mut Chat> {
        self.chats.iter_mut().find(|chat| chat.jid == jid)
    }

    /// The chat is read on another device.
    pub fn read(&mut self, jid: &str) {
        if let Some(chat) = self.chat_mut(jid) {
            chat.unread = Some(false);
            self.log("chats.update", json!([{ "id": jid, "unread": false }]));
        }
    }

    pub fn read_all(&mut self) {
        let unread = self.chats.iter().filter(|chat| chat.unread == Some(true));
        for jid in unread.map(|chat| chat.jid.clone()).collect::<Vec<_>>() {
            self.read(&jid);
        }
    }

    /// Everyone reads the account's messages, and plays the voice ones in direct chats.
    pub fn see_all(&mut self) {
        for chat in &mut self.chats {
            for row in &mut chat.messages {
                if row["fromMe"] != true || !row["deletion"]["source"].is_null() {
                    continue;
                }
                if chat.jid.ends_with("@g.us") {
                    row["receipts"] = json!({ "delivered": 11, "read": 11 });
                } else {
                    row["status"] = json!(4);
                    see(row, 2, now() - 60);
                    if row["media"]["voice"] == true {
                        row["status"] = json!(5);
                        row["receipts"]["playedAt"] = json!(now() * 1000);
                    }
                }
            }
        }
        self.log("participant-receipts", json!([]));
    }

    /// The setting is changed on the phone, which the runtime may tell only with its next event.
    pub fn show_reads(&mut self, shown: bool) {
        self.read_receipts = shown;
        self.log("connection.update", json!({}));
    }

    /// The newest message of the account in each group is deleted for everyone.
    pub fn unsend(&mut self) {
        for chat in &mut self.chats {
            let mut own = chat.messages.iter_mut().filter(|row| row["fromMe"] == true);
            if chat.jid.ends_with("@g.us")
                && let Some(message) = own.next()
            {
                message["deletion"]["source"] = json!("revoke");
                message["text"] = Value::Null;
                message["contentType"] = Value::Null;
                unmark(message);
            }
        }
        self.log("messages.update", json!([]));
    }

    /// The newest message of the account in each chat, if it was sent now, mentions someone too.
    pub fn mention(&mut self) {
        let user = format!("9000{}002", self.base);
        let recent = now().saturating_sub(60);
        for chat in &mut self.chats {
            let mut own = chat.messages.iter_mut().filter(|row| row["fromMe"] == true);
            if let Some(message) = own.next()
                && message["timestamp"].as_u64() > Some(recent)
                && let Some(text) = message["text"].as_str()
            {
                message["text"] = json!(format!("{text} @{user}"));
                message["mentions"] = json!([format!("{user}@lid")]);
            }
        }
        self.log("messages.update", json!([]));
    }

    /// Nobody knows whether the chat was read.
    pub fn forget_unread(&mut self, jid: &str) {
        if let Some(chat) = self.chat_mut(jid) {
            chat.unread = None;
        }
    }

    pub fn archive(&mut self, jid: &str) {
        if let Some(chat) = self.chat_mut(jid) {
            chat.archived = Some(true);
            self.log("chats.update", json!([{ "id": jid, "archived": true }]));
        }
    }

    /// Changes the newest message of a chat, and journals the message that asked for it.
    fn change(&mut self, jid: &str, change: impl Fn(&mut Value)) {
        if let Some(message) = self
            .chat_mut(jid)
            .and_then(|chat| chat.messages.first_mut())
        {
            change(message);
            self.announce(jid, "aviso", false, "notify");
        }
    }

    /// Whoever wrote the newest message of a chat deletes it for everyone.
    pub fn delete(&mut self, jid: &str) {
        self.change(jid, |message| {
            message["deletion"]["source"] = json!("revoke");
            message["text"] = Value::Null;
            message["contentType"] = Value::Null;
            unmark(message);
        });
    }

    /// The owner deletes the newest message only for themselves.
    pub fn delete_here(&mut self, jid: &str) {
        let Some(message) = self
            .chat_mut(jid)
            .and_then(|chat| chat.messages.first_mut())
        else {
            return;
        };
        message["deletion"]["source"] = json!("messages.delete");
        unmark(message);
        let key = json!({ "remoteJid": jid, "id": message["id"], "fromMe": false });
        self.log("messages.delete", json!({ "keys": [key] }));
    }

    /// The owner clears a chat, or deletes it.
    pub fn clear(&mut self, jid: &str) {
        self.log("messages.delete", json!({ "jid": jid, "all": true }));
    }

    pub fn edit(&mut self, jid: &str, text: &str) {
        self.change(jid, |message| message["text"] = json!(text));
    }

    /// Only the journal entry of a message.
    pub fn announce(&mut self, jid: &str, id: &str, own: bool, kind: &str) {
        let key = json!({ "remoteJid": jid, "id": id, "fromMe": own });
        self.log("messages.upsert", json!({ "type": kind, "keys": [key] }));
    }

    /// A message with `content` arrives in a chat, journaled as `kind`: `notify`, or `append`
    /// for history and what waited for a reconnection.
    pub fn bring(&mut self, jid: &str, content: Value, kind: &str) {
        let Some(index) = self.chats.iter().position(|chat| chat.jid == jid) else {
            return;
        };
        self.receive_in(index, None, None);
        self.journal.pop();
        let message = &mut self.chats[index].messages[0];
        for (field, value) in content.as_object().into_iter().flatten() {
            message[field] = value.clone();
        }
        let id = message["id"].as_str().unwrap_or_default().to_owned();
        let own = message["fromMe"] == true;
        self.announce(jid, &id, own, kind);
    }
}

/// When the person of a direct chat received a message (`seen` 1) and read it too (2).
pub(crate) fn see(message: &mut Value, seen: usize, at: u64) {
    if seen > 0 {
        message["receipts"] = json!({ "deliveredAt": at * 1000 });
    }
    if seen > 1 {
        message["receipts"]["readAt"] = json!((at + 60) * 1000);
    }
}
