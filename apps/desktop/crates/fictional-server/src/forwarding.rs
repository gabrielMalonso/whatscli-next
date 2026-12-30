//! How an invented account sends the content of a stored message again: the CLI's `forward`.

use serde_json::{Value, json};

use crate::sending::refusal_line;
use crate::{Mood, World, message_id};

const KINDS: [&str; 7] = [
    "conversation",
    "extendedTextMessage",
    "imageMessage",
    "videoMessage",
    "audioMessage",
    "documentMessage",
    "stickerMessage",
];

impl World {
    pub(crate) fn forward(&mut self, request: &Value) -> Option<Value> {
        let key = request["key"].as_str().unwrap_or_default().to_owned();
        if let Some(record) = self.request(&key) {
            return self.reply_with(request, record);
        }
        if let Some((code, reason)) = self.refusal(request) {
            return Some(refusal_line(request, code, &reason));
        }
        let taken = match self.taken(&request["source"]) {
            Ok(taken) => taken,
            Err(reason) => return Some(refusal_line(request, "PRECONDITION_FAILED", &reason)),
        };
        let jid = request["jid"].as_str().unwrap_or_default().to_owned();
        let (to, number) = self.next_sent(&jid);
        let id = message_id(&to, &number);
        let operation = json!({
            "kind": "forward", "jid": jid, "source": request["source"], "text": taken["text"],
            "score": 1,
        });
        self.log_send(&key, &jid, id.clone());
        let mut record = self.record(request, &operation, Some(&id));
        let file = !taken["media"].is_null();
        match self.mood {
            Mood::Uncertain => {}
            Mood::NotUploaded if file => {
                record["attempt"] = json!("uncertain");
                record["notSent"] = json!("upload-failed");
                if let Some(kept) = self.requests.last_mut() {
                    *kept = record.clone();
                }
            }
            _ => {
                let source = &request["source"]["id"];
                let bytes = self.sent.iter().find(|(known, _)| source == known);
                if let Some((_, bytes)) = bytes {
                    self.sent.push((id, *bytes));
                }
                self.list_sent(&to, &number, taken);
                self.log("operation-sdk-returned", json!({ "key": key }));
            }
        }
        self.reply_with(request, record)
    }

    /// What goes of the message, or why nothing does. The quote never goes.
    fn taken(&self, source: &Value) -> Result<Value, Value> {
        let row = self
            .chats
            .iter()
            .filter(|chat| source["jid"] == chat.jid.as_str())
            .flat_map(|chat| &chat.messages)
            .find(|row| row["id"] == source["id"] && row["fromMe"] == source["fromMe"])
            .ok_or(Value::Null)?;
        if !row["deletion"]["source"].is_null() {
            return Err(Value::Null);
        }
        if row["media"]["viewOnce"] == true {
            return Err(json!("view-once"));
        }
        if !row["media"]["sound"].is_null()
            && let Some(reason) = self.silenced()
        {
            return Err(json!(reason));
        }
        let known = KINDS.iter().any(|kind| row["contentType"] == *kind);
        if !known || (row["text"].is_null() && row["media"].is_null()) {
            return Err(json!("not-forwardable"));
        }
        let mut taken = json!({
            "text": row["text"], "contentType": row["contentType"], "media": row["media"],
        });
        if let Some(mentions) = row.get("mentions") {
            taken["mentions"] = mentions.clone();
        }
        // Like the runtime: an own message goes on without the mark, unless it had it.
        if row["fromMe"] != true || row["forwarded"] == true {
            taken["forwarded"] = json!(true);
        }
        Ok(taken)
    }
}
