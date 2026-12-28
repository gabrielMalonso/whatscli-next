//! Files for the invented messages, all generated: patterns, a drawn face and plain tones.

use std::io;
use std::time::Duration;

use serde_json::{Value, json};
use tokio::io::{AsyncWrite, AsyncWriteExt};

use crate::World;

const TALL: &[u8] = include_bytes!("../media/tall.jpg");
const WIDE: &[u8] = include_bytes!("../media/wide.jpg");
const STICKER: &[u8] = include_bytes!("../media/sticker.webp");
const VOICE: &[u8] = include_bytes!("../media/voice.ogg");
const SHORT: &[u8] = include_bytes!("../media/short.ogg");
const SONG: &[u8] = include_bytes!("../media/song.mp3");
/// It arrives whole, and no system can play it.
const BROKEN: &[u8] = b"OggS and nothing that follows";
/// Base64 of `tall-thumb.jpg` and `wide-thumb.jpg`, as the runtime gives a thumbnail.
const TALL_THUMB: &str = include_str!("../media/tall-thumb.txt");
const WIDE_THUMB: &str = include_str!("../media/wide-thumb.txt");

/// How a file fails, to try what the app does.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Trouble {
    /// Only the phone still has it.
    Expired,
    /// Not even the phone.
    Gone,
    /// It breaks half way, every time.
    Cut,
    /// It takes seconds.
    Slow,
}

/// Said by the caption, so that whoever tries it sees which one it is.
fn trouble_of(message: &Value) -> Option<Trouble> {
    match message["text"].as_str()? {
        "Só o celular ainda tem esta" => Some(Trouble::Expired),
        "Esta não existe mais" => Some(Trouble::Gone),
        "Esta falha no meio" => Some(Trouble::Cut),
        "Esta demora" => Some(Trouble::Slow),
        _ => None,
    }
}

fn media(mimetype: &str, bytes: &[u8], details: Value) -> Value {
    let mut media = json!({ "mimetype": mimetype, "fileName": null, "bytes": bytes.len() });
    for (name, value) in details.as_object().into_iter().flatten() {
        media[name] = value.clone();
    }
    media
}

pub fn tall() -> Value {
    json!({
        "contentType": "imageMessage",
        "media": media("image/jpeg", TALL, json!({ "width": 900, "height": 1200 })),
    })
}

pub fn wide() -> Value {
    json!({
        "contentType": "imageMessage",
        "media": media("image/jpeg", WIDE, json!({ "width": 1280, "height": 720 })),
    })
}

pub fn sticker() -> Value {
    json!({
        "contentType": "stickerMessage",
        "media": media("image/webp", STICKER, json!({ "width": 512, "height": 512 })),
    })
}

pub fn voice(short: bool) -> Value {
    let (bytes, seconds) = if short { (SHORT, 3) } else { (VOICE, 8) };
    json!({
        "contentType": "audioMessage",
        "media": media("audio/ogg; codecs=opus", bytes, json!({ "seconds": seconds, "voice": true })),
    })
}

pub fn song() -> Value {
    json!({
        "contentType": "audioMessage",
        "media": media("audio/mpeg", SONG, json!({ "seconds": 12 })),
    })
}

pub fn broken_voice() -> Value {
    json!({
        "contentType": "audioMessage",
        "media": media("audio/ogg; codecs=opus", BROKEN, json!({ "seconds": 5, "voice": true })),
    })
}

fn is(message: &Value, kind: &str) -> bool {
    message["contentType"] == kind && message["media"]["viewOnce"].is_null()
}

/// What `include: ["media-preview"]` adds to a message.
pub fn preview(message: &mut Value) {
    if is(message, "imageMessage") {
        let wide = message["media"]["width"] == 1280;
        let thumbnail = if wide { WIDE_THUMB } else { TALL_THUMB };
        message["media"]["thumbnail"] = json!(thumbnail.trim_end());
    } else if is(message, "audioMessage") && message["media"]["voice"] == true {
        // Base64 of 64 levels from 0 to 63, which rise and fall.
        let alphabet = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        let level = |at: usize| (f64::from(at as u32) * 0.35).sin().abs() * 60.0;
        let levels: Vec<u8> = (0..63).map(|at| level(at) as u8).collect();
        let coded = levels.chunks(3).flat_map(|three| {
            let bits = three
                .iter()
                .fold(0_u32, |bits, byte| bits << 8 | u32::from(*byte));
            [18, 12, 6, 0].map(|shift| char::from(alphabet[(bits >> shift & 63) as usize]))
        });
        message["media"]["waveform"] = json!(coded.collect::<String>());
    }
}

/// The bytes behind a message. Videos and documents have none yet.
fn bytes_of(message: &Value) -> Option<&'static [u8]> {
    [
        ("imageMessage", TALL),
        ("imageMessage", WIDE),
        ("stickerMessage", STICKER),
        ("audioMessage", VOICE),
        ("audioMessage", SHORT),
        ("audioMessage", SONG),
        ("audioMessage", BROKEN),
    ]
    .into_iter()
    .find(|(kind, bytes)| is(message, kind) && message["media"]["bytes"] == bytes.len())
    .map(|(_, bytes)| bytes)
}

pub struct File {
    bytes: &'static [u8],
    trouble: Option<Trouble>,
}

impl World {
    /// The message a download names.
    fn wanted(&self, request: &Value) -> Option<&Value> {
        self.chats
            .iter()
            .filter(|chat| request["jid"] == chat.jid)
            .flat_map(|chat| &chat.messages)
            .find(|message| {
                message["id"] == request["messageId"] && message["fromMe"] == request["fromMe"]
            })
    }

    /// The first line of a streamed answer, or the `code` and `details.reason` of a refusal.
    pub fn download(&self, request: &Value) -> Result<Value, (&'static str, &'static str)> {
        let none = ("PRECONDITION_FAILED", "no-media");
        let message = self.wanted(request).ok_or(none)?;
        if message["media"]["viewOnce"] == true {
            return Err(("PRECONDITION_FAILED", "view-once"));
        }
        bytes_of(message).ok_or(none)?;
        match (trouble_of(message), request["reupload"] == true) {
            (Some(Trouble::Expired | Trouble::Gone), false) => {
                Err(("PRECONDITION_FAILED", "media-expired"))
            }
            (Some(Trouble::Gone), true) => Err(("UNKNOWN", "media-unavailable")),
            _ => Ok(json!({
                "mimetype": message["media"]["mimetype"], "bytes": message["media"]["bytes"],
            })),
        }
    }

    /// The file that a request line asks for, if it is a download.
    pub fn file(&self, line: &str) -> Option<File> {
        let request: Value = serde_json::from_str(line).ok()?;
        let message = self.wanted(&request)?;
        (request["command"] == "download").then_some(File {
            bytes: bytes_of(message)?,
            trouble: trouble_of(message),
        })
    }
}

/// What follows the first line of a streamed answer.
pub async fn stream(
    to: &mut (impl AsyncWrite + Unpin),
    id: &Value,
    File { bytes, trouble }: File,
) -> io::Result<()> {
    let cut = trouble == Some(Trouble::Cut);
    let sent = if cut {
        &bytes[..bytes.len() / 2]
    } else {
        bytes
    };
    for block in sent.chunks(16 * 1024) {
        if trouble == Some(Trouble::Slow) {
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
        to.write_u32(block.len() as u32).await?;
        to.write_all(block).await?;
    }
    to.write_u32(0).await?;
    let last = if cut {
        json!({ "id": id, "ok": false, "error": "Fictional failure", "code": "UNKNOWN" })
    } else {
        json!({ "id": id, "ok": true, "data": { "bytes": bytes.len(), "sha256": "0".repeat(64) } })
    };
    to.write_all(format!("{last}\n").as_bytes()).await
}
