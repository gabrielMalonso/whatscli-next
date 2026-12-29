//! How an invented account pins a chat at the top of its list, and a message in its chat: the
//! CLI's `pin` and `pin-message`.

use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{Value, json};

use crate::sending::refusal_line;
use crate::{Mood, World, message, pn};

/// As many as WhatsApp keeps.
const MOST: usize = 3;
pub(crate) const MOST_MESSAGES: usize = 4;

pub(crate) fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| since.as_millis() as u64)
}

impl World {
    pub(crate) fn pin(&mut self, request: &Value) -> Option<Value> {
        if let Some((code, reason)) = self.refusal(request) {
            return Some(refusal_line(request, code, &reason));
        }
        let Some(value) = request["value"].as_bool() else {
            return Some(refusal_line(request, "INVALID_ARGUMENT", &Value::Null));
        };
        let jid = request["jid"].as_str().unwrap_or_default().to_owned();
        let named = self.chats.iter().find(|chat| chat.jid == jid)?;
        let jids = [
            Some(jid.clone()),
            self.other(named).map(|chat| chat.jid.clone()),
        ];
        let is_named = |jid: &String| jids.iter().flatten().any(|one| one == jid);
        if value {
            let problem = if named.archived == Some(true) {
                Some("archived-chat")
            } else {
                // A person with two chats has one pin.
                let others = self.chats.iter().filter(|chat| {
                    chat.pinned.is_some()
                        && !is_named(&chat.jid)
                        && (chat.jid.ends_with("@lid") || self.other(chat).is_none())
                });
                (others.count() >= MOST).then_some("too-many-pinned")
            };
            if let Some(problem) = problem {
                let reason = json!(problem);
                return Some(refusal_line(request, "PRECONDITION_FAILED", &reason));
            }
        }
        let certain = self.mood != Mood::Uncertain;
        if certain {
            // In whole seconds, the pins of two accounts would tie.
            let at = now_ms();
            // Two in the same millisecond still have an order.
            let last = self.chats.iter().filter_map(|chat| chat.pinned).max();
            let at = at.max(last.unwrap_or(0) + 1);
            for chat in self.chats.iter_mut().filter(|chat| is_named(&chat.jid)) {
                chat.pinned = value.then_some(at);
            }
        }
        let operation = json!({ "kind": "pin", "jid": jid, "value": value });
        let mut record = self.record(request, &operation, None);
        if certain {
            record["appStateResponse"] = json!({ "status": "version-matched" });
            self.log("chats.update", json!({}));
        }
        self.reply_with(request, record)
    }

    /// Those of the chat that `messages` reads for this address, the newest message first.
    pub(crate) fn pinned_messages(&self, jid: &str) -> Value {
        let chat = self.chats.iter().find(|chat| chat.jid == jid);
        chat.into_iter()
            .flat_map(|chat| &self.active(chat).messages)
            .filter(|row| row["pinned"].is_object() && row["deletion"]["source"].is_null())
            .cloned()
            .collect()
    }

    /// Pins a stored message for everyone in the chat, or unpins it, which shows once accepted.
    pub(crate) fn pin_message(&mut self, request: &Value) -> Option<Value> {
        let refuse = |code, reason| Some(refusal_line(request, code, &reason));
        if let Some((code, reason)) = self.refusal(request) {
            return refuse(code, reason);
        }
        let (jid, target) = (
            request["jid"].as_str().unwrap_or_default(),
            &request["target"],
        );
        if jid.ends_with("@s.whatsapp.net") && self.peer(jid).is_some() {
            return refuse("PRECONDITION_FAILED", json!("cross-domain-route"));
        }
        let at = now_ms();
        let until = match (request["value"].as_bool(), request["duration"].as_str()) {
            (Some(true), Some("24h")) => json!(at + 86_400_000),
            (Some(true), Some("7d")) => json!(at + 604_800_000),
            (Some(true), Some("forever")) | (Some(false), None) => Value::Null,
            _ => return refuse("INVALID_ARGUMENT", Value::Null),
        };
        let value = request["value"] == true;
        let pinned = self.pinned_messages(jid);
        let others = pinned.as_array().into_iter().flatten();
        if value && others.filter(|row| row["id"] != target["id"]).count() >= MOST_MESSAGES {
            return refuse("PRECONDITION_FAILED", json!("too-many-pinned-messages"));
        }
        let certain = self.mood != Mood::Uncertain;
        let Some(chat) = self.chats.iter_mut().find(|chat| chat.jid == jid) else {
            return refuse("PRECONDITION_FAILED", Value::Null);
        };
        let found = chat.messages.iter_mut().find(|row| {
            row["id"] == target["id"]
                && row["fromMe"] == target["fromMe"]
                && row["deletion"]["source"].is_null()
        });
        let Some(row) = found.and_then(Value::as_object_mut) else {
            return refuse("PRECONDITION_FAILED", Value::Null);
        };
        if row["contentType"].is_null() {
            return refuse("PRECONDITION_FAILED", json!("not-pinnable"));
        }
        if certain {
            if value {
                row.insert("pinned".to_owned(), json!({ "at": at, "until": until }));
            } else {
                row.remove("pinned");
            }
            let content = json!({
                "contentType": "pinInChatMessage", "status": 2,
                "pin": { "value": value, "target": target },
            });
            let author = jid.ends_with("@g.us").then(|| pn(self.base));
            let notice = message(
                jid,
                &format!("fixada-{at}"),
                true,
                author,
                at / 1000,
                content,
            );
            chat.messages.insert(0, notice);
        }
        let operation = json!({
            "kind": "pin-message", "jid": jid, "target": target, "value": value,
        });
        let mut record = self.record(request, &operation, None);
        if certain {
            record["acceptance"] = json!("server-ack");
            self.log("operation-sdk-returned", json!({ "key": request["key"] }));
        }
        self.reply_with(request, record)
    }
}
