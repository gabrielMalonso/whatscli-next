//! The words of one voice message, from Groq (api.groq.com). Runs only for a click of the person.
//! What leaves this computer is the audio, the model and the language: no name, number, chat or
//! identifier. The key is in a file of its own that only this code reads.

use std::fs;
use std::io;
use std::path::PathBuf;
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;
use ureq::Agent;
use ureq::tls::{RootCerts, TlsConfig, TlsProvider};
use ureq::unversioned::multipart::{self, Form};

use crate::private::{self, Unread};
use crate::saved;

/// The only address outside the runtimes that the app ever talks to.
const GROQ: &str = "https://api.groq.com/openai/v1/audio/transcriptions";
const MODEL: &str = "whisper-large-v3-turbo";
const LANGUAGE: &str = "pt";
/// What Groq takes in a request of a free account.
const MAX_AUDIO: usize = 25_000_000;
/// For the longest audio, whose parts come with much that is not used here.
const MAX_ANSWER: u64 = 4 * 1024 * 1024;
/// From the first byte to the last, the audio and the answer included.
const WAIT: Duration = Duration::from_secs(120);
const MAX_KEY: usize = 512;

/// Why there are no words. It never carries what Groq said, nor anything of the key.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Untold {
    KeyMissing,
    KeyUnsafe,
    KeyInvalid,
    KeyNotKept,
    KeyRefused,
    Format,
    TooLarge,
    TooMany,
    Unreachable,
    Late,
    Refused,
    Answer,
}

impl Untold {
    pub fn code(self) -> &'static str {
        match self {
            Self::KeyMissing => "GROQ_KEY_MISSING",
            Self::KeyUnsafe => "GROQ_KEY_UNSAFE",
            Self::KeyInvalid => "GROQ_KEY_INVALID",
            Self::KeyNotKept => "GROQ_KEY_NOT_KEPT",
            Self::KeyRefused => "GROQ_KEY_REFUSED",
            Self::Format => "GROQ_FORMAT",
            Self::TooLarge => "GROQ_TOO_LARGE",
            Self::TooMany => "GROQ_TOO_MANY",
            Self::Unreachable => "GROQ_UNREACHABLE",
            Self::Late => "GROQ_LATE",
            Self::Refused => "GROQ_REFUSED",
            Self::Answer => "GROQ_ANSWER",
        }
    }

    pub fn message(self) -> &'static str {
        match self {
            Self::KeyMissing => "Falta a chave da Groq.",
            Self::KeyUnsafe => "Outros podem abrir o arquivo da chave. Guarde a chave de novo.",
            Self::KeyInvalid => "Isso não parece uma chave da Groq.",
            Self::KeyNotKept => "Não foi possível mudar o arquivo da chave.",
            Self::KeyRefused => "A Groq não aceitou a chave.",
            Self::Format => "A Groq não aceita este tipo de áudio.",
            Self::TooLarge => "Este áudio é grande demais.",
            Self::TooMany => "Muitos pedidos. Espere um pouco.",
            Self::Unreachable => "Não foi possível falar com a Groq.",
            Self::Late => "A Groq demorou demais.",
            Self::Refused => "A Groq recusou o pedido.",
            Self::Answer => "A Groq respondeu algo inesperado.",
        }
    }
}

/// What was said, and when: in seconds of the audio.
#[derive(Debug, PartialEq, Serialize)]
pub struct Words {
    pub text: String,
    /// The same text, in order. Empty when Groq gave no times that make sense.
    pub parts: Vec<Part>,
}

#[derive(Debug, PartialEq, Serialize)]
pub struct Part {
    pub text: String,
    pub start: f64,
}

pub struct Transcriber {
    key: PathBuf,
    address: String,
    agent: Agent,
}

/// `only_https` is false only in the tests, whose Groq is on this computer.
pub(crate) fn agent(only_https: bool, wait: Duration) -> Agent {
    let tls = TlsConfig::builder()
        .provider(TlsProvider::NativeTls)
        .root_certs(RootCerts::PlatformVerifier)
        .build();
    Agent::config_builder()
        .https_only(only_https)
        .tls_config(tls)
        // A redirect would take the audio to another address.
        .max_redirects(0)
        // Otherwise HTTPS_PROXY and the like would choose, without a word, where it goes through.
        .proxy(None)
        .timeout_global(Some(wait))
        .http_status_as_error(false)
        .build()
        .into()
}

impl Transcriber {
    /// `key` is the file of the key, which may not exist yet.
    pub fn new(key: PathBuf) -> Self {
        Self {
            key,
            address: GROQ.to_owned(),
            agent: agent(true, WAIT),
        }
    }

    /// Keeps the key in its file, readable only by this user, in place of the one before.
    pub fn keep_key(&self, key: &str) -> Result<(), Untold> {
        let key = key.trim();
        if key.is_empty() || key.len() > MAX_KEY || !key.bytes().all(|byte| byte.is_ascii_graphic())
        {
            return Err(Untold::KeyInvalid);
        }
        saved::write_private(&self.key, key.as_bytes()).map_err(|_| Untold::KeyNotKept)
    }

    pub fn forget_key(&self) -> Result<(), Untold> {
        match fs::remove_file(&self.key) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => Err(Untold::KeyNotKept),
            _ => Ok(()),
        }
    }

    fn read_key(&self) -> Result<String, Untold> {
        let key = private::read(&self.key, MAX_KEY as u64).map_err(|why| match why {
            Unread::Missing => Untold::KeyMissing,
            _ => Untold::KeyUnsafe,
        })?;
        // An editor ends a file with a line break.
        Ok(key.trim().to_owned())
    }

    /// Whether asking makes sense at all, before the audio is brought.
    pub fn check_key(&self) -> Result<(), Untold> {
        self.read_key().map(drop)
    }

    /// Whether there is a key. Says nothing else of it.
    pub fn has_key(&self) -> Result<bool, Untold> {
        match self.check_key() {
            Err(Untold::KeyMissing) => Ok(false),
            Err(why) => Err(why),
            Ok(()) => Ok(true),
        }
    }

    /// Sends the audio and waits for its words, so it needs a thread of its own. `mimetype` is
    /// what the first bytes of the audio say.
    pub fn words(&self, audio: &[u8], mimetype: &'static str) -> Result<Words, Untold> {
        if audio.len() > MAX_AUDIO {
            return Err(Untold::TooLarge);
        }
        // Groq tells the format from the end of this name, which says nothing else.
        let name = match mimetype {
            "audio/ogg" => "audio.ogg",
            "audio/mp4" => "audio.m4a",
            "audio/mpeg" => "audio.mp3",
            _ => return Err(Untold::Format),
        };
        let key = self.read_key()?;
        let file = multipart::Part::bytes(audio)
            .file_name(name)
            .mime_str(mimetype)
            .map_err(|_| Untold::Refused)?;
        let form = Form::new()
            .text("model", MODEL)
            .text("language", LANGUAGE)
            // With the time of each part, which takes no longer. That of each word would.
            .text("response_format", "verbose_json")
            .part("file", file);
        let mut answer = self
            .agent
            .post(&self.address)
            .header("authorization", format!("Bearer {key}"))
            .send(form)
            .map_err(|error| untold(&error))?;
        match answer.status().as_u16() {
            200 => {}
            401 => return Err(Untold::KeyRefused),
            413 => return Err(Untold::TooLarge),
            429 => return Err(Untold::TooMany),
            500.. => return Err(Untold::Unreachable),
            _ => return Err(Untold::Refused),
        }
        let body = answer
            .body_mut()
            .with_config()
            .limit(MAX_ANSWER)
            .read_to_vec()
            .map_err(|error| untold(&error))?;
        let body: Value = serde_json::from_slice(&body).map_err(|_| Untold::Answer)?;
        let text = body.get("text").and_then(Value::as_str);
        let text = text.ok_or(Untold::Answer)?.trim().to_owned();
        let parts = parts_of(&body, &text).unwrap_or_default();
        Ok(Words { text, parts })
    }
}

/// None unless each part has its time, not before that of the last, and together they say the text.
fn parts_of(body: &Value, text: &str) -> Option<Vec<Part>> {
    let mut parts: Vec<Part> = Vec::new();
    for segment in body.get("segments")?.as_array()? {
        let said = segment.get("text")?.as_str()?.trim();
        let start = segment.get("start")?.as_f64()?;
        if said.is_empty() {
            continue;
        }
        if start < parts.last().map_or(0.0, |last| last.start) {
            return None;
        }
        parts.push(Part {
            text: said.to_owned(),
            start,
        });
    }
    let said = parts.iter().flat_map(|part| part.text.split_whitespace());
    let same = said
        .flat_map(str::chars)
        .eq(text.split_whitespace().flat_map(str::chars));
    same.then_some(parts)
}

fn untold(error: &ureq::Error) -> Untold {
    match error {
        ureq::Error::Timeout(_) => Untold::Late,
        ureq::Error::BodyExceedsLimit(_) => Untold::Answer,
        _ => Untold::Unreachable,
    }
}

#[cfg(test)]
mod tests {
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::os::unix::fs::PermissionsExt;
    use std::process::Command;
    use std::thread::{self, JoinHandle};
    use std::time::Instant;

    use super::*;
    use crate::private::TemporaryDirectory;

    const KEY: &str = "gsk_fictional";
    const AUDIO: &[u8] = b"OggS\0 fictional voice";

    /// A Groq on this computer that hears one request and gives one answer. None hangs up.
    fn groq(answer: Option<String>) -> (String, JoinHandle<Vec<u8>>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = format!("http://{}/", listener.local_addr().unwrap());
        let heard = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut request = Vec::new();
            let mut part = [0; 4096];
            // The form ends with its boundary and two hyphens.
            while !request.ends_with(b"--\r\n") {
                let length = stream.read(&mut part).unwrap();
                assert!(length > 0);
                request.extend_from_slice(&part[..length]);
            }
            if let Some(answer) = answer {
                stream.write_all(answer.as_bytes()).unwrap();
            }
            request
        });
        (address, heard)
    }

    fn http(status: &str, body: &str) -> Option<String> {
        let length = body.len();
        Some(format!(
            "HTTP/1.1 {status}\r\ncontent-length: {length}\r\nconnection: close\r\n\r\n{body}"
        ))
    }

    fn told_by(address: String, wait: Duration) -> (TemporaryDirectory, Transcriber) {
        let folder = TemporaryDirectory::new().unwrap();
        let transcriber = Transcriber {
            key: folder.path().join("groq.key"),
            address,
            agent: agent(false, wait),
        };
        transcriber.keep_key(KEY).unwrap();
        (folder, transcriber)
    }

    fn ask(answer: Option<String>) -> (Result<Words, Untold>, String) {
        let (address, heard) = groq(answer);
        let (_folder, transcriber) = told_by(address, Duration::from_secs(10));
        let words = transcriber.words(AUDIO, "audio/ogg");
        (words, String::from_utf8(heard.join().unwrap()).unwrap())
    }

    #[test]
    fn only_the_audio_the_model_and_the_language_leave() {
        let (words, request) = ask(http("200 OK", r#"{"text":" Olá, tudo bem? ","x":1}"#));
        let words = words.unwrap();
        assert_eq!(words.text, "Olá, tudo bem?");
        assert!(words.parts.is_empty());
        let (head, body) = request.split_once("\r\n\r\n").unwrap();
        let mut headers: Vec<_> = head
            .lines()
            .skip(1)
            .map(|line| line.split_once(": ").unwrap().0.to_lowercase())
            .collect();
        headers.sort();
        assert_eq!(
            headers,
            [
                "accept",
                "authorization",
                "content-length",
                "content-type",
                "host",
                "user-agent"
            ]
        );
        assert!(head.contains(&format!("Bearer {KEY}")));
        assert!(!body.contains(KEY));
        let names: Vec<_> = body
            .split("name=\"")
            .skip(1)
            .map(|rest| rest.split_once('"').unwrap().0)
            .collect();
        // The last one is the name of the file.
        assert_eq!(
            names,
            ["model", "language", "response_format", "file", "audio.ogg"]
        );
        for value in [MODEL, "\r\npt\r\n", "OggS\0 fictional voice"] {
            assert!(body.contains(value), "{value}");
        }
    }

    #[test]
    fn the_parts_have_their_time_or_there_are_none() {
        let parts = |segments: &str| {
            let body = format!(r#"{{"text":" Oi! Tudo bem?","segments":{segments}}}"#);
            ask(http("200 OK", &body)).0.unwrap().parts
        };
        let part = |text: &str, start| Part {
            text: text.to_owned(),
            start,
        };
        assert_eq!(
            parts(
                r#"[{"text":" Oi!","start":0,"end":1.5,"tokens":[1]},{"text":" Tudo bem?","start":1.5}]"#
            ),
            [part("Oi!", 0.0), part("Tudo bem?", 1.5)]
        );
        for wrong in [
            "7",
            "[]",
            r#"[{"text":"Oi!","start":0},{"text":"Tudo bem?"}]"#,
            r#"[{"text":"Oi!","start":2},{"text":"Tudo bem?","start":1}]"#,
            // Something is missing.
            r#"[{"text":"Oi!","start":0}]"#,
        ] {
            assert!(parts(wrong).is_empty(), "{wrong}");
        }
    }

    #[test]
    fn a_failure_says_why() {
        let moved = "HTTP/1.1 307 Moved\r\nlocation: http://127.0.0.1:9/\r\ncontent-length: 0\r\nconnection: close\r\n\r\n";
        for (answer, why) in [
            (http("401 Unauthorized", "{}"), Untold::KeyRefused),
            (http("403 Forbidden", "{}"), Untold::Refused),
            (http("400 Bad Request", "{}"), Untold::Refused),
            (http("413 Too Large", "{}"), Untold::TooLarge),
            (http("429 Too Many Requests", "{}"), Untold::TooMany),
            (http("503 Unavailable", "{}"), Untold::Unreachable),
            (http("200 OK", "<html>"), Untold::Answer),
            (http("200 OK", r#"{"text":7}"#), Untold::Answer),
            (
                http("200 OK", &" ".repeat(MAX_ANSWER as usize + 1)),
                Untold::Answer,
            ),
            // Not followed: the audio goes nowhere else.
            (Some(moved.to_owned()), Untold::Refused),
            (None, Untold::Unreachable),
        ] {
            assert_eq!(ask(answer).0, Err(why));
        }
        let (_folder, transcriber) = told_by("http://127.0.0.1:9/".into(), WAIT);
        assert_eq!(transcriber.words(AUDIO, "audio/aac"), Err(Untold::Format));
        let large = vec![0; MAX_AUDIO + 1];
        assert_eq!(
            transcriber.words(&large, "audio/ogg"),
            Err(Untold::TooLarge)
        );
    }

    #[test]
    fn a_groq_that_stops_talking_does_not_hold_it() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = format!("http://{}/", listener.local_addr().unwrap());
        let half = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .write_all(b"HTTP/1.1 200 OK\r\ncontent-length: 100\r\n\r\n{")
                .unwrap();
            // Until the other side gives up.
            let _ = stream.read_to_end(&mut Vec::new());
        });
        let (_folder, transcriber) = told_by(address, Duration::from_millis(500));
        let start = Instant::now();
        assert_eq!(transcriber.words(AUDIO, "audio/ogg"), Err(Untold::Late));
        assert!(start.elapsed() < Duration::from_secs(5));
        half.join().unwrap();
    }

    #[test]
    fn outside_the_tests_it_talks_only_to_groq() {
        let name = "transcription::tests::outside_the_tests_it_talks_only_to_groq";
        if std::env::var_os("HTTPS_PROXY").is_none() {
            // Again as a process whose environment asks for a proxy.
            let again = Command::new(std::env::current_exe().unwrap())
                .args(["--exact", name])
                .envs(["HTTPS_PROXY", "ALL_PROXY"].map(|name| (name, "http://127.0.0.1:9")))
                .output()
                .unwrap();
            let said = String::from_utf8_lossy(&again.stdout);
            assert!(said.contains("1 passed"), "{said}");
            return;
        }
        let folder = TemporaryDirectory::new().unwrap();
        let mut transcriber = Transcriber::new(folder.path().join("groq.key"));
        assert_eq!(
            transcriber.address,
            "https://api.groq.com/openai/v1/audio/transcriptions"
        );
        let config = transcriber.agent.config();
        assert!(config.https_only());
        assert!(config.proxy().is_none());
        assert_eq!(config.max_redirects(), 0);
        // Even with another address, it would not talk without TLS.
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        transcriber.address = format!("http://{}/", listener.local_addr().unwrap());
        transcriber.keep_key(KEY).unwrap();
        assert_eq!(
            transcriber.words(AUDIO, "audio/ogg"),
            Err(Untold::Unreachable)
        );
        assert!(listener.accept().is_err());
    }

    #[test]
    fn the_key_is_private_replaced_and_forgotten() {
        let folder = TemporaryDirectory::new().unwrap();
        let path = folder.path().join("groq.key");
        let transcriber = Transcriber::new(path.clone());
        assert_eq!(transcriber.check_key(), Err(Untold::KeyMissing));
        assert_eq!(transcriber.has_key(), Ok(false));
        for wrong in ["", "  ", "two words", "a\nb", "chavé", &"x".repeat(513)] {
            assert_eq!(transcriber.keep_key(wrong), Err(Untold::KeyInvalid));
        }
        assert!(!path.exists());
        transcriber.keep_key("first").unwrap();
        transcriber.keep_key(&format!(" {KEY}\n")).unwrap();
        assert_eq!(transcriber.read_key().unwrap(), KEY);
        fs::write(&path, format!("{KEY}\n")).unwrap();
        assert_eq!(transcriber.read_key().unwrap(), KEY);
        let mode = fs::metadata(&path).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600);
        // Nothing else is left beside it.
        assert_eq!(fs::read_dir(folder.path()).unwrap().count(), 1);
        fs::set_permissions(&path, PermissionsExt::from_mode(0o644)).unwrap();
        assert_eq!(transcriber.check_key(), Err(Untold::KeyUnsafe));
        assert_eq!(transcriber.has_key(), Err(Untold::KeyUnsafe));
        // Keeping it again makes it private again.
        transcriber.keep_key(KEY).unwrap();
        assert_eq!(transcriber.has_key(), Ok(true));
        transcriber.forget_key().unwrap();
        transcriber.forget_key().unwrap();
        assert_eq!(transcriber.check_key(), Err(Untold::KeyMissing));
    }
}
