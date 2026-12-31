//! Files for the invented messages, all generated: patterns, a drawn face and plain tones.

use std::io;
use std::sync::LazyLock;
use std::time::Duration;

use serde_json::{Value, json};
use tokio::io::{AsyncWrite, AsyncWriteExt};

use crate::{World, stickers};

const TALL: &[u8] = include_bytes!("../media/tall.jpg");
const WIDE: &[u8] = include_bytes!("../media/wide.jpg");
pub const STICKER: &[u8] = include_bytes!("../media/sticker.webp");
const VOICE: &[u8] = include_bytes!("../media/voice.ogg");
const SHORT: &[u8] = include_bytes!("../media/short.ogg");
const SONG: &[u8] = include_bytes!("../media/song.mp3");
const CLIP: &[u8] = include_bytes!("../media/clip.mp4");
/// The same in WebM, which plays also where nothing decodes the H.264 of an MP4, as in CI.
const NOTE: &[u8] = include_bytes!("../media/note.webm");
/// Without sound, as a GIF is sent.
const LOOP: &[u8] = include_bytes!("../media/loop.mp4");
/// The same video, with 40 MB that say nothing between its index and its frames.
static LARGE: LazyLock<Vec<u8>> = LazyLock::new(|| {
    let empty: u32 = 40 * 1024 * 1024;
    let mut bytes = CLIP.to_vec();
    let find = |bytes: &[u8], name: &[u8], from: usize| {
        let found = bytes[from..].windows(4).position(|four| four == name);
        found.map(|at| from + at)
    };
    let number = |bytes: &[u8], at: usize| {
        u32::from_be_bytes([bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]])
    };
    // Each track says where its frames are, from the start of the file.
    let mut from = 0;
    while let Some(table) = find(&bytes, b"stco", from) {
        let count = number(&bytes, table + 8) as usize;
        for at in (0..count).map(|index| table + 12 + index * 4) {
            let moved = number(&bytes, at) + empty;
            bytes[at..at + 4].copy_from_slice(&moved.to_be_bytes());
        }
        from = table + 12 + count * 4;
    }
    let frames = find(&bytes, b"mdat", from).map_or(bytes.len(), |name| name - 4);
    let mut filler = [&empty.to_be_bytes()[..], b"free"].concat();
    filler.resize(empty as usize, 0);
    bytes.splice(frames..frames, filler);
    bytes
});
/// It arrives whole, and no system can play it.
const BROKEN: &[u8] = b"OggS and nothing that follows";
/// Two pages, with a link to a site on the first.
const PAPER: &[u8] = include_bytes!("../media/paper.pdf");
/// Named as a PDF, and it is not one.
const PRETENDER: &[u8] = b"<!doctype html><title>Not a PDF</title>";
const SHEET: &[u8] = b"fruta;caixas\nlimao;12\nabacaxi;7\n";
/// 40 MB, to see how a save goes and to stop it.
static LONG_SHEET: LazyLock<Vec<u8>> = LazyLock::new(|| SHEET.repeat(40_000_000 / SHEET.len()));
const BROKEN_CLIP: &[u8] = b"\0\0\0\x20ftyp and nothing that follows";
const BROKEN_FILM: &[u8] = b"\0\0\0\x14ftypqt  and nothing that follows";
/// Base64 of a tiny JPEG of each, as the runtime gives a thumbnail.
const TALL_THUMB: &str = include_str!("../media/tall-thumb.txt");
const WIDE_THUMB: &str = include_str!("../media/wide-thumb.txt");
const CLIP_THUMB: &str = include_str!("../media/clip-thumb.txt");
/// A drawn first page.
const PAPER_THUMB: &str = include_str!("../media/paper-thumb.txt");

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
        "Só o celular ainda tem esta" | "Só o celular ainda tem este" => Some(Trouble::Expired),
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

/// Makes photos without words of these messages.
pub fn photos(messages: &mut [Value]) {
    for message in messages {
        message["text"] = Value::Null;
        for (field, value) in wide().as_object().into_iter().flatten() {
            message[field] = value.clone();
        }
    }
}

pub fn sticker() -> Value {
    json!({
        "contentType": "stickerMessage",
        "media": media("image/webp", STICKER, json!({ "width": 512, "height": 512 })),
    })
}

/// One whose sound came with it, in a file of its own.
pub fn sounding(name: &str) -> Value {
    let mut content = sticker();
    if let Some(one) = stickers::by_label(name) {
        content["media"]["bytes"] = json!(one.bytes.len());
        content["media"]["sound"] = one.sound_shape();
    }
    content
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

/// A received voice message, with whether it was listened to. Without that, nobody knows.
pub fn received(mut voice: Value, heard: bool) -> Value {
    voice["heard"] = json!(heard);
    voice
}

pub fn broken_voice() -> Value {
    json!({
        "contentType": "audioMessage",
        "media": media("audio/ogg; codecs=opus", BROKEN, json!({ "seconds": 5, "voice": true })),
    })
}

fn moving(kind: &str, bytes: &[u8], details: Value) -> Value {
    json!({ "contentType": kind, "media": media("video/mp4", bytes, details) })
}

pub fn clip() -> Value {
    let details = json!({ "width": 640, "height": 360, "seconds": 12 });
    moving("videoMessage", CLIP, details)
}

pub fn large_clip() -> Value {
    let details = json!({ "width": 640, "height": 360, "seconds": 12 });
    moving("videoMessage", &LARGE, details)
}

pub fn gif() -> Value {
    let details = json!({ "width": 320, "height": 320, "seconds": 3, "animated": true });
    moving("videoMessage", LOOP, details)
}

/// The short video that a phone records as a circle. It does not say its size.
pub fn video_note() -> Value {
    let details = json!({ "seconds": 12 });
    let mut note = moving("ptvMessage", NOTE, details);
    note["media"]["mimetype"] = json!("video/webm");
    note
}

pub fn broken_clip() -> Value {
    moving("videoMessage", BROKEN_CLIP, json!({ "seconds": 5 }))
}

fn document(name: &str, mimetype: &str, bytes: &[u8], pages: Option<u32>) -> Value {
    let mut details = json!({ "fileName": name });
    if let Some(pages) = pages {
        details["pages"] = json!(pages);
    }
    json!({ "contentType": "documentMessage", "media": media(mimetype, bytes, details) })
}

pub fn paper(name: &str) -> Value {
    document(name, "application/pdf", PAPER, Some(2))
}

pub fn pretender() -> Value {
    document("parece-um.pdf", "application/pdf", PRETENDER, None)
}

/// Its declared name tries to leave the folder and to hide how it ends.
pub fn sheet() -> Value {
    document("../caixas\u{202e}vsc.csv", "text/csv", SHEET, None)
}

pub fn long_sheet() -> Value {
    document("caixas-de-muitos-anos.csv", "text/csv", &LONG_SHEET, None)
}

/// Only its name and type matter: the bytes are those of a sheet.
fn other(name: &str, mimetype: &str) -> Value {
    document(name, mimetype, SHEET, None)
}

/// Its type says PDF, and it would open as a program.
pub fn program() -> Value {
    other("fatura.pdf.exe", "application/pdf")
}

pub fn invitation() -> Value {
    other(
        "Convite do clube.docx",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    )
}

pub fn slides() -> Value {
    other(
        "Desfile dos balões.pptx",
        "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    )
}

pub fn archive() -> Value {
    other("Fotos da feira.zip", "application/zip")
}

/// A photo that goes as a file.
pub fn drawing() -> Value {
    document("Planta do farol.jpg", "image/jpeg", WIDE, None)
}

/// A video that goes as a file. It says neither its size nor its length.
pub fn film() -> Value {
    document("Passeio de balão.webm", "video/webm", NOTE, None)
}

/// Its first bytes are of a video of an iPhone, and nothing can play it.
pub fn broken_film() -> Value {
    document("balao-murcho.mov", "video/quicktime", BROKEN_FILM, None)
}

fn is(message: &Value, kind: &str) -> bool {
    message["contentType"] == kind && message["media"]["viewOnce"].is_null()
}

/// A link to a person, which comes with a preview.
const TO_SOMEONE: &str = "https://wa.me/12025550199?text=Oi";

/// The link preview, the location or the poll of a message, which also comes only with `include`.
fn card(message: &mut Value) {
    let page = "https://exemplo.invalid/caminho_com_sublinhado?x=1";
    if message["text"]
        .as_str()
        .is_some_and(|text| text.contains(page))
    {
        message["linkPreview"] = json!({
            "url": page,
            "title": "Feira de balões inventada",
            "description": "Três dias de balões, com oficina para crianças e um desfile que nunca houve.",
            "thumbnail": WIDE_THUMB.trim_end(),
        });
    } else if message["text"]
        .as_str()
        .is_some_and(|text| text.contains(TO_SOMEONE))
    {
        message["linkPreview"] = json!({ "url": TO_SOMEONE, "title": "Conversa inventada" });
    } else if message["contentType"] == "locationMessage" {
        message["location"] = json!({
            "latitude": -10.5, "longitude": 20.25,
            "name": "Praça dos Balões", "address": "Rua dos Exemplos, 100",
            "thumbnail": TALL_THUMB.trim_end(),
        });
    } else if message["contentType"] == "pollCreationMessageV3" {
        message["poll"] = json!({
            "question": "De que cor vai ser o balão?",
            "options": ["Azul", "Verde", "Amarelo com bolinhas"],
            "multiple": true,
        });
    }
}

/// What `include: ["media-preview"]` adds to a message.
pub fn preview(message: &mut Value) {
    if message["deletion"]["source"].is_null() {
        card(message);
    }
    // A sent one came with its own, or without.
    if message["media"]["sent"] == true {
        return;
    }
    if is(message, "imageMessage") {
        let wide = message["media"]["width"] == 1280;
        let thumbnail = if wide { WIDE_THUMB } else { TALL_THUMB };
        message["media"]["thumbnail"] = json!(thumbnail.trim_end());
    } else if is(message, "videoMessage") && message["media"]["width"] == 640 {
        message["media"]["thumbnail"] = json!(CLIP_THUMB.trim_end());
    } else if message["media"]["fileName"]
        .as_str()
        .is_some_and(|name| name.starts_with("relatorio"))
    {
        // The others come without one, as most do.
        message["media"]["thumbnail"] = json!(PAPER_THUMB.trim_end());
    } else if message["media"]["fileName"] == "parece-um.pdf" {
        // Base64 of words, not of an image.
        message["media"]["thumbnail"] = json!("bmFkYQ==");
    } else if is(message, "audioMessage") && message["media"]["voice"] == true {
        // Base64 of 63 levels from 0 to 59, which rise and fall.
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

/// The bytes behind a message.
fn bytes_of(message: &Value) -> Option<&'static [u8]> {
    [
        ("imageMessage", TALL),
        ("imageMessage", WIDE),
        ("stickerMessage", STICKER),
        ("audioMessage", VOICE),
        ("audioMessage", SHORT),
        ("audioMessage", SONG),
        ("audioMessage", BROKEN),
        ("videoMessage", CLIP),
        ("videoMessage", LOOP),
        ("videoMessage", LARGE.as_slice()),
        ("videoMessage", BROKEN_CLIP),
        ("ptvMessage", NOTE),
        ("documentMessage", WIDE),
        ("documentMessage", NOTE),
        ("documentMessage", BROKEN_FILM),
        ("documentMessage", PAPER),
        ("documentMessage", PRETENDER),
        ("documentMessage", SHEET),
        ("documentMessage", LONG_SHEET.as_slice()),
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
    pub(crate) fn bytes(&self, message: &Value) -> Option<&'static [u8]> {
        let sent = self
            .sent
            .iter()
            .find(|(id, _)| message["id"] == id.as_str());
        sent.map(|(_, bytes)| *bytes)
            .or_else(|| bytes_of(message))
            .or_else(|| stickers::by_size(message))
    }

    /// The stored message that a request names.
    pub(crate) fn wanted(&self, jid: &Value, id: &Value, own: &Value) -> Option<&Value> {
        let chat = self.chats.iter().find(|chat| *jid == chat.jid)?;
        let mut rows = chat.messages.iter();
        rows.find(|row| row["id"] == *id && row["fromMe"] == *own)
    }

    /// The first line of a streamed answer, or the `code` and `details.reason` of a refusal.
    pub fn download(&self, request: &Value) -> Result<Value, (&'static str, &'static str)> {
        if let Some(hash) = request["sticker"].as_str() {
            return self.brought(hash, request);
        }
        let none = ("PRECONDITION_FAILED", "no-media");
        let named = self.wanted(&request["jid"], &request["messageId"], &request["fromMe"]);
        let message = named.ok_or(none)?;
        if request["stream"] == "sound" {
            return self.sound_brought(self.sound_in(message), request);
        }
        if message["media"]["viewOnce"] == true {
            return Err(("PRECONDITION_FAILED", "view-once"));
        }
        self.bytes(message).ok_or(none)?;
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
        let sound = request["stream"] == "sound";
        if let Some(hash) = request["sticker"].as_str() {
            let sticker = stickers::by_hash(hash)?;
            let bytes = if sound {
                sticker.sound()?
            } else {
                sticker.bytes
            };
            return (request["command"] == "download").then_some(File {
                bytes,
                trouble: None,
            });
        }
        let message = self.wanted(&request["jid"], &request["messageId"], &request["fromMe"])?;
        (request["command"] == "download").then_some(File {
            bytes: if sound {
                self.sound_in(message)?
            } else {
                self.bytes(message)?
            },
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
    // A slow file takes about ten seconds, or less when it is small.
    for block in sent.chunks((bytes.len() / 40).max(16 * 1024)) {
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
