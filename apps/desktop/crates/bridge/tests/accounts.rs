//! Accounts over local sockets: what is asked, when, and what is believed.

mod support;

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use fictional_server::World;
use serde_json::{Value, json};
use support::{App, Directory, answer, count, line, local, options, runtime};
use whatscli_bridge::{Event, Next, Status};

const ONE: &str = "12025550100";
const TWO: &str = "12025550150";

#[tokio::test(flavor = "multi_thread")]
async fn two_accounts_of_the_fictional_server_stay_apart() {
    let root = Directory::new();
    let mut accounts = Vec::new();
    let mut worlds = Vec::new();
    for world in World::pair() {
        let directory = root.account(&world.number);
        accounts.push(local(&world.number, &directory));
        let listener = fictional_server::listen(&directory.join("control.sock")).unwrap();
        let world = Arc::new(Mutex::new(world));
        worlds.push(world.clone());
        tokio::spawn(fictional_server::serve(listener, world));
    }
    let mut app = App::start(accounts, options());
    app.until_all_connected().await;
    let messages =
        |jid: &str| json!({ "command": "messages", "jid": jid, "limit": 100, "offset": 0 });
    let first = app
        .call(ONE, messages("12025550101@s.whatsapp.net"))
        .await
        .unwrap();
    assert_eq!(first.as_array().unwrap().len(), 100);
    // The same request on the other account finds nothing of the first.
    let other = app
        .call(TWO, messages("12025550101@s.whatsapp.net"))
        .await
        .unwrap();
    assert_eq!(other, json!([]));

    let jid = worlds[1].lock().unwrap().receive(Some("Olá"));
    let event = app
        .until(|event| matches!(event, Event::Changed { .. }))
        .await;
    assert_eq!(
        event,
        Event::Changed {
            account: TWO.to_owned()
        }
    );
    let newest = app.call(TWO, messages(&jid)).await.unwrap();
    assert_eq!(newest[0]["text"], "Olá");
}

#[tokio::test]
async fn refuses_everything_but_the_read_commands_before_the_socket() {
    let root = Directory::new();
    let directory = root.account("a");
    let seen = runtime(&directory, Arc::new(|request| answer(request, ONE, 1)));
    let mut app = App::start(vec![local(ONE, &directory)], options());
    app.until_status(ONE, Status::Connected).await;
    for command in [
        "send",
        "send-file",
        "send-contact",
        "archive",
        "mark-read",
        "download",
        "backup",
        "stop",
        "reconnect",
        "resync",
        "drop-connection",
        "pair-qr",
        "pair-code",
        "observability",
        "resolve",
        "contacts",
        "incoming",
        "Status",
        "",
    ] {
        let request = json!({
            "command": command, "jid": "12025550101@s.whatsapp.net", "key": "k", "text": "t",
        });
        assert_eq!(
            app.call(ONE, request).await,
            Err("NOT_ALLOWED"),
            "{command}"
        );
    }
    // Nor can an allowed command carry anything else to the socket.
    for request in [
        json!({ "command": "status", "expectAccount": TWO }),
        json!({ "command": "status", "id": "x" }),
        json!({ "command": "chat", "jid": ["x"] }),
        json!({ "command": "request", "key": "k".repeat(200_000) }),
        json!("status"),
    ] {
        assert_eq!(app.call(ONE, request).await, Err("NOT_ALLOWED"));
    }
    assert_eq!(app.chats("12025550199").await, Err("UNKNOWN_ACCOUNT"));
    let seen = seen.lock().unwrap();
    let own = ["status", "chats", "events"];
    assert!(
        seen.iter().all(|command| own.contains(&command.as_str())),
        "{seen:?}"
    );
    assert_eq!(seen.iter().filter(|command| *command == "chats").count(), 1);
}

#[tokio::test]
async fn the_wrong_account_is_never_asked_for_anything_else() {
    let root = Directory::new();
    let directory = root.account("a");
    let seen = runtime(&directory, Arc::new(|request| answer(request, TWO, 1)));
    let mut app = App::start(vec![local(ONE, &directory)], options());
    let reason = app.until_status(ONE, Status::WrongAccount).await;
    assert!(reason.contains("não é o esperado"));
    assert_eq!(app.chats(ONE).await, Err("NOT_CONNECTED"));
    tokio::time::sleep(Duration::from_millis(300)).await;
    let seen = seen.lock().unwrap();
    assert!(seen.len() > 1, "it checks again");
    assert!(seen.iter().all(|command| command == "status"), "{seen:?}");
}

#[tokio::test]
async fn another_number_or_a_lid_is_not_the_expected_account() {
    for jid in [
        json!("12025550199@s.whatsapp.net"),
        json!("12025550100@lid"),
        json!("12025550100"),
    ] {
        let root = Directory::new();
        let directory = root.account("a");
        let data = json!({ "accountJid": jid });
        runtime(
            &directory,
            Arc::new(move |request| line(json!({ "id": request["id"], "ok": true, "data": data }))),
        );
        let mut app = App::start(vec![local(ONE, &directory)], options());
        app.until_status(ONE, Status::WrongAccount).await;
    }
}

/// Another process on the same socket may be another account, even if nothing failed between.
#[tokio::test]
async fn a_restarted_runtime_is_confirmed_again_before_anything_else() {
    let root = Directory::new();
    let directory = root.account("a");
    let pid = Arc::new(AtomicU64::new(1));
    let process = pid.clone();
    let seen = runtime(
        &directory,
        Arc::new(move |request| answer(request, ONE, process.load(Ordering::Relaxed))),
    );
    // Long intervals, so that the call is what notices.
    let slow = whatscli_bridge::Options {
        rest: Duration::from_secs(60),
        ..options()
    };
    let mut app = App::start(vec![local(ONE, &directory)], slow);
    app.until_status(ONE, Status::Connected).await;
    pid.store(2, Ordering::Relaxed);
    seen.lock().unwrap().clear();
    assert_eq!(app.chats(ONE).await, Err("NOT_CONNECTED"));
    app.until_status(ONE, Status::Connected).await;
    assert_eq!(app.chats(ONE).await, Ok(json!([])));
    assert_eq!(
        *seen.lock().unwrap(),
        ["chats", "status", "chats", "events", "chats"]
    );
}

#[tokio::test]
async fn an_account_that_changed_under_the_link_is_refused_by_the_runtime() {
    let root = Directory::new();
    let directory = root.account("a");
    let changed = Arc::new(Mutex::new(ONE));
    let linked = changed.clone();
    runtime(
        &directory,
        Arc::new(move |request| answer(request, *linked.lock().unwrap(), 1)),
    );
    let mut app = App::start(vec![local(ONE, &directory)], options());
    app.until_status(ONE, Status::Connected).await;
    *changed.lock().unwrap() = TWO;
    app.until_status(ONE, Status::WrongAccount).await;
    assert_eq!(app.chats(ONE).await, Err("NOT_CONNECTED"));
}

#[tokio::test]
async fn malformed_oversized_and_mismatched_answers_are_discarded() {
    let respond = |request: &Value| {
        let id = &request["id"];
        let good = json!({ "id": id, "ok": true, "pid": 1, "data": [] }).to_string();
        Some(match request["jid"].as_str()? {
            "malformed" => b"{\"ok\":true,\n".to_vec(),
            "not-an-object" => b"[]\n".to_vec(),
            "not-utf8" => b"{\"id\":\"\xff\"}\n".to_vec(),
            "no-ok" => format!("{}\n", json!({ "id": id, "data": [] })).into_bytes(),
            "other-id" => b"{\"id\":\"desktop-0-0\",\"ok\":true,\"pid\":1,\"data\":[]}\n".to_vec(),
            "oversized" => {
                let mut answer = good.replace("[]", &format!("\"{}\"", "x".repeat(8 << 20)));
                answer.push('\n');
                answer.into_bytes()
            }
            "closed" => Vec::new(),
            "cut" => good.into_bytes(),
            "refused" => format!(
                "{}\n",
                json!({ "id": id, "ok": false, "code": "LOCAL_STATE" })
            )
            .into_bytes(),
            "invented-code" => {
                format!("{}\n", json!({ "id": id, "ok": false, "code": "<b>x</b>" })).into_bytes()
            }
            _ => return None,
        })
    };
    let root = Directory::new();
    let directory = root.account("a");
    runtime(
        &directory,
        Arc::new(move |request| {
            if request["jid"].is_null() {
                answer(request, ONE, 1)
            } else {
                respond(request)
            }
        }),
    );
    let mut app = App::start(vec![local(ONE, &directory)], options());
    app.until_status(ONE, Status::Connected).await;
    for (jid, code) in [
        ("malformed", "PROTOCOL"),
        ("not-an-object", "PROTOCOL"),
        ("not-utf8", "PROTOCOL"),
        ("no-ok", "PROTOCOL"),
        ("other-id", "PROTOCOL"),
        ("oversized", "PROTOCOL"),
        ("closed", "NOT_RUNNING"),
        ("cut", "NOT_RUNNING"),
        ("refused", "LOCAL_STATE"),
        ("invented-code", "UNKNOWN"),
        ("silent", "TIMEOUT"),
    ] {
        let request = json!({ "command": "chat", "jid": jid });
        assert_eq!(app.call(ONE, request).await, Err(code), "{jid}");
    }
}

#[tokio::test]
async fn a_silent_account_blocks_neither_itself_nor_another() {
    let root = Directory::new();
    let (slow, good, gone) = (
        root.account("slow"),
        root.account("good"),
        root.account("gone"),
    );
    let behavior = |request: &Value| match request["command"].as_str() {
        Some("chats") if request["limit"] == 5 => None,
        _ => answer(request, ONE, 1),
    };
    let seen = runtime(&slow, Arc::new(behavior));
    runtime(&good, Arc::new(|request| answer(request, TWO, 1)));
    let missing = "12025550199";
    let mut app = App::start(
        vec![local(ONE, &slow), local(missing, &gone), local(TWO, &good)],
        options(),
    );
    while app.bridge.states()[0].status != Status::Connected
        || app.bridge.states()[2].status != Status::Connected
    {
        app.until(|_| true).await;
    }
    let started = Instant::now();
    let stuck = async {
        let calls = [app.chats(ONE), app.chats(ONE), app.chats(ONE)];
        let [a, b, c] = calls;
        let more = async { tokio::join!(app.chats(ONE), app.chats(ONE), app.chats(ONE)) };
        tokio::join!(a, b, c, more)
    };
    let quick = async {
        for _ in 0..20 {
            assert_eq!(app.chats(TWO).await, Ok(json!([])));
        }
        // Counted while the first ones are still stuck: once they expire, their turns are free.
        (started.elapsed(), count(&seen, "chats"))
    };
    let (stuck, (quick, reached)) = tokio::join!(stuck, quick);
    assert_eq!(stuck.0, Err("TIMEOUT"));
    assert_eq!(stuck.3.2, Err("TIMEOUT"));
    assert!(quick < Duration::from_millis(300), "{quick:?}");
    // At most four at a time reached the runtime, and its journal was still read meanwhile.
    // One more from confirming the account.
    assert_eq!(reached, 4 + 1);
    assert!(count(&seen, "events") > 3);
    assert_eq!(app.bridge.states()[1].status, Status::Offline);
}

#[tokio::test]
async fn a_hidden_window_reads_less_and_catches_up_when_shown() {
    let root = Directory::new();
    let directory = root.account("a");
    let seen = runtime(&directory, Arc::new(|request| answer(request, ONE, 1)));
    let mut app = App::start(vec![local(ONE, &directory)], options());
    app.until_status(ONE, Status::Connected).await;
    app.bridge.set_visible(false);
    tokio::time::sleep(Duration::from_millis(100)).await;
    let before = seen.lock().unwrap().len();
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(seen.lock().unwrap().len(), before);
    app.bridge.set_visible(true);
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(seen.lock().unwrap().len() > before);
}

#[tokio::test]
async fn tells_a_missing_account_from_a_stopped_runtime() {
    let root = Directory::new();
    let missing = root.0.join("missing");
    let mut app = App::start(vec![local(ONE, &missing)], options());
    let reason = app.until_status(ONE, Status::Offline).await;
    assert!(reason.contains("Não há conta do CLI"), "{reason}");

    let directory = root.account("a");
    let mut app = App::start(vec![local(ONE, &directory)], options());
    let reason = app.until_status(ONE, Status::Offline).await;
    assert_eq!(reason, "A conta está desligada.");
    let state = app.bridge.states().remove(0);
    assert_eq!((state.command, state.next), (None, Some(Next::TurnOn)));

    // And it is found once it starts, status first.
    let seen = runtime(&directory, Arc::new(|request| answer(request, ONE, 1)));
    app.until_status(ONE, Status::Connected).await;
    assert_eq!(seen.lock().unwrap()[0], "status");
    assert_eq!(app.bridge.states()[0].next, None);
}

#[tokio::test]
async fn tells_a_runtime_without_a_number_and_one_too_old() {
    let old_row = json!([{ "jid": "12025550101@s.whatsapp.net" }]);
    let code_pending = json!({
        "accountJid": "12025550100@s.whatsapp.net", "hasLinkedCredentials": false,
    });
    let cases = [
        (code_pending, json!([]), "sem número", "pair qr"),
        (
            json!({ "accountJid": null }),
            json!([]),
            "sem número",
            "pair qr",
        ),
        (
            json!({ "accountJid": "12025550100@s.whatsapp.net" }),
            old_row,
            "versão antiga",
            "stop",
        ),
    ];
    for (status, chats, reason, action) in cases {
        let root = Directory::new();
        let directory = root.account("a");
        let behavior = move |request: &Value| {
            let data = if request["command"] == "status" {
                &status
            } else {
                &chats
            };
            line(json!({ "id": request["id"], "ok": true, "pid": 1, "data": data }))
        };
        runtime(&directory, Arc::new(behavior));
        let mut account = local(ONE, &directory);
        account.account = Some("teste".into());
        let mut app = App::start(vec![account], options());
        let shown = app.until_status(ONE, Status::Offline).await;
        assert!(shown.contains(reason), "{shown}");
        let command = app.bridge.states()[0].command.clone().unwrap();
        assert_eq!(
            command,
            format!("node dist/src/cli.js --account teste {action}")
        );
        assert_eq!(app.chats(ONE).await, Err("NOT_CONNECTED"));
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_conversation_is_read_by_day_and_an_unknown_time_zone_is_told_from_an_older_runtime() {
    let root = Directory::new();
    let [world, _] = World::pair();
    let directory = root.account(&world.number);
    let accounts = vec![local(&world.number, &directory)];
    let listener = fictional_server::listen(&directory.join("control.sock")).unwrap();
    let world = Arc::new(Mutex::new(world));
    tokio::spawn(fictional_server::serve(listener, world.clone()));
    let mut app = App::start(accounts, options());
    app.until_all_connected().await;
    let jid = world.lock().unwrap().receive(Some("Olá"));
    let days = |zone: &str| json!({ "command": "message-days", "jid": jid, "month": "2026-12", "timeZone": zone });
    let since = app
        .call(
            ONE,
            json!({
                "command": "messages-since", "jid": jid, "since": "1970-01-01T00:00:00.000Z",
                "timeZone": "UTC", "limit": 1, "include": ["media-preview"],
            }),
        )
        .await
        .unwrap();
    let next = since["next"].as_str().unwrap();
    let after =
        json!({ "command": "messages", "jid": jid, "limit": 1, "offset": 0, "afterId": next });
    let after = app.call(ONE, after).await.unwrap();
    assert_ne!(after["messages"][0]["id"], since["messages"][0]["id"]);
    assert!(app.call(ONE, days("UTC")).await.unwrap()["days"].is_array());
    let unknown = app.call(ONE, days("Lua/Tranquilidade")).await;
    assert_eq!(unknown, Err("unknown-time-zone"));
    world
        .lock()
        .unwrap()
        .set_mood(fictional_server::Mood::Older);
    let older = app.call(ONE, days("UTC")).await;
    assert_eq!(older, Err("INVALID_ARGUMENT"));
}
