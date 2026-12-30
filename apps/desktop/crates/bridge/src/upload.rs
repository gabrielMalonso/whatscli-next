//! One file that the owner sends. The file is checked here before any socket is touched, goes to
//! the runtime in blocks, and stays in memory only. It is asked once: when nobody knows what came
//! of it, it is not asked again. The framing is the CLI's `send-media`.

use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use tokio::io::{AsyncWriteExt, BufReader};
use tokio::net::UnixStream;
use tokio::time::{Instant, timeout};

use crate::action::{Failed, Selector, Sent, Words, valid_chat, valid_key};
use crate::protocol::{Answer, Fault, Ready, Response, read_bytes, read_line, send, within};

/// The runtime's own limits.
const MAX_FILE: usize = 64 * 1024 * 1024;
/// The one type of a voice message, exactly as the runtime takes it.
const VOICE: &str = "audio/ogg; codecs=opus";
/// Base64 of its 64 bars.
const WAVEFORM: usize = 88;
/// Base64 of 32 KiB.
const MAX_THUMBNAIL: usize = 43_692;
const MAX_NAME: usize = 255;
const MAX_SIDE: u32 = 65_535;
const BLOCK: usize = 64 * 1024;
/// How often it says how much of the file has left.
const TELL_EVERY: Duration = Duration::from_millis(100);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Image,
    Video,
    Audio,
    Document,
}

/// What the interface says about the file. Its bytes say the rest.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Description {
    key: String,
    jid: String,
    kind: Kind,
    /// Of a document, only for the runtime to pass on: nothing here opens it.
    #[serde(default, skip_serializing)]
    mimetype: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    file_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    caption: Option<Words>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    quote: Option<Selector>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    thumbnail: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    width: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    height: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    seconds: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    gif: Option<bool>,
    /// Recorded here, with its waveform. Any other audio goes as a sound file.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    voice: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    waveform: Option<String>,
}

impl Description {
    /// Refuses what the interface should never ask.
    fn valid(&self) -> bool {
        let seen = matches!(self.kind, Kind::Image | Kind::Video);
        let document = self.kind == Kind::Document;
        let caption = self.caption.as_ref();
        valid_key(&self.key)
            && valid_chat(&self.jid)
            && self.file_name.is_some() == document
            && self.file_name.as_deref().is_none_or(valid_name)
            && (document || self.mimetype.is_none())
            && caption.is_none_or(|text| self.kind != Kind::Audio && text.valid(&self.jid))
            && self.quote.as_ref().is_none_or(Selector::valid)
            && self.thumbnail.as_ref().is_none_or(|base64| {
                // As every JPEG begins.
                seen && base64.starts_with("/9j/")
                    && base64.len() <= MAX_THUMBNAIL
                    && is_base64(base64)
            })
            && self.width.is_some() == self.height.is_some()
            && (seen || self.width.is_none())
            && [self.width, self.height]
                .into_iter()
                .flatten()
                .all(|side| (1..=MAX_SIDE).contains(&side))
            && (self.seconds.is_none() || matches!(self.kind, Kind::Video | Kind::Audio))
            && self.gif.is_none_or(|gif| gif && self.kind == Kind::Video)
            && self.voice.is_some() == self.waveform.is_some()
            && self
                .voice
                .is_none_or(|voice| voice && self.kind == Kind::Audio && self.seconds.is_some())
            && self
                .waveform
                .as_ref()
                .is_none_or(|bars| bars.len() == WAVEFORM && is_base64(bars))
    }
}

fn is_base64(text: &str) -> bool {
    text.bytes()
        .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'+' | b'/' | b'='))
}

/// Ogg with Opus and one channel, as its first page says (RFC 7845). The runtime takes no other
/// as a voice message.
fn is_voice(bytes: &[u8]) -> bool {
    bytes.starts_with(b"OggS")
        && bytes.get(28..36) == Some(b"OpusHead")
        && bytes.get(37) == Some(&1)
}

/// Only a name: the runtime and whoever receives it must not find a folder in it.
fn valid_name(name: &str) -> bool {
    !name.trim().is_empty()
        && name.len() <= MAX_NAME
        && !name
            .chars()
            .any(|character| character.is_control() || matches!(character, '/' | '\\'))
}

/// The type that the first bytes prove. None when the file cannot go as that kind.
fn type_of(kind: Kind, bytes: &[u8]) -> Option<&'static str> {
    let at = |from: usize, mark: &[u8]| bytes.get(from..from + mark.len()) == Some(mark);
    // The same box begins a photo of an iPhone and a film of QuickTime, which are not MP4.
    let brand = bytes.get(8..12).filter(|_| at(4, b"ftyp"));
    let mp4 = brand.is_some_and(|brand| {
        matches!(
            brand,
            b"isom"
                | b"iso2"
                | b"iso4"
                | b"iso5"
                | b"iso6"
                | b"mp41"
                | b"mp42"
                | b"avc1"
                | b"M4V "
                | b"M4A "
                | b"M4B "
                | b"MSNV"
                | b"dash"
        )
    });
    match kind {
        Kind::Image if at(0, b"\xff\xd8\xff") => Some("image/jpeg"),
        Kind::Image if at(0, b"\x89PNG\r\n\x1a\n") => Some("image/png"),
        Kind::Video if mp4 => Some("video/mp4"),
        Kind::Audio if mp4 => Some("audio/mp4"),
        Kind::Audio if at(0, b"OggS") => Some("audio/ogg"),
        Kind::Audio if at(0, b"#!AMR") => Some("audio/amr"),
        Kind::Audio if at(0, b"ID3") => Some("audio/mpeg"),
        Kind::Audio if bytes.first() == Some(&0xff) => match bytes.get(1)? & 0xf6 {
            0xf2 => Some("audio/mpeg"),
            0xf0 => Some("audio/aac"),
            _ => None,
        },
        _ => None,
    }
}

/// As the system told the interface, if it looks like a type at all.
fn document_type(declared: Option<&str>) -> &str {
    let part = |text: &str| {
        !text.is_empty()
            && text
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"_.+-".contains(&byte))
    };
    declared
        .filter(|text| text.len() <= 100)
        .filter(|text| {
            text.split_once('/')
                .is_some_and(|(kind, name)| part(kind) && part(name))
        })
        .unwrap_or("application/octet-stream")
}

#[derive(Serialize)]
struct Command<'a> {
    command: &'static str,
    #[serde(flatten)]
    description: &'a Description,
    mime: &'a str,
    bytes: usize,
    sha256: &'a str,
}

/// A file that was checked, and can be asked for once.
pub struct Upload {
    description: Description,
    mime: String,
    sha256: String,
    bytes: Vec<u8>,
}

/// How far a file is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Progress {
    /// So many bytes left for the runtime.
    Left(usize),
    /// All of them. From here on it can no longer be cancelled.
    Whole,
    /// WhatsApp has the file, and the message goes now.
    Uploaded,
}

/// What the runtime said once the file was offered.
pub enum Offered {
    /// Every byte left, but not the end that makes the runtime act.
    Held(BufReader<UnixStream>, String),
    /// It already knew the key, and says what came of it.
    Known(Answer),
}

/// A line that says how it goes. The last line has none.
#[derive(Deserialize)]
struct Phase {
    id: String,
    phase: String,
}

/// Proof that the message did not leave, in the record of a request.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Record {
    #[serde(default)]
    not_sent: Option<String>,
}

impl Upload {
    /// Reads the whole file to know its hash, so it takes a while for a large one.
    pub fn new(request: Value, bytes: Vec<u8>) -> Result<Self, Fault> {
        let description: Description =
            serde_json::from_value(request).map_err(|_| Fault::NotAllowed)?;
        if !description.valid() {
            return Err(Fault::NotAllowed);
        }
        if bytes.is_empty() || bytes.len() > MAX_FILE {
            return Err(Fault::SendSize);
        }
        let mime = match description.kind {
            Kind::Document => document_type(description.mimetype.as_deref()),
            _ if description.voice.is_some() => {
                is_voice(&bytes).then_some(VOICE).ok_or(Fault::SendType)?
            }
            kind => type_of(kind, &bytes).ok_or(Fault::SendType)?,
        };
        Ok(Self {
            mime: mime.to_owned(),
            sha256: hex(&Sha256::digest(&bytes)),
            description,
            bytes,
        })
    }

    pub fn command(&self) -> impl Serialize {
        Command {
            command: "send-media",
            description: &self.description,
            mime: &self.mime,
            bytes: self.bytes.len(),
            sha256: &self.sha256,
        }
    }

    /// The runtime can know files and not mentions, and refuses both the same way.
    fn mentions(&self) -> bool {
        let caption = self.description.caption.as_ref();
        caption.is_some_and(Words::mentions)
    }

    /// Everything but the end of the file, so any failure proves that nothing was sent, and
    /// dropping this cancels it. `wait` is for each step of the runtime.
    pub async fn offer(
        &self,
        ready: Ready,
        wait: Duration,
        tell: &impl Fn(Progress),
    ) -> Result<Offered, Failed> {
        let (id, mut stream) = send(ready).await.map_err(Failed::unsent)?;
        let first = within(wait, read_line(&mut stream, &id)).await;
        let first = first.map_err(Failed::unsent)?;
        if !first.ok {
            return Err(match refused(&first) {
                Failed {
                    fault: Fault::SendOutdated,
                    ..
                } if self.mentions() => Failed::unsent(Fault::MentionsOutdated),
                failed => failed,
            });
        }
        if !first.ready {
            return settled(first.into()).map(Offered::Known);
        }
        // An older runtime does not know `voice` and would send a sound file. Leaving before the
        // bytes sends nothing.
        if self.description.voice.is_some() && !first.voice {
            return Err(Failed::unsent(Fault::VoiceOutdated));
        }
        let mut told = Instant::now();
        let mut left = 0;
        for block in self.bytes.chunks(BLOCK) {
            let write = async {
                stream.write_u32(block.len() as u32).await?;
                stream.write_all(block).await
            };
            match timeout(wait, write).await {
                Ok(Ok(())) => {}
                Err(_) => return Err(Failed::unsent(Fault::Timeout)),
                // It hung up, perhaps after saying why.
                Ok(Err(_)) => {
                    return Err(match within(wait, read_line(&mut stream, &id)).await {
                        Ok(last) if !last.ok => Failed {
                            sent: Sent::No,
                            ..refused(&last)
                        },
                        _ => Failed::unsent(Fault::Closed),
                    });
                }
            }
            left += block.len();
            if told.elapsed() >= TELL_EVERY {
                told = Instant::now();
                tell(Progress::Left(left));
            }
        }
        Ok(Offered::Held(stream, id))
    }
}

/// Says that the file is whole, and waits for what comes of it. From here on, only the runtime
/// can say that nothing was sent. `wait` is for each silence: WhatsApp can take minutes.
pub async fn finish(
    mut stream: BufReader<UnixStream>,
    id: &str,
    wait: Duration,
    tell: &impl Fn(Progress),
) -> Result<Answer, Failed> {
    tell(Progress::Whole);
    // If this fails, the runtime may still have said why.
    let _ = timeout(wait, stream.write_u32(0)).await;
    let mut recorded = false;
    loop {
        let line = within(wait, read_bytes(&mut stream)).await;
        let line = line.map_err(Failed::unknown)?;
        if let Ok(Phase { id: other, phase }) = serde_json::from_slice(&line) {
            if other != id {
                return Err(Failed::unknown(Fault::Protocol));
            }
            recorded |= phase == "recorded";
            if phase == "uploaded" {
                tell(Progress::Uploaded);
            }
            continue;
        }
        let last = Response::parse(&line, id).map_err(Failed::unknown)?;
        if !last.ok {
            let failed = refused(&last);
            return Err(if recorded {
                Failed::unknown(failed.fault)
            } else {
                failed
            });
        }
        return settled(last.into());
    }
}

/// What came of it, unless the record proves that the message did not leave.
pub(crate) fn settled(answer: Answer) -> Result<Answer, Failed> {
    let record: Option<Record> = serde_json::from_str(answer.data.get()).unwrap_or(None);
    match record.and_then(|record| record.not_sent).as_deref() {
        Some("upload-failed") => Err(Failed::unsent(Fault::NotUploaded)),
        Some("connection-lost") => Err(Failed::unsent(Fault::NotWritten)),
        Some("contact-changed") => Err(Failed::contact("contact-changed")),
        Some("contacts-busy") => Err(Failed::contact("contacts-busy")),
        _ => Ok(answer),
    }
}

fn refused(response: &Response) -> Failed {
    match (response.code.as_deref(), response.reason()) {
        // The request is right, so this runtime does not know the command yet.
        (Some("INVALID_ARGUMENT"), None) => Failed::unsent(Fault::SendOutdated),
        // The key did something else, and this does not say what.
        (code @ Some("KEY_CONFLICT"), reason) => Failed {
            sent: Sent::Unknown,
            ..Failed::refused(code, reason)
        },
        (code, reason) => Failed::refused(code, reason),
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

#[cfg(test)]
mod tests {
    use super::{Kind, document_type, type_of};

    #[test]
    fn a_file_goes_only_as_what_its_own_bytes_say() {
        let image = |bytes: &[u8]| type_of(Kind::Image, bytes);
        assert_eq!(image(b"\xff\xd8\xff\xe0"), Some("image/jpeg"));
        assert_eq!(image(b"\x89PNG\r\n\x1a\n"), Some("image/png"));
        let video = |bytes: &[u8]| type_of(Kind::Video, bytes);
        assert_eq!(video(b"\0\0\0\x20ftypisom"), Some("video/mp4"));
        // A photo of an iPhone, a film of QuickTime and a page.
        for other in [
            &b"\0\0\0\x20ftypheic"[..],
            b"\0\0\0\x14ftypqt  ",
            b"<!doctype html>",
            b"",
        ] {
            assert_eq!(image(other), None);
            assert_eq!(video(other), None);
            assert_eq!(type_of(Kind::Audio, other), None);
        }
        assert_eq!(type_of(Kind::Audio, b"OggS\0"), Some("audio/ogg"));
        assert_eq!(type_of(Kind::Audio, b"\xff\xfb\x90"), Some("audio/mpeg"));
    }

    #[test]
    fn a_strange_type_of_a_document_is_not_passed_on() {
        assert_eq!(document_type(Some("application/pdf")), "application/pdf");
        for strange in [
            None,
            Some(""),
            Some("pdf"),
            Some("a/b; c=\"d\""),
            Some("a/\n"),
            // The runtime takes fewer signs than a type can have.
            Some("application/a&b"),
        ] {
            assert_eq!(document_type(strange), "application/octet-stream");
        }
    }
}
