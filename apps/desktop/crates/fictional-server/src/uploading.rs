//! How an invented account takes a file that is sent: the CLI's `send-media`.

use std::io;
use std::sync::PoisonError;
use std::time::Duration;

use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::UnixStream;

use crate::sending::refusal_line;
use crate::stickers::hash_of;
use crate::{Mood, Shared, World, message_id};

const MAX_FILE: usize = 64 * 1024 * 1024;
const MAX_BLOCK: usize = 1024 * 1024;

/// The content of the message, or None when the request says something the runtime refuses.
fn content(request: &Value) -> Option<Value> {
    let kind = request["kind"].as_str()?;
    let bytes = request["bytes"].as_u64()?;
    let named = request["fileName"].is_string();
    if bytes == 0 || bytes > MAX_FILE as u64 || named != (kind == "document") {
        return None;
    }
    request["sha256"].as_str().filter(|hash| hash.len() == 64)?;
    let voice = request["voice"] == true;
    let bars = request["waveform"].as_str().map(str::len);
    let spoken = request["mime"] == "audio/ogg; codecs=opus" && request["seconds"].is_u64();
    if voice != bars.is_some() || (voice && !(spoken && kind == "audio" && bars == Some(88))) {
        return None;
    }
    Some(json!({
        "contentType": format!("{kind}Message"),
        "media": {
            "mimetype": request["mime"].as_str()?, "fileName": request["fileName"], "bytes": bytes,
            "width": request["width"], "height": request["height"], "seconds": request["seconds"],
            "gif": request["gif"], "thumbnail": request["thumbnail"], "sent": true,
            "voice": voice, "waveform": request["waveform"],
        },
    }))
}

/// Takes the file, and then does with it what the mood of the account says.
pub async fn receive(stream: &mut UnixStream, request: &Value, world: &Shared) -> io::Result<()> {
    let lock = || world.lock().unwrap_or_else(PoisonError::into_inner);
    let id = &request["id"];
    let key = request["key"].as_str().unwrap_or_default();
    let known = lock().request(key);
    if let Some(record) = known {
        let answer = lock().reply_with(request, record);
        return say(stream, answer.unwrap_or_default()).await;
    }
    let refusal = lock().refusal(request);
    if let Some((code, reason)) = refusal {
        return say(stream, refusal_line(request, code, &reason)).await;
    }
    let Some(mut content) = content(request) else {
        return say(
            stream,
            refusal_line(request, "INVALID_ARGUMENT", &json!("fictional")),
        )
        .await;
    };
    let words = lock().words(request, "caption");
    match words {
        Ok((caption, mentions)) => {
            content["text"] = caption;
            for (field, value) in mentions.as_object().into_iter().flatten() {
                content[field] = value.clone();
            }
        }
        Err((code, reason)) => {
            return say(stream, refusal_line(request, code, &reason)).await;
        }
    }
    let Some(quote) = lock().quote_of(request) else {
        return say(
            stream,
            refusal_line(request, "PRECONDITION_FAILED", &Value::Null),
        )
        .await;
    };
    content["quote"] = quote;
    let mood = lock().mood;
    let mut ready = json!({ "id": id, "ok": true, "ready": true });
    if request["voice"] == true && mood != Mood::Older {
        ready["voice"] = json!(true);
    }
    say(stream, ready).await?;

    let mut bytes = Vec::new();
    loop {
        let length = stream.read_u32().await? as usize;
        if length == 0 {
            break;
        }
        if length > MAX_BLOCK || bytes.len() + length > MAX_FILE {
            return Ok(());
        }
        let from = bytes.len();
        bytes.resize(from + length, 0);
        stream.read_exact(&mut bytes[from..]).await?;
        if let Mood::Slow(_) = mood {
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    }
    if request["sha256"] != hash_of(&bytes) || request["bytes"] != bytes.len() {
        let refusal = refusal_line(request, "INVALID_ARGUMENT", &json!("upload-mismatch"));
        return say(stream, refusal).await;
    }
    say(stream, json!({ "id": id, "phase": "received" })).await?;
    let (record, answer) = {
        let mut world = lock();
        let record = world.keep(request, content, bytes);
        let answer = world.reply_with(request, record.clone());
        (record, answer)
    };
    let recorded = json!({ "id": id, "phase": "recorded", "messageId": record["messageId"] });
    say(stream, recorded).await?;
    if let Mood::Slow(seconds) = mood {
        tokio::time::sleep(Duration::from_secs(seconds)).await;
    }
    if record["notSent"].is_null() {
        say(stream, json!({ "id": id, "phase": "uploaded" })).await?;
    }
    crate::sending::follow(world);
    match answer {
        Some(answer) => say(stream, answer).await,
        None => Ok(()),
    }
}

impl World {
    /// Records the intent, and lists the message unless it is not known to have left.
    fn keep(&mut self, request: &Value, content: Value, bytes: Vec<u8>) -> Value {
        let jid = request["jid"].as_str().unwrap_or_default().to_owned();
        let (to, number) = self.next_sent(&jid);
        let id = message_id(&to, &number);
        self.log_send(
            request["key"].as_str().unwrap_or_default(),
            &jid,
            id.clone(),
        );
        let operation = json!({ "kind": "send-media", "jid": jid });
        let mut record = self.record(request, &operation, Some(&id));
        match self.mood {
            Mood::Uncertain => {}
            Mood::NotUploaded => self.not_uploaded(&mut record),
            _ => {
                // Kept until the server ends, as everything here.
                self.sent.push((id.clone(), bytes.leak()));
                self.list_sent(&to, &number, content);
                self.log("operation-sdk-returned", json!({ "key": request["key"] }));
            }
        }
        record
    }
}

async fn say(stream: &mut UnixStream, line: Value) -> io::Result<()> {
    stream.write_all(format!("{line}\n").as_bytes()).await
}
