//! The calls of an invented account: the CLI's `calls`, and its entry in the journal.

use serde_json::{Value, json};

use crate::{World, now, pn};

impl World {
    /// Those of a person, under either address, or of a group.
    pub(crate) fn calls_of(&self, jid: &str) -> Vec<Value> {
        let other = self.named(jid).and_then(|chat| self.other(chat));
        let of_chat = |call: &&Value| {
            call["jid"] == jid || other.is_some_and(|other| call["jid"] == other.jid)
        };
        self.calls.iter().filter(of_chat).cloned().collect()
    }

    /// `Name incoming voice offered`: a call in the chat with that name. With how it ended in place
    /// of `offered`, it ends the last one there, or is one that is over. With `missed` after it,
    /// the SDK also makes up a message for it, which has its ID. False when it is something else.
    pub fn call(&mut self, order: &str) -> bool {
        let (order, made_up) = match order.strip_suffix(" missed") {
            Some(order) => (order, true),
            None => (order, false),
        };
        let mut words = order.rsplitn(4, ' ');
        let (Some(end), Some(kind), Some(direction), Some(name)) =
            (words.next(), words.next(), words.next(), words.next())
        else {
            return false;
        };
        let Some(index) = self.chat_named(name) else {
            return false;
        };
        let jid = self.chats[index].jid.clone();
        let group = jid.ends_with("@g.us");
        let (state, outcome) = match end {
            "offered" | "answered" => (end, Value::Null),
            "unknown" => ("unknown", json!("unknown")),
            _ => ("ended", json!(end)),
        };
        let at = now() * 1000;
        let is_open = |call: &&mut Value| call["jid"] == jid && call["outcome"].is_null();
        let id = if let Some(call) = self.calls.iter_mut().find(is_open) {
            call["state"] = json!(state);
            call["outcome"] = outcome.clone();
            call["endedAt"] = if state == "ended" {
                json!(at)
            } else {
                Value::Null
            };
            call["id"].clone()
        } else {
            let id = json!(format!("FICTICIA-LIGACAO-{}", self.calls.len() + 1));
            let caller = match direction {
                "outgoing" => pn(self.base),
                _ if group => pn(self.base + 1),
                _ => jid.clone(),
            };
            let call = json!({
                "id": id, "jid": jid, "direction": direction, "group": group,
                "video": kind == "video", "caller": caller, "callerPn": null,
                "state": state, "outcome": outcome, "startedAt": at,
                "endedAt": (state == "ended").then_some(at),
            });
            self.calls.insert(0, call);
            id
        };
        if made_up {
            let content = json!({ "id": id, "contentType": null, "stubType": 40 });
            let message = crate::message(&jid, "", false, None, now(), content);
            self.chats[index].messages.insert(0, message);
        }
        self.log(
            "calls",
            json!({ "id": id, "state": state, "outcome": outcome }),
        );
        true
    }
}
