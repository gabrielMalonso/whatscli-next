//! The app changes its version as it opens. The apps are only numbers here, and no runtime is a
//! real one: what is tested is the order, and what is left when a step fails or the app ends.

mod support;

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{Value, json};
use support::{
    App, Directory, answer, count, line, local, options, programs, runtime, starts, until,
};
use whatscli_bridge::swapping::{Machine, Opening, Patience, Swap, Told, Unfit, settle};
use whatscli_bridge::updates::{Kept, Shelf};
use whatscli_bridge::{Options, Status};

const ONE: &str = "12025550100";
const OURS: u64 = 1;
const THEIRS: u64 = 70;
const NEW_APP: u64 = 90;

/// What goes wrong in a step.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Wrong {
    Package,
    Room,
    Exchange,
    Open,
    /// The new version ends before it turns an account on.
    Begins,
    /// And just after.
    GoesOn,
}

/// A Mac with two apps that are only numbers.
struct Mac {
    shelf: Shelf,
    /// The app where it was installed, and what is beside it.
    here: Mutex<&'static str>,
    beside: Mutex<Option<&'static str>>,
    running: Arc<Mutex<Vec<u64>>>,
    wrong: Mutex<Option<Wrong>>,
    /// The step in which the app itself ends, as in a power cut.
    ends_in: Mutex<Option<&'static str>>,
    steps: Mutex<Vec<&'static str>>,
}

impl Mac {
    fn new(root: &Directory) -> Self {
        Self {
            shelf: Shelf::new(root.0.join("updates")),
            here: Mutex::new("0.1.0"),
            beside: Mutex::default(),
            running: Arc::default(),
            wrong: Mutex::default(),
            ends_in: Mutex::default(),
            steps: Mutex::default(),
        }
    }

    fn step(&self, name: &'static str) {
        self.steps.lock().unwrap().push(name);
        let ends = *self.ends_in.lock().unwrap() == Some(name);
        assert!(!ends, "the app ended");
    }

    fn is(&self, wrong: Wrong) -> bool {
        *self.wrong.lock().unwrap() == Some(wrong)
    }

    fn here(&self) -> &'static str {
        *self.here.lock().unwrap()
    }

    fn steps(&self) -> Vec<&'static str> {
        std::mem::take(&mut *self.steps.lock().unwrap())
    }
}

impl Machine for Mac {
    fn running(&self) -> Vec<u64> {
        self.running.lock().unwrap().clone()
    }

    fn on_disk(&self) -> Option<String> {
        Some(self.here().to_owned())
    }

    fn prepare(&self, _: &Kept, package: &[u8]) -> Result<(), Unfit> {
        self.step("prepare");
        if self.is(Wrong::Package) || package != b"package" {
            return Err(Unfit::Package);
        }
        *self.beside.lock().unwrap() = Some("0.2.0");
        if self.is(Wrong::Room) {
            return Err(Unfit::Failed);
        }
        Ok(())
    }

    fn exchange(&self) -> io::Result<()> {
        self.step("before-exchange");
        if self.is(Wrong::Exchange) {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        let mut beside = self.beside.lock().unwrap();
        let new = beside.replace(self.here()).unwrap();
        *self.here.lock().unwrap() = new;
        drop(beside);
        self.step("after-exchange");
        Ok(())
    }

    fn open(&self) -> io::Result<()> {
        self.step("open");
        if self.is(Wrong::Open) {
            return Err(io::ErrorKind::NotFound.into());
        }
        let (shelf, running) = (self.shelf.clone(), self.running.clone());
        let (begins, goes_on) = (self.is(Wrong::Begins), self.is(Wrong::GoesOn));
        tokio::spawn(async move {
            running.lock().unwrap().push(NEW_APP);
            tokio::time::sleep(Duration::from_millis(50)).await;
            if !begins {
                assert_eq!(open(&shelf, "0.2.0", None).await, Opening::GoesOn(None));
            }
            if begins || goes_on {
                running.lock().unwrap().retain(|pid| *pid != NEW_APP);
            }
        });
        Ok(())
    }

    fn clean(&self) {
        self.step("clean");
        *self.beside.lock().unwrap() = None;
    }
}

async fn open(shelf: &Shelf, version: &str, machine: Option<(&Mac, &Path)>) -> Opening {
    let runtimes = machine.map(|(_, runtimes)| runtimes.to_owned());
    Swap {
        shelf,
        version,
        runtimes: runtimes.unwrap_or_default(),
        machine: machine.map(|(mac, _)| mac),
        patience: Patience {
            other: Duration::from_millis(100),
            silent: Duration::from_millis(100),
            leaving: Duration::from_millis(600),
            beginning: Duration::from_millis(400),
            opening: Duration::from_secs(5),
            again: Duration::from_millis(5),
        },
    }
    .run()
    .await
}

fn waits(shelf: &Shelf, version: &str, package: &[u8]) {
    let kept = Kept {
        version: version.to_owned(),
        manifest: Value::Null,
        asked: false,
        tried: false,
    };
    shelf.keep(&kept, package).unwrap();
}

fn click(shelf: &Shelf) {
    let kept = shelf.kept().unwrap();
    shelf
        .write(&Kept {
            asked: true,
            ..kept
        })
        .unwrap();
}

/// A Mac with an account that goes on with the app closed, which the app turned on, and a version
/// that waits.
struct World {
    root: Directory,
    mac: Mac,
    account: PathBuf,
    seen: Arc<Mutex<Vec<String>>>,
    /// The runtime hears that it stops, and does not end.
    stays: Arc<AtomicBool>,
}

impl World {
    fn new() -> Self {
        let root = Directory::new();
        let mac = Mac::new(&root);
        waits(&mac.shelf, "0.2.0", b"package");
        let account = root.account("1");
        fs::write(account.join("probe.sqlite"), "").unwrap();
        let known = json!({ "started": [{ "directory": account, "pid": OURS }] });
        support::write(&root.0.join("runtimes.json"), &known.to_string(), 0o600);
        let stays = Arc::new(AtomicBool::default());
        let seen = turn_on(&account, OURS, mac.running.clone(), stays.clone());
        Self {
            root,
            mac,
            account,
            seen,
            stays,
        }
    }

    async fn open(&self) -> Opening {
        let runtimes = self.root.0.join("runtimes.json");
        open(&self.mac.shelf, "0.1.0", Some((&self.mac, &runtimes))).await
    }

    fn stops(&self) -> usize {
        count(&self.seen, "stop")
    }

    /// The app opens its accounts, whichever version it is, and the one that was on is on again.
    async fn comes_back(&self) {
        let mut account = local(ONE, &self.account);
        account.keep_running = true;
        let options = Options {
            runtimes: Some(self.root.0.join("runtimes.json")),
            programs: Some(programs(&self.root)),
            ..options()
        };
        let mut app = App::start(vec![account], options);
        until("start", || starts(&self.account) == 1).await;
        turn_on(&self.account, OURS, Arc::default(), Arc::default());
        app.until_status(ONE, Status::Connected).await;
        until("the end of it", || app.bridge.is_settled()).await;
        assert!(!app.bridge.states()[0].outside);
        let known = fs::read_to_string(self.root.0.join("runtimes.json")).unwrap();
        let known: Value = serde_json::from_str(&known).unwrap();
        assert_eq!(known["paused"], json!([]));
        assert_eq!(known["started"][0]["pid"], OURS);
    }
}

/// A runtime that leaves when it is told to stop, as the real one: its socket goes first.
fn turn_on(
    account: &Path,
    pid: u64,
    running: Arc<Mutex<Vec<u64>>>,
    stays: Arc<AtomicBool>,
) -> Arc<Mutex<Vec<String>>> {
    running.lock().unwrap().push(pid);
    let socket = account.join("control.sock");
    runtime(
        account,
        Arc::new(move |request| {
            if request["command"] == "stop" && !stays.load(Ordering::Relaxed) {
                let (running, socket) = (running.clone(), socket.clone());
                tokio::spawn(async move {
                    fs::remove_file(socket).unwrap();
                    tokio::time::sleep(Duration::from_millis(80)).await;
                    running.lock().unwrap().retain(|one| *one != pid);
                });
                return line(json!({ "id": request["id"], "ok": true, "pid": pid }));
            }
            answer(request, ONE, pid)
        }),
    )
}

#[tokio::test]
async fn the_version_that_waits_goes_in_as_the_app_opens_and_the_accounts_come_back() {
    let world = World::new();
    assert_eq!(world.open().await, Opening::Ends);
    assert_eq!(world.mac.here(), "0.2.0");
    assert_eq!(
        world.mac.steps(),
        ["prepare", "before-exchange", "after-exchange", "open"]
    );
    assert_eq!(world.stops(), 1);
    // The older one is there until the accounts are on.
    assert_eq!(*world.mac.beside.lock().unwrap(), Some("0.1.0"));
    world.comes_back().await;
    settle(&world.mac.shelf, "0.2.0", &world.mac);
    assert_eq!(*world.mac.beside.lock().unwrap(), None);
    assert_eq!(world.mac.shelf.kept(), None);
}

#[tokio::test]
async fn without_a_version_that_waits_nothing_is_done() {
    let world = World::new();
    for version in ["0.1.0", "0.0.9"] {
        world.mac.shelf.clear();
        waits(&world.mac.shelf, version, b"package");
        assert_eq!(world.open().await, Opening::GoesOn(None));
        settle(&world.mac.shelf, "0.1.0", &world.mac);
        assert_eq!(world.mac.shelf.kept(), None, "{version}");
    }
    world.mac.steps();
    assert_eq!(world.open().await, Opening::GoesOn(None));
    assert_eq!(world.mac.steps(), [""; 0]);
    // What waited can be let go while the accounts come back: the older app still goes.
    settle(&world.mac.shelf, "0.1.0", &world.mac);
    assert_eq!(world.mac.steps(), ["clean"]);
    assert_eq!(world.stops(), 0);
}

#[tokio::test]
async fn what_someone_else_runs_from_the_app_is_never_stopped() {
    let world = World::new();
    world.mac.running.lock().unwrap().push(THEIRS);
    let before = world.mac.shelf.kept();
    assert_eq!(world.open().await, Opening::GoesOn(Some(Told::Ready)));
    // It is tried again the next time, in silence.
    assert_eq!(world.mac.shelf.kept(), before);
    click(&world.mac.shelf);
    assert_eq!(world.open().await, Opening::GoesOn(Some(Told::Failed)));
    assert_eq!((world.stops(), world.mac.steps()), (0, vec![]));
    assert_eq!(world.mac.here(), "0.1.0");
}

#[tokio::test]
async fn when_a_step_fails_this_version_goes_on_and_waits_for_a_click() {
    for (wrong, stops) in [
        (Wrong::Room, 0),
        (Wrong::Exchange, 1),
        (Wrong::Open, 1),
        (Wrong::Begins, 1),
    ] {
        let world = World::new();
        *world.mac.wrong.lock().unwrap() = Some(wrong);
        assert_eq!(
            world.open().await,
            Opening::GoesOn(Some(Told::Failed)),
            "{wrong:?}"
        );
        assert_eq!(world.mac.here(), "0.1.0", "{wrong:?}");
        assert_eq!(*world.mac.beside.lock().unwrap(), None, "{wrong:?}");
        assert_eq!(world.stops(), stops, "{wrong:?}");
        // It does not go on trying by itself.
        world.mac.steps();
        assert_eq!(world.open().await, Opening::GoesOn(Some(Told::Failed)));
        assert_eq!(world.mac.steps(), [""; 0]);
        if stops == 1 {
            world.comes_back().await;
        }
        *world.mac.wrong.lock().unwrap() = None;
        click(&world.mac.shelf);
        world.mac.running.lock().unwrap().clear();
        assert_eq!(world.open().await, Opening::Ends, "{wrong:?}");
        assert_eq!(world.mac.here(), "0.2.0");
    }
}

#[tokio::test]
async fn a_package_that_is_cut_or_not_what_it_says_is_let_go() {
    for asked in [false, true] {
        let world = World::new();
        waits(&world.mac.shelf, "0.2.0", b"pack");
        if asked {
            click(&world.mac.shelf);
        }
        let told = asked.then_some(Told::Failed);
        assert_eq!(world.open().await, Opening::GoesOn(told));
        assert_eq!((world.stops(), world.mac.here()), (0, "0.1.0"));
        assert_eq!(world.mac.shelf.kept(), None);
    }
}

#[tokio::test]
async fn an_account_that_does_not_stop_in_time_is_not_killed_and_the_app_does_not_change() {
    let world = World::new();
    world.stays.store(true, Ordering::Relaxed);
    assert_eq!(world.open().await, Opening::GoesOn(Some(Told::Failed)));
    assert_eq!(world.mac.here(), "0.1.0");
    assert_eq!(*world.mac.running.lock().unwrap(), [OURS]);
    let known = fs::read_to_string(world.root.0.join("runtimes.json")).unwrap();
    let known: Value = serde_json::from_str(&known).unwrap();
    assert_eq!(known["paused"], json!([world.account]));
}

#[tokio::test]
async fn an_app_that_ends_in_the_middle_leaves_one_whole_version_and_the_accounts_come_back() {
    for (step, here) in [
        ("prepare", "0.1.0"),
        ("before-exchange", "0.1.0"),
        ("after-exchange", "0.2.0"),
        ("open", "0.2.0"),
    ] {
        let world = Arc::new(World::new());
        *world.mac.ends_in.lock().unwrap() = Some(step);
        let app = tokio::spawn({
            let world = world.clone();
            async move { world.open().await }
        });
        assert!(app.await.is_err(), "{step}");
        *world.mac.ends_in.lock().unwrap() = None;
        assert_eq!(world.mac.here(), here, "{step}");
        let next = if here == "0.1.0" {
            assert_eq!(world.open().await, Opening::GoesOn(Some(Told::Failed)));
            "0.1.0"
        } else {
            assert_eq!(
                open(&world.mac.shelf, here, None).await,
                Opening::GoesOn(None)
            );
            here
        };
        if step != "prepare" {
            world.comes_back().await;
        }
        settle(&world.mac.shelf, next, &world.mac);
        assert_eq!(*world.mac.beside.lock().unwrap(), None, "{step}");
    }
}

#[tokio::test]
async fn once_the_new_version_goes_on_the_older_one_never_comes_back() {
    let world = World::new();
    // It ends at once, but an account can already have changed its database.
    *world.mac.wrong.lock().unwrap() = Some(Wrong::GoesOn);
    assert_eq!(world.open().await, Opening::Ends);
    assert_eq!(world.mac.here(), "0.2.0");
    assert_eq!(world.mac.steps().last(), Some(&"open"));
}

#[tokio::test]
async fn a_new_version_that_is_late_ends_when_the_older_one_took_its_place_back() {
    let world = World::new();
    *world.mac.wrong.lock().unwrap() = Some(Wrong::Begins);
    world.open().await;
    let runtimes = world.root.0.join("runtimes.json");
    let late = || open(&world.mac.shelf, "0.2.0", Some((&world.mac, &runtimes)));
    assert_eq!(late().await, Opening::Ends);
    // The person brought it by hand after that.
    *world.mac.here.lock().unwrap() = "0.2.0";
    assert_eq!(late().await, Opening::GoesOn(None));
}

#[tokio::test]
async fn a_copy_of_the_app_waits_for_the_other_one_and_opens_what_it_left() {
    let world = World::new();
    let lock = world.mac.shelf.lock(Duration::ZERO).unwrap();
    assert_eq!(world.open().await, Opening::GoesOn(Some(Told::Ready)));
    assert_eq!(world.mac.steps(), [""; 0]);
    drop(lock);
    *world.mac.here.lock().unwrap() = "0.2.0";
    assert_eq!(world.open().await, Opening::Ends);
    assert_eq!(world.mac.steps(), ["open"]);
    assert_eq!(world.stops(), 0);
}

#[tokio::test]
async fn where_the_app_cannot_change_it_only_says_what_waits() {
    let world = World::new();
    let shelf = &world.mac.shelf;
    let ready = Opening::GoesOn(Some(Told::Ready));
    assert_eq!(open(shelf, "0.1.0", None).await, ready);
    click(shelf);
    let failed = Opening::GoesOn(Some(Told::Failed));
    assert_eq!(open(shelf, "0.1.0", None).await, failed);
}
