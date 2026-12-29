//! The `chats`, `search` and `group` commands, and what the row of a chat says.

use serde_json::{Value, json};

use crate::notices::pins;
use crate::{Chat, World, pn};

impl World {
    /// One page of the chats that the request's filters keep, newest first,
    /// or the last one pinned first.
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
                    && (request["pinned"] != true || active.pinned.is_some())
                    && (request["withMessages"] != true || active.talked())
            })
            .collect();
        chats.sort_by_key(|chat| std::cmp::Reverse(self.active(chat).timestamp()));
        if request["pinned"] == true {
            chats.sort_by_key(|chat| std::cmp::Reverse(self.active(chat).pinned));
        }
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

    /// The messages with this text, or with a star, newest first, in every chat or in one
    /// conversation.
    pub(crate) fn found(&self, request: &Value) -> Vec<Value> {
        let query = request["query"].as_str().map(str::to_lowercase);
        let wanted = |chat: &&Chat| match request["jid"].as_str() {
            Some(jid) => chat.jid == jid || self.other(chat).is_some_and(|half| half.jid == jid),
            None => true,
        };
        let mut found: Vec<Value> = self
            .chats
            .iter()
            .filter(wanted)
            .flat_map(|chat| &chat.messages)
            .filter(|message| match &query {
                Some(query) => {
                    let text = message["text"].as_str();
                    text.is_some_and(|text| text.to_lowercase().contains(query))
                }
                None => message["starred"] == true && message["deletion"]["source"].is_null(),
            })
            .cloned()
            .collect();
        found.sort_by_key(|message| std::cmp::Reverse(message["timestamp"].as_u64()));
        found
    }

    /// Asked of WhatsApp each time, so there is nothing without a connection.
    pub(crate) fn group(&self, jid: &str) -> Option<Value> {
        let chat = self.chats.iter().find(|chat| chat.jid == jid)?;
        self.online.then(|| {
            json!({
                "jid": jid, "subject": chat.name, "participantCount": 12, "onlyThisAccount": false,
            })
        })
    }

    /// What the second person wrote about themselves.
    pub(crate) fn about(&self, jid: &str) -> Option<Value> {
        (jid == pn(self.base + 2)).then(|| {
            let (source, at) = ("contacts.update", 1_700_000_000_000_u64);
            json!({
                "jid": jid, "source": source, "observedAt": at,
                "metadata": { "status": {
                    "value": "Só respondo depois do chá 🍵", "source": source, "observedAt": at,
                } },
            })
        })
    }
}

impl Chat {
    pub(crate) fn timestamp(&self) -> Option<u64> {
        let mut moved = self.messages.iter().filter(|row| pins(row).is_none());
        moved.next()?["timestamp"].as_u64()
    }

    pub(crate) fn view(&self) -> Value {
        let incoming = self
            .messages
            .iter()
            .filter(|message| pins(message).is_none())
            .find(|message| message["fromMe"] == false && message["stubType"].is_null());
        let mut row = json!({
            "jid": self.jid,
            "name": self.name,
            "archived": self.archived,
            "unread": self.unread,
            // The runtime only knows this number when it is zero.
            "unreadCount": (self.unread == Some(false)).then_some(0),
            "pending": {},
            "latestIncoming": incoming.map(|message| json!({
                "id": message["id"], "timestamp": message["timestamp"], "available": true,
            })),
            "observedAt": self.timestamp().map(|at| at * 1000),
            "activity": { "timestamp": self.timestamp(), "source": "message.messageTimestamp" },
        });
        if let Some(at) = self.pinned {
            row["pinnedAt"] = json!(at);
        }
        if let Some(count) = self.unread_messages() {
            row["unreadMessages"] = count;
        }
        row
    }

    pub(crate) fn last_message(&self) -> Value {
        self.messages
            .iter()
            .find(|message| message["stubType"].is_null() && pins(message) != Some(false))
            .map_or(Value::Null, |message| {
                json!({
                    "id": message["id"],
                    "fromMe": message["fromMe"],
                    "timestamp": message["timestamp"],
                    "contentType": message["contentType"],
                })
            })
    }

    /// Whether a person wrote something here, as WhatsApp Web lists chats.
    fn talked(&self) -> bool {
        self.jid != "status@broadcast" && !self.last_message().is_null()
    }

    /// What came after the last own message; in a group, some may be missing.
    fn unread_messages(&self) -> Option<Value> {
        if self.unread != Some(true) || self.by_hand {
            return None;
        }
        let count = self
            .messages
            .iter()
            .filter(|message| pins(message).is_none())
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
