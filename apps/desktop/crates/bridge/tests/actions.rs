//! What the owner does: at most once, only in the named account, and never said to have failed
//! when it may have happened.

mod support;

use std::sync::{Arc, Mutex};
use std::time::Duration;

use fictional_server::{Mood, World};
use serde_json::{Value, json};
use support::{App, Directory, answer, line, local, options, runtime};
use whatscli_bridge::{Sent, Status};

const ONE: &str = "12025550100";
const TWO: &str = "12025550150";
const JID: &str = "12025550101@s.whatsapp.net";

fn key(last: u32) -> String {
    format!("whatscli-desktop-00000000-0000-4000-8000-{last:012}")
}

fn send(text: &str) -> Value {
    json!({ "command": "send", "key": key(1), "jid": JID, "text": text })
}

fn with(mut command: Value, field: &str, value: Value) -> Value {
    command[field] = value;
    command
}

fn without(mut command: Value, field: &str) -> Value {
    command.as_object_mut().unwrap().remove(field);
    command
}

#[tokio::test]
async fn only_the_listed_actions_reach_the_socket_and_always_name_the_account() {
    let root = Directory::new();
    let directory = root.account("a");
    let asked = Arc::new(Mutex::new(Vec::new()));
    let log = asked.clone();
    let seen = runtime(
        &directory,
        Arc::new(move |request| {
            if !request["key"].is_null() {
                log.lock().unwrap().push(request.clone());
            }
            answer(request, ONE, 1)
        }),
    );
    let mut app = App::start(vec![local(ONE, &directory)], options());
    app.until_status(ONE, Status::Connected).await;
    let target = json!({ "id": "M1", "fromMe": false });
    let react = json!({
        "command": "react", "key": key(2), "jid": JID, "target": target, "emoji": "👍",
        "waitAckMs": 5000,
    });
    let archive = json!({
        "command": "archive", "key": key(3), "jid": "120363000000001000@g.us", "value": true,
        "ifLatestIncoming": "M1", "allowUnavailable": true, "queued": true,
    });
    let mark = json!({
        "command": "mark-read", "key": key(4), "jid": "900000001@lid", "value": false,
        "ifLatestIncoming": null, "allowUnavailable": true, "queued": true,
    });
    let source = json!({ "jid": "900000001@lid", "id": "M1", "fromMe": false });
    let forward = json!({ "command": "forward", "key": key(5), "jid": JID, "source": source });
    let sticker = send_sticker(&"a".repeat(64));
    let favorite = json!({
        "command": "favorite-sticker", "key": key(8), "value": true, "sticker": "a".repeat(64),
    });
    let of_message = json!({
        "command": "favorite-sticker", "key": key(9), "value": false, "jid": JID, "target": target,
    });
    let pin = json!({ "command": "pin", "key": key(8), "jid": JID, "value": true, "queued": true });
    let everyone = json!({
        "command": "delete", "key": key(6), "jid": JID, "for": "everyone", "waitAckMs": 5000,
        "target": { "id": "M2", "fromMe": true },
    });
    let here = json!({
        "command": "delete", "key": key(7), "jid": JID, "target": target, "for": "me",
    });
    let edit = json!({
        "command": "edit", "key": key(8), "jid": JID, "target": { "id": "M2", "fromMe": true },
        "text": "Corrigido", "waitAckMs": 5000,
    });
    let star = json!({
        "command": "star", "key": key(9), "jid": JID, "target": target, "value": true,
    });
    let unpin = json!({
        "command": "pin-message", "key": key(9), "jid": JID, "target": target, "value": false,
        "waitAckMs": 5000,
    });
    let pinned = with(
        with(unpin.clone(), "value", json!(true)),
        "duration",
        json!("7d"),
    );
    let good = [
        send("oi"),
        with(send("oi"), "quote", target.clone()),
        react.clone(),
        with(without(react.clone(), "emoji"), "remove", json!(true)),
        archive.clone(),
        mark.clone(),
        forward.clone(),
        sticker.clone(),
        with(sticker.clone(), "quote", target.clone()),
        with(sticker.clone(), "withoutSound", json!(true)),
        favorite.clone(),
        of_message.clone(),
        pin.clone(),
        with(
            forward.clone(),
            "source",
            with(source.clone(), "participant", json!(JID)),
        ),
        everyone.clone(),
        here.clone(),
        edit.clone(),
        star.clone(),
        unpin.clone(),
        pinned.clone(),
    ];
    for request in &good {
        assert!(app.act(ONE, request.clone()).await.is_ok(), "{request}");
        // No action is a read.
        assert_eq!(app.call(ONE, request.clone()).await, Err("NOT_ALLOWED"));
    }
    let long = "a".repeat(64 * 1024 + 1);
    for request in [
        // Reads, and what the app never does.
        json!({ "command": "status" }),
        json!({ "command": "stop" }),
        json!({ "command": "send-file", "key": key(1), "jid": JID, "path": "/etc/hosts" }),
        // The account is the bridge's to say.
        with(send("oi"), "expectAccount", json!(TWO)),
        // An agent's key, one of the terminal interface, and one that is not unique.
        with(send("oi"), "key", json!("agente-1")),
        with(send("oi"), "key", json!(key(1).replace("desktop", "tui"))),
        with(send("oi"), "key", json!("whatscli-desktop-1")),
        send(" \n "),
        send(&long),
        with(send("oi"), "jid", json!("Astronauta Pipoca")),
        with(send("oi"), "jid", json!("status@broadcast")),
        with(send("oi"), "jid", json!("1@newsletter")),
        with(send("oi"), "quote", json!({ "id": "M1" })),
        with(react.clone(), "remove", json!(true)),
        without(react.clone(), "emoji"),
        with(without(react, "emoji"), "remove", json!(false)),
        // Without the guard, a message nobody saw could be archived or marked.
        without(archive.clone(), "ifLatestIncoming"),
        with(archive.clone(), "queued", json!(false)),
        with(archive, "allowUnavailable", json!(false)),
        without(mark, "ifLatestIncoming"),
        // A message of nowhere, of the status posts, or with words of the app's own.
        with(forward.clone(), "source", without(source.clone(), "jid")),
        with(
            forward.clone(),
            "source",
            with(source.clone(), "jid", json!("status@broadcast")),
        ),
        with(forward.clone(), "source", with(source, "id", json!(""))),
        with(forward.clone(), "text", json!("oi")),
        // Only a hash, never a path of the runtime's machine.
        send_sticker("/etc/hosts"),
        send_sticker(&"A".repeat(64)),
        with(
            without(sticker.clone(), "sticker"),
            "path",
            json!("/etc/hosts"),
        ),
        with(sticker.clone(), "path", json!("/etc/hosts")),
        // It names one sticker, one way, and says whether it goes in or out.
        with(favorite.clone(), "sticker", json!("/etc/hosts")),
        with(favorite.clone(), "jid", json!(JID)),
        with(favorite.clone(), "target", target.clone()),
        without(favorite.clone(), "sticker"),
        with(favorite.clone(), "key", json!("agente-1")),
        without(favorite, "value"),
        without(of_message.clone(), "jid"),
        without(of_message.clone(), "target"),
        with(of_message, "jid", json!("status@broadcast")),
        with(forward, "jid", json!("status@broadcast")),
        without(pin.clone(), "value"),
        without(pin.clone(), "queued"),
        with(pin, "jid", json!("status@broadcast")),
        // Nobody deletes for others what another person wrote, or without saying for whom.
        with(everyone.clone(), "target", target.clone()),
        without(everyone.clone(), "for"),
        with(everyone, "for", json!("all")),
        with(here, "waitAckMs", json!(5000)),
        without(star.clone(), "value"),
        without(star, "target"),
        // It ends some day or never, but somebody says so.
        without(pinned.clone(), "duration"),
        with(pinned, "duration", json!("30d")),
        with(unpin, "duration", json!("7d")),
        // Nor edits it, or leaves it without words.
        with(edit.clone(), "target", target),
        with(edit.clone(), "text", json!(" ")),
        with(edit.clone(), "text", json!(long)),
        without(edit, "waitAckMs"),
    ] {
        let failed = app.act(ONE, request.clone()).await.unwrap_err();
        assert_eq!(failed.fault.code(), "NOT_ALLOWED", "{request}");
        assert_eq!(failed.sent, Sent::No);
    }
    let failed = app.act("12025550199", send("oi")).await.unwrap_err();
    assert_eq!(
        (failed.fault.code(), failed.sent),
        ("UNKNOWN_ACCOUNT", Sent::No)
    );
    let asked = asked.lock().unwrap();
    assert_eq!(asked.len(), good.len());
    assert!(asked.iter().all(|request| request["expectAccount"] == ONE));
    assert_eq!(asked[4]["ifLatestIncoming"], "M1");
    assert_eq!(asked[5].get("ifLatestIncoming"), Some(&Value::Null));
    assert!(!seen.lock().unwrap().contains(&"stop".to_owned()));
}

/// The difference between giving the text back and never offering to send it again.
#[tokio::test]
async fn a_failure_says_whether_the_message_can_have_left() {
    let root = Directory::new();
    let directory = root.account("a");
    let behavior = |request: &Value| {
        let refuse = |code: &str, reason: &str| {
            line(json!({
                "id": request["id"], "ok": false, "code": code, "error": "<b>texto</b>",
                "details": { "reason": reason },
            }))
        };
        match request["text"].as_str() {
            None => answer(request, ONE, 1),
            Some("recusada") => refuse("PRECONDITION_FAILED", "mapping-conflict"),
            Some("motivo-inventado") => refuse("PRECONDITION_FAILED", "<b>x</b>"),
            Some("argumento") => refuse("INVALID_ARGUMENT", ""),
            Some("estado-local") => refuse("LOCAL_STATE", ""),
            Some("sem-codigo") => refuse("<b>x</b>", ""),
            Some("fechou") => Some(Vec::new()),
            Some("cortada") => Some(b"{\"ok\":true".to_vec()),
            Some("estranha") => Some(b"{}\n".to_vec()),
            _ => None,
        }
    };
    let seen = runtime(&directory, Arc::new(behavior));
    let mut app = App::start(vec![local(ONE, &directory)], options());
    app.until_status(ONE, Status::Connected).await;
    let cases = [
        (
            "recusada",
            "PRECONDITION_FAILED",
            Sent::No,
            Some("mapping-conflict"),
        ),
        ("motivo-inventado", "PRECONDITION_FAILED", Sent::No, None),
        ("argumento", "INVALID_ARGUMENT", Sent::No, None),
        ("estado-local", "LOCAL_STATE", Sent::Unknown, None),
        ("sem-codigo", "UNKNOWN", Sent::Unknown, None),
        ("fechou", "NOT_RUNNING", Sent::Unknown, None),
        ("cortada", "NOT_RUNNING", Sent::Unknown, None),
        ("estranha", "PROTOCOL", Sent::Unknown, None),
        ("calada", "TIMEOUT", Sent::Unknown, None),
    ];
    for (text, code, sent, reason) in cases {
        let failed = app.act(ONE, send(text)).await.unwrap_err();
        assert_eq!(
            (failed.fault.code(), failed.sent, failed.reason),
            (code, sent, reason),
            "{text}"
        );
    }
    // Each was asked once, whatever happened to it.
    let sends = || {
        let seen = seen.lock().unwrap();
        seen.iter().filter(|command| *command == "send").count()
    };
    assert_eq!(sends(), cases.len());
    assert!(!app.bridge.is_acting());

    // Without a runtime to connect to, nothing can have left.
    std::fs::remove_file(directory.join("control.sock")).unwrap();
    let failed = app.act(ONE, send("oi")).await.unwrap_err();
    assert_eq!(failed.sent, Sent::No);
    assert_eq!(sends(), cases.len());
}

#[tokio::test]
async fn an_action_waits_longer_than_a_read_and_the_reads_do_not_hold_it() {
    let root = Directory::new();
    let directory = root.account("a");
    runtime(
        &directory,
        Arc::new(|request| match request["command"].as_str() {
            Some("chats") if request["limit"] == 5 => None,
            _ => answer(request, ONE, 1),
        }),
    );
    let slow = whatscli_bridge::Options {
        timeout: Duration::from_secs(5),
        ..options()
    };
    let mut app = App::start(vec![local(ONE, &directory)], slow);
    app.until_status(ONE, Status::Connected).await;
    let stuck = async {
        tokio::join!(
            app.chats(ONE),
            app.chats(ONE),
            app.chats(ONE),
            app.chats(ONE)
        )
    };
    tokio::select! {
        _ = stuck => panic!("the reads are stuck"),
        done = async {
            tokio::time::sleep(Duration::from_millis(100)).await;
            app.act(ONE, send("oi")).await
        } => assert!(done.is_ok()),
    }
}

/// The runtime answers for the account it holds, not for the one the socket had before.
#[tokio::test]
async fn an_action_never_reaches_another_account() {
    let root = Directory::new();
    let directory = root.account("a");
    let linked = Arc::new(Mutex::new((ONE, 1)));
    let now = linked.clone();
    runtime(
        &directory,
        Arc::new(move |request| {
            let (number, pid) = *now.lock().unwrap();
            answer(request, number, pid)
        }),
    );
    let slow = whatscli_bridge::Options {
        rest: Duration::from_secs(60),
        ..options()
    };
    let mut app = App::start(vec![local(ONE, &directory)], slow);
    app.until_status(ONE, Status::Connected).await;
    // The same account in another process did it: that is an answer, not a doubt.
    *linked.lock().unwrap() = (ONE, 2);
    assert!(app.act(ONE, send("oi")).await.is_ok());
    app.until_status(ONE, Status::Connected).await;
    *linked.lock().unwrap() = (TWO, 3);
    let failed = app.act(ONE, send("oi")).await.unwrap_err();
    assert_eq!(
        (failed.fault.code(), failed.sent),
        ("ACCOUNT_MISMATCH", Sent::No)
    );
    app.until_status(ONE, Status::WrongAccount).await;
    let failed = app.act(ONE, send("oi")).await.unwrap_err();
    assert_eq!(
        (failed.fault.code(), failed.sent),
        ("NOT_CONNECTED", Sent::No)
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_message_without_an_answer_is_found_in_the_history_later() {
    let root = Directory::new();
    let [world, _] = World::pair();
    let directory = root.account(ONE);
    let listener = fictional_server::listen(&directory.join("control.sock")).unwrap();
    let world = Arc::new(Mutex::new(world));
    tokio::spawn(fictional_server::serve(listener, world.clone()));
    let messages = json!({ "command": "messages", "jid": JID, "limit": 5, "offset": 0 });
    {
        let mut app = App::start(vec![local(ONE, &directory)], options());
        app.until_status(ONE, Status::Connected).await;
        world.lock().unwrap().set_mood(Mood::Lost);
        let failed = app.act(ONE, send("Chegou?")).await.unwrap_err();
        assert_eq!(failed.sent, Sent::Unknown);
    }
    // The app closed, and opens again.
    let mut app = App::start(vec![local(ONE, &directory)], options());
    app.until_status(ONE, Status::Connected).await;
    let rows = app.call(ONE, messages).await.unwrap();
    let sent = rows
        .as_array()
        .unwrap()
        .iter()
        .filter(|row| row["text"] == "Chegou?");
    assert_eq!(sent.count(), 1);
    let request = json!({ "command": "request", "key": key(1) });
    let record = app.call(ONE, request).await.unwrap();
    assert_eq!(record["messageId"], rows[0]["id"]);
}

fn send_sticker(hash: &str) -> Value {
    json!({ "command": "send-sticker", "key": key(8), "jid": JID, "sticker": hash })
}

fn forward(id: &str) -> Value {
    json!({
        "command": "forward", "key": key(9), "jid": JID,
        "source": { "jid": "120363000000001000@g.us", "id": id, "fromMe": false },
    })
}

/// It waits while a file is on its way there, and only the runtime's word says that nothing left.
#[tokio::test]
async fn a_forward_waits_its_turn_and_says_what_the_runtime_lacks() {
    let root = Directory::new();
    let directory = root.account("a");
    let busy = Arc::new(Mutex::new(2));
    let left = busy.clone();
    let seen = runtime(
        &directory,
        Arc::new(move |request| {
            let refuse = |code: &str, details: Value| {
                line(json!({
                    "id": request["id"], "ok": false, "code": code, "error": "x", "details": details,
                }))
            };
            match request["source"]["id"].as_str() {
                Some("OCUPADO") if *left.lock().unwrap() > 0 => {
                    *left.lock().unwrap() -= 1;
                    refuse(
                        "PRECONDITION_FAILED",
                        json!({ "reason": "too-many-uploads" }),
                    )
                }
                Some("ANTIGO") => refuse("INVALID_ARGUMENT", Value::Null),
                Some("FIGURINHA") => refuse(
                    "PRECONDITION_FAILED",
                    json!({ "reason": "not-forwardable" }),
                ),
                Some("NAO-SUBIU") => line(json!({
                    "id": request["id"], "ok": true, "pid": 1, "connection": "open",
                    "data": { "attempt": "uncertain", "notSent": "upload-failed" },
                })),
                Some("FECHOU") => Some(Vec::new()),
                _ => answer(request, ONE, 1),
            }
        }),
    );
    let mut app = App::start(vec![local(ONE, &directory)], options());
    app.until_status(ONE, Status::Connected).await;
    assert!(app.act(ONE, forward("OCUPADO")).await.is_ok());
    let asked = || {
        let seen = seen.lock().unwrap();
        seen.iter().filter(|command| *command == "forward").count()
    };
    assert_eq!(asked(), 3);
    for (id, code, sent, reason) in [
        ("ANTIGO", "FORWARD_OUTDATED", Sent::No, None),
        (
            "FIGURINHA",
            "PRECONDITION_FAILED",
            Sent::No,
            Some("not-forwardable"),
        ),
        ("NAO-SUBIU", "SEND_NOT_UPLOADED", Sent::No, None),
        ("FECHOU", "NOT_RUNNING", Sent::Unknown, None),
    ] {
        let failed = app.act(ONE, forward(id)).await.unwrap_err();
        assert_eq!(
            (failed.fault.code(), failed.sent, failed.reason),
            (code, sent, reason),
            "{id}"
        );
    }
    // None of them was asked again.
    assert_eq!(asked(), 7);
}

#[tokio::test]
async fn a_sticker_waits_its_turn_and_is_asked_once() {
    let root = Directory::new();
    let directory = root.account("a");
    let busy = Arc::new(Mutex::new(2));
    let hash = |letter: &str| letter.repeat(64);
    let seen = runtime(
        &directory,
        Arc::new(move |request| {
            let refuse = |code: &str, details: Value| {
                line(json!({
                    "id": request["id"], "ok": false, "code": code, "error": "x", "details": details,
                }))
            };
            match request["sticker"].as_str().map(|hash| &hash[..1]) {
                Some("a") if *busy.lock().unwrap() > 0 => {
                    *busy.lock().unwrap() -= 1;
                    refuse(
                        "PRECONDITION_FAILED",
                        json!({ "reason": "too-many-uploads" }),
                    )
                }
                Some("b") => refuse("INVALID_ARGUMENT", Value::Null),
                Some("c") => refuse(
                    "PRECONDITION_FAILED",
                    json!({ "reason": "sticker-not-kept" }),
                ),
                Some("d") => line(json!({
                    "id": request["id"], "ok": true, "pid": 1, "connection": "open",
                    "data": { "attempt": "uncertain", "notSent": "upload-failed" },
                })),
                Some("e") => Some(Vec::new()),
                _ => answer(request, ONE, 1),
            }
        }),
    );
    let mut app = App::start(vec![local(ONE, &directory)], options());
    app.until_status(ONE, Status::Connected).await;
    assert!(app.act(ONE, send_sticker(&hash("a"))).await.is_ok());
    let asked = || {
        let seen = seen.lock().unwrap();
        seen.iter()
            .filter(|command| *command == "send-sticker")
            .count()
    };
    assert_eq!(asked(), 3);
    for (letter, code, sent, reason) in [
        ("b", "STICKERS_OUTDATED", Sent::No, None),
        (
            "c",
            "PRECONDITION_FAILED",
            Sent::No,
            Some("sticker-not-kept"),
        ),
        ("d", "SEND_NOT_UPLOADED", Sent::No, None),
        ("e", "NOT_RUNNING", Sent::Unknown, None),
    ] {
        let failed = app.act(ONE, send_sticker(&hash(letter))).await.unwrap_err();
        assert_eq!(
            (failed.fault.code(), failed.sent, failed.reason),
            (code, sent, reason),
            "{letter}"
        );
    }
    // None of them was asked again.
    assert_eq!(asked(), 7);
}
