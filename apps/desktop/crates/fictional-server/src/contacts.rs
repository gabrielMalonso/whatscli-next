//! How an invented account has a person in its contacts: the CLI's `saved-contact` and
//! `save-contact`.

use serde_json::{Value, json};

use crate::sending::refusal_line;
use crate::{Mood, World, label};

fn phone_of(jid: &str) -> String {
    format!("+{}", jid.trim_end_matches("@s.whatsapp.net"))
}

/// The value of one field among what is known of someone.
fn named<'a>(contact: &'a Value, field: &str) -> Option<&'a str> {
    let mut labels = contact["labels"].as_array()?.iter();
    labels.find(|label| label["field"] == field)?["value"].as_str()
}

impl World {
    /// Every person that has a chat with a name is in the contacts, and in the phone's own ones.
    pub(crate) fn saved_contact(&self, jid: &str) -> Value {
        if let Some((_, seen)) = self.saved.iter().find(|(saved, _)| saved == jid) {
            return seen.clone();
        }
        match named(&self.stranger(jid), "name") {
            Some(name) => {
                let (first, last) = name.split_once(' ').unwrap_or((name, ""));
                json!({ "jid": jid, "saved": true, "firstName": first, "lastName": last, "onPhone": true })
            }
            None => json!({ "jid": jid, "saved": false }),
        }
    }

    /// The new name shows once WhatsApp accepted it.
    pub(crate) fn save_contact(&mut self, request: &Value) -> Option<Value> {
        if self.mood == Mood::Older {
            return Some(refusal_line(request, "INVALID_ARGUMENT", &Value::Null));
        }
        if let Some((code, reason)) = self.refusal(request) {
            return Some(refusal_line(request, code, &reason));
        }
        let jid = request["jid"].as_str().unwrap_or_default();
        let mut was = request["was"].clone();
        was["jid"] = json!(jid);
        if was != self.saved_contact(jid) {
            let reason = json!("contact-changed");
            return Some(refusal_line(request, "PRECONDITION_FAILED", &reason));
        }
        let (first, last) = (&request["firstName"], &request["lastName"]);
        if self.mood != Mood::Uncertain {
            self.name_contact(jid, first, last, &request["onPhone"]);
        }
        let operation = json!({
            "kind": "save-contact", "jid": jid, "firstName": first, "lastName": last,
            "onPhone": request["onPhone"], "was": request["was"],
        });
        let evidence = json!({ "status": "version-matched" });
        self.finish(request, &operation, "appStateResponse", evidence)
    }

    /// The name that the account saved for a number, once it did.
    pub(crate) fn saved_name(&self, jid: &str) -> Option<Value> {
        let (_, seen) = self.saved.iter().find(|(saved, _)| saved == jid)?;
        let words = ["firstName", "lastName"].map(|part| seen[part].as_str().unwrap_or_default());
        Some(label("name", words.join(" ").trim(), jid))
    }

    fn name_contact(&mut self, jid: &str, first: &Value, last: &Value, on_phone: &Value) {
        self.saved.retain(|(saved, _)| saved != jid);
        let seen = json!({
            "jid": jid, "saved": true, "firstName": first, "lastName": last, "onPhone": on_phone,
        });
        self.saved.push((jid.to_owned(), seen));
        let Some(name) = self.saved_name(jid) else {
            return;
        };
        let phone = phone_of(jid);
        for chat in &mut self.chats {
            if chat.contact["phone"] == phone
                && let Some(labels) = chat.contact["labels"].as_array_mut()
            {
                labels.retain(|label| label["field"] != "name");
                labels.push(name.clone());
            }
        }
    }
}
