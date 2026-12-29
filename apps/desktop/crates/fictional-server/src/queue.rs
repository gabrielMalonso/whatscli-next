//! The changes of archive, read and pin that wait for WhatsApp. A request with `queued` is answered
//! once it is recorded, and its end comes later, as in the CLI's `chat-change-queue.ts`.

use std::sync::PoisonError;
use std::time::Duration;

use serde_json::{Value, json};

use crate::pinning::now_ms;
use crate::{Chat, Mood, Shared, World};

/// About what WhatsApp takes.
const USUAL: Duration = Duration::from_millis(300);

/// A change of one chat, under every address of it.
pub(crate) struct Change {
    pub key: Value,
    /// `archive`, `mark-read` or `pin`.
    pub kind: String,
    pub jids: Vec<String>,
    pub value: bool,
    /// The newest incoming message when it was asked for.
    incoming: Value,
}

impl World {
    /// Whether this runtime knows the queue. One that does not ignores the field.
    pub fn set_queue(&mut self, queue: bool) {
        self.queue = queue;
    }

    /// What was last asked for of a chat and is not in effect yet.
    pub(crate) fn asked(&self, jid: &str, kind: &str) -> Option<&Change> {
        self.waiting
            .iter()
            .find(|change| change.kind == kind && change.jids.iter().any(|one| one == jid))
    }

    /// Of the person of a chat, that one first.
    pub(crate) fn addresses(&self, chat: &Chat) -> Vec<String> {
        let other = self.other(chat).map(|other| other.jid.clone());
        std::iter::once(chat.jid.clone()).chain(other).collect()
    }

    fn incoming(&self, jid: &str) -> Value {
        let chat = self.chats.iter().find(|chat| chat.jid == jid);
        chat.map_or(Value::Null, |chat| {
            self.view(chat, &chat.jid)["latestIncoming"]["id"].clone()
        })
    }

    /// Takes a change that passed every check: now, or only as asked for. Returns its record.
    pub(crate) fn take(&mut self, request: &Value, jids: Vec<String>) -> Value {
        let kind = request["command"].as_str().unwrap_or_default().to_owned();
        let value = request["value"] == true;
        let operation = json!({ "kind": kind, "jid": request["jid"], "value": value });
        let change = Change {
            incoming: self.incoming(&jids[0]),
            key: request["key"].clone(),
            kind,
            jids,
            value,
        };
        if request["queued"] != true || !self.queue || self.mood == Mood::Older {
            let mut record = self.record(request, &operation, None);
            if self.mood != Mood::Uncertain {
                self.apply(&change);
                record["appStateResponse"] = json!({ "status": "version-matched" });
            }
            if let Some(last) = self.requests.last_mut() {
                last.clone_from(&record);
            }
            self.log("chats.update", json!({}));
            return record;
        }
        let same = self.asked(&change.jids[0], &change.kind);
        if let Some(older) = same.map(|older| older.key.clone()) {
            self.end(
                &older,
                json!({ "status": "superseded", "supersededBy": change.key }),
            );
        }
        let mut record = self.record(request, &operation, None);
        record["attempt"] = json!("uncertain");
        record["queue"] = json!({ "status": "queued", "attempts": 0 });
        if let Some(last) = self.requests.last_mut() {
            last.clone_from(&record);
        }
        self.waiting.push(change);
        self.log("operation-attempt", json!({ "key": request["key"] }));
        record
    }

    fn apply(&mut self, change: &Change) {
        // In whole seconds, the pins of two accounts would tie.
        let at = now_ms();
        // Two in the same millisecond still have an order.
        let last = self.chats.iter().filter_map(|chat| chat.pinned).max();
        let at = at.max(last.unwrap_or(0) + 1);
        let value = change.value;
        for chat in &mut self.chats {
            if !change.jids.contains(&chat.jid) {
                continue;
            }
            match change.kind.as_str() {
                "pin" => chat.pinned = value.then_some(at),
                "archive" => {
                    chat.archived = Some(value);
                    // As in WhatsApp, an archived chat does not come back pinned.
                    if value {
                        chat.pinned = None;
                    }
                }
                _ => {
                    chat.unread = Some(!value);
                    chat.by_hand = !value;
                }
            }
        }
    }

    /// It waits no more. Without a `queue`, WhatsApp has it.
    fn end(&mut self, key: &Value, mut queue: Value) {
        self.waiting.retain(|change| change.key != *key);
        let record = self.requests.iter_mut().find(|row| row["key"] == *key);
        if let Some(record) = record.and_then(Value::as_object_mut) {
            if queue.is_null() {
                record.remove("queue");
                record.insert("attempt".to_owned(), json!("sdk-returned"));
                record.insert("errorObserved".to_owned(), json!(false));
                let response = json!({ "status": "version-matched" });
                record.insert("appStateResponse".to_owned(), response);
            } else {
                queue["attempts"] = json!(1);
                record.insert("queue".to_owned(), queue);
            }
        }
        self.log("chat-change-ended", json!({ "key": key }));
    }

    /// WhatsApp answers, unless another change took its place. A slow one is one that has to be sent
    /// again, and a message that came first stops it. Any other left at once, and the message is newer.
    fn answer_change(&mut self, key: &Value, mood: Mood) {
        let Some(at) = self.waiting.iter().position(|change| change.key == *key) else {
            return;
        };
        let change = self.waiting.remove(at);
        let stopped = |reason: &str| json!({ "status": "stopped", "reason": reason });
        let is_newer = self.incoming(&change.jids[0]) != change.incoming;
        let end = match mood {
            Mood::RefuseLater(_) => stopped("refused"),
            Mood::Slow(_) if is_newer => stopped("newer-incoming"),
            _ => {
                if !is_newer || change.kind == "pin" {
                    self.apply(&change);
                }
                Value::Null
            }
        };
        self.end(key, end);
    }
}

/// WhatsApp answers a change that was queued, a while after. One that is uncertain waits for ever.
pub(crate) fn follow(world: &Shared, request: &Value, mood: Mood) {
    let wait = match mood {
        Mood::Uncertain => return,
        Mood::Slow(seconds) | Mood::RefuseLater(seconds) => Duration::from_secs(seconds),
        _ => USUAL,
    };
    let (world, key) = (world.clone(), request["key"].clone());
    tokio::spawn(async move {
        tokio::time::sleep(wait).await;
        let mut world = world.lock().unwrap_or_else(PoisonError::into_inner);
        world.answer_change(&key, mood);
    });
}
