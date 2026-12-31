//! The first message to someone: the CLI's `resolve`, and the chat that comes of it.

use serde_json::{Value, json};

use crate::sending::{Mood, refusal_line};
use crate::{Chat, World, contact, now, pn};

/// Of WhatsApp itself, as in `src/identity.ts`.
pub(crate) const OFFICIAL: &str = "0@s.whatsapp.net";

impl World {
    /// The chat under an address, also under the number of someone who only has one by LID.
    pub(crate) fn named(&self, jid: &str) -> Option<&Chat> {
        let direct = self.chats.iter().find(|chat| chat.jid == jid);
        direct.or_else(|| {
            let phone = format!("+{}", jid.strip_suffix("@s.whatsapp.net")?);
            self.chats
                .iter()
                .find(|chat| chat.contact["mapping"] == "known" && chat.contact["phone"] == phone)
        })
    }

    /// The address that stores what goes to this one.
    pub(crate) fn stored_at(&self, jid: &str) -> String {
        self.named(jid)
            .map_or(jid, |chat| chat.jid.as_str())
            .to_owned()
    }

    pub(crate) fn stored_at_of(&self, request: &Value) -> String {
        self.stored_at(request["jid"].as_str().unwrap_or_default())
    }

    /// Whether the runtime takes something for this address: a chat that was seen, or a number
    /// that WhatsApp confirmed. The LID of a chat known only from a send takes just the marks.
    pub(crate) fn takes(&self, request: &Value) -> bool {
        // A favorite sticker is of no chat.
        if request["command"] == "favorite-sticker" {
            return true;
        }
        let jid = request["jid"].as_str().unwrap_or_default();
        // A contact is named by its number alone, also of a chat by LID.
        let marks = ["archive", "mark-read", "pin", "star", "save-contact"];
        let marked = marks.iter().any(|name| request["command"] == *name);
        let seen = self.chats.iter().find(|chat| chat.jid == jid);
        seen.is_some_and(|chat| marked || chat.through.is_none())
            || (marked && self.named(jid).is_some())
            || self.confirmed.iter().any(|number| number == jid)
    }

    /// What is known of someone without a chat: a name that they gave themselves.
    pub(crate) fn stranger(&self, jid: &str) -> Value {
        if let Some(chat) = self.named(jid) {
            return chat.contact.clone();
        }
        let named = jid == pn(self.base + 25);
        let label = crate::label("notify", "Violeta do Trampolim", jid);
        let phone = jid.ends_with("@s.whatsapp.net").then_some(jid);
        let labels = named
            .then_some(label)
            .into_iter()
            .chain(self.saved_name(jid));
        contact(phone, "unknown", labels.collect())
    }

    /// WhatsApp confirms the numbers of fiction up to 0189 of the first account.
    pub(crate) fn resolve(&mut self, request: &Value) -> Option<Value> {
        if self.mood == Mood::Older {
            return Some(refusal_line(request, "INVALID_ARGUMENT", &Value::Null));
        }
        if !self.online {
            let reason = json!("connection-not-open");
            return Some(refusal_line(request, "PRECONDITION_FAILED", &reason));
        }
        let phone = request["phone"].as_str().unwrap_or_default();
        let jid = format!("{}@s.whatsapp.net", phone.trim_start_matches('+'));
        let confirmed = self.mood != Mood::Refuse;
        self.confirmed.retain(|number| *number != jid);
        if confirmed {
            self.confirmed.push(jid.clone());
        }
        let data = json!({
            "phone": phone,
            "status": if confirmed { "confirmed" } else { "unknown" },
            "reason": if confirmed { "whatsapp-confirmed" } else { "whatsapp-answered-out" },
            "jid": confirmed.then_some(&jid),
            "source": "whatsapp",
            "observedAt": now() * 1000,
            "contact": self.contact(&jid),
        });
        self.reply_with(request, data)
    }

    /// The chat that the first message to a number starts, under the LID of the person.
    pub(crate) fn meet(&mut self, jid: &str) {
        if self.named(jid).is_some() {
            return;
        }
        let Some(user) = jid.strip_suffix("@s.whatsapp.net") else {
            return;
        };
        let lid = format!("9000{user}@lid");
        let mut known = self.stranger(jid);
        known["mapping"] = json!("known");
        self.chats.push(Chat {
            jid: lid,
            name: None,
            contact: known,
            unread: None,
            by_hand: false,
            archived: None,
            pinned: None,
            through: Some(jid.to_owned()),
            messages: Vec::new(),
        });
    }

    /// WhatsApp writes in the chat that is its own, which the runtime names nobody in.
    pub fn write_officially(&mut self, text: &str) {
        let known = self.chats.iter().position(|chat| chat.jid == OFFICIAL);
        let index = known.unwrap_or_else(|| {
            self.add(OFFICIAL, None, Value::Null, 0, 0);
            self.chats.len() - 1
        });
        self.receive_in(index, None, Some(text));
    }

    /// Someone writes in the first group: one of the account's numbers by its last digits, or by
    /// a LID that nobody knows the number of. Returns whether it is one.
    pub fn write_in_group(&mut self, who: &str, text: &str) -> bool {
        let (Ok(last), Some(index)) = (
            who.trim_start_matches("lid").parse::<u32>(),
            self.chat_named("Clube do Bal\u{e3}o"),
        ) else {
            return false;
        };
        let author = if who.starts_with("lid") {
            format!("9000{}{last:03}@lid", self.base)
        } else {
            pn(last)
        };
        self.receive_in(index, Some(author), Some(text));
        true
    }
}
