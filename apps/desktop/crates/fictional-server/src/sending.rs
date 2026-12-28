//! How the invented accounts take a send, and what the tests and the terminal can make go wrong.

use serde_json::{Value, json};

use crate::{World, message, message_id, now, pn};

/// How the account answers the sends that come next.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mood {
    Normal,
    /// Sent, but the answer takes this many seconds.
    Slow(u64),
    /// Refused with nothing done.
    Refuse,
    /// Recorded, but WhatsApp did not say whether it got it: nobody ever knows.
    Uncertain,
    /// Sent, but the connection closes without an answer.
    Lost,
}

impl World {
    pub fn set_mood(&mut self, mood: Mood) {
        self.mood = mood;
    }

    /// The runtime loses or finds its connection to WhatsApp.
    pub fn set_online(&mut self, online: bool) {
        self.online = online;
        self.log(
            "connection",
            json!({ "connection": if online { "open" } else { "close" } }),
        );
    }

    /// The first person's number and LID stop being, or are again, one proven person.
    pub fn set_joined(&mut self, joined: bool) {
        let (from, to) = if joined {
            ("conflict", "known")
        } else {
            ("known", "conflict")
        };
        for chat in &mut self.chats {
            if chat.contact["mapping"] == from {
                chat.contact["mapping"] = json!(to);
            }
        }
        self.log("contacts.upsert", json!({}));
    }

    /// Sends a text as the runtime does: the intent first, then the message. A person's number
    /// that is proven to continue in a LID stores it there. `None` closes without an answer.
    pub fn send(&mut self, request: &Value) -> Option<Value> {
        let id = request["id"].clone();
        let refuse = |code: &str, reason: Value| {
            Some(json!({
                "id": id, "ok": false, "error": "Recusado pelo servidor fictício",
                "code": code, "details": { "reason": reason },
            }))
        };
        let text = |field: &str| request[field].as_str().unwrap_or_default().to_owned();
        let (key, jid, body) = (text("key"), text("jid"), text("text"));
        if request["expectAccount"] != self.number.as_str() {
            return refuse("ACCOUNT_MISMATCH", Value::Null);
        }
        if key.is_empty() || body.is_empty() {
            return refuse("INVALID_ARGUMENT", Value::Null);
        }
        // The same key never sends again.
        if self.request(&key).is_some() {
            return refuse("KEY_CONFLICT", Value::Null);
        }
        if !self.online {
            return refuse("PRECONDITION_FAILED", json!("connection-not-open"));
        }
        let Some(named) = self.chats.iter().position(|chat| chat.jid == jid) else {
            return refuse("PRECONDITION_FAILED", json!("recipient-not-observed"));
        };
        if self.mood == Mood::Refuse {
            return refuse("PRECONDITION_FAILED", json!("mapping-conflict"));
        }
        let mut quote = Value::Null;
        if !request["quote"].is_null() {
            let chat = &self.chats[named];
            let quoted = chat.messages.iter().find(|row| {
                row["id"] == request["quote"]["id"] && row["fromMe"] == request["quote"]["fromMe"]
            });
            let Some(quoted) = quoted.filter(|row| row["text"].is_string()) else {
                return refuse("PRECONDITION_FAILED", Value::Null);
            };
            let author = if quoted["fromMe"] == true {
                pn(self.base)
            } else {
                quoted["participant"].as_str().unwrap_or(&jid).to_owned()
            };
            quote = json!({
                "reference": { "jid": jid, "id": quoted["id"], "participant": author },
                "source": "embedded", "state": "available",
                "text": quoted["text"], "contentType": quoted["contentType"],
            });
        }
        let to = match self.other(&self.chats[named]) {
            Some(other) if jid.ends_with("@s.whatsapp.net") => other.jid.clone(),
            _ => jid.clone(),
        };
        self.received += 1;
        let number = format!("enviada-{}", self.received);
        let message_id = message_id(&to, &number);
        self.log_send(&key, &jid, message_id.clone());
        let certain = self.mood != Mood::Uncertain;
        let record = json!({
            "key": key,
            "operation": { "kind": "send", "jid": jid, "text": body },
            "messageId": message_id,
            "attempt": if certain { "sdk-returned" } else { "uncertain" },
            "acceptance": "unknown",
            "delivery": "unknown",
            "read": "unknown",
            "errorObserved": !certain,
        });
        self.requests.push(record.clone());
        if certain {
            let kind = if quote.is_null() {
                "conversation"
            } else {
                "extendedTextMessage"
            };
            let author = to.ends_with("@g.us").then(|| pn(self.base));
            let content = json!({ "text": body, "quote": quote, "contentType": kind, "status": 1 });
            let sent = message(&to, &number, true, author, now(), content);
            if let Some(chat) = self.chats.iter_mut().find(|chat| chat.jid == to) {
                chat.messages.insert(0, sent);
            }
            self.log("operation-sdk-returned", json!({ "key": key }));
        }
        if self.mood == Mood::Lost {
            return None;
        }
        let mut answer = self.answer(&json!({ "id": id, "command": "status" }).to_string());
        answer["data"] = record;
        Some(answer)
    }

    /// WhatsApp accepts (2) and delivers (3) what was sent, a while after.
    pub(crate) fn progress(&mut self, status: u8) {
        let mut moved = false;
        for chat in &mut self.chats {
            for row in chat.messages.iter_mut().take(20) {
                let own = row["id"]
                    .as_str()
                    .is_some_and(|id| id.contains("-enviada-"));
                if own && row["status"].as_u64() == Some(u64::from(status) - 1) {
                    row["status"] = json!(status);
                    moved = true;
                }
            }
        }
        if moved {
            self.log("messages.update", json!({}));
        }
    }
}
