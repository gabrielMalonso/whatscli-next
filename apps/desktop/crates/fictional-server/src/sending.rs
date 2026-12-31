//! How the invented accounts take a send, and what the tests and the terminal can make go wrong.

use std::sync::PoisonError;
use std::time::Duration;

use serde_json::{Value, json};

use crate::{Shared, World, message, message_id, now, pn};

/// How the account answers the sends that come next.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mood {
    Normal,
    /// Sent, but the answer takes this many seconds.
    Slow(u64),
    /// Refused with nothing done. Who is in a group is not told either.
    Refuse,
    /// Recorded, but WhatsApp did not say whether it got it: nobody ever knows.
    Uncertain,
    /// A queued change of a chat is recorded, and WhatsApp refuses it after this many seconds.
    RefuseLater(u64),
    /// Sent, but the connection closes without an answer.
    Lost,
    /// A file does not get to WhatsApp, so its message does not leave.
    NotUploaded,
    /// An older runtime, which quotes only what has text and gives every message for `has`. It does
    /// not know `waitMs` either, and answers at once.
    Older,
}

/// What is recorded only for the account names the author of a group message by LID.
pub(crate) fn lacks_author(chat: &str, row: &Value) -> bool {
    let by_lid = row["participant"]
        .as_str()
        .is_some_and(|author| author.ends_with("@lid"));
    chat.ends_with("@g.us") && row["fromMe"] != true && !by_lid
}

/// Whether the request does something, which `World::act` takes.
pub(crate) fn is_action(request: &Value) -> bool {
    let names = [
        "send",
        "react",
        "forward",
        "send-sticker",
        "favorite-sticker",
        "save-contact",
        "delete",
        "edit",
        "star",
        "pin",
        "pin-message",
        "archive",
        "mark-read",
        // It changes what the runtime takes.
        "resolve",
    ];
    names.iter().any(|name| request["command"] == *name)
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

    /// One more part of the history of a phone that was just linked, up to this percentage.
    pub fn bring_history(&mut self, progress: u64) {
        // `RECENT` of WhatsApp's history: see `runtime-chat-events.ts`.
        self.log(
            "history-chunk",
            json!({ "chats": 0, "messages": 0, "progress": progress, "isLatest": false, "syncType": 3 }),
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

    /// Does what the owner asked. `None` closes without an answer.
    pub fn act(&mut self, request: &Value) -> Option<Value> {
        match request["command"].as_str() {
            Some("send") => self.send(request),
            Some("react") => self.react(request),
            Some("forward") => self.forward(request),
            Some("send-sticker") => self.send_sticker(request),
            Some("favorite-sticker") => self.favorite_sticker(request),
            Some("save-contact") => self.save_contact(request),
            Some("pin") => self.pin(request),
            Some("pin-message") => self.pin_message(request),
            Some("delete") => self.delete_asked(request),
            Some("edit") => self.edit_asked(request),
            Some("star") => self.star(request),
            Some("resolve") => self.resolve(request),
            _ => self.mark(request),
        }
    }

    /// What every action is refused for before anything is recorded: code and reason.
    pub(crate) fn refusal(&self, request: &Value) -> Option<(&'static str, Value)> {
        let key = request["key"].as_str().unwrap_or_default();
        let known = self.takes(request);
        if request["expectAccount"] != self.number.as_str() {
            Some(("ACCOUNT_MISMATCH", Value::Null))
        } else if key.is_empty() {
            Some(("INVALID_ARGUMENT", Value::Null))
        } else if self.request(key).is_some() {
            // The same key never acts again.
            Some(("KEY_CONFLICT", Value::Null))
        } else if !self.online {
            Some(("PRECONDITION_FAILED", json!("connection-not-open")))
        } else if !known {
            Some(("PRECONDITION_FAILED", json!("recipient-not-observed")))
        } else if self.mood == Mood::Refuse {
            Some(("PRECONDITION_FAILED", json!("mapping-conflict")))
        } else {
            None
        }
    }

    pub(crate) fn record(
        &mut self,
        request: &Value,
        operation: &Value,
        message: Option<&str>,
    ) -> Value {
        let certain = self.mood != Mood::Uncertain;
        let record = json!({
            "key": request["key"],
            "operation": operation,
            "messageId": message,
            "attempt": if certain { "sdk-returned" } else { "uncertain" },
            "acceptance": "unknown",
            "delivery": "unknown",
            "read": "unknown",
            "errorObserved": !certain,
        });
        self.requests.push(record.clone());
        record
    }

    /// The file of what was just recorded did not get to WhatsApp.
    pub(crate) fn not_uploaded(&mut self, record: &mut Value) {
        record["attempt"] = json!("uncertain");
        record["notSent"] = json!("upload-failed");
        if let Some(kept) = self.requests.last_mut() {
            *kept = record.clone();
        }
    }

    pub(crate) fn reply_with(&self, request: &Value, data: Value) -> Option<Value> {
        if self.mood == Mood::Lost {
            return None;
        }
        let status = json!({ "id": request["id"], "command": "status" });
        let mut answer = self.answer(&status.to_string());
        answer["data"] = data;
        Some(answer)
    }

    /// The end of an action that is done at once, with the evidence of it.
    pub(crate) fn finish(
        &mut self,
        request: &Value,
        operation: &Value,
        field: &str,
        evidence: Value,
    ) -> Option<Value> {
        let mut record = self.record(request, operation, None);
        if self.mood != Mood::Uncertain {
            record[field] = evidence;
            self.log("operation-sdk-returned", json!({ "key": request["key"] }));
        }
        self.reply_with(request, record)
    }

    /// The stored message that an action names.
    pub(crate) fn stored(&mut self, jid: &str, target: &Value) -> Option<&mut Value> {
        let chat = self.chats.iter_mut().find(|chat| chat.jid == jid)?;
        let mut rows = chat.messages.iter_mut();
        rows.find(|row| row["id"] == target["id"] && row["fromMe"] == target["fromMe"])
    }

    /// One reaction of the account to one stored message, which shows it once accepted.
    fn react(&mut self, request: &Value) -> Option<Value> {
        if let Some((code, reason)) = self.refusal(request) {
            return refuse(request, code, &reason);
        }
        let jid = request["jid"].as_str().unwrap_or_default().to_owned();
        let moved = jid.ends_with("@s.whatsapp.net") && self.peer(&jid).is_some();
        let jid = self.stored_at(&jid);
        if moved {
            return refuse(request, "PRECONDITION_FAILED", &json!("cross-domain-route"));
        }
        let target = &request["target"];
        let certain = self.mood != Mood::Uncertain;
        let Some(row) = self.stored(&jid, target) else {
            return refuse(request, "PRECONDITION_FAILED", &Value::Null);
        };
        if certain && let Some(reactions) = row["reactions"].as_array_mut() {
            reactions.retain(|item| item["fromMe"] != true);
            if request["emoji"].is_string() {
                reactions.push(json!({
                    "emoji": request["emoji"], "fromMe": true, "sender": null, "timestamp": now(),
                }));
            }
        }
        let operation = json!({ "kind": "react", "jid": jid });
        self.finish(request, &operation, "acceptance", json!("server-ack"))
    }

    /// Deletes one stored message, for everyone or only for the account, which shows it once
    /// accepted.
    fn delete_asked(&mut self, request: &Value) -> Option<Value> {
        if let Some((code, reason)) = self.refusal(request) {
            return refuse(request, code, &reason);
        }
        let (jid, target) = (&json!(self.stored_at_of(request)), &request["target"]);
        let everyone = request["for"] == "everyone";
        let named = jid.as_str().unwrap_or_default();
        if everyone && named.ends_with("@s.whatsapp.net") && self.peer(named).is_some() {
            return refuse(request, "PRECONDITION_FAILED", &json!("cross-domain-route"));
        }
        let certain = self.mood != Mood::Uncertain;
        let found = self.stored(named, target).filter(|row| {
            row["deletion"]["source"].is_null()
                && (target["participant"].is_null() || row["participant"] == target["participant"])
        });
        let Some(row) = found else {
            return refuse(request, "PRECONDITION_FAILED", &Value::Null);
        };
        let age = now().saturating_sub(row["timestamp"].as_u64().unwrap_or(0));
        if everyone && row["fromMe"] != true {
            return refuse(request, "PRECONDITION_FAILED", &json!("not-own-message"));
        }
        if !everyone && lacks_author(named, row) {
            return refuse(
                request,
                "PRECONDITION_FAILED",
                &json!("incomplete-message-key"),
            );
        }
        if everyone && age > 2 * 24 * 60 * 60 {
            return refuse(request, "PRECONDITION_FAILED", &json!("too-old-to-delete"));
        }
        if certain {
            row["deletion"] = json!({
                "status": "deleted",
                "source": if everyone { "revoke" } else { "messages.delete" },
                "observedAt": now() * 1000,
            });
            for gone in ["text", "contentType", "media", "quote"] {
                row[gone] = Value::Null;
            }
            row["reactions"] = json!([]);
            crate::phone::unmark(row);
        }
        let kind = if everyone { "delete" } else { "delete-for-me" };
        let operation = json!({ "kind": kind, "jid": jid });
        let (field, evidence) = if everyone {
            ("acceptance", json!("server-ack"))
        } else {
            ("appStateResponse", json!({ "status": "version-matched" }))
        };
        self.finish(request, &operation, field, evidence)
    }

    /// Changes the text or the caption of an own message, which shows it once accepted.
    fn edit_asked(&mut self, request: &Value) -> Option<Value> {
        if let Some((code, reason)) = self.refusal(request) {
            return refuse(request, code, &reason);
        }
        let (jid, target) = (&json!(self.stored_at_of(request)), &request["target"]);
        let named = jid.as_str().unwrap_or_default();
        if named.ends_with("@s.whatsapp.net") && self.peer(named).is_some() {
            return refuse(request, "PRECONDITION_FAILED", &json!("cross-domain-route"));
        }
        let (text, mentions) = match self.words(request, "text") {
            Ok(words) => words,
            Err((code, reason)) => return refuse(request, code, &reason),
        };
        // Others may already see an edit that is not known to be accepted.
        let waiting = self.requests.iter().any(|record| {
            record["operation"]["kind"] == "edit"
                && record["operation"]["target"]["id"] == target["id"]
                && record["attempt"] == "uncertain"
        });
        let certain = self.mood != Mood::Uncertain;
        let found = self.stored(named, target);
        let Some(row) = found.filter(|row| row["deletion"]["source"].is_null()) else {
            return refuse(request, "PRECONDITION_FAILED", &Value::Null);
        };
        let age = now().saturating_sub(row["timestamp"].as_u64().unwrap_or(0));
        let kinds = [
            "conversation",
            "extendedTextMessage",
            "imageMessage",
            "videoMessage",
        ];
        let kind = row["contentType"].as_str().unwrap_or_default();
        let reason = if row["fromMe"] != true {
            Some("not-own-message")
        } else if !kinds.contains(&kind)
            || row["text"].as_str().is_none_or(str::is_empty)
            || row["media"]["viewOnce"] == true
        {
            Some("not-editable")
        } else if row["forwarded"] == true {
            Some("forwarded-message")
        } else if row["text"] == text && !waiting {
            Some("same-text")
        } else if age > 15 * 60 {
            Some("too-old-to-edit")
        } else {
            None
        };
        if let Some(reason) = reason {
            return refuse(request, "PRECONDITION_FAILED", &json!(reason));
        }
        if certain {
            row["text"] = text.clone();
            row["edited"] = json!(true);
            for (field, value) in mentions.as_object().into_iter().flatten() {
                row[field] = value.clone();
            }
        }
        let operation = json!({
            "kind": "edit", "jid": jid, "target": target, "text": text,
        });
        self.finish(request, &operation, "acceptance", json!("server-ack"))
    }

    /// `archive` or `mark-read`, for both halves of a person, unless something arrived after
    /// the message the caller named, or one without content is there and was not allowed.
    fn mark(&mut self, request: &Value) -> Option<Value> {
        if let Some((code, reason)) = self.refusal(request) {
            return refuse(request, code, &reason);
        }
        if !request["value"].is_boolean() {
            return refuse(request, "INVALID_ARGUMENT", &Value::Null);
        }
        let jid = request["jid"].as_str().unwrap_or_default();
        let named = self.named(jid)?;
        let newest = &self.view(named, jid)["latestIncoming"]["id"];
        if *newest != request["ifLatestIncoming"] {
            return refuse(request, "PRECONDITION_FAILED", &json!("newer-incoming"));
        }
        // A runtime from before the field ignores it.
        let allowed = request["allowUnavailable"] == true && self.mood != Mood::Older;
        if !allowed && named.waits_for_content() {
            return refuse(
                request,
                "PRECONDITION_FAILED",
                &json!("unavailable-incoming"),
            );
        }
        let jids = self.addresses(named);
        let record = self.take(request, jids);
        self.reply_with(
            request,
            json!({ "request": record, "feedback": { "latestIncomingChanged": false } }),
        )
    }

    /// Sends a text as the runtime does: the intent first, then the message. A person's number
    /// that is proven to continue in a LID stores it there. `None` closes without an answer.
    fn send(&mut self, request: &Value) -> Option<Value> {
        if let Some((code, reason)) = self.refusal(request) {
            return refuse(request, code, &reason);
        }
        let text = |field: &str| request[field].as_str().unwrap_or_default().to_owned();
        let (key, jid) = (text("key"), text("jid"));
        let (body, mentions) = match self.words(request, "text") {
            Ok(words) => words,
            Err((code, reason)) => return refuse(request, code, &reason),
        };
        if body.is_null() {
            return refuse(request, "INVALID_ARGUMENT", &Value::Null);
        }
        let Some(quote) = self.quote_of(request) else {
            return refuse(request, "PRECONDITION_FAILED", &Value::Null);
        };
        let (to, number) = self.next_sent(&jid);
        let message_id = message_id(&to, &number);
        self.log_send(&key, &jid, message_id.clone());
        let certain = self.mood != Mood::Uncertain;
        let operation = json!({ "kind": "send", "jid": jid, "text": body });
        let record = self.record(request, &operation, Some(&message_id));
        if certain {
            let plain = mentions == json!({});
            let kind = if quote.is_null() && plain {
                "conversation"
            } else {
                "extendedTextMessage"
            };
            let mut content = json!({ "text": body, "quote": quote, "contentType": kind });
            for (field, value) in mentions.as_object().into_iter().flatten() {
                content[field] = value.clone();
            }
            self.list_sent(&to, &number, content);
            self.log("operation-sdk-returned", json!({ "key": key }));
        }
        self.reply_with(request, record)
    }

    /// A text or a caption, and what its row says of who it mentions. Or why it is refused.
    pub(crate) fn words(
        &self,
        request: &Value,
        field: &str,
    ) -> Result<(Value, Value), (&'static str, Value)> {
        let words = &request[field];
        if !words.is_object() {
            let text = words.as_str().filter(|text| !text.is_empty());
            return Ok((json!(text), json!({})));
        }
        let text = words["text"].as_str().unwrap_or_default();
        let mentions = words["mentions"].as_array().cloned().unwrap_or_default();
        let written = mentions.iter().all(|one| {
            let digits = one.as_str().and_then(|jid| jid.split('@').next());
            digits.is_some_and(|digits| text.contains(&format!("@{digits}")))
        });
        let everyone = words["mentionsEveryone"] == true;
        let is_edit = request["command"] == "edit";
        let written = written && (!everyone || (text.contains("@all") && !is_edit));
        let nobody = mentions.is_empty() && !everyone;
        if self.mood == Mood::Older || nobody || !written {
            return Err(("INVALID_ARGUMENT", Value::Null));
        }
        let members = self.members();
        let is_member = |one: &Value| {
            let mut people = members.as_array().into_iter().flatten();
            people.any(|member| member["jid"] == *one)
        };
        if !mentions.iter().all(is_member) {
            return Err(("PRECONDITION_FAILED", json!("mentioned-not-in-group")));
        }
        let mut who = json!({});
        if !mentions.is_empty() {
            who["mentions"] = json!(mentions);
        }
        if everyone {
            who["mentionsEveryone"] = json!(true);
        }
        Ok((json!(text), who))
    }

    /// The message that a request answers: null without one, and None when it is not there.
    pub(crate) fn quote_of(&self, request: &Value) -> Option<Value> {
        if request["quote"].is_null() {
            return Some(Value::Null);
        }
        let jid = request["jid"].as_str().unwrap_or_default();
        // A person's number also names what is stored under their LID.
        let chat = self.named(jid)?;
        // The account is known without its device, and an own message needs no author.
        let named = request["quote"]["participant"].as_str().unwrap_or_default();
        if request["quote"]["fromMe"] == true && named.contains(':') {
            return None;
        }
        let quoted = chat.messages.iter().find(|row| {
            row["id"] == request["quote"]["id"] && row["fromMe"] == request["quote"]["fromMe"]
        });
        let thing = |row: &Value| {
            let kind = row["contentType"].as_str().unwrap_or_default();
            [
                "image", "video", "ptv", "audio", "document", "sticker", "contact",
            ]
            .iter()
            .any(|name| kind.starts_with(name))
        };
        let quoted = quoted
            .filter(|row| row["text"].is_string() || (thing(row) && self.mood != Mood::Older))?;
        let author = if quoted["fromMe"] == true {
            pn(self.base)
        } else {
            quoted["participant"].as_str().unwrap_or(jid).to_owned()
        };
        let mut quote = json!({
            "reference": { "jid": chat.jid, "id": quoted["id"], "participant": author },
            "source": "embedded", "state": "available",
            "text": quoted["text"], "contentType": quoted["contentType"],
        });
        if let Some(mentions) = quoted.get("mentions") {
            quote["mentions"] = mentions.clone();
        }
        Some(quote)
    }

    /// Where a message to `jid` is stored, and its number there.
    pub(crate) fn next_sent(&mut self, jid: &str) -> (String, String) {
        self.meet(jid);
        let jid = &self.stored_at(jid);
        let named = self.chats.iter().find(|chat| chat.jid == *jid);
        let to = match named.and_then(|chat| self.other(chat)) {
            Some(other) if jid.ends_with("@s.whatsapp.net") => other.jid.clone(),
            _ => jid.to_owned(),
        };
        self.received += 1;
        (to, format!("enviada-{}", self.received))
    }

    pub(crate) fn list_sent(&mut self, to: &str, number: &str, mut content: Value) {
        content["status"] = json!(1);
        // As the SDK keeps what it sent to a group: with the device.
        let author = to
            .ends_with("@g.us")
            .then(|| pn(self.base).replace('@', ":1@"));
        let sent = message(to, number, true, author, now(), content);
        if let Some(chat) = self.chats.iter_mut().find(|chat| chat.jid == to) {
            chat.messages.insert(0, sent);
        }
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

pub(crate) fn refusal_line(request: &Value, code: &str, reason: &Value) -> Value {
    json!({
        "id": request["id"], "ok": false, "error": "Recusado pelo servidor fictício",
        "code": code, "details": { "reason": reason },
    })
}

fn refuse(request: &Value, code: &str, reason: &Value) -> Option<Value> {
    Some(refusal_line(request, code, reason))
}

/// What was sent is accepted and delivered, a while after.
pub(crate) fn follow(world: &Shared) {
    let world = world.clone();
    tokio::spawn(async move {
        for status in [2, 3] {
            tokio::time::sleep(Duration::from_millis(1500)).await;
            let mut world = world.lock().unwrap_or_else(PoisonError::into_inner);
            world.progress(status);
        }
    });
}
