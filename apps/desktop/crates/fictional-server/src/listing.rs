//! The `chats`, `search` and `group` commands, and what the row of a chat says.

use serde_json::{Value, json};

use crate::notices::pins;
use crate::sending::Mood;
use crate::{Chat, World, contact, label, media, pn};

const DESCRIPTION: &str = "Balões, vento e *muito* papel crepom 🎈\n\nEncontros aos sábados, às 10h, no farol de chocolate.\nRegras: https://example.com/clube-do-balao";

pub(crate) fn includes(request: &Value, what: &str) -> bool {
    let include = request["include"].as_array();
    include.is_some_and(|include| include.iter().any(|one| one == what))
}

/// Whether an older runtime refuses to include what this asks for.
pub(crate) fn is_newer(request: &Value) -> bool {
    includes(request, "receipt-people") || includes(request, "last-message-text")
}

impl World {
    /// `named` is the address that was asked for: a number can have only the chat of its LID.
    pub(crate) fn joined(&self, chat: &Chat, named: &str) -> Option<Value> {
        if chat.jid != named {
            return Some(json!({ "jid": chat.jid, "jids": [chat.jid, named] }));
        }
        let mut jids = [&chat.jid, &self.other(chat)?.jid];
        jids.sort_by_key(|jid| !jid.ends_with("@lid"));
        Some(json!({ "jid": jids[0], "jids": jids }))
    }

    /// A row of `chats`, and the answer of `chat`, under the JID the list uses.
    pub(crate) fn view(&self, chat: &Chat, named: &str) -> Value {
        let mut row = self.active(chat).view();
        if let Some(joined) = self.joined(chat, named) {
            row["jid"] = joined["jid"].clone();
            row["joined"] = joined;
        }
        // Asked for under the number, the runtime does not say it.
        if chat.jid == named
            && let Some(number) = &chat.through
        {
            row["existence"] = json!({
                "source": "send-route-server-ack", "key": "k", "messageId": "FICTICIA",
                "routeFrom": number, "routeSource": "baileys.executeUSyncQuery/lid",
                "establishedAt": 1_700_000_000_000_u64,
            });
        }
        for (kind, field) in [("archive", "archived"), ("mark-read", "unread")] {
            if let Some(change) = self.asked(&chat.jid, kind) {
                let value = change.value == (kind == "archive");
                row["pending"][field] = json!({ "key": change.key, "value": value });
                row[field] = Value::Null;
            }
        }
        row
    }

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
                // What waits counts as asked for.
                let state = |kind, now| {
                    self.asked(&chat.jid, kind)
                        .map_or(now, |change| Some(change.value == (kind == "archive")))
                };
                matches(&request["unread"], state("mark-read", active.unread))
                    && matches(&request["archived"], state("archive", active.archived))
                    && (request["pinned"] != true || active.pinned.is_some())
                    && (request["withMessages"] != true || active.talked())
            })
            .collect();
        chats.sort_by_key(|chat| std::cmp::Reverse(self.active(chat).timestamp()));
        if request["pinned"] == true {
            chats.sort_by_key(|chat| std::cmp::Reverse(self.active(chat).pinned));
        }
        // Only the rows of the page are built: an account may have thousands.
        chats
            .into_iter()
            .skip(number("offset", 0))
            .take(number("limit", 20))
            .map(|chat| {
                let mut row = self.view(chat, &chat.jid);
                if includes(request, "contact") {
                    row["contact"] = chat.contact.clone();
                }
                if includes(request, "last-message-text") {
                    row["lastMessage"] = self.active(chat).last_text();
                } else if includes(request, "last-message") {
                    row["lastMessage"] = self.active(chat).last_message();
                }
                row
            })
            .collect()
    }

    /// Those of a conversation, over both halves of a proven person.
    pub(crate) fn newest_first<'a>(&'a self, named: Option<&'a Chat>) -> Vec<&'a Value> {
        let halves = named
            .into_iter()
            .chain(named.and_then(|chat| self.other(chat)));
        let mut messages: Vec<&Value> = halves.flat_map(|chat| &chat.messages).collect();
        messages.sort_by_key(|message| std::cmp::Reverse(message["timestamp"].as_u64()));
        messages
    }

    /// A message with what the request asks to include.
    pub(crate) fn drawn(&self, request: &Value, message: &Value) -> Value {
        let mut message = message.clone();
        if self.mood == Mood::Older
            && let Some(media) = message["media"].as_object_mut()
        {
            media.remove("sound");
        }
        if includes(request, "media-preview") {
            media::preview(&mut message);
            self.mark_sticker(&mut message);
        }
        if includes(request, "receipt-people") {
            self.name_receivers(&mut message);
        }
        message
    }

    /// One page of a conversation, newest first: a list, or an object when it is asked by what
    /// the messages have or from a place on. After a place, the oldest is the first.
    pub(crate) fn messages(&self, request: &Value, named: Option<&Chat>) -> Value {
        let number = |field: &str, or: u64| request[field].as_u64().unwrap_or(or) as usize;
        let mut messages = self.newest_first(named);
        // An older runtime does not know the filter, and gives everything.
        let has = request["has"].as_str().filter(|_| self.mood != Mood::Older);
        if let Some(has) = has {
            messages.retain(|message| carries(message, has));
        }
        let place_of = |field: &str| {
            let id = request[field].as_str()?.strip_prefix('@')?;
            messages.iter().position(|message| message["id"] == id)
        };
        if request["afterId"].is_string() {
            let mut answer = self.newer(request, &messages[..place_of("afterId").unwrap_or(0)]);
            answer["after"] = request["afterId"].clone();
            answer["afterStored"] = json!(true);
            return answer;
        }
        let after = place_of("beforeId").map_or(0, |at| at + 1);
        let mut rest = messages.into_iter().skip(after + number("offset", 0));
        let page: Vec<Value> = rest
            .by_ref()
            .take(number("limit", 20))
            .map(|message| self.drawn(request, message))
            .collect();
        if has.is_none() && request["beforeId"].is_null() {
            return page.into();
        }
        let truncated = rest.next().is_some();
        let last = page.last().and_then(|message| message["id"].as_str());
        let next = last.filter(|_| truncated).map(|id| format!("@{id}"));
        json!({
            "jid": request["jid"], "messages": page, "truncated": truncated, "next": next,
            "coverage": "local",
        })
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

    /// Asked of WhatsApp each time, so there is nothing without a connection, or when it refuses.
    pub(crate) fn group(&self, jid: &str, members: bool) -> Option<Value> {
        let chat = self.chats.iter().find(|chat| chat.jid == jid)?;
        (self.online && self.mood != Mood::Refuse).then(|| {
            // Only the first one has a description.
            let description =
                (chat.name.as_deref() == Some("Clube do Balão")).then_some(DESCRIPTION);
            let mut group = json!({
                "jid": jid, "subject": chat.name, "description": description,
                "participantCount": 12, "onlyThisAccount": false, "communityAnnouncements": false,
            });
            if members {
                group["members"] = self.members();
            }
            group
        })
    }

    /// Who the numbers of an own message in a group are.
    fn name_receivers(&self, message: &mut Value) {
        let receipts = &message["receipts"];
        let (Some(delivered), Some(read)) =
            (receipts["delivered"].as_u64(), receipts["read"].as_u64())
        else {
            return;
        };
        let members = self.members();
        let others = members.as_array().into_iter().flatten();
        let people = others
            .filter(|member| member["self"] != true)
            .zip(0..delivered)
            .map(|(member, at)| json!({ "jid": member["jid"], "read": at < read }))
            .collect();
        message["receipts"]["people"] = people;
    }

    /// One of each kind that the runtime can describe, and in no order.
    pub(crate) fn members(&self) -> Value {
        let known = |jid: &str| {
            let chat = self.chats.iter().find(|chat| chat.jid == jid);
            chat.map_or(Value::Null, |chat| chat.contact.clone())
        };
        let mut members: Vec<Value> = [9, 2, 21, 7, 1, 5, 3]
            .map(|person| pn(self.base + person))
            .into_iter()
            // She writes to both accounts.
            .chain([pn(190)])
            .map(|jid| json!({ "jid": jid, "contact": known(&jid) }))
            .collect();
        members[1]["admin"] = json!("admin");
        members[3]["admin"] = json!("creator");
        let own = pn(self.base);
        let label = label("notify", self.name, &own);
        members.push(json!({
            "jid": own, "self": true, "contact": contact(Some(&own), "unknown", vec![label]),
        }));
        // By LID: with the number that WhatsApp gives beside it, and with or without a name.
        let number = pn(self.base + 22);
        let mut chosen = known(&number);
        chosen["phone"] = Value::Null;
        let nothing = contact(None, "unknown", vec![]);
        let lid = |index: u32| format!("9000{}{index:03}@lid", self.base);
        members.push(json!({ "jid": lid(22), "pn": number, "contact": chosen }));
        members.push(json!({ "jid": lid(24), "pn": pn(self.base + 24), "contact": nothing }));
        members.push(json!({ "jid": lid(1), "contact": nothing }));
        members.into()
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

    /// Whether a message of someone else is there that could not be read. 2 is CIPHERTEXT.
    pub(crate) fn waits_for_content(&self) -> bool {
        self.messages
            .iter()
            .any(|message| message["fromMe"] == false && message["stubType"] == 2)
    }

    fn last(&self) -> Option<&Value> {
        self.messages
            .iter()
            .find(|message| message["stubType"].is_null() && pins(message) != Some(false))
    }

    /// The last message with the start of its text, or with why it has none.
    fn last_text(&self) -> Value {
        const KEPT: usize = 160;
        let mut last = self.last_message();
        let Some(message) = self.last() else {
            return last;
        };
        // Not the caption of what is seen once, nor an empty one.
        let text = message["text"]
            .as_str()
            .filter(|text| !text.is_empty() && message["media"]["viewOnce"] != true);
        last["text"] = text
            .map(|text| text.chars().take(KEPT).collect::<String>())
            .into();
        if text.is_some_and(|text| text.chars().count() > KEPT) {
            last["textTruncated"] = json!(true);
        }
        if message["mentions"].is_array() {
            last["mentions"] = message["mentions"].clone();
        }
        last["deletion"] = message["deletion"].clone();
        last["media"] = message["media"].clone();
        if message["viewOnce"] == true {
            last["viewOnce"] = json!(true);
        }
        last
    }

    pub(crate) fn last_message(&self) -> Value {
        self.last().map_or(Value::Null, |message| {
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

/// Whether a message has a photo or a video, a document, or an address of the web.
fn carries(message: &Value, has: &str) -> bool {
    let kind = message["contentType"].as_str().unwrap_or_default();
    message["deletion"]["source"].is_null()
        && message["media"]["viewOnce"] != true
        && match has {
            "media" => ["imageMessage", "videoMessage", "ptvMessage"].contains(&kind),
            "documents" => kind == "documentMessage",
            _ => message["text"]
                .as_str()
                .is_some_and(|text| text.contains("http://") || text.contains("https://")),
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
