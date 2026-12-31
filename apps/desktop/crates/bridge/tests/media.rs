//! Files of messages, from the fictional server and from runtimes that misbehave.

mod support;

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use serde_json::{Value, json};
use support::{App, Directory, answer, line, local, options, runtime, serve};
use whatscli_bridge::{Media, Status};

const ONE: &str = "12025550100";

async fn bring(app: &App, ticket: &str, request: Value) -> Result<Media, &'static str> {
    let request = serde_json::from_value(request).unwrap();
    let media = app
        .bridge
        .media(ONE, ticket.to_owned(), request, |_| ())
        .await;
    media.map_err(|fault| fault.code())
}

fn request(message: &Value, show: &str) -> Value {
    json!({
        "jid": message["jid"], "messageId": message["id"], "fromMe": message["fromMe"], "show": show,
    })
}

#[tokio::test]
async fn brings_each_kind_whole_and_tells_why_one_does_not_come() {
    let root = Directory::new();
    let directory = root.account("a");
    serve(&directory);
    let mut app = App::start(vec![local(ONE, &directory)], options());
    app.until_status(ONE, Status::Connected).await;
    let samples = "12025550123@s.whatsapp.net";
    let query = json!({
        "command": "messages", "jid": samples, "limit": 100, "offset": 0, "include": ["media-preview"],
    });
    let rows = app.call(ONE, query).await.unwrap();
    let find = |wanted: &dyn Fn(&Value) -> bool| {
        rows.as_array()
            .unwrap()
            .iter()
            .find(|row| wanted(row))
            .unwrap()
            .clone()
    };
    let text = |start: &'static str| {
        find(&move |row| {
            row["contentType"] == "imageMessage"
                && row["text"]
                    .as_str()
                    .is_some_and(|text| text.starts_with(start))
        })
    };
    let kind = |kind: &'static str| find(&move |row| row["contentType"] == kind);

    let photo = text("Uma foto");
    assert!(photo["media"]["thumbnail"].is_string());
    let media = bring(&app, "a", request(&photo, "image")).await.unwrap();
    assert_eq!(media.mimetype, Some("image/jpeg"));
    assert_eq!(photo["media"]["bytes"], media.bytes.len());
    let sticker = request(&kind("stickerMessage"), "image");
    assert_eq!(
        bring(&app, "a", sticker).await.unwrap().mimetype,
        Some("image/webp")
    );
    let voice = find(&|row| row["media"]["voice"] == true);
    let media = bring(&app, "a", request(&voice, "audio")).await.unwrap();
    assert_eq!(media.mimetype, Some("audio/ogg"));
    let video = bring(&app, "a", request(&kind("videoMessage"), "video")).await;
    assert_eq!(video.unwrap().mimetype, Some("video/mp4"));
    // What is saved can be anything, and nobody says what it is.
    let paper = find(&|row| row["media"]["pages"] == 2 && row["text"].is_null());
    let mut saved = request(&paper, "pdf");
    let shown = bring(&app, "a", saved.clone()).await.unwrap();
    assert_eq!(shown.mimetype, Some("application/pdf"));
    saved.as_object_mut().unwrap().remove("show");
    let saved = bring(&app, "a", saved).await.unwrap();
    assert_eq!((saved.mimetype, saved.bytes), (None, shown.bytes));
    // A page that is only named as a PDF is not shown as one.
    let pretender = find(&|row| row["media"]["fileName"] == "parece-um.pdf");
    assert_eq!(
        bring(&app, "a", request(&pretender, "pdf")).await,
        Err("MEDIA_TYPE")
    );
    // Its words can be read, as words only; and a photo has none.
    let words = bring(&app, "a", request(&pretender, "text")).await;
    assert_eq!(words.unwrap().mimetype, Some("text/plain"));
    assert_eq!(
        bring(&app, "a", request(&photo, "text")).await,
        Err("MEDIA_TYPE")
    );
    // A photo is never handed over as sound.
    assert_eq!(
        bring(&app, "a", request(&photo, "audio")).await,
        Err("MEDIA_TYPE")
    );

    let mut expired = request(&text("Só o celular"), "image");
    assert_eq!(
        bring(&app, "a", expired.clone()).await,
        Err("MEDIA_EXPIRED")
    );
    expired["reupload"] = json!(true);
    assert!(bring(&app, "a", expired).await.is_ok());
    let mut gone = request(&text("Esta não existe"), "image");
    gone["reupload"] = json!(true);
    assert_eq!(bring(&app, "a", gone).await, Err("MEDIA_GONE"));
    let cut = request(&text("Esta falha"), "image");
    assert_eq!(bring(&app, "a", cut).await, Err("UNKNOWN"));
    let once = find(&|row| row["media"]["viewOnce"] == true);
    assert_eq!(
        bring(&app, "a", request(&once, "image")).await,
        Err("VIEW_ONCE")
    );
    let query = json!({ "command": "stickers", "list": "favorites", "limit": 200 });
    let shelf = app.call(ONE, query).await.unwrap();
    let by_hash = |hash: &Value| json!({ "sticker": hash, "show": "image" });
    let listed = &shelf["items"][0];
    let sticker = bring(&app, "a", by_hash(&listed["sha256"])).await.unwrap();
    assert_eq!(sticker.mimetype, Some("image/webp"));
    assert_eq!(listed["bytes"], sticker.bytes.len());
    let unknown = by_hash(&json!("0".repeat(64)));
    assert_eq!(bring(&app, "a", unknown).await, Err("MEDIA_GONE"));
    let path = by_hash(&json!("/etc/hosts"));
    assert_eq!(bring(&app, "a", path).await, Err("NOT_ALLOWED"));

    // The sound of a sticker is another file, asked for by the same name.
    let sounding = find(&|row| row["media"]["sound"].is_object());
    let mut heard = request(&sounding, "audio");
    heard["sound"] = json!(true);
    let sound = bring(&app, "a", heard.clone()).await.unwrap();
    assert_eq!(sound.mimetype, Some("audio/ogg"));
    let items = shelf["items"].as_array().unwrap();
    let listed = items.iter().filter(|one| one["sound"].is_object());
    let hashes: Vec<_> = listed.map(|one| &one["sha256"]).collect();
    assert_eq!(hashes.len(), 2);
    let mut by_name = json!({ "sticker": hashes[0], "show": "audio", "sound": true });
    assert_eq!(
        bring(&app, "a", by_name.clone()).await.unwrap().mimetype,
        sound.mimetype
    );
    by_name["sticker"] = shelf["items"][0]["sha256"].clone();
    assert_eq!(bring(&app, "a", by_name.clone()).await, Err("MEDIA_GONE"));
    // Nobody asks the phone for it, nor shows it as a picture.
    by_name["reupload"] = json!(true);
    assert_eq!(bring(&app, "a", by_name).await, Err("NOT_ALLOWED"));
    heard["show"] = json!("image");
    assert_eq!(bring(&app, "a", heard).await, Err("NOT_ALLOWED"));

    let slow = request(&text("Esta demora"), "image");
    let (slow, ()) = tokio::join!(bring(&app, "slow", slow), async {
        tokio::time::sleep(Duration::from_millis(100)).await;
        app.bridge.cancel_media("slow");
    });
    assert_eq!(slow, Err("NOT_RUNNING"));
}

/// A streamed answer: the first line, blocks, and the last line.
fn stream(request: &Value, blocks: &[&[u8]], last: Value) -> Option<Vec<u8>> {
    let mut bytes = line(json!({ "id": request["id"], "ok": true, "pid": 1, "data": {} }))?;
    for block in blocks {
        bytes.extend((block.len() as u32).to_be_bytes());
        bytes.extend(*block);
    }
    bytes.extend(line(last)?);
    Some(bytes)
}

#[tokio::test]
async fn a_file_that_is_not_proven_whole_is_never_handed_over() {
    const JPEG: &[u8] = b"\xff\xd8\xff\xe0 fictional";
    let root = Directory::new();
    let directory = root.account("a");
    let busy = AtomicBool::new(false);
    let behavior = move |request: &Value| {
        if request["command"] != "download" {
            return answer(request, ONE, 1);
        }
        assert_eq!(request["stream"], true);
        assert_eq!(request["expectAccount"], ONE);
        assert!(request["path"].is_null());
        let id = &request["id"];
        let ok = json!({ "id": id, "ok": true, "data": {} });
        match request["messageId"].as_str()? {
            "whole" => stream(request, &[JPEG, JPEG, b""], ok),
            "refused-late" => {
                let last = json!({ "id": id, "ok": false, "code": "UNKNOWN" });
                stream(request, &[JPEG, b""], last)
            }
            "no-last-line" => {
                stream(request, &[JPEG, b""], ok).map(|bytes| bytes[..bytes.len() - 5].to_vec())
            }
            "cut-in-a-block" => {
                stream(request, &[JPEG], ok).map(|bytes| bytes[..bytes.len() - 45].to_vec())
            }
            "too-large" => {
                let mut bytes = stream(request, &[], ok)?;
                let first = bytes.iter().position(|byte| *byte == b'\n')? + 1;
                bytes.splice(first.., u32::MAX.to_be_bytes());
                Some(bytes)
            }
            // A runtime from before streams wants a path.
            "old" => line(json!({ "id": id, "ok": false, "code": "INVALID_ARGUMENT" })),
            "phone-late" => line(json!({
                "id": id, "ok": false, "code": "TIMEOUT",
                "details": { "reason": "media-reupload-timeout" },
            })),
            "busy" if !busy.swap(true, Ordering::Relaxed) => line(json!({
                "id": id, "ok": false, "code": "PRECONDITION_FAILED",
                "details": { "reason": "too-many-media-streams" },
            })),
            "busy" => stream(request, &[JPEG, b""], ok),
            "other-process" => line(json!({ "id": id, "ok": true, "pid": 2, "data": {} })),
            _ => None,
        }
    };
    runtime(&directory, Arc::new(behavior));
    let mut app = App::start(vec![local(ONE, &directory)], options());
    app.until_status(ONE, Status::Connected).await;
    let ask = |id: &str| {
        let message = json!({ "jid": "12025550101@s.whatsapp.net", "id": id, "fromMe": false });
        bring(&app, "a", request(&message, "image"))
    };
    assert_eq!(ask("whole").await.unwrap().bytes, [JPEG, JPEG].concat());
    // It is asked again by itself, until there is a place.
    assert_eq!(ask("busy").await.unwrap().bytes, JPEG);
    for (id, code) in [
        ("refused-late", "UNKNOWN"),
        ("no-last-line", "NOT_RUNNING"),
        ("cut-in-a-block", "NOT_RUNNING"),
        ("too-large", "PROTOCOL"),
        ("old", "MEDIA_OUTDATED"),
        ("phone-late", "MEDIA_LATE"),
        ("silent", "TIMEOUT"),
        ("other-process", "NOT_CONNECTED"),
    ] {
        assert_eq!(ask(id).await.map(|_| ()), Err(code), "{id}");
    }
}
