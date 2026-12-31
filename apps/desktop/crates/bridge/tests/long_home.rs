//! Adding an account where the path of the CLI's own directory leaves no room for a socket, as for
//! a long user name on macOS. The home directory is of the test, and so is every runtime.

mod support;

use std::fs;
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use fictional_server::World;
use serde_json::{Value, json};
use support::{App, Directory, count, programs, starts, until};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::task::JoinHandle;
use whatscli_bridge::{Change, Fault, Options, Status, Step, settings};

const NUMBER: &str = "12025550100";

/// A home directory whose path has this many bytes, for the tests of this process one at a time.
struct Home {
    path: PathBuf,
    root: Directory,
    programs: Vec<PathBuf>,
    _turn: tokio::sync::MutexGuard<'static, ()>,
}

impl Drop for Home {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

impl Home {
    async fn new(length: usize) -> Self {
        static TURN: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
        let turn = TURN.lock().await;
        // macOS has a long temporary directory of its own.
        let base = if cfg!(target_os = "macos") {
            PathBuf::from("/private/tmp")
        } else {
            std::env::temp_dir().canonicalize().unwrap()
        };
        let start = format!("wl-{}-", std::process::id());
        let left = length.checked_sub(base.join(&start).as_os_str().len());
        let path = base.join(start + &"a".repeat(left.unwrap()));
        fs::DirBuilder::new().mode(0o700).create(&path).unwrap();
        // SAFETY: each test comes here before anything else and one at a time, and only through the
        // standard library, which takes turns to read and write the environment.
        unsafe {
            std::env::set_var("HOME", &path);
            std::env::remove_var("XDG_STATE_HOME");
        }
        assert_eq!(std::env::home_dir().as_ref(), Some(&path));
        let root = Directory::new();
        Self {
            path,
            programs: programs(&root),
            root,
            _turn: turn,
        }
    }

    /// Where the CLI keeps the account with this name.
    fn usual(&self, name: &str) -> PathBuf {
        let state = if cfg!(target_os = "macos") {
            "Library/Application Support"
        } else {
            ".local/state"
        };
        self.path
            .join(state)
            .join("whatscli-next/accounts")
            .join(name)
    }

    fn short(&self, name: &str) -> PathBuf {
        self.path.join(".whatscli").join(name)
    }

    /// The app as it opens, with what its files say.
    fn open(&self) -> App {
        let accounts = self.root.0.join("accounts.json");
        let options = Options {
            accounts: Some(accounts.clone()),
            runtimes: Some(self.root.0.join("runtimes.json")),
            programs: Some(self.programs.clone()),
            timeout: Duration::from_secs(5),
            ..support::options()
        };
        App::start(settings::load(&accounts).unwrap(), options)
    }

    fn read(&self, file: &str) -> Value {
        let text = fs::read(self.root.0.join(file)).unwrap_or_default();
        serde_json::from_slice(&text).unwrap_or_default()
    }
}

/// The runtime of a directory: the first fictional account, on from each `start` to each `stop`.
struct Runtime {
    seen: Arc<Mutex<Vec<String>>>,
    socket: PathBuf,
    work: JoinHandle<()>,
}

impl Runtime {
    fn new(directory: &Path) -> Self {
        let seen = Arc::new(Mutex::new(Vec::new()));
        let socket = directory.join("control.sock");
        let work = play(directory.to_owned(), socket.clone(), seen.clone());
        Self {
            seen,
            socket,
            work: tokio::spawn(work),
        }
    }

    fn is_on(&self) -> bool {
        self.socket.exists()
    }
}

impl Drop for Runtime {
    fn drop(&mut self) {
        self.work.abort();
    }
}

async fn play(directory: PathBuf, socket: PathBuf, seen: Arc<Mutex<Vec<String>>>) {
    let [world, _] = World::pair();
    for started in 0.. {
        while starts(&directory) == started {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        let listener = fictional_server::listen(&socket).unwrap();
        loop {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut line = String::new();
            let _ = BufReader::new(&mut stream).read_line(&mut line).await;
            let request: Value = serde_json::from_str(&line).unwrap_or_default();
            let command = request["command"].as_str().unwrap_or("?").to_owned();
            let ends = command == "stop";
            seen.lock().unwrap().push(command);
            let mut answer = if ends {
                json!({ "id": request["id"], "ok": true })
            } else {
                world.answer(&line)
            };
            // The process that the `start` of the test says.
            answer["pid"] = 1.into();
            if ends {
                fs::remove_file(&socket).unwrap();
            }
            let _ = stream.write_all(format!("{answer}\n").as_bytes()).await;
            if ends {
                break;
            }
        }
    }
}

#[tokio::test]
async fn where_the_usual_path_is_too_long_an_account_is_added_opens_and_is_turned_off() {
    let home = Home::new(60).await;
    // Each of these names is taken, in one of the two places.
    fs::create_dir_all(home.usual("app-1")).unwrap();
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(home.short("app-2"))
        .unwrap();
    let directory = home.short("app-3");
    let runtime = Runtime::new(&directory);

    // It ended before the account had a name.
    let app = home.open();
    let linked = Mutex::new(false);
    let tell = |step| *linked.lock().unwrap() |= matches!(step, Step::Linked { .. });
    assert_eq!(app.bridge.pair(tell).await, Ok(()));
    assert!(*linked.lock().unwrap());
    app.bridge.shutdown(Duration::ZERO).await;
    assert!(!runtime.is_on());
    assert_eq!(home.read("accounts.json"), Value::Null);
    drop(app);

    // The next try goes on from there.
    let mut app = home.open();
    assert_eq!(app.bridge.pair(|_| ()).await, Ok(()));
    assert_eq!(app.bridge.finish_pairing("Loja"), Ok(()));
    app.until_status(NUMBER, Status::Connected).await;
    assert_eq!(
        home.read("accounts.json")["accounts"],
        json!([{ "name": "Loja", "dataDir": directory, "expectAccount": format!("+{NUMBER}"), "addedHere": true }])
    );
    assert_eq!(home.read("runtimes.json")["pairing"], Value::Null);
    let chats = app.chats(NUMBER).await.unwrap();
    let chat = json!({ "command": "messages", "jid": chats[0]["jid"], "limit": 5, "offset": 0 });
    let messages = app.call(NUMBER, chat).await.unwrap();
    assert!(!messages.as_array().unwrap().is_empty());

    // Off, and on again.
    fs::write(directory.join("probe.sqlite"), "").unwrap();
    let manage = async |change| app.bridge.manage(NUMBER, change).await.unwrap();
    manage(Change::Deactivate {}).await;
    assert!(!runtime.is_on());
    manage(Change::Activate {}).await;
    until("it to be on", || runtime.is_on()).await;
    manage(Change::KeepRunning { value: true }).await;
    app.until_status(NUMBER, Status::Connected).await;
    app.bridge.shutdown(Duration::ZERO).await;
    assert!(runtime.is_on());
    drop(app);

    // It went on without the app, which finds it, and it is still the app's.
    let mut app = home.open();
    app.until_status(NUMBER, Status::Connected).await;
    assert!(!app.bridge.states()[0].outside);
    let leave = Change::Remove { unlink: false };
    app.bridge.manage(NUMBER, leave).await.unwrap();
    assert!(!runtime.is_on());
    assert!(directory.join("probe.sqlite").is_file());
    assert_eq!(home.read("accounts.json")["accounts"], json!([]));
    assert_eq!(starts(&directory), 3);
    assert_eq!(count(&runtime.seen, "stop"), 3);
}

#[tokio::test]
async fn where_the_usual_path_fits_the_name_is_free_in_both_places() {
    let home = Home::new(40).await;
    fs::create_dir_all(home.short("app-1")).unwrap();
    let _runtime = Runtime::new(&home.usual("app-2"));
    let app = home.open();
    assert_eq!(app.bridge.pair(|_| ()).await, Ok(()));
    assert_eq!(app.bridge.finish_pairing("Loja"), Ok(()));
    let row = &home.read("accounts.json")["accounts"][0];
    assert_eq!(row["account"], "app-2");
    assert_eq!(row["dataDir"], Value::Null);
}

#[tokio::test]
async fn where_no_path_fits_the_person_knows_it_at_once() {
    let home = Home::new(80).await;
    let app = home.open();
    let since = Instant::now();
    assert_eq!(app.bridge.pair(|_| ()).await, Err(Fault::HomeTooLong));
    assert!(since.elapsed() < Duration::from_secs(2));
    // Nothing was made, and nothing waits.
    assert_eq!(fs::read_dir(&home.path).unwrap().count(), 0);
    assert_eq!(home.read("runtimes.json"), Value::Null);
}
