//! The `chats` command, and how many messages of a chat are unread.

use serde_json::{Value, json};

use crate::{Chat, World};

impl World {
    /// One page of the chats that the request's filters keep, newest first.
    pub(crate) fn list(&self, request: &Value) -> Value {
        let number = |field: &str, or: u64| request[field].as_u64().unwrap_or(or) as usize;
        let mut chats: Vec<&Chat> = self
            .chats
            .iter()
            // A joined person has one row, under the LID.
            .filter(|chat| chat.jid.ends_with("@lid") || self.other(chat).is_none())
            .filter(|chat| {
                let active = self.active(chat);
                matches(&request["unread"], active.unread)
                    && matches(&request["archived"], active.archived)
                    && (request["withMessages"] != true || active.talked())
            })
            .collect();
        chats.sort_by_key(|chat| std::cmp::Reverse(self.active(chat).timestamp()));
        let includes = |name: &str| {
            request["include"]
                .as_array()
                .is_some_and(|list| list.iter().any(|item| item == name))
        };
        // Only the rows of the page are built: an account may have thousands.
        chats
            .into_iter()
            .skip(number("offset", 0))
            .take(number("limit", 20))
            .map(|chat| {
                let mut row = self.view(chat);
                if includes("contact") {
                    row["contact"] = chat.contact.clone();
                }
                if includes("last-message") {
                    row["lastMessage"] = self.active(chat).last_message();
                }
                row
            })
            .collect()
    }
}

impl Chat {
    /// Whether a person wrote something here, as WhatsApp Web lists chats.
    fn talked(&self) -> bool {
        self.jid != "status@broadcast" && !self.last_message().is_null()
    }

    /// What came after the last own message; in a group, some may be missing.
    pub(crate) fn unread_messages(&self) -> Option<Value> {
        if self.unread != Some(true) || self.by_hand {
            return None;
        }
        let count = self
            .messages
            .iter()
            .take_while(|message| message["fromMe"] == false)
            .filter(|message| message["stubType"].is_null())
            .count();
        let mut unread = json!({ "count": count });
        if self.jid.ends_with("@g.us") {
            unread["atLeast"] = json!(true);
        }
        (count > 0).then_some(unread)
    }
}

/// The CLI's state filters: a value, `unknown`, or `not-true`, which keeps unknown.
fn matches(filter: &Value, state: Option<bool>) -> bool {
    match filter {
        Value::Bool(wanted) => state == Some(*wanted),
        Value::String(filter) if filter == "not-true" => state != Some(true),
        Value::String(_) => state.is_none(),
        _ => true,
    }
}
