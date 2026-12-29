//! The stickers of an invented account: the CLI's `stickers` and `send-sticker`. All of them were
//! drawn for this.

use std::fmt::Write as _;
use std::sync::LazyLock;

use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use crate::sending::refusal_line;
use crate::{Mood, World, media, message_id};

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
    /// None until the runtime has read them.
    favorites: Option<Vec<usize>>,
    recent: Vec<usize>,
}

impl Kept {
    /// The second account has none yet.
    pub fn of(first: bool) -> Self {
        Self {
            favorites: first.then(|| (0..ALL.len()).collect()),
            recent: if first { vec![2, 3, 1, 5, 7] } else { vec![] },
        }
    }
}

impl World {
    /// `read` or `none`: what the runtime learned of the favorites.
    pub fn set_stickers(&mut self, what: &str) -> bool {
        self.stickers.favorites = Some(match what {
            "read" => (0..ALL.len()).collect(),
            "none" => Vec::new(),
            _ => return false,
        });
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
        let favorites = self.stickers.favorites.as_deref();
        json!({
            "list": "favorites", "source": "app-state", "known": favorites.is_some(),
            "items": favorites.map(rows), "truncated": favorites.is_some_and(|of| of.len() > limit),
            "reading": favorites.is_none(), "reason": null, "coming": 0, "unavailable": 0,
        })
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
