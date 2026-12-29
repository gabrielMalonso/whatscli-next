//! The stickers of an invented account: the CLI's `stickers`, `send-sticker` and
//! `favorite-sticker`. All of them were drawn for this.

use std::fmt::Write as _;
use std::sync::{LazyLock, PoisonError};
use std::time::Duration;

use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use crate::sending::refusal_line;
use crate::{Mood, Shared, World, media, message_id};

pub struct Sticker {
    hash: String,
    label: Option<&'static str>,
    animated: bool,
    pub bytes: &'static [u8],
}

static ALL: LazyLock<Vec<Sticker>> = LazyLock::new(|| {
    macro_rules! drawn {
        ($name:literal) => {
            include_bytes!(concat!("../media/stickers/", $name, ".webp")).as_slice()
        };
    }
    [
        (Some("Coração sorrindo"), true, drawn!("coracao")),
        (Some("Xícara de café"), true, drawn!("cafe")),
        (Some("Foguete"), true, drawn!("foguete")),
        (Some("Boa!"), false, drawn!("boa")),
        (None, false, drawn!("abacate")),
        (Some("Sol de óculos"), false, drawn!("sol")),
        (Some("Lâmpada com uma ideia"), false, drawn!("lampada")),
        (None, false, drawn!("melancia")),
        (Some("Peixe"), false, drawn!("peixe")),
        // That of the messages, which nobody made a favorite yet.
        (None, false, media::STICKER),
    ]
    .into_iter()
    .map(|(label, animated, bytes)| Sticker {
        hash: Sha256::digest(bytes)
            .iter()
            .fold(String::new(), |mut hash, byte| {
                let _ = write!(hash, "{byte:02x}");
                hash
            }),
        label,
        animated,
        bytes,
    })
    .collect()
});

pub fn by_hash(hash: &str) -> Option<&'static Sticker> {
    ALL.iter().find(|sticker| sticker.hash == hash)
}

/// Which ones an account has, by their places in `ALL`, the newest first.
pub struct Kept {
    /// Whether the runtime has read all the favorites. Until then these are only some.
    read: bool,
    favorites: Vec<usize>,
    /// The one just put there, which is listed only once its file is kept: see `follow`.
    coming: Option<usize>,
    recent: Vec<usize>,
}

/// All but that of the messages.
fn first_favorites() -> Vec<usize> {
    (0..ALL.len() - 1).collect()
}

impl Kept {
    /// The second account has none yet.
    pub fn of(first: bool) -> Self {
        Self {
            read: first,
            favorites: if first { first_favorites() } else { vec![] },
            coming: None,
            recent: if first { vec![2, 3, 1, 5, 7] } else { vec![] },
        }
    }

    fn favor(&mut self, place: usize, value: bool) {
        self.favorites.retain(|one| *one != place);
        if value {
            self.favorites.insert(0, place);
        }
    }

    /// Null is that nobody knows.
    fn is_favorite(&self, place: usize) -> Option<bool> {
        let there = self.favorites.contains(&place);
        (there || self.read).then_some(there)
    }
}

/// The file of a new favorite is kept a moment after WhatsApp took it, and that is another change.
pub(crate) fn follow(world: &Shared) {
    let world = world.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(400)).await;
        let mut world = world.lock().unwrap_or_else(PoisonError::into_inner);
        if world.stickers.coming.take().is_some() {
            world.log("stickers", json!({ "list": "favorites" }));
        }
    });
}

impl World {
    /// `read` or `none`: what the runtime learned of the favorites. `phone` puts that of the
    /// messages there, from the phone, and `phone-out` takes it out. With `agent`, an agent does.
    pub fn set_stickers(&mut self, what: &str) -> bool {
        let last = ALL.len() - 1;
        match what {
            "read" => (self.stickers.read, self.stickers.favorites) = (true, first_favorites()),
            "none" => (self.stickers.read, self.stickers.favorites) = (true, Vec::new()),
            "phone" => self.stickers.favor(last, true),
            "phone-out" => self.stickers.favor(last, false),
            "agent" => {
                let request = json!({
                    "key": format!("agente-figurinha-{}", self.journal.len()),
                    "expectAccount": self.number, "command": "favorite-sticker",
                    "value": true, "sticker": ALL[last].hash,
                });
                // As the runtime writes it down: it is of no conversation.
                self.log(
                    "operation-attempt",
                    json!({ "key": request["key"], "kind": "favorite-sticker" }),
                );
                self.favorite_sticker(&request);
                self.stickers.coming = None;
                return true;
            }
            _ => return false,
        }
        self.log("stickers", json!({ "list": "favorites" }));
        true
    }

    pub(crate) fn stickers(&self, request: &Value) -> Value {
        let limit = request["limit"].as_u64().unwrap_or(20) as usize;
        let rows = |of: &[usize]| {
            of.iter()
                .take(limit)
                .map(|place| &ALL[*place])
                .map(|one| {
                    json!({
                        "sha256": one.hash, "animated": one.animated, "bytes": one.bytes.len(),
                        "kept": true, "label": one.label,
                    })
                })
                .collect::<Vec<_>>()
        };
        if request["list"] == "recent" {
            let recent = &self.stickers.recent;
            return json!({
                "list": "recent", "source": "messages", "known": true, "items": rows(recent),
                "truncated": recent.len() > limit,
            });
        }
        let Kept {
            read,
            favorites,
            coming,
            ..
        } = &self.stickers;
        let mut here = favorites.clone();
        here.retain(|one| Some(*one) != *coming);
        json!({
            "list": "favorites", "source": "app-state", "known": read,
            "items": (*read || !here.is_empty()).then(|| rows(&here)),
            "truncated": here.len() > limit, "reading": !read, "reason": null,
            "coming": usize::from(coming.is_some()), "unavailable": 0,
        })
    }

    fn sticker_of(&self, message: &Value) -> Option<usize> {
        let bytes = (message["contentType"] == "stickerMessage").then(|| self.bytes(message))??;
        ALL.iter().position(|one| one.bytes == bytes)
    }

    /// What `include: ["media-preview"]` says of the sticker of a message.
    pub(crate) fn mark_sticker(&self, message: &mut Value) {
        if self.mood != Mood::Older
            && let Some(place) = self.sticker_of(message)
        {
            message["media"]["sticker"] = json!({
                "sha256": ALL[place].hash, "favorite": self.stickers.is_favorite(place),
            });
        }
    }

    /// Changes the favorites, which show it once WhatsApp has it.
    pub(crate) fn favorite_sticker(&mut self, request: &Value) -> Option<Value> {
        if self.mood == Mood::Older {
            return Some(refusal_line(request, "INVALID_ARGUMENT", &Value::Null));
        }
        if let Some((code, reason)) = self.refusal(request) {
            return Some(refusal_line(request, code, &reason));
        }
        let place = if let Some(hash) = request["sticker"].as_str() {
            ALL.iter()
                .position(|one| one.hash == hash)
                .ok_or("sticker-not-kept")
        } else {
            let (jid, target) = (&request["jid"], &request["target"]);
            self.chats
                .iter()
                .filter(|chat| *jid == chat.jid.as_str())
                .flat_map(|chat| &chat.messages)
                .find(|row| row["id"] == target["id"] && row["fromMe"] == target["fromMe"])
                .and_then(|row| self.sticker_of(row))
                .ok_or("not-a-sticker")
        };
        let place = match place {
            Ok(place) => place,
            Err(reason) => {
                let reason = json!(reason);
                return Some(refusal_line(request, "PRECONDITION_FAILED", &reason));
            }
        };
        let mut operation = json!({
            "kind": "favorite-sticker", "value": request["value"], "sha256": ALL[place].hash,
        });
        for named in ["jid", "target"] {
            if !request[named].is_null() {
                operation[named] = request[named].clone();
            }
        }
        let mut record = self.record(request, &operation, None);
        if self.mood != Mood::Uncertain {
            let value = request["value"] == true;
            self.stickers.favor(place, value);
            self.stickers.coming = value.then_some(place);
            record["appStateResponse"] = json!({ "status": "version-matched" });
            self.log("stickers", json!({ "list": "favorites" }));
        }
        self.reply_with(request, record)
    }

    /// The first line of a `download` by hash.
    pub(crate) fn brought(&self, hash: &str) -> Result<Value, (&'static str, &'static str)> {
        if self.mood == Mood::Older {
            return Err(("INVALID_ARGUMENT", ""));
        }
        by_hash(hash)
            .map(|one| json!({ "mimetype": "image/webp", "bytes": one.bytes.len() }))
            .ok_or(("PRECONDITION_FAILED", "sticker-not-kept"))
    }

    pub(crate) fn send_sticker(&mut self, request: &Value) -> Option<Value> {
        if self.mood == Mood::Older {
            return Some(refusal_line(request, "INVALID_ARGUMENT", &Value::Null));
        }
        let key = request["key"].as_str().unwrap_or_default().to_owned();
        if let Some(record) = self.request(&key) {
            return self.reply_with(request, record);
        }
        if let Some((code, reason)) = self.refusal(request) {
            return Some(refusal_line(request, code, &reason));
        }
        let hash = request["sticker"].as_str().unwrap_or_default();
        let Some(place) = ALL.iter().position(|one| one.hash == hash) else {
            let reason = json!("sticker-not-kept");
            return Some(refusal_line(request, "PRECONDITION_FAILED", &reason));
        };
        let Some(quote) = self.quote_of(request) else {
            return Some(refusal_line(request, "PRECONDITION_FAILED", &Value::Null));
        };
        let bytes = ALL[place].bytes;
        let jid = request["jid"].as_str().unwrap_or_default().to_owned();
        let (to, number) = self.next_sent(&jid);
        let id = message_id(&to, &number);
        self.log_send(&key, &jid, id.clone());
        let operation = json!({
            "kind": "send-media", "media": "sticker", "jid": jid, "sha256": hash,
            "bytes": bytes.len(),
        });
        let mut record = self.record(request, &operation, Some(&id));
        match self.mood {
            Mood::Uncertain => {}
            Mood::NotUploaded => {
                record["attempt"] = json!("uncertain");
                record["notSent"] = json!("upload-failed");
                if let Some(kept) = self.requests.last_mut() {
                    *kept = record.clone();
                }
            }
            _ => {
                let mut content = media::sticker();
                content["media"]["bytes"] = json!(bytes.len());
                content["quote"] = quote;
                self.sent.push((id, bytes));
                self.list_sent(&to, &number, content);
                self.stickers.recent.retain(|one| *one != place);
                self.stickers.recent.insert(0, place);
                self.log("operation-sdk-returned", json!({ "key": key }));
            }
        }
        self.reply_with(request, record)
    }
}
