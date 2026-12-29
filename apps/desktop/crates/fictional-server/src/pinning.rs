//! How an invented account pins a chat at the top of its list: the CLI's `pin`.

use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{Value, json};

use crate::sending::refusal_line;
use crate::{Mood, World};

/// As many as WhatsApp keeps.
const MOST: usize = 3;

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
            let at = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_or(0, |since| since.as_millis() as u64);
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
}
