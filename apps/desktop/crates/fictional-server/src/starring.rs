//! How an invented account stars a message: the CLI's `star`.

use serde_json::{Value, json};

use crate::sending::{lacks_author, refusal_line};
use crate::{Mood, World};

impl World {
    /// Stars a stored message, or unstars it, which shows once the server has it.
    pub(crate) fn star(&mut self, request: &Value) -> Option<Value> {
        let refuse = |code, reason| Some(refusal_line(request, code, &reason));
        if let Some((code, reason)) = self.refusal(request) {
            return refuse(code, reason);
        }
        let (jid, target) = (&request["jid"], &request["target"]);
        let certain = self.mood != Mood::Uncertain;
        let found = self
            .chats
            .iter_mut()
            .filter(|chat| *jid == chat.jid.as_str())
            .flat_map(|chat| &mut chat.messages)
            .find(|row| {
                row["id"] == target["id"]
                    && row["fromMe"] == target["fromMe"]
                    && (target["participant"].is_null()
                        || row["participant"] == target["participant"])
            });
        let Some(row) = found.filter(|row| row["deletion"]["source"].is_null()) else {
            return refuse("PRECONDITION_FAILED", Value::Null);
        };
        if row["contentType"].is_null() {
            return refuse("PRECONDITION_FAILED", json!("not-starrable"));
        }
        if lacks_author(jid.as_str().unwrap_or_default(), row) {
            return refuse("PRECONDITION_FAILED", json!("incomplete-message-key"));
        }
        if certain && let Some(row) = row.as_object_mut() {
            // Without the field it is not starred, or nobody said.
            if request["value"] == true {
                row.insert("starred".to_owned(), json!(true));
            } else {
                row.remove("starred");
            }
        }
        let operation = json!({ "kind": "star", "jid": jid, "value": request["value"] });
        let mut record = self.record(request, &operation, None);
        if certain {
            record["appStateResponse"] = json!({ "status": "version-matched" });
            self.log("operation-sdk-returned", json!({ "key": request["key"] }));
        }
        self.reply_with(request, record)
    }
}
