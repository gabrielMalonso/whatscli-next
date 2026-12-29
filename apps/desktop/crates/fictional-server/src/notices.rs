//! The pins of a message in its chat, which are messages too: they do not move the chat, and only
//! an unpin is not its last message.

use serde_json::{Value, json};

use crate::pinning::now_ms;
use crate::{World, message, now, pn};

/// Whether this pins another message, or unpins one, or is something else.
pub(crate) fn pins(message: &Value) -> Option<bool> {
    message["pin"]["value"].as_bool()
}

impl World {
    /// The account, or another person, pins the newest message of the chat with `name` in its
    /// name, or unpins the newest that is pinned. False when no chat has that name.
    pub fn notice_pin(&mut self, name: &str, own: bool, value: bool) -> bool {
        let Some(index) = self.chat_named(name) else {
            return false;
        };
        self.received += 1;
        let id = format!("pino-{}", self.received);
        let person = pn(self.base + if own { 0 } else { 2 });
        let chat = &mut self.chats[index];
        let author = chat.jid.ends_with("@g.us").then_some(person);
        let mut rows = chat.messages.iter_mut();
        let named = rows.find(|row| pins(row).is_none() && (value || row["pinned"].is_object()));
        let target = named.map(|row| {
            row["pinned"] = if value {
                json!({ "at": now_ms(), "until": null })
            } else {
                Value::Null
            };
            json!({ "id": row["id"], "fromMe": row["fromMe"], "participant": row["participant"] })
        });
        let content = json!({
            "contentType": "pinInChatMessage",
            "status": own.then_some(2),
            "pin": { "value": value, "target": target },
        });
        let message = message(&chat.jid, &id, own, author, now(), content);
        let key = json!({
            "remoteJid": chat.jid, "id": message["id"], "fromMe": own,
            "participant": message["participant"],
        });
        chat.messages.insert(0, message);
        self.log(
            "messages.upsert",
            json!({ "type": "notify", "keys": [key] }),
        );
        true
    }
}
