//! Accounts that the person turns on and off, and the runtimes that go with them. The CLI and
//! Node.js are scripts of the test, and no runtime here is a real one.

mod support;

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{Value, json};
use support::{App, Directory, answer, line, local, options, remote, runtime};
use tokio::time::{sleep, timeout};
use whatscli_bridge::settings::AccountSettings;
use whatscli_bridge::{Change, Event, Fault, Next, Options, Status};

const ONE: &str = "12025550100";
const TWO: &str = "12025550150";

type Seen = Arc<Mutex<Vec<String>>>;

fn write(path: &Path, text: &str, mode: u32) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, text).unwrap();
    fs::set_permissions(path, PermissionsExt::from_mode(mode)).unwrap();
}

/// A folder with what looks like the CLI, and a Node.js that writes down what it was asked and
/// waits for the runtime, as `start` does.
fn programs(root: &Directory) -> Vec<PathBuf> {
    let cli = root.0.join("cli");
    write(
        &cli.join("package.json"),
        r#"{ "name": "whatscli-next" }"#,
        0o644,
    );
    write(&cli.join("dist/src/cli.js"), "", 0o755);
    let bin = root.0.join("bin");
    let node = r#"#!/bin/sh
[ "$1" = --version ] && { echo v24.18.0; exit; }
[ "$2 $4" = "--data-dir start" ] || exit 1
echo start >> "$3/started"
while ! [ -S "$3/control.sock" ]; do sleep 0.02; done
echo '{"ok":true,"pid":1}'
"#;
    write(&bin.join("node"), node, 0o755);
    std::os::unix::fs::symlink(cli.join("dist/src/cli.js"), bin.join("whatscli")).unwrap();
    vec![bin]
}

/// The directory of an account that was paired once.
fn paired(root: &Directory, name: &str) -> PathBuf {
    let directory = root.account(name);
    fs::write(directory.join("probe.sqlite"), "").unwrap();
    directory
}

fn starts(directory: &Path) -> usize {
    fs::read_to_string(directory.join("started")).map_or(0, |text| text.lines().count())
}

async fn until(what: &str, done: impl Fn() -> bool) {
    let wait = async {
        while !done() {
            sleep(Duration::from_millis(10)).await;
        }
    };
    timeout(Duration::from_secs(10), wait)
        .await
        .unwrap_or_else(|_| panic!("never: {what}"));
}

fn count(seen: &Seen, command: &str) -> usize {
    let seen = seen.lock().unwrap();
    seen.iter().filter(|one| *one == command).count()
}

fn with_file(root: &Directory, accounts: &[AccountSettings]) -> Options {
    let rows: Vec<Value> = accounts
        .iter()
        .map(|one| json!({ "name": one.name, "expectAccount": one.number, "account": "a" }))
        .collect();
    let path = root.0.join("accounts.json");
    write(&path, &json!({ "accounts": rows }).to_string(), 0o600);
    Options {
        accounts: Some(path),
        runtimes: Some(root.0.join("runtimes.json")),
        programs: Some(programs(root)),
        timeout: Duration::from_secs(5),
        ..options()
    }
}

fn row(root: &Directory, index: usize) -> Value {
    let text = fs::read(root.0.join("accounts.json")).unwrap();
    serde_json::from_slice::<Value>(&text).unwrap()["accounts"][index].clone()
}

#[tokio::test]
async fn the_app_turns_off_only_the_runtimes_that_it_turned_on() {
    let root = Directory::new();
    let (off, on, kept) = (paired(&root, "1"), paired(&root, "2"), paired(&root, "3"));
    let before = runtime(&on, Arc::new(|request| answer(request, TWO, 2)));
    let mut accounts = vec![
        local(ONE, &off),
        local(TWO, &on),
        local("12025550199", &kept),
    ];
    accounts[2].keep_running = true;
    let mut app = App::start(accounts.clone(), with_file(&root, &accounts));
    until("start", || starts(&off) == 1 && starts(&kept) == 1).await;
    let own = runtime(&off, Arc::new(|request| answer(request, ONE, 1)));
    let on_and_on = runtime(&kept, Arc::new(|request| answer(request, "12025550199", 1)));
    while app
        .bridge
        .states()
        .iter()
        .any(|state| state.status != Status::Connected)
    {
        app.until(|_| true).await;
    }
    let outside: Vec<bool> = app
        .bridge
        .states()
        .iter()
        .map(|state| state.outside)
        .collect();
    assert_eq!(outside, [false, true, false]);
    app.bridge.shutdown(Duration::ZERO).await;
    assert_eq!(count(&own, "stop"), 1);
    assert_eq!(count(&before, "stop") + count(&on_and_on, "stop"), 0);
    assert_eq!(starts(&on), 0);
}

#[tokio::test]
async fn after_a_crash_the_app_knows_the_runtime_it_had_turned_on() {
    for (pid, stops) in [(7, 1), (8, 0)] {
        let root = Directory::new();
        let directory = paired(&root, "1");
        let accounts = vec![local(ONE, &directory)];
        let options = || with_known(&root, &accounts, &directory);
        let seen = runtime(
            &directory,
            Arc::new(move |request| answer(request, ONE, pid)),
        );
        let mut app = App::start(accounts.clone(), options());
        app.until_status(ONE, Status::Connected).await;
        app.bridge.shutdown(Duration::ZERO).await;
        assert_eq!(count(&seen, "stop"), stops, "process {pid}");
    }

    /// As the app that crashed left it.
    fn with_known(root: &Directory, accounts: &[AccountSettings], directory: &Path) -> Options {
        let known = json!({ "started": [{ "directory": directory, "pid": 7 }] });
        write(&root.0.join("runtimes.json"), &known.to_string(), 0o600);
        with_file(root, accounts)
    }
}

#[tokio::test]
async fn a_message_on_its_way_is_not_cut_as_the_app_ends() {
    let root = Directory::new();
    let directory = paired(&root, "1");
    let accounts = vec![local(ONE, &directory)];
    let mut app = App::start(accounts.clone(), with_file(&root, &accounts));
    until("start", || starts(&directory) == 1).await;
    let seen = runtime(
        &directory,
        Arc::new(|request| match request["command"].as_str() {
            Some("send") => None,
            _ => answer(request, ONE, 1),
        }),
    );
    app.until_status(ONE, Status::Connected).await;
    let send = json!({
        "command": "send", "jid": "12025550123@s.whatsapp.net", "text": "oi",
        "key": "whatscli-desktop-00000000-0000-4000-8000-000000000001",
    });
    tokio::select! {
        _ = app.act(ONE, send) => panic!("nothing answers it"),
        () = async {
            until("the message", || count(&seen, "send") == 1).await;
            app.bridge.shutdown(Duration::ZERO).await;
        } => {}
    }
    assert_eq!(count(&seen, "stop"), 0);
}

#[tokio::test]
async fn a_directory_without_an_account_is_never_started() {
    let root = Directory::new();
    let directory = root.account("1");
    let accounts = vec![local(ONE, &directory)];
    let mut app = App::start(accounts.clone(), with_file(&root, &accounts));
    let reason = app.until_status(ONE, Status::Offline).await;
    assert!(reason.contains("Não há conta do CLI"), "{reason}");
    assert_eq!(starts(&directory), 0);
}

#[tokio::test]
async fn without_the_cli_the_person_shows_where_it_is() {
    let root = Directory::new();
    let directory = paired(&root, "1");
    let accounts = vec![local(ONE, &directory)];
    let with_cli = with_file(&root, &accounts);
    fs::remove_file(root.0.join("bin/whatscli")).unwrap();
    let mut app = App::start(accounts, with_cli);
    app.until_status(ONE, Status::Offline).await;
    assert_eq!(app.bridge.states()[0].next, Some(Next::ChooseCli));
    let wrong = app.bridge.choose_cli(root.0.join("bin")).await;
    assert_eq!(wrong, Err(Fault::NotTheCli));
    let (chosen, ()) = tokio::join!(app.bridge.choose_cli(root.0.join("cli")), async {
        until("start", || starts(&directory) == 1).await;
        runtime(&directory, Arc::new(|request| answer(request, ONE, 1)));
    });
    assert_eq!(chosen, Ok(()));
    app.until_status(ONE, Status::Connected).await;
}

#[tokio::test]
async fn an_account_turned_off_asks_nothing_and_comes_back() {
    let root = Directory::new();
    let directory = paired(&root, "1");
    let accounts = vec![local(ONE, &directory)];
    let mut app = App::start(accounts.clone(), with_file(&root, &accounts));
    until("start", || starts(&directory) == 1).await;
    let seen = runtime(&directory, Arc::new(|request| answer(request, ONE, 1)));
    app.until_status(ONE, Status::Connected).await;

    app.bridge.manage(ONE, Change::Deactivate {}).await.unwrap();
    assert_eq!(app.bridge.states()[0].status, Status::Inactive);
    assert_eq!(row(&root, 0)["active"], false);
    assert_eq!(count(&seen, "stop"), 1);
    let asked = seen.lock().unwrap().len();
    assert_eq!(app.chats(ONE).await, Err("NOT_CONNECTED"));
    sleep(Duration::from_millis(200)).await;
    assert_eq!(seen.lock().unwrap().len(), asked);

    app.bridge.manage(ONE, Change::Activate {}).await.unwrap();
    app.until_status(ONE, Status::Connected).await;
    assert_eq!(row(&root, 0)["active"], Value::Null);

    let name = |name: &str| Change::Rename { name: name.into() };
    app.bridge.manage(ONE, name(" Loja ")).await.unwrap();
    app.bridge
        .manage(ONE, Change::KeepRunning { value: true })
        .await
        .unwrap();
    let state = app.bridge.states().remove(0);
    assert_eq!((state.name.as_str(), state.keep_running), ("Loja", true));
    assert_eq!(row(&root, 0)["name"], "Loja");
    assert_eq!(row(&root, 0)["keepRunning"], true);
    let refused = app.bridge.manage(ONE, name(" ")).await;
    assert_eq!(refused, Err(Fault::NotAllowed));
}

#[tokio::test]
async fn an_account_of_another_computer_is_never_unlinked_nor_stopped() {
    let root = Directory::new();
    let directory = paired(&root, "1");
    // It would answer, if anything were asked of it.
    let seen = runtime(&directory, Arc::new(|request| answer(request, ONE, 1)));
    let accounts = vec![remote(ONE, &directory)];
    let mut app = App::start(accounts.clone(), with_file(&root, &accounts));
    app.until_status(ONE, Status::Offline).await;
    let unlink = Change::Remove { unlink: true };
    let refused = app.bridge.manage(ONE, unlink).await;
    assert_eq!(refused, Err(Fault::NotAllowed));
    assert_eq!(app.bridge.states().len(), 1);
    assert_eq!(row(&root, 0)["expectAccount"], ONE);

    app.bridge.manage(ONE, Change::Deactivate {}).await.unwrap();
    app.bridge.manage(ONE, Change::Activate {}).await.unwrap();
    let leave = Change::Remove { unlink: false };
    app.bridge.manage(ONE, leave).await.unwrap();
    app.until(|event| matches!(event, Event::Removed { .. }))
        .await;
    assert!(app.bridge.states().is_empty());
    assert_eq!(row(&root, 0), Value::Null);
    app.bridge.shutdown(Duration::ZERO).await;
    assert!(seen.lock().unwrap().is_empty());
    assert_eq!(starts(&directory), 0);
}

#[tokio::test]
async fn an_account_leaves_the_phone_only_when_asked_and_only_when_whatsapp_says_so() {
    let root = Directory::new();
    let (first, second) = (paired(&root, "1"), paired(&root, "2"));
    let confirms = Arc::new(AtomicBool::new(false));
    let confirmed = confirms.clone();
    let seen = runtime(
        &first,
        Arc::new(move |request| {
            if request["command"] != "unlink" {
                return answer(request, ONE, 1);
            }
            assert_eq!(request["phone"], ONE);
            assert_eq!(request["expectAccount"], ONE);
            let ok = confirmed.load(Ordering::Relaxed);
            line(json!({ "id": request["id"], "ok": ok, "code": "UNKNOWN", "pid": 1 }))
        }),
    );
    let other = runtime(&second, Arc::new(|request| answer(request, TWO, 2)));
    let accounts = vec![local(ONE, &first), local(TWO, &second)];
    let app = App::start(accounts.clone(), with_file(&root, &accounts));
    let unlink = || Change::Remove { unlink: true };
    let refused = app.bridge.manage(ONE, unlink()).await;
    assert_eq!(refused, Err(Fault::NotUnlinked));
    assert_eq!(app.bridge.states().len(), 2);

    confirms.store(true, Ordering::Relaxed);
    app.bridge.manage(ONE, unlink()).await.unwrap();
    assert_eq!(count(&seen, "unlink"), 2);
    let leave = Change::Remove { unlink: false };
    app.bridge.manage(TWO, leave).await.unwrap();
    assert_eq!(count(&other, "unlink"), 0);
    // Someone else turned both on. And what they stored stays.
    assert_eq!(count(&seen, "stop") + count(&other, "stop"), 0);
    assert!(first.join("probe.sqlite").is_file());
    assert!(app.bridge.states().is_empty());
}
