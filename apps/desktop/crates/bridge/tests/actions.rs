//! What the owner does: at most once, only in the named account, and never said to have failed
//! when it may have happened.

mod support;

use std::sync::{Arc, Mutex};
use std::time::Duration;

use fictional_server::Mood;
use serde_json::{Value, json};
use support::{App, Directory, answer, count, key, line, local, options, runtime, serve, with};
use whatscli_bridge::{Sent, Status};

const ONE: &str = "12025550100";
const TWO: &str = "12025550150";
const JID: &str = "12025550101@s.whatsapp.net";

fn send(text: &str) -> Value {
    json!({ "command": "send", "key": key(1), "jid": JID, "text": text })
}

fn mentioning(text: &str, mentions: Value) -> Value {
    let words = json!({ "text": text, "mentions": mentions });
    json!({ "command": "send", "key": key(1), "jid": "120363000000001000@g.us", "text": words })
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
    let save = json!({
        "command": "save-contact", "key": key(9), "jid": JID, "firstName": "Bia", "lastName": "",
        "onPhone": true, "was": { "saved": false },
    });
    let silent = json!({ "saved": true, "firstName": "B", "lastName": "R", "onPhone": null });
    let good = [
        send("oi"),
        with(send("oi"), "quote", target.clone()),
        react.clone(),
        mentioning("Oi, @900000001", json!(["900000001@lid"])),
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
        with(
            with(edit.clone(), "jid", json!("120363000000001000@g.us")),
            "text",
            json!({ "text": "Oi, @900000001", "mentions": ["900000001@lid"] }),
        ),
        unpin.clone(),
        pinned.clone(),
        save.clone(),
        // What the contact did not say goes on so.
        with(
            with(save.clone(), "was", silent.clone()),
            "onPhone",
            Value::Null,
        ),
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
        // Only people, of a group, and with nothing else said.
        mentioning("Oi", json!([])),
        mentioning("Oi", json!(["120363000000001000@g.us"])),
        mentioning(" ", json!([JID])),
        with(mentioning("Oi", json!([JID])), "jid", json!(JID)),
        with(
            send("oi"),
            "text",
            json!({ "text": "Oi", "mentions": [JID], "all": true }),
        ),
        // An agent's key, one of the retired terminal interface, and one that is not unique.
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
        // A contact is of a number, has a name, and is told from what it was.
        with(save.clone(), "jid", json!("900000001@lid")),
        with(save.clone(), "firstName", json!(" ")),
        with(save.clone(), "lastName", json!("a\nb")),
        with(save.clone(), "onPhone", Value::Null),
        without(save.clone(), "onPhone"),
        with(save.clone(), "was", json!({ "saved": true })),
        with(save.clone(), "was", without(silent, "onPhone")),
        without(save, "was"),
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
    let mentions = json!({ "text": "Oi, @900000001", "mentions": ["900000001@lid"] });
    assert_eq!(asked[3]["text"], mentions);
    assert_eq!(asked[5]["ifLatestIncoming"], "M1");
    assert_eq!(asked[6].get("ifLatestIncoming"), Some(&Value::Null));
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
        let recorded = |not_sent: &str| {
            line(json!({
                "id": request["id"], "ok": true, "pid": 1, "connection": "open",
                "data": { "attempt": "uncertain", "notSent": not_sent },
            }))
        };
        match request["text"].as_str() {
            None => answer(request, ONE, 1),
            Some("caiu") => recorded("connection-lost"),
            Some("prova-nova") => recorded("<b>x</b>"),
            Some("contato") => recorded("contact-changed"),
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
        ("caiu", "SEND_NOT_WRITTEN", Sent::No, None),
        (
            "contato",
            "PRECONDITION_FAILED",
            Sent::No,
            Some("contact-changed"),
        ),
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
    let sends = || count(&seen, "send");
    assert_eq!(sends(), cases.len());
    // A proof that the app does not know proves nothing to it.
    assert!(app.act(ONE, send("prova-nova")).await.is_ok());
    assert!(!app.bridge.is_acting());

    // Without a runtime to connect to, nothing can have left.
    std::fs::remove_file(directory.join("control.sock")).unwrap();
    let failed = app.act(ONE, send("oi")).await.unwrap_err();
    assert_eq!(failed.sent, Sent::No);
    assert_eq!(sends(), cases.len() + 1);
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
    let directory = root.account(ONE);
    let world = serve(&directory);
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

#[tokio::test]
async fn a_mention_never_leaves_as_bare_digits() {
    let root = Directory::new();
    let directory = root.account("a");
    let world = serve(&directory);
    let mut app = App::start(vec![local(ONE, &directory)], options());
    app.until_status(ONE, Status::Connected).await;
    let chats = app.chats(ONE).await.unwrap();
    let mut jids = chats.as_array().unwrap().iter().map(|chat| &chat["jid"]);
    let group = jids.find(|jid| jid.as_str().unwrap().ends_with("@g.us"));
    let group = json!(group.unwrap());
    let ask = |last: u32, person: &str| {
        let text = format!("Oi, @{}", person.split('@').next().unwrap());
        let command = with(mentioning(&text, json!([person])), "key", json!(key(last)));
        with(command, "jid", group.clone())
    };
    let member = "12025550102@s.whatsapp.net";
    app.act(ONE, ask(1, member)).await.unwrap();
    let query = json!({ "command": "messages", "jid": group, "limit": 1, "offset": 0 });
    let rows = app.call(ONE, query).await.unwrap();
    assert_eq!(rows[0]["text"], "Oi, @12025550102");
    assert_eq!(rows[0]["mentions"], json!([member]));

    let failed = app.act(ONE, ask(2, "12025550199@s.whatsapp.net")).await;
    let reason = failed.unwrap_err().reason;
    assert_eq!(reason, Some("mentioned-not-in-group"));
    // A runtime from before mentions refuses all of it, and the app says why.
    world.lock().unwrap().set_mood(Mood::Older);
    let target = json!({ "id": rows[0]["id"], "fromMe": true });
    let edit = with(ask(4, member), "command", json!("edit"));
    let edit = with(with(edit, "target", target), "waitAckMs", json!(5000));
    for command in [ask(3, member), edit] {
        let failed = app.act(ONE, command).await.unwrap_err();
        assert_eq!(
            (failed.fault.code(), failed.sent),
            ("SEND_MENTIONS_OUTDATED", Sent::No)
        );
    }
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
/// The first letter of what is sent says how the runtime takes it.
async fn waits_its_turn(
    command: &str,
    ask: impl Fn(&str) -> Value,
    outdated: &str,
    lacked: &'static str,
) {
    let root = Directory::new();
    let directory = root.account("a");
    let busy = Mutex::new(2);
    let seen = runtime(
        &directory,
        Arc::new(move |request| {
            let refuse = |code: &str, details: Value| {
                line(json!({
                    "id": request["id"], "ok": false, "code": code, "error": "x", "details": details,
                }))
            };
            let sent = request["sticker"].as_str();
            match sent.or(request["source"]["id"].as_str()).map(|id| &id[..1]) {
                Some("a") if *busy.lock().unwrap() > 0 => {
                    *busy.lock().unwrap() -= 1;
                    refuse(
                        "PRECONDITION_FAILED",
                        json!({ "reason": "too-many-uploads" }),
                    )
                }
                Some("b") => refuse("INVALID_ARGUMENT", Value::Null),
                Some("c") => refuse("PRECONDITION_FAILED", json!({ "reason": lacked })),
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
    assert!(app.act(ONE, ask(&"a".repeat(64))).await.is_ok());
    assert_eq!(count(&seen, command), 3);
    for (letter, code, sent, reason) in [
        ("b", outdated, Sent::No, None),
        ("c", "PRECONDITION_FAILED", Sent::No, Some(lacked)),
        ("d", "SEND_NOT_UPLOADED", Sent::No, None),
        ("e", "NOT_RUNNING", Sent::Unknown, None),
    ] {
        let failed = app.act(ONE, ask(&letter.repeat(64))).await.unwrap_err();
        assert_eq!(
            (failed.fault.code(), failed.sent, failed.reason),
            (code, sent, reason),
            "{letter}"
        );
    }
    // None of them was asked again.
    assert_eq!(count(&seen, command), 7);
}

#[tokio::test]
async fn a_forward_waits_its_turn_and_says_what_the_runtime_lacks() {
    waits_its_turn("forward", forward, "FORWARD_OUTDATED", "not-forwardable").await;
}

#[tokio::test]
async fn a_sticker_waits_its_turn_and_is_asked_once() {
    waits_its_turn(
        "send-sticker",
        send_sticker,
        "STICKERS_OUTDATED",
        "sticker-not-kept",
    )
    .await;
}
