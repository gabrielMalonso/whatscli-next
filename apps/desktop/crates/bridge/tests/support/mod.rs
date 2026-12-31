#![allow(dead_code, reason = "each test file uses a part of this")]

use std::fs;
use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use fictional_server::{Shared, World};
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::UnixStream;
use tokio::sync::mpsc::{UnboundedReceiver, unbounded_channel};
use tokio::time::{sleep, timeout};
use whatscli_bridge::settings::{AccountSettings, Detail, Place, RemoteDirectory};
use whatscli_bridge::{AccountState, Bridge, Event, Failed, Options, Status};

/// A private directory with a short path, removed at the end.
pub struct Directory(pub PathBuf);

impl Directory {
    pub fn new() -> Self {
        static NEXT: AtomicU32 = AtomicU32::new(0);
        let number = NEXT.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir()
            .canonicalize()
            .unwrap()
            .join(format!("wt-{}-{number}", std::process::id()));
        fs::DirBuilder::new().mode(0o700).create(&path).unwrap();
        Self(path)
    }

    pub fn account(&self, name: &str) -> PathBuf {
        let path = self.0.join(name);
        fs::DirBuilder::new().mode(0o700).create(&path).unwrap();
        path
    }

    /// Something that replaces `ssh`. `$last` is the remote command, or the host.
    pub fn fake_ssh(&self, body: &str) -> PathBuf {
        let path = self.0.join("ssh");
        program(&path, &format!("#!/bin/bash\n{body}\n"));
        path
    }
}

impl Drop for Directory {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

pub fn write(path: &Path, text: &str, mode: u32) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, text).unwrap();
    fs::set_permissions(path, PermissionsExt::from_mode(mode)).unwrap();
}

/// Writes something to run. Another process does it: what a test starts meanwhile holds a copy of
/// every file open here, and one that is open for writing cannot be run.
fn program(path: &Path, text: &str) {
    let written = Command::new("/bin/sh")
        .args(["-c", "printf '%s' \"$1\" > \"$0\" && chmod 755 \"$0\""])
        .args([path.as_os_str(), text.as_ref()])
        .status();
    assert!(written.unwrap().success());
}

/// A Node.js that writes down which one it is and what it ran, and waits for the runtime, as `start`
/// does.
const NODE: &str = r#"#!/bin/sh
[ "$1" = --version ] && { echo v24.18.0; exit; }
[ "$2 $4" = "--data-dir start" ] || exit 1
umask 077
mkdir -p "$3"
echo "$0 $1" >> "$3/started"
while ! [ -S "$3/control.sock" ]; do sleep 0.02; done
echo '{"ok":true,"pid":1}'
"#;

/// What an app that brings its own runtime has inside.
pub fn embedded(root: &Directory) -> PathBuf {
    let folder = root.0.join("app");
    for name in ["cli.js", "daemon.js", "diagnostics.js"] {
        write(&folder.join(name), "", 0o644);
    }
    program(&folder.join("node"), NODE);
    folder
}

/// A folder with what looks like the CLI, and a Node.js, as installed on this computer.
pub fn programs(root: &Directory) -> Vec<PathBuf> {
    let cli = root.0.join("cli");
    write(
        &cli.join("package.json"),
        r#"{ "name": "whatscli-next" }"#,
        0o644,
    );
    write(&cli.join("dist/src/cli.js"), "", 0o755);
    let bin = root.0.join("bin");
    fs::create_dir(&bin).unwrap();
    program(&bin.join("node"), NODE);
    std::os::unix::fs::symlink(cli.join("dist/src/cli.js"), bin.join("whatscli")).unwrap();
    vec![bin]
}

pub fn starts(directory: &Path) -> usize {
    fs::read_to_string(directory.join("started")).map_or(0, |text| text.lines().count())
}

pub async fn until(what: &str, done: impl Fn() -> bool) {
    let wait = async {
        while !done() {
            sleep(Duration::from_millis(10)).await;
        }
    };
    timeout(Duration::from_secs(10), wait)
        .await
        .unwrap_or_else(|_| panic!("never: {what}"));
}

pub fn count(seen: &Mutex<Vec<String>>, command: &str) -> usize {
    let seen = seen.lock().unwrap();
    seen.iter().filter(|one| *one == command).count()
}

/// The first fictional account, on the socket of the directory.
pub fn serve(directory: &Path) -> Shared {
    let [world, _] = World::pair();
    let world = Arc::new(Mutex::new(world));
    let listener = fictional_server::listen(&directory.join("control.sock")).unwrap();
    tokio::spawn(fictional_server::serve(listener, world.clone()));
    world
}

pub fn key(last: u32) -> String {
    format!("whatscli-desktop-00000000-0000-4000-8000-{last:012}")
}

pub fn with(mut request: Value, field: &str, value: Value) -> Value {
    request[field] = value;
    request
}

/// How a misbehaving runtime answers a request: the exact bytes, or nothing for silence.
pub type Behavior = Arc<dyn Fn(&Value) -> Option<Vec<u8>> + Send + Sync>;

/// A runtime that behaves as told and remembers which commands it received.
pub fn runtime(directory: &Path, behavior: Behavior) -> Arc<Mutex<Vec<String>>> {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let listener = fictional_server::listen(&directory.join("control.sock")).unwrap();
    let log = seen.clone();
    tokio::spawn(async move {
        while let Ok((mut stream, _)) = listener.accept().await {
            let (behavior, log) = (behavior.clone(), log.clone());
            tokio::spawn(async move {
                let mut line = String::new();
                let _ = BufReader::new(&mut stream).read_line(&mut line).await;
                // Cut before it asked anything, which can be known only much later.
                if line.is_empty() {
                    return;
                }
                let request: Value = serde_json::from_str(&line).unwrap_or_default();
                log.lock()
                    .unwrap()
                    .push(request["command"].as_str().unwrap_or("?").to_owned());
                match behavior(&request) {
                    Some(bytes) => drop(stream.write_all(&bytes).await),
                    None => hold(stream).await,
                }
            });
        }
    });
    seen
}

async fn hold(stream: UnixStream) {
    tokio::time::sleep(Duration::from_secs(60)).await;
    drop(stream);
}

/// The normal answer of a runtime linked to `number`, as process `pid`.
pub fn answer(request: &Value, number: &str, pid: u64) -> Option<Vec<u8>> {
    let data = match request["command"].as_str() {
        Some("status") => json!({ "accountJid": format!("{number}:1@s.whatsapp.net") }),
        Some("events") => json!([{ "sequence": 1 }]),
        _ => json!([]),
    };
    if request["expectAccount"]
        .as_str()
        .is_some_and(|expected| expected != number)
    {
        return line(json!({ "id": request["id"], "ok": false, "code": "ACCOUNT_MISMATCH" }));
    }
    line(json!({ "id": request["id"], "ok": true, "pid": pid, "connection": "open", "data": data }))
}

pub fn line(value: Value) -> Option<Vec<u8>> {
    Some(format!("{value}\n").into_bytes())
}

pub fn local(number: &str, directory: &Path) -> AccountSettings {
    AccountSettings {
        name: format!("Conta {number}"),
        number: number.to_owned(),
        account: None,
        notifications: Detail::default(),
        place: Place::Local(directory.to_owned()),
        active: true,
        keep_running: false,
        added_here: false,
    }
}

pub fn remote(number: &str, directory: &Path) -> AccountSettings {
    AccountSettings {
        place: Place::Remote {
            host: "ficticio.invalid".to_owned(),
            directory: RemoteDirectory::Path(directory.to_str().unwrap().to_owned()),
        },
        ..local(number, directory)
    }
}

/// Fast enough for tests.
pub fn options() -> Options {
    Options {
        ssh: "/nonexistent/ssh".into(),
        timeout: Duration::from_millis(400),
        action_timeout: Duration::from_millis(600),
        media_wait: Duration::from_millis(400),
        upload_wait: Duration::from_millis(600),
        wait: Duration::from_millis(300),
        hidden_wait: Duration::from_millis(600),
        rest: Duration::from_millis(20),
        interval: Duration::from_millis(30),
        hidden_interval: Duration::from_secs(60),
        pairing_hidden: Duration::from_secs(60),
        retry: Duration::from_millis(50),
        max_retry: Duration::from_millis(100),
        open: Duration::from_secs(5),
        news: None,
        drafts: None,
        muted: None,
        preferences: None,
        snoozed: None,
        accounts: None,
        runtimes: None,
        embedded: None,
        programs: None,
    }
}

pub struct App {
    pub bridge: Bridge,
    events: UnboundedReceiver<Event>,
}

impl App {
    pub fn start(accounts: Vec<AccountSettings>, options: Options) -> Self {
        let (send, events) = unbounded_channel();
        let sink = Arc::new(move |event| drop(send.send(event)));
        Self {
            bridge: Bridge::start(accounts, options, sink),
            events,
        }
    }

    /// Waits for the next event that `wanted` accepts.
    pub async fn until(&mut self, wanted: impl Fn(&Event) -> bool) -> Event {
        timeout(Duration::from_secs(10), async {
            loop {
                let event = self.events.recv().await.expect("the bridge is running");
                if wanted(&event) {
                    return event;
                }
            }
        })
        .await
        .expect("the event arrives")
    }

    /// Waits for a state and returns its reason.
    pub async fn until_status(&mut self, account: &str, status: Status) -> String {
        let event = self
            .until(|event| {
                matches!(event, Event::State(state)
                    if state.account == account && state.status == status)
            })
            .await;
        match event {
            Event::State(state) => state.reason.unwrap_or_default(),
            Event::Changed { .. } | Event::Removed { .. } => unreachable!(),
        }
    }

    pub async fn until_all_connected(&mut self) {
        let away = |state: &AccountState| state.status != Status::Connected;
        while self.bridge.states().iter().any(away) {
            self.until(|_| true).await;
        }
    }

    pub async fn chats(&self, account: &str) -> Result<Value, &'static str> {
        self.call(
            account,
            json!({ "command": "chats", "limit": 5, "offset": 0 }),
        )
        .await
    }

    pub async fn act(&self, account: &str, request: Value) -> Result<Value, Failed> {
        let data = self.bridge.act(account, request).await?;
        Ok(serde_json::from_str(data.get()).unwrap())
    }

    pub async fn call(&self, account: &str, request: Value) -> Result<Value, &'static str> {
        match self.bridge.call(account, request).await {
            Ok(data) => Ok(serde_json::from_str(data.get()).unwrap()),
            Err(fault) => Err(fault.code()),
        }
    }
}
