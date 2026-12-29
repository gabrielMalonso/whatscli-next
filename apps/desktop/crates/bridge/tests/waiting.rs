//! How the app hears of a change: a request that the runtime holds, or reads at intervals.

mod support;

use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use fictional_server::{MAX_WAITS, Mood, World};
use serde_json::{Value, json};
use support::{App, Directory, answer, line, local, options, remote, runtime, until};
use tokio::time::{sleep, timeout};
use whatscli_bridge::{Change, Event, Options, Status};

const ONE: &str = "12025550100";
type Shared = Arc<Mutex<World>>;

fn serve(directory: &Path) -> Shared {
    let [world, _] = World::pair();
    let world = Arc::new(Mutex::new(world));
    let listener = fictional_server::listen(&directory.join("control.sock")).unwrap();
    tokio::spawn(fictional_server::serve(listener, world.clone()));
    world
}

fn with<T>(world: &Shared, act: impl FnOnce(&mut World) -> T) -> T {
    act(&mut world.lock().unwrap_or_else(PoisonError::into_inner))
}

async fn until_waits(world: &Shared, count: usize) {
    until("the waits", || with(world, |world| world.waits()) == count).await;
}

/// Waits so long, and reads so seldom, that nothing but a wait can tell a change in time.
fn patient() -> Options {
    let long = Duration::from_secs(60);
    Options {
        wait: long,
        hidden_wait: long,
        interval: long,
        hidden_interval: long,
        ..options()
    }
}

async fn changed(app: &mut App) {
    app.until(|event| matches!(event, Event::Changed { .. }))
        .await;
}

/// How many changes are told in this time.
async fn changes(app: &mut App, time: Duration) -> usize {
    let mut count = 0;
    let _ = timeout(time, async {
        loop {
            changed(app).await;
            count += 1;
        }
    })
    .await;
    count
}

#[tokio::test(flavor = "multi_thread")]
async fn a_change_is_told_as_it_happens_and_a_burst_only_a_few_times() {
    let root = Directory::new();
    let world = serve(&root.account("a"));
    let slow = Options {
        rest: Duration::from_millis(300),
        ..patient()
    };
    let mut app = App::start(vec![local(ONE, &root.0.join("a"))], slow);
    until_waits(&world, 1).await;
    let started = Instant::now();
    with(&world, |world| world.receive(None));
    changed(&mut app).await;
    let took = started.elapsed();
    assert!(took < Duration::from_millis(250), "{took:?}");
    // What comes during the rest is one change, and none is missed.
    for _ in 0..50 {
        with(&world, |world| world.receive(None));
    }
    assert_eq!(changes(&mut app, Duration::from_millis(900)).await, 1);
    until_waits(&world, 1).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_wait_with_nothing_to_tell_is_asked_again_and_the_connection_shows() {
    let root = Directory::new();
    let world = serve(&root.account("a"));
    let mut app = App::start(vec![local(ONE, &root.0.join("a"))], options());
    app.until_status(ONE, Status::Connected).await;
    // More than two waits.
    assert_eq!(changes(&mut app, Duration::from_millis(800)).await, 0);
    assert_eq!(app.bridge.states()[0].status, Status::Connected);
    for online in [false, true] {
        with(&world, |world| world.set_online(online));
        app.until(|event| matches!(event, Event::State(state) if state.online == Some(online)))
            .await;
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn an_older_runtime_is_read_at_intervals() {
    let root = Directory::new();
    let directory = root.account("a");
    let waits = Arc::new(AtomicU64::new(0));
    let asked = waits.clone();
    let seen = runtime(
        &directory,
        Arc::new(move |request| {
            if !request["waitMs"].is_null() {
                asked.fetch_add(1, Ordering::Relaxed);
            }
            answer(request, ONE, 1)
        }),
    );
    let mut app = App::start(
        vec![local(ONE, &directory)],
        Options {
            interval: Duration::from_millis(100),
            ..options()
        },
    );
    app.until_status(ONE, Status::Connected).await;
    sleep(Duration::from_millis(1000)).await;
    let reads = support::count(&seen, "events");
    assert!((4..=12).contains(&reads), "{reads}");
    assert_eq!(waits.load(Ordering::Relaxed), 1, "it is tried once");

    let root = Directory::new();
    let world = serve(&root.account("a"));
    with(&world, |world| world.set_mood(Mood::Older));
    let mut app = App::start(vec![local(ONE, &root.0.join("a"))], options());
    app.until_status(ONE, Status::Connected).await;
    with(&world, |world| world.receive(None));
    changed(&mut app).await;
    assert_eq!(with(&world, |world| world.waits()), 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn with_too_many_waits_there_it_reads_at_intervals_and_waits_again_later() {
    let root = Directory::new();
    let world = serve(&root.account("a"));
    let socket = root.0.join("a/control.sock");
    let ask = json!({ "command": "events", "after": 1_000_000, "waitMs": 60_000 });
    let mut others = Vec::new();
    for _ in 0..MAX_WAITS {
        use tokio::io::AsyncWriteExt;
        let mut other = tokio::net::UnixStream::connect(&socket).await.unwrap();
        other
            .write_all(format!("{ask}\n").as_bytes())
            .await
            .unwrap();
        others.push(other);
    }
    until_waits(&world, MAX_WAITS).await;
    let mut app = App::start(vec![local(ONE, &root.0.join("a"))], options());
    app.until_status(ONE, Status::Connected).await;
    for _ in 0..3 {
        with(&world, |world| world.receive(None));
        let event = app.until(|_| true).await;
        assert!(matches!(event, Event::Changed { .. }), "{event:?}");
    }
    drop(others);
    until_waits(&world, 1).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_runtime_that_stops_or_restarts_during_a_wait_is_noticed_at_once() {
    let root = Directory::new();
    let world = serve(&root.account("a"));
    let mut app = App::start(vec![local(ONE, &root.0.join("a"))], patient());
    until_waits(&world, 1).await;
    with(&world, World::stop);
    let reason = app.until_status(ONE, Status::Offline).await;
    assert_eq!(reason, "A conta está desligada.");
    with(&world, World::start);
    app.until_status(ONE, Status::Connected).await;
    until_waits(&world, 1).await;
    // Another process answers what the first one was asked.
    with(&world, |world| {
        world.start();
        world.receive(None);
    });
    app.until_status(ONE, Status::Connecting).await;
    app.until_status(ONE, Status::Connected).await;
}

/// Answers all but the waits, as a tunnel that died without a word would after the first one.
fn silent_waits(request: &Value) -> Option<Vec<u8>> {
    if request["waitMs"].is_null() {
        return answer(request, ONE, 1);
    }
    None
}

#[tokio::test]
async fn a_link_that_dies_during_a_wait_is_lost_after_its_time() {
    let root = Directory::new();
    let directory = root.account("a");
    runtime(&directory, Arc::new(silent_waits));
    let mut app = App::start(vec![local(ONE, &directory)], options());
    app.until_status(ONE, Status::Connected).await;
    let started = Instant::now();
    app.until_status(ONE, Status::Offline).await;
    let took = started.elapsed();
    let limit = options().wait + options().timeout;
    assert!(took >= limit && took < limit * 2, "{took:?}");
}

#[tokio::test]
async fn a_tunnel_that_ends_during_a_wait_is_lost_at_once() {
    let root = Directory::new();
    let directory = root.account("a");
    let seen = runtime(&directory, Arc::new(silent_waits));
    let ssh = root.fake_ssh(
        r#"root=$(dirname "$0")
while [ "$1" != "-L" ]; do shift; done
ln "$root/a/control.sock" "${2%%:*}"
while ! [ -e "$root/cut" ]; do sleep 0.02; done"#,
    );
    let mut app = App::start(vec![remote(ONE, &directory)], Options { ssh, ..patient() });
    app.until_status(ONE, Status::Connected).await;
    until("the wait", || support::count(&seen, "events") == 2).await;
    std::fs::write(root.0.join("cut"), "").unwrap();
    let reason = app.until_status(ONE, Status::Offline).await;
    assert!(reason.contains("SSH"), "{reason}");
}

/// The computer sleeps: nothing of the app runs, and the runtime, elsewhere, goes on.
#[tokio::test]
async fn an_answer_from_before_the_computer_slept_is_not_what_is_known_now() {
    let root = Directory::new();
    let directory = root.account("a");
    let asked: Arc<Mutex<Vec<bool>>> = Arc::default();
    let log = asked.clone();
    std::thread::spawn(move || {
        let runtime = tokio::runtime::Runtime::new().unwrap();
        runtime.block_on(async {
            support::runtime(
                &directory,
                Arc::new(move |request| {
                    let waits = !request["waitMs"].is_null();
                    if request["command"] == "events" {
                        log.lock().unwrap().push(waits);
                    }
                    if waits {
                        std::thread::sleep(Duration::from_millis(200));
                        return line(json!({
                            "id": request["id"], "ok": true, "pid": 1, "connection": "open",
                            "waitedMs": 200, "data": [],
                        }));
                    }
                    answer(request, ONE, 1)
                }),
            );
            sleep(Duration::from_secs(30)).await;
        });
    });
    until("the runtime", || root.0.join("a/control.sock").exists()).await;
    let mut app = App::start(vec![local(ONE, &root.0.join("a"))], options());
    app.until_status(ONE, Status::Connected).await;
    until("a wait", || asked.lock().unwrap().last() == Some(&true)).await;
    let before = asked.lock().unwrap().len();
    std::thread::sleep(options().wait + options().timeout + Duration::from_millis(100));
    until("another read", || asked.lock().unwrap().len() > before).await;
    assert!(!asked.lock().unwrap()[before], "it reads without a wait");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_hidden_window_hears_the_first_change_at_once_and_a_busy_account_at_intervals() {
    let root = Directory::new();
    let world = serve(&root.account("a"));
    let mut app = App::start(vec![local(ONE, &root.0.join("a"))], patient());
    until_waits(&world, 1).await;
    app.bridge.set_visible(false);
    // The second can come right after what announced it.
    for _ in 0..2 {
        until_waits(&world, 1).await;
        with(&world, |world| world.receive(None));
        changed(&mut app).await;
    }
    with(&world, |world| world.receive(None));
    assert_eq!(changes(&mut app, Duration::from_millis(500)).await, 0);
    app.bridge.set_visible(true);
    changed(&mut app).await;
    until_waits(&world, 1).await;
    with(&world, |world| world.receive(None));
    changed(&mut app).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_wait_takes_no_turn_of_the_interface_and_ends_with_the_account() {
    let root = Directory::new();
    let world = serve(&root.account("a"));
    let mut app = App::start(vec![local(ONE, &root.0.join("a"))], patient());
    app.until_status(ONE, Status::Connected).await;
    until_waits(&world, 1).await;
    // Nor can the interface ask for one.
    let wait = json!({ "command": "events", "after": 0, "waitMs": 1000 });
    assert_eq!(app.call(ONE, wait).await, Err("NOT_ALLOWED"));
    assert!(app.chats(ONE).await.is_ok());
    assert_eq!(with(&world, |world| world.waits()), 1);
    app.bridge.manage(ONE, Change::Deactivate {}).await.unwrap();
    until_waits(&world, 0).await;
    app.bridge.manage(ONE, Change::Activate {}).await.unwrap();
    until_waits(&world, 1).await;
    app.bridge
        .manage(ONE, Change::Remove { unlink: false })
        .await
        .unwrap();
    until_waits(&world, 0).await;
}
