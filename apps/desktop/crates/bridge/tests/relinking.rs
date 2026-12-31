//! An account that the phone took out is linked again in its place, or stays as it was. Every
//! runtime here is invented.

mod support;

use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use fictional_server::Shared;
use serde_json::{Value, json};
use support::{
    App, Directory, answer, count, line, local, options, programs, remote, runtime, serve, starts,
    until,
};
use whatscli_bridge::settings::AccountSettings;
use whatscli_bridge::{Change, Fault, Next, Options, Status, Step};

const ONE: &str = "12025550100";

fn does(world: &Shared, what: &str) {
    assert!(world.lock().unwrap().phone_does(what));
}

async fn until_next(app: &mut App, next: Option<Next>) {
    while app.bridge.states()[0].next != next {
        app.until(|_| true).await;
    }
}

fn with_programs(root: &Directory) -> Options {
    Options {
        accounts: Some(root.0.join("accounts.json")),
        runtimes: Some(root.0.join("runtimes.json")),
        programs: Some(programs(root)),
        timeout: Duration::from_secs(5),
        ..options()
    }
}

/// An account that the app made, whose runtime it turns on.
fn made(root: &Directory) -> (PathBuf, AccountSettings) {
    let directory = root.account("1");
    fs::write(directory.join("probe.sqlite"), "").unwrap();
    let mut account = local(ONE, &directory);
    account.added_here = true;
    (directory, account)
}

#[tokio::test]
async fn the_account_comes_back_in_its_place_with_its_chats() {
    let root = Directory::new();
    let directory = root.account("1");
    let world = serve(&directory);
    let mut app = App::start(vec![local(ONE, &directory)], options());
    app.until_all_connected().await;
    let before = app.chats(ONE).await.unwrap();
    let steps = Mutex::new(vec![]);
    let relink = || {
        app.bridge
            .relink(ONE, |step| steps.lock().unwrap().push(step))
    };
    assert_eq!(relink().await, Err(Fault::NotAllowed));

    does(&world, "out");
    until("the notice", || {
        app.bridge.states()[0].next == Some(Next::Relink)
    })
    .await;
    // Nothing of it is lost meanwhile.
    assert_eq!(app.chats(ONE).await.unwrap(), before);
    let told = |wanted: fn(&Step) -> bool| steps.lock().unwrap().iter().any(wanted);
    let (linked, ()) = tokio::join!(relink(), async {
        until("the QR", || told(|step| matches!(step, Step::Qr { .. }))).await;
        let code = app.bridge.relinking_code(ONE).await;
        assert_eq!(code.as_deref(), Ok("AB3K9XQ2"));
        does(&world, "read");
        until("the phone", || told(|step| *step == Step::Linking)).await;
        // Confirmed, it cannot be given up any more: it only is no longer watched.
        does(&world, "linked");
    });
    assert_eq!(linked, Ok(()));
    until_next(&mut app, None).await;
    let state = app.bridge.states().remove(0);
    assert_eq!(
        (state.status, state.online),
        (Status::Connected, Some(true))
    );
    assert_eq!(app.chats(ONE).await.unwrap(), before);
}

#[tokio::test]
async fn another_number_or_who_gives_up_changes_nothing() {
    let root = Directory::new();
    let directory = root.account("1");
    let world = serve(&directory);
    does(&world, "out");
    let mut app = App::start(vec![local(ONE, &directory)], options());
    until_next(&mut app, Some(Next::Relink)).await;
    let steps = Mutex::new(vec![]);
    let relink = || {
        steps.lock().unwrap().clear();
        app.bridge
            .relink(ONE, |step| steps.lock().unwrap().push(step))
    };
    let has_qr = || {
        let steps = steps.lock().unwrap();
        steps.iter().any(|step| matches!(step, Step::Qr { .. }))
    };
    let (refused, ()) = tokio::join!(relink(), async {
        until("the QR", has_qr).await;
        does(&world, "other");
    });
    assert_eq!(refused, Ok(()));
    assert!(steps.lock().unwrap().last() == Some(&Step::OtherNumber));
    let asks = || async {
        let status = app.call(ONE, json!({ "command": "status" })).await;
        status.unwrap()["relink"]["state"].clone()
    };
    let (given_up, ()) = tokio::join!(relink(), async {
        until("the QR", has_qr).await;
        assert_eq!(asks().await, "waiting");
        app.bridge.stop_relinking(ONE).await;
    });
    assert_eq!(given_up, Ok(()));
    assert_eq!(asks().await, "available");
    // Also when the app ends, though this runtime goes on.
    let (ended, ()) = tokio::join!(relink(), async {
        until("the QR", has_qr).await;
        app.bridge.shutdown(Duration::ZERO).await;
    });
    assert_eq!(ended, Ok(()));
    assert_eq!(
        world.lock().unwrap().answer(&status())["data"]["relink"]["state"],
        "available"
    );
}

fn status() -> String {
    json!({ "id": "a", "command": "status" }).to_string()
}

/// A runtime that WhatsApp took out, with what `status` has besides.
fn out(request: &Value, relink: Option<Value>) -> Option<Vec<u8>> {
    let mut whole: Value = serde_json::from_slice(&answer(request, ONE, 1)?).unwrap();
    whole["connection"] = json!("close");
    whole["recovery"] = json!({ "state": "intervention-required", "reason": "logged-out" });
    if let (Some(relink), "status") = (relink, request["command"].as_str().unwrap()) {
        whole["data"]["relink"] = relink;
    }
    line(whole)
}

#[tokio::test]
async fn only_what_whatsapp_said_offers_it_and_never_on_another_computer() {
    let root = Directory::new();
    let directory = root.account("1");
    // A proxy answered HTTP 401: the runtime says that it is not sure.
    runtime(
        &directory,
        Arc::new(|request| out(request, Some(Value::Null))),
    );
    let mut app = App::start(vec![local(ONE, &directory)], options());
    app.until_status(ONE, Status::Connected).await;
    assert_eq!(app.bridge.states()[0].next, None);

    let far = root.account("2");
    let world = serve(&far);
    does(&world, "out");
    let ssh = root.fake_ssh(
        r#"while [ "$1" != "-L" ]; do shift; done
ln "$(dirname "$0")/2/control.sock" "${2%%:*}"
exec sleep 300"#,
    );
    let mut app = App::start(vec![remote(ONE, &far)], Options { ssh, ..options() });
    app.until_status(ONE, Status::Connected).await;
    assert_eq!(app.bridge.states()[0].next, None);
    assert_eq!(app.bridge.relink(ONE, |_| ()).await, Err(Fault::NotAllowed));
}

#[tokio::test]
async fn an_older_runtime_of_the_app_is_turned_on_again_and_that_of_others_is_not() {
    let root = Directory::new();
    let (directory, account) = made(&root);
    let mut app = App::start(vec![account], with_programs(&root));
    until("start", || starts(&directory) == 1).await;
    let socket = directory.join("control.sock");
    let stops = move |request: &Value| {
        if request["command"] == "stop" {
            fs::remove_file(&socket).unwrap();
        }
        out(request, None)
    };
    let seen = runtime(&directory, Arc::new(stops));
    let reason = app.until_status(ONE, Status::Offline).await;
    assert_eq!(reason, "A conta está ligada com uma versão antiga.");
    let state = app.bridge.states().remove(0);
    assert_eq!((state.next, state.command), (Some(Next::Restart), None));
    let (restarted, ()) = tokio::join!(app.bridge.manage(ONE, Change::Restart {}), async {
        until("the stop", || count(&seen, "stop") == 1).await;
        until("start", || starts(&directory) == 2).await;
        does(&serve(&directory), "out");
    });
    assert_eq!(restarted, Ok(()));
    until_next(&mut app, Some(Next::Relink)).await;

    let root = Directory::new();
    let (directory, account) = made(&root);
    let old = |request: &Value| match request["command"].as_str() {
        Some("relink") => {
            line(json!({ "id": request["id"], "ok": false, "code": "INVALID_ARGUMENT" }))
        }
        _ => out(request, None),
    };
    let seen = runtime(&directory, Arc::new(old));
    let mut app = App::start(vec![account], with_programs(&root));
    until_next(&mut app, Some(Next::Relink)).await;
    let refused = app.bridge.manage(ONE, Change::Restart {}).await;
    assert_eq!(refused, Err(Fault::NotAllowed));
    let tried = app.bridge.relink(ONE, |_| ()).await;
    assert_eq!(tried, Err(Fault::CliOutdated));
    assert_eq!(count(&seen, "stop"), 0);
}

#[tokio::test]
async fn an_account_of_the_app_never_shows_a_command() {
    let root = Directory::new();
    let (directory, account) = made(&root);
    let mut app = App::start(vec![account.clone()], with_programs(&root));
    until("start", || starts(&directory) == 1).await;
    let unpaired = |request: &Value| {
        line(json!({
            "id": request["id"], "ok": true, "pid": 1, "connection": "connecting",
            "data": { "hasLinkedCredentials": false, "accountJid": null },
        }))
    };
    runtime(&directory, Arc::new(unpaired));
    let reason = app.until_status(ONE, Status::Offline).await;
    assert_eq!(
        reason,
        "Esta conta está sem número. Remova a conta e adicione de novo."
    );
    assert_eq!(app.bridge.states()[0].command, None);

    fs::remove_dir_all(&directory).unwrap();
    let mut app = App::start(vec![account], options());
    let reason = app.until_status(ONE, Status::Offline).await;
    assert!(reason.starts_with("As conversas desta conta não estão"));
    assert_eq!(app.bridge.states()[0].command, None);
}
