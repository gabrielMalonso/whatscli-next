//! One file of a message, or one sticker of the account, streamed by the runtime into memory: nothing is written to disk.
//! The framing is the CLI's (docs/internals/overview.md, "Media over the socket").

use std::path::Path;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::io::{AsyncBufRead, AsyncReadExt};
use tokio::time::Instant;

use crate::action::valid_hash;
use crate::protocol::{Fault, Response, prepare, read_line, send, within};

/// As the runtime's own limit for one file.
const MAX_FILE: usize = 64 * 1024 * 1024;
/// How often it says how much of a file is here.
const TELL_EVERY: Duration = Duration::from_millis(100);

#[derive(Clone, Debug, Deserialize)]
#[serde(untagged)]
pub enum MediaRequest {
    Message(MessageFile),
    Sticker(StickerFile),
}

/// Which message, and how the interface will show it.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MessageFile {
    jid: String,
    message_id: String,
    from_me: bool,
    #[serde(default)]
    participant: Option<String>,
    /// The phone may be asked for a file WhatsApp no longer has.
    #[serde(default)]
    reupload: bool,
    /// None for a file that the person saves: it can be of any type, and is not shown.
    #[serde(default)]
    show: Option<Show>,
    /// The sound of a sticker, in place of its picture.
    #[serde(default)]
    sound: bool,
}

/// A sticker by the SHA-256 of its file: a favorite one can be of no message.
#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct StickerFile {
    sticker: String,
    #[serde(default)]
    reupload: bool,
    show: Show,
    /// Its sound, in place of its picture.
    #[serde(default)]
    sound: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Show {
    Image,
    Audio,
    Video,
    Pdf,
    Text,
}

#[derive(Serialize)]
struct Download<'a> {
    command: &'static str,
    /// True, or which of the two files of a sticker.
    stream: Value,
    #[serde(flatten)]
    of: Of<'a>,
    /// Not of a sound, which the phone does not send again.
    #[serde(skip_serializing_if = "Option::is_none")]
    reupload: Option<bool>,
}

#[derive(Serialize)]
#[serde(untagged, rename_all_fields = "camelCase")]
enum Of<'a> {
    Message {
        jid: &'a str,
        message_id: &'a str,
        from_me: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        participant: Option<&'a str>,
    },
    Sticker {
        sticker: &'a str,
    },
}

/// A whole file, and its type as its own first bytes tell it.
#[derive(Debug, PartialEq, Eq)]
pub struct Media {
    /// None when it was not asked for to be shown.
    pub mimetype: Option<&'static str>,
    pub bytes: Vec<u8>,
}

/// Text has no first bytes of its own, so all of it is looked at: it has none of the characters that
/// browsers too take for a sign of something else, and what says that it is UTF-16 is so whole.
fn is_text(bytes: &[u8]) -> bool {
    let binary = |code: u16| matches!(code, 0..=8 | 0x0b | 0x0e..=0x1a | 0x1c..=0x1f);
    let read: fn([u8; 2]) -> u16 = match bytes {
        [0xff, 0xfe, ..] => u16::from_le_bytes,
        [0xfe, 0xff, ..] => u16::from_be_bytes,
        _ => return !bytes.iter().any(|byte| binary(u16::from(*byte))),
    };
    let (pairs, rest) = bytes.as_chunks::<2>();
    let whole = char::decode_utf16(pairs.iter().map(|pair| read(*pair))).all(|one| one.is_ok());
    whole && rest.is_empty() && !pairs.iter().any(|pair| binary(read(*pair)))
}

/// The only types the interface shows. What the sender declared decides nothing.
pub fn type_of(show: Show, bytes: &[u8]) -> Option<&'static str> {
    let at = |from: usize, mark: &[u8]| bytes.get(from..from + mark.len()) == Some(mark);
    match show {
        Show::Image if at(0, b"\xff\xd8\xff") => Some("image/jpeg"),
        Show::Image if at(0, b"\x89PNG\r\n\x1a\n") => Some("image/png"),
        Show::Image if at(0, b"RIFF") && at(8, b"WEBP") => Some("image/webp"),
        Show::Image if at(0, b"GIF8") => Some("image/gif"),
        Show::Audio if at(0, b"OggS") => Some("audio/ogg"),
        Show::Audio if at(4, b"ftyp") => Some("audio/mp4"),
        Show::Audio if at(0, b"ID3") => Some("audio/mpeg"),
        Show::Video if at(4, b"ftypqt  ") => Some("video/quicktime"),
        Show::Video if at(4, b"ftyp") => Some("video/mp4"),
        Show::Video if at(0, b"\x1a\x45\xdf\xa3") => Some("video/webm"),
        Show::Pdf if at(0, b"%PDF-") => Some("application/pdf"),
        Show::Text if is_text(bytes) => Some("text/plain"),
        // An MPEG frame: layer 3 is MP3, and "layer 0" is AAC without a container.
        Show::Audio if bytes.first() == Some(&0xff) => match bytes.get(1)? & 0xf6 {
            0xf2 => Some("audio/mpeg"),
            0xf0 => Some("audio/aac"),
            _ => None,
        },
        _ => None,
    }
}

/// Brings one file. `wait` is for each part of it, and once more for the phone.
/// `arrived` hears how many bytes are here, now and then. Dropping this closes the connection,
/// which is how the runtime learns to stop.
pub async fn fetch(
    socket: &Path,
    request: &MediaRequest,
    expect: &str,
    pid: Option<u64>,
    wait: Duration,
    arrived: impl Fn(usize),
) -> Result<Media, Fault> {
    let (of, reupload, show, sound) = match request {
        MediaRequest::Message(file) => (
            Of::Message {
                jid: &file.jid,
                message_id: &file.message_id,
                from_me: file.from_me,
                participant: file.participant.as_deref(),
            },
            file.reupload,
            file.show,
            file.sound,
        ),
        MediaRequest::Sticker(file) if valid_hash(&file.sticker) => (
            Of::Sticker {
                sticker: &file.sticker,
            },
            file.reupload,
            Some(file.show),
            file.sound,
        ),
        MediaRequest::Sticker(_) => return Err(Fault::NotAllowed),
    };
    if sound && (reupload || show != Some(Show::Audio)) {
        return Err(Fault::NotAllowed);
    }
    let command = Download {
        command: "download",
        stream: if sound { json!("sound") } else { json!(true) },
        of,
        reupload: (!sound).then_some(reupload),
    };
    let (id, mut stream) = send(prepare(socket, &command, Some(expect)).await?).await?;
    let first = if reupload { wait * 2 } else { wait };
    let header = within(first, answer(&mut stream, &id)).await?;
    if header.pid != pid {
        return Err(Fault::Restarted);
    }
    let mut bytes = Vec::new();
    let mut told = Instant::now();
    while within(wait, block(&mut stream, &mut bytes)).await? {
        if told.elapsed() >= TELL_EVERY {
            told = Instant::now();
            arrived(bytes.len());
        }
    }
    // Only this line says that the file is whole and is the one that was sent.
    within(wait, answer(&mut stream, &id)).await?;
    let mimetype = match show {
        Some(show) => Some(type_of(show, &bytes).ok_or(Fault::MediaType)?),
        None => None,
    };
    Ok(Media { mimetype, bytes })
}

async fn answer(stream: &mut (impl AsyncBufRead + Unpin), id: &str) -> Result<Response, Fault> {
    let response = read_line(stream, id).await?;
    if response.ok {
        return Ok(response);
    }
    Err(match (response.reason(), response.code.as_deref()) {
        (Some("media-expired"), _) => Fault::MediaExpired,
        (Some("media-unavailable" | "sticker-not-kept" | "no-sound"), _) => Fault::MediaGone,
        (Some("media-reupload-timeout"), _) => Fault::MediaLate,
        (Some("too-many-media-streams"), _) => Fault::MediaBusy,
        (Some("view-once"), _) => Fault::ViewOnce,
        // The request is right, so this runtime cannot stream yet.
        (None, Some("INVALID_ARGUMENT")) => Fault::MediaOutdated,
        _ => response.fault(),
    })
}

/// Adds one block to the file. False at the empty one, which ends it.
async fn block(
    stream: &mut (impl AsyncBufRead + Unpin),
    bytes: &mut Vec<u8>,
) -> Result<bool, Fault> {
    let length = stream.read_u32().await.map_err(|_| Fault::Closed)? as usize;
    if length > MAX_FILE - bytes.len() {
        return Err(Fault::Protocol);
    }
    let read = stream
        .take(length as u64)
        .read_to_end(bytes)
        .await
        .map_err(|_| Fault::Closed)?;
    if read < length {
        return Err(Fault::Closed);
    }
    Ok(length > 0)
}

#[cfg(test)]
mod tests {
    use super::{Show, type_of};

    #[test]
    fn a_file_is_only_what_its_own_bytes_say() {
        let webp = b"RIFF\x10\0\0\0WEBPVP8 ";
        assert_eq!(type_of(Show::Image, webp), Some("image/webp"));
        assert_eq!(
            type_of(Show::Image, b"\xff\xd8\xff\xe0"),
            Some("image/jpeg")
        );
        assert_eq!(type_of(Show::Audio, b"OggS\0"), Some("audio/ogg"));
        assert_eq!(
            type_of(Show::Audio, b"\0\0\0\x20ftypM4A "),
            Some("audio/mp4")
        );
        assert_eq!(type_of(Show::Audio, b"\xff\xfb\x90"), Some("audio/mpeg"));
        assert_eq!(type_of(Show::Audio, b"\xff\xf1\x50"), Some("audio/aac"));
        let mp4 = b"\0\0\0\x20ftypisom";
        assert_eq!(type_of(Show::Video, mp4), Some("video/mp4"));
        let mov = b"\0\0\0\x14ftypqt  ";
        assert_eq!(type_of(Show::Video, mov), Some("video/quicktime"));
        let webm = b"\x1a\x45\xdf\xa3\x01";
        assert_eq!(type_of(Show::Video, webm), Some("video/webm"));
        for other in [
            &b"<svg xmlns='http://www.w3.org/2000/svg'/>"[..],
            b"<!doctype html><script>",
            b"RIFF\x10\0\0\0WAVE",
            b"\xff",
            b"",
        ] {
            assert_eq!(type_of(Show::Image, other), None);
            assert_eq!(type_of(Show::Audio, other), None);
            assert_eq!(type_of(Show::Video, other), None);
            assert_eq!(type_of(Show::Pdf, other), None);
        }
        // Nor is one kind shown as the other.
        assert_eq!(type_of(Show::Image, b"OggS\0"), None);
        assert_eq!(type_of(Show::Audio, webp), None);
        let pdf = b"%PDF-1.7";
        assert_eq!(type_of(Show::Pdf, pdf), Some("application/pdf"));
        assert_eq!(type_of(Show::Image, pdf), None);
        assert_eq!(type_of(Show::Video, pdf), None);
    }

    #[test]
    fn a_text_has_nothing_that_is_not_one() {
        let text = Some("text/plain");
        for whole in [
            &b""[..],
            "maçã;1
🎈	2
"
            .as_bytes(),
            b"\xef\xbb\xbfa",
            // Windows-1252.
            b"ma\xe7\xe3 \x80",
            b"\xff\xfea\0\xe7\0",
            b"\xfe\xff\0a\0\xe7",
            // Letters for the page, whatever they would say elsewhere.
            b"<!doctype html><script>",
        ] {
            assert_eq!(type_of(Show::Text, whole), text, "{whole:?}");
        }
        for other in [
            &b"a\0b"[..],
            b"\x7fELF\x02\x01\x01",
            b"\x89PNG\r\n\x1a\n",
            b"PK\x03\x04",
            b"\xff\xd8\xff\xe0\0\x10JFIF",
            b"text, and at its end \x08",
            // UTF-16 with half a letter, half a pair, a NUL, and UTF-32.
            b"\xff\xfea\0b",
            b"\xff\xfe\x3d\xd8",
            b"\xfe\xff\0\0",
            b"\xff\xfe\0\0a\0\0\0",
        ] {
            assert_eq!(type_of(Show::Text, other), None, "{other:?}");
        }
        // Asked for as anything else, a text is nothing.
        for show in [Show::Image, Show::Audio, Show::Video, Show::Pdf] {
            assert_eq!(type_of(show, b"fruta;caixas\n"), None);
        }
    }
}
