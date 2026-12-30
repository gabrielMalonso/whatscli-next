//! Files that the owner sends: checked before the socket, sent at most once, and never said to
//! have failed when they may have left.

mod support;

use std::sync::{Arc, Mutex};
use std::time::Duration;

use fictional_server::{Mood, Shared, listen};
use serde_json::{Value, json};
use support::{App, Directory, key, local, options, runtime, serve, until, with};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use whatscli_bridge::{Failed, Progress, Sent, Status};

const ONE: &str = "12025550100";
const JID: &str = "12025550101@s.whatsapp.net";
const PHOTO: &[u8] = b"\xff\xd8\xff\xe0 fictional photo";

fn photo(last: u32) -> Value {
    json!({
        "key": key(last), "jid": JID, "kind": "image", "caption": "A mesa",
        "thumbnail": "/9j/", "width": 1600, "height": 1200,
    })
}

async fn send(app: &App, request: Value, bytes: &[u8]) -> (Result<Value, Failed>, Vec<Progress>) {
    let told = Mutex::new(Vec::new());
    let tell = |progress| told.lock().unwrap().push(progress);
    let result = app
        .bridge
        .send_media(ONE, "ticket".into(), request, bytes.to_vec(), tell)
        .await;
    let result = result.map(|data| serde_json::from_str(data.get()).unwrap());
    (result, told.into_inner().unwrap())
}

async fn start(directory: &Directory) -> (App, Shared) {
    let path = directory.account("a");
    let world = serve(&path);
    let mut app = App::start(vec![local(ONE, &path)], options());
    app.until_status(ONE, Status::Connected).await;
    (app, world)
}

async fn newest(app: &App) -> Value {
    // The number continues in a LID, where the message is stored.
    let mut found = Vec::new();
    for chat in app.chats(ONE).await.unwrap().as_array().unwrap() {
        let query = json!({
            "command": "messages", "jid": chat["jid"], "limit": 1, "offset": 0,
            "include": ["media-preview"],
        });
        let rows = app.call(ONE, query).await.unwrap();
        found.extend(rows.as_array().unwrap().iter().cloned());
    }
    let sent = |row: &Value| {
        row["id"]
            .as_str()
            .is_some_and(|id| id.contains("-enviada-"))
    };
    found.into_iter().find(sent).unwrap_or_default()
}

#[tokio::test]
async fn a_file_arrives_whole_with_what_was_said_of_it() {
    let root = Directory::new();
    let (app, _) = start(&root).await;
    // More than one block.
    let mut bytes = PHOTO.to_vec();
    bytes.resize(200_000, 7);
    let (result, told) = send(&app, photo(1), &bytes).await;
    assert_eq!(result.unwrap()["attempt"], "sdk-returned");
    assert!(told.ends_with(&[Progress::Whole, Progress::Uploaded]));
    let row = newest(&app).await;
    assert_eq!(row["contentType"], "imageMessage");
    assert_eq!(row["text"], "A mesa");
    let media = &row["media"];
    assert_eq!(
        (
            &media["mimetype"],
            &media["bytes"],
            &media["width"],
            &media["thumbnail"]
        ),
        (
            &json!("image/jpeg"),
            &json!(200_000),
            &json!(1600),
            &json!("/9j/")
        )
    );
    let wanted =
        json!({ "jid": row["jid"], "messageId": row["id"], "fromMe": true, "show": "image" });
    let wanted = serde_json::from_value(wanted).unwrap();
    let back = app.bridge.media(ONE, "back".into(), wanted, |_| ()).await;
    assert_eq!(back.unwrap().bytes, bytes);

    let paper = json!({
        "key": key(2), "jid": JID, "kind": "document", "fileName": "orçamento.pdf",
        "mimetype": "application/pdf",
    });
    let (result, _) = send(&app, paper, b"%PDF-1.7 fictional").await;
    result.unwrap();
}

#[tokio::test]
async fn a_caption_that_mentions_someone_never_leaves_without_them() {
    let root = Directory::new();
    let (app, world) = start(&root).await;
    let chats = app.chats(ONE).await.unwrap();
    let mut jids = chats.as_array().unwrap().iter().map(|chat| &chat["jid"]);
    let group = jids.find(|jid| jid.as_str().unwrap().ends_with("@g.us"));
    let words = json!({ "text": "@12025550102", "mentions": ["12025550102@s.whatsapp.net"] });
    let ask = |last: u32| {
        let photo = with(photo(last), "jid", json!(group.unwrap()));
        with(photo, "caption", words.clone())
    };
    send(&app, ask(1), PHOTO).await.0.unwrap();
    let row = newest(&app).await;
    assert_eq!(
        (&row["text"], &row["mentions"]),
        (&words["text"], &words["mentions"])
    );

    world.lock().unwrap().set_mood(Mood::Older);
    let failed = send(&app, ask(2), PHOTO).await.0.unwrap_err();
    assert_eq!(
        (failed.fault.code(), failed.sent),
        ("SEND_MENTIONS_OUTDATED", Sent::No)
    );
    // The same file without anyone goes there.
    send(&app, photo(3), PHOTO).await.0.unwrap();
}

#[tokio::test]
async fn what_is_wrong_is_refused_before_the_socket() {
    let root = Directory::new();
    let path = root.account("a");
    let seen = runtime(&path, Arc::new(|request| support::answer(request, ONE, 1)));
    let mut app = App::start(vec![local(ONE, &path)], options());
    app.until_status(ONE, Status::Connected).await;
    let document = json!({ "key": key(1), "jid": JID, "kind": "document" });
    for (request, bytes, code) in [
        (
            with(photo(1), "key", json!("agente-1")),
            PHOTO,
            "NOT_ALLOWED",
        ),
        (
            with(photo(1), "jid", json!("status@broadcast")),
            PHOTO,
            "NOT_ALLOWED",
        ),
        (
            with(photo(1), "path", json!("/etc/hosts")),
            PHOTO,
            "NOT_ALLOWED",
        ),
        // The Rust side says these itself, from the bytes.
        (with(photo(1), "sha256", json!("0")), PHOTO, "NOT_ALLOWED"),
        (
            with(photo(1), "mimetype", json!("image/png")),
            PHOTO,
            "NOT_ALLOWED",
        ),
        (
            with(photo(1), "fileName", json!("a.jpg")),
            PHOTO,
            "NOT_ALLOWED",
        ),
        (document.clone(), PHOTO, "NOT_ALLOWED"),
        (
            with(document, "fileName", json!("../a")),
            PHOTO,
            "NOT_ALLOWED",
        ),
        (photo(1), b"<svg onload=alert(1)>", "SEND_TYPE"),
        (with(photo(1), "kind", json!("video")), PHOTO, "SEND_TYPE"),
        (photo(1), b"", "SEND_SIZE"),
    ] {
        let failed = send(&app, request.clone(), bytes).await.0.unwrap_err();
        assert_eq!(
            (failed.fault.code(), failed.sent),
            (code, Sent::No),
            "{request}"
        );
    }
    assert!(!seen.lock().unwrap().contains(&"send-media".to_owned()));
}

#[tokio::test]
async fn a_failure_says_whether_the_file_can_have_left() {
    let root = Directory::new();
    let (app, world) = start(&root).await;
    let ways = [
        (Mood::Refuse, "PRECONDITION_FAILED", Sent::No),
        (Mood::NotUploaded, "SEND_NOT_UPLOADED", Sent::No),
        (Mood::Lost, "NOT_RUNNING", Sent::Unknown),
        // Longer than the test waits for a word.
        (Mood::Slow(5), "TIMEOUT", Sent::Unknown),
    ];
    for (last, (mood, code, sent)) in (1..).zip(ways) {
        world.lock().unwrap().set_mood(mood);
        let failed = send(&app, photo(last), PHOTO).await.0.unwrap_err();
        assert_eq!((failed.fault.code(), failed.sent), (code, sent), "{mood:?}");
    }
    world.lock().unwrap().set_mood(Mood::Normal);
    // The same key again says what came of it, and sends nothing.
    let (again, told) = send(&app, photo(3), PHOTO).await;
    assert_eq!(
        (again.unwrap()["key"].clone(), told),
        (json!(key(3)), vec![])
    );
}

/// A runtime that answers `status` and does `then` with a file it was offered.
fn odd_runtime<Work: Future<Output = ()> + Send>(
    path: &std::path::Path,
    then: impl Fn(BufReader<tokio::net::UnixStream>, Value) -> Work + Clone + Send + Sync + 'static,
) {
    let listener = listen(&path.join("control.sock")).unwrap();
    tokio::spawn(async move {
        while let Ok((stream, _)) = listener.accept().await {
            let then = then.clone();
            tokio::spawn(async move {
                let mut stream = BufReader::new(stream);
                let mut line = String::new();
                let _ = stream.read_line(&mut line).await;
                let request: Value = serde_json::from_str(&line).unwrap_or_default();
                if request["command"] == "send-media" {
                    then(stream, request["id"].clone()).await;
                } else if let Some(answer) = support::answer(&request, ONE, 1) {
                    let _ = stream.write_all(&answer).await;
                }
            });
        }
    });
}

async fn say(stream: &mut BufReader<tokio::net::UnixStream>, line: Value) {
    let _ = stream.write_all(format!("{line}\n").as_bytes()).await;
}

#[tokio::test]
async fn an_old_runtime_and_a_change_of_mind_send_nothing() {
    let root = Directory::new();
    let path = root.account("a");
    odd_runtime(&path, |mut stream, id| async move {
        let line = json!({ "id": id, "ok": false, "code": "INVALID_ARGUMENT", "error": "Unknown command" });
        say(&mut stream, line).await;
    });
    let mut app = App::start(vec![local(ONE, &path)], options());
    app.until_status(ONE, Status::Connected).await;
    let failed = send(&app, photo(1), PHOTO).await.0.unwrap_err();
    assert_eq!(
        (failed.fault.code(), failed.sent),
        ("SEND_OUTDATED", Sent::No)
    );

    // It takes what comes, slowly, and counts the ends it saw.
    let path = root.account("b");
    let ended = Arc::new(Mutex::new(None));
    let saw = ended.clone();
    odd_runtime(&path, move |mut stream, id| {
        let saw = saw.clone();
        async move {
            say(&mut stream, json!({ "id": id, "ok": true, "ready": true })).await;
            let mut end = false;
            while let Ok(length) = stream.read_u32().await {
                end |= length == 0;
                let mut block = vec![0; length as usize];
                if stream.read_exact(&mut block).await.is_err() {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
            *saw.lock().unwrap() = Some(end);
        }
    });
    let mut app = App::start(vec![local(ONE, &path)], options());
    app.until_status(ONE, Status::Connected).await;
    let mut bytes = PHOTO.to_vec();
    bytes.resize(8 * 1024 * 1024, 7);
    // Once the file is on its way.
    let tell = |_| app.bridge.cancel_media("ticket");
    let result = app
        .bridge
        .send_media(ONE, "ticket".into(), photo(1), bytes, tell)
        .await;
    let failed = result.unwrap_err();
    assert_eq!((failed.fault.code(), failed.sent), ("CANCELLED", Sent::No));
    until("the end of the file", || ended.lock().unwrap().is_some()).await;
    assert_eq!(*ended.lock().unwrap(), Some(false));
}

fn voice(last: u32) -> Value {
    json!({
        "key": key(last), "jid": JID, "kind": "audio", "seconds": 3, "voice": true,
        "waveform": format!("{}==", "A".repeat(86)),
    })
}

fn spoken(channels: u8) -> Vec<u8> {
    let mut bytes = b"OggS".to_vec();
    bytes.resize(28, 0);
    bytes.extend(b"OpusHead\x01");
    bytes.push(channels);
    bytes.resize(4000, 7);
    bytes
}

#[tokio::test]
async fn a_voice_message_goes_as_one_or_not_at_all() {
    let root = Directory::new();
    let (app, world) = start(&root).await;
    send(&app, voice(1), &spoken(1)).await.0.unwrap();
    let row = newest(&app).await;
    assert_eq!(
        (&row["media"]["voice"], &row["media"]["mimetype"]),
        (&json!(true), &json!("audio/ogg; codecs=opus"))
    );
    let without = |field: &str| {
        let mut request = voice(2);
        request.as_object_mut().unwrap().remove(field);
        request
    };
    for (request, bytes, code) in [
        (voice(2), spoken(2), "SEND_TYPE"),
        (voice(2), b"ID3 fictional".to_vec(), "SEND_TYPE"),
        (without("seconds"), spoken(1), "NOT_ALLOWED"),
        (without("waveform"), spoken(1), "NOT_ALLOWED"),
        (without("voice"), spoken(1), "NOT_ALLOWED"),
        (
            with(voice(2), "kind", json!("video")),
            spoken(1),
            "NOT_ALLOWED",
        ),
    ] {
        let failed = send(&app, request.clone(), &bytes).await.0.unwrap_err();
        assert_eq!(
            (failed.fault.code(), failed.sent),
            (code, Sent::No),
            "{request}"
        );
    }
    // An older runtime would send it as a sound file.
    world.lock().unwrap().set_mood(Mood::Older);
    let (result, told) = send(&app, voice(3), &spoken(1)).await;
    let failed = result.unwrap_err();
    assert_eq!(
        (failed.fault.code(), failed.sent, told),
        ("SEND_VOICE_OUTDATED", Sent::No, vec![])
    );
    assert_eq!(newest(&app).await, row);
    // It still sends a file.
    send(&app, photo(4), PHOTO).await.0.unwrap();
}

#[tokio::test]
async fn a_file_given_up_before_it_comes_never_leaves() {
    let directory = Directory::new();
    let (app, _world) = start(&directory).await;
    let before = newest(&app).await;
    app.bridge.cancel_media("ticket");
    let failed = send(&app, photo(1), PHOTO).await.0.unwrap_err();
    assert_eq!((failed.fault.code(), failed.sent), ("CANCELLED", Sent::No));
    assert_eq!(newest(&app).await, before);
    // Only that one was given up.
    send(&app, photo(2), PHOTO).await.0.unwrap();
}

#[tokio::test]
async fn it_waits_for_the_file_of_another_client_and_hears_why_one_is_refused_midway() {
    let root = Directory::new();
    let path = root.account("a");
    let times = Arc::new(Mutex::new(0));
    odd_runtime(&path, move |mut stream, id| {
        let time = {
            let mut times = times.lock().unwrap();
            *times += 1;
            *times
        };
        async move {
            if time == 1 {
                let details = json!({ "reason": "too-many-uploads" });
                let line = json!({ "id": id, "ok": false, "code": "PRECONDITION_FAILED", "details": details });
                return say(&mut stream, line).await;
            }
            say(&mut stream, json!({ "id": id, "ok": true, "ready": true })).await;
            let _ = stream.read_u32().await;
            let details = json!({ "reason": "upload-stalled" });
            let line =
                json!({ "id": id, "ok": false, "code": "PRECONDITION_FAILED", "details": details });
            say(&mut stream, line).await;
        }
    });
    let mut app = App::start(vec![local(ONE, &path)], options());
    app.until_status(ONE, Status::Connected).await;
    let mut bytes = PHOTO.to_vec();
    bytes.resize(8 * 1024 * 1024, 7);
    let failed = send(&app, photo(1), &bytes).await.0.unwrap_err();
    assert_eq!(
        (failed.reason, failed.sent),
        (Some("upload-stalled"), Sent::No)
    );
}
