//! The app looks for a newer version of itself, brings it, and changes for it as it next opens.
//! What is done, in which order, is in `docs/updating.md`. The page can only look for one, ask for
//! it to go in and hear what comes of it.

#[cfg(target_os = "macos")]
mod mac;

use std::future::poll_fn;
use std::path::{Path, PathBuf};
use std::pin::pin;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Mutex, PoisonError};
use std::task::Poll;
use std::time::{Duration, SystemTime};

use serde::Serialize;
use tauri::{AppHandle, Config, Manager, Runtime, State};
use tauri_plugin_updater::{Error, Update, UpdaterBuilder, UpdaterExt};
use whatscli_bridge::Fault;
use whatscli_bridge::swapping::{self, Opening, Patience, Swap, Told};
use whatscli_bridge::updates::{Kept, MAX_PACKAGE, Shelf, Source, USER_AGENT, numbers};

use crate::{Failure, Message, Shell};

#[cfg(target_os = "macos")]
use mac::Mac as Machine;

/// The half of the key of the updates that everybody may know: see `docs/releasing.md`. While it is
/// empty, the app updates nothing.
const KEY: &str = match option_env!("WHATSCLI_UPDATE_TEST_KEY") {
    Some(key) => key,
    None => include_str!("../updates.pub"),
};
/// Only a build for a test asks another server, and `pnpm app:release` never makes one. Nothing
/// that the app reads as it runs changes this.
const TEST_SERVER: Option<&str> = option_env!("WHATSCLI_UPDATE_TEST_SERVER");
/// First only for a Mac with Apple silicon.
const TARGET: &str = "darwin-aarch64";
const ASK: Duration = Duration::from_secs(30);
const BRING: Duration = Duration::from_secs(30 * 60);
const DAY: Duration = Duration::from_secs(24 * 60 * 60);
/// Between looks at the clock, which goes on while the computer sleeps, and before asking again
/// without internet.
const HOUR: Duration = Duration::from_secs(60 * 60);
/// For the accounts to say how they are, before the older version is removed.
const SETTLE: u32 = 120;

/// Elsewhere nothing updates itself.
#[cfg(not(target_os = "macos"))]
struct Machine;

#[cfg(not(target_os = "macos"))]
impl Machine {
    fn is_fit(&self) -> bool {
        false
    }
}

#[cfg(not(target_os = "macos"))]
impl swapping::Machine for Machine {
    fn running(&self) -> Vec<u64> {
        Vec::new()
    }
    fn on_disk(&self) -> Option<String> {
        None
    }
    fn prepare(&self, _: &Kept, _: &[u8]) -> Result<(), swapping::Unfit> {
        Err(swapping::Unfit::Failed)
    }
    fn exchange(&self) -> std::io::Result<()> {
        Err(std::io::ErrorKind::Unsupported.into())
    }
    fn open(&self) -> std::io::Result<()> {
        Err(std::io::ErrorKind::Unsupported.into())
    }
    fn clean(&self) {}
}

pub struct Updates {
    shelf: Shelf,
    source: Source,
    version: String,
    /// `None` where the app cannot change, such as one that was built to try something.
    machine: Option<Machine>,
    told: Mutex<Option<Told>>,
    looking: Mutex<Option<Looking>>,
    /// One look at a time.
    turn: tauri::async_runtime::Mutex<()>,
    reopens: AtomicBool,
}

/// What came of a look.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Found {
    /// A newer version waits.
    Newer,
    Nothing,
    Unreachable,
}

/// What the settings say of a look, until a version waits.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Looking {
    Asking,
    /// There is a newer one, on its way here.
    Bringing,
    Nothing,
    Unreachable,
}

/// The settings of the updater. They are only here, so that nothing else can say another key.
pub fn configure(config: &mut Config) {
    let settings = serde_json::json!({
        "pubkey": KEY.trim(),
        // What is announced is not signed. Its number is only worth something in the signature.
        "requireSignedVersion": true,
        "dangerousInsecureTransportProtocol": TEST_SERVER.is_some(),
    });
    config.plugins.0.insert("updater".to_owned(), settings);
}

/// An updater that knows this app, and nothing yet of where to ask or what to change.
fn updater<R: Runtime>(app: &AppHandle<R>, address: &str) -> Result<UpdaterBuilder, Error> {
    app.updater_builder()
        .target(TARGET)
        .timeout(ASK)
        .header("user-agent", USER_AGENT)?
        .endpoints(vec![address.parse()?])
}

impl Updates {
    fn new(folder: PathBuf, version: String, machine: Option<Machine>, source: Source) -> Self {
        Self {
            shelf: Shelf::new(folder),
            source,
            version,
            machine,
            told: Mutex::default(),
            looking: Mutex::default(),
            turn: tauri::async_runtime::Mutex::default(),
            reopens: AtomicBool::default(),
        }
    }

    fn is_on(&self) -> bool {
        !KEY.trim().is_empty() && self.machine.as_ref().is_some_and(Machine::is_fit)
    }

    /// The version that waits, when it is one.
    fn waits(&self) -> Option<Kept> {
        let kept = self.shelf.kept()?;
        (numbers(&kept.version) > numbers(&self.version)).then_some(kept)
    }

    /// What the page hears.
    pub fn message(&self) -> Message {
        Message::Update {
            r#type: "update",
            told: *self.told.lock().unwrap_or_else(PoisonError::into_inner),
            looking: self.looking(),
        }
    }

    /// What the page should say, from what is on the disk.
    fn learn(&self) -> Option<Told> {
        let told = self.waits().map(|kept| {
            if kept.tried {
                Told::Failed
            } else {
                Told::Ready
            }
        });
        *self.told.lock().unwrap_or_else(PoisonError::into_inner) = told;
        told
    }

    fn looking(&self) -> Option<Looking> {
        *self.looking.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn step(&self, looking: Option<Looking>, changed: &(impl Fn() + Sync)) {
        *self.looking.lock().unwrap_or_else(PoisonError::into_inner) = looking;
        changed();
    }

    /// Looks for a newer version, and calls `changed` at each step. With `answers`, for who asked,
    /// what came of it stays to be read.
    async fn look<R: Runtime>(
        &self,
        app: &AppHandle<R>,
        tests: bool,
        answers: bool,
        changed: &(impl Fn() + Sync),
    ) -> Found {
        let _turn = self.turn.lock().await;
        self.step(Some(Looking::Asking), changed);
        let found = self.ask(app, tests, changed).await;
        let answer = match found {
            Found::Newer => None,
            Found::Nothing => Some(Looking::Nothing),
            Found::Unreachable => Some(Looking::Unreachable),
        };
        self.learn();
        self.step(answer.filter(|_| answers), changed);
        found
    }

    /// Asks for a newer version than this one, and brings it. What waits is always what is offered
    /// now: one that was taken back does not go in.
    async fn ask<R: Runtime>(
        &self,
        app: &AppHandle<R>,
        tests: bool,
        changed: &(impl Fn() + Sync),
    ) -> Found {
        let address = if tests {
            let source = self.source.clone();
            let list = tauri::async_runtime::spawn_blocking(move || source.for_tests());
            match list.await {
                Ok(Ok(Some(address))) => address,
                Ok(Ok(None)) => return self.found(),
                _ => return Found::Unreachable,
            }
        } else {
            self.source.for_everyone()
        };
        let updater = updater(app, &address).and_then(UpdaterBuilder::build);
        let offered = match updater {
            Ok(updater) => updater.check().await,
            Err(_) => return self.found(),
        };
        match offered {
            Ok(Some(update)) => {
                let version = &update.version;
                let has = self.waits().is_some_and(|kept| kept.version == *version);
                if !has && !self.bring(update, changed).await {
                    return Found::Unreachable;
                }
            }
            Ok(None) => self.let_go(),
            Err(Error::Reqwest(_)) => return Found::Unreachable,
            // GitHub answered something else, as when it has no version yet.
            Err(_) => {}
        }
        self.found()
    }

    fn found(&self) -> Found {
        match self.waits() {
            Some(_) => Found::Newer,
            None => Found::Nothing,
        }
    }

    /// False when it did not arrive whole, or there was no room for it. It is only in memory until
    /// its signature was checked.
    async fn bring(&self, mut update: Update, changed: &(impl Fn() + Sync)) -> bool {
        if numbers(&update.version).is_none() || !self.source.has(update.download_url.as_str()) {
            return true;
        }
        self.step(Some(Looking::Bringing), changed);
        update.timeout = Some(BRING);
        let size = AtomicU64::new(0);
        let count = |bytes: usize, _| {
            size.fetch_add(bytes as u64, Ordering::Relaxed);
        };
        let package = {
            let mut bringing = pin!(update.download(count, || ()));
            poll_fn(|context| {
                if size.load(Ordering::Relaxed) > MAX_PACKAGE {
                    return Poll::Ready(None);
                }
                bringing.as_mut().poll(context).map(Result::ok)
            })
            .await
        };
        let Some(package) = package else {
            return false;
        };
        let kept = Kept {
            version: update.version,
            manifest: update.raw_json,
            asked: false,
            tried: false,
        };
        // Another copy of the app can be changing it now.
        let lock = self.shelf.lock(Duration::ZERO);
        matches!(lock, Ok(Some(_))) && self.shelf.keep(&kept, &package).is_ok()
    }

    fn let_go(&self) {
        if self.shelf.kept().is_some()
            && let Ok(Some(_lock)) = self.shelf.lock(Duration::ZERO)
        {
            self.shelf.clear();
        }
    }
}

fn say(app: &AppHandle) {
    app.state::<Updates>().learn();
    tell(app);
}

fn tell(app: &AppHandle) {
    let Some(shell) = app.try_state::<Shell>() else {
        return;
    };
    if let Some(channel) = &*shell.listener.lock() {
        let _ = channel.send(app.state::<Updates>().message());
    }
}

/// The person chose it in the settings.
fn wants_tests(app: &AppHandle) -> bool {
    let shell = app.state::<Shell>();
    let bridge = shell.bridge.as_ref();
    bridge.is_ok_and(|bridge| bridge.preferences().test_versions)
}

async fn look(app: &AppHandle, answers: bool) -> Found {
    let updates = app.state::<Updates>();
    if !updates.is_on() {
        return Found::Nothing;
    }
    let changed = || tell(app);
    updates.look(app, wants_tests(app), answers, &changed).await
}

/// As the app opens, before any account is on: puts in the version that waits. False when that one
/// is open now, and this one must end. `settings` is the accounts file.
pub fn open(app: &tauri::App, settings: &Path) -> bool {
    let version = app.package_info().version.to_string();
    let source = TEST_SERVER.map_or_else(Source::github, Source::at);
    #[cfg(target_os = "macos")]
    let machine = Machine::find(app);
    #[cfg(not(target_os = "macos"))]
    let machine = None;
    let has_key = !KEY.trim().is_empty();
    // The plain executable shares the folder of the app that is installed, and is not it.
    let is_other = cfg!(target_os = "macos") && !(has_key && machine.is_some());
    let folder = settings.with_file_name("updates");
    let updates = Updates::new(folder, version, machine, source);
    let swap = Swap {
        shelf: &updates.shelf,
        version: &updates.version,
        runtimes: settings.with_file_name("runtimes.json"),
        machine: updates.machine.as_ref().filter(|_| has_key),
        patience: Patience::default(),
    };
    let opening = tauri::async_runtime::block_on(swap.run());
    let Opening::GoesOn(told) = opening else {
        return false;
    };
    *updates.told.lock().unwrap_or_else(PoisonError::into_inner) = told.filter(|_| !is_other);
    app.manage(updates);
    true
}

/// Once the accounts are on their way: removes what a change left, and looks for a newer version
/// now and once a day.
pub fn follow(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        let updates = app.state::<Updates>();
        let Some(machine) = &updates.machine else {
            return;
        };
        let shell = app.state::<Shell>();
        if updates.shelf.kept().is_some() {
            for _ in 0..SETTLE {
                if shell.bridge.as_ref().is_ok_and(|one| one.is_settled()) {
                    break;
                }
                std::thread::sleep(Duration::from_secs(1));
            }
            swapping::settle(&updates.shelf, &updates.version, machine);
        }
        if !updates.is_on() {
            return;
        }
        let mut last: Option<SystemTime> = None;
        loop {
            // A clock that was set back counts as another day.
            let is_done = last.is_some_and(|last| last.elapsed().is_ok_and(|past| past < DAY));
            if !is_done && tauri::async_runtime::block_on(look(&app, false)) != Found::Unreachable {
                last = Some(SystemTime::now());
            }
            std::thread::sleep(HOUR);
        }
    });
}

/// The person went to the other versions, or left them. What waited was of the ones before.
pub fn change_channel(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let updates = app.state::<Updates>();
        updates.let_go();
        say(&app);
        look(&app, true).await;
    });
}

/// Opens the app again, as this one ends. Does nothing unless the person asked for it.
pub fn reopen(app: &AppHandle) {
    let updates = app.state::<Updates>();
    if updates.reopens.load(Ordering::Relaxed)
        && let Some(machine) = &updates.machine
    {
        let _ = swapping::Machine::open(machine);
    }
}

#[derive(Serialize)]
pub struct About {
    version: String,
    /// Whether this app can update itself.
    updates: bool,
}

/// What the settings say of the app itself.
#[tauri::command(async)]
pub fn about_app(updates: State<'_, Updates>) -> About {
    About {
        version: updates.version.clone(),
        updates: updates.is_on(),
    }
}

/// The person does not wait for tomorrow.
#[tauri::command]
pub async fn look_for_update(app: AppHandle) -> Result<(), Failure> {
    if !app.state::<Updates>().is_on() {
        return Err(Fault::NotAllowed.into());
    }
    look(&app, true).await;
    Ok(())
}

/// Ends the app and opens it again, and the version that waits goes in then. Never while something
/// is being sent.
#[tauri::command]
pub async fn restart_to_update(app: AppHandle, shell: State<'_, Shell>) -> Result<(), Failure> {
    if shell.waiting.load(Ordering::Relaxed) || shell.bridge()?.is_acting() {
        return Err(Fault::Busy.into());
    }
    let updates = app.state::<Updates>();
    let Some(kept) = updates.waits() else {
        // The one that failed was not what it said, and is gone.
        look(&app, true).await;
        return Ok(());
    };
    let kept = Kept {
        asked: true,
        ..kept
    };
    updates.shelf.write(&kept).map_err(|_| Fault::NotKept)?;
    if updates.machine.is_none() {
        let told = Some(Told::Failed);
        *updates.told.lock().unwrap_or_else(PoisonError::into_inner) = told;
        tell(&app);
        return Ok(());
    }
    updates.reopens.store(true, Ordering::Relaxed);
    app.exit(0);
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::sync::Arc;

    use serde_json::{Value, json};
    use tauri::App;
    use tauri::test::{MockRuntime, mock_builder, mock_context, noop_assets};

    use super::*;

    /// Made once, for these tests: the private halves of both keys were never kept.
    const TEST_KEY: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IEVGM0U4RTQyMkNCQUJGNDMKUldSRHY3b3NRbzQrNzZQSFZ0M0Jzc0ZmUzNnS3h3aU16aXJ0aXU0RXhycVJmZFBwcllRR3FERG4K";
    const PACKAGE: &[u8] = b"a fictional package";
    /// Of that package, as 0.2.0, by the key above and by another one.
    const SIGNATURE: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVSRHY3b3NRbzQrN3p4RmlsdzlKN1N3UDNDMXFLbUhDM09BSkR1UWFyR1JSUGNIMmlCTllWczNYcWwyN2p5ZDJReGlzc0l2b0wxenQ4QWNoK0dxMVRINUU1NHFOTGdxRUFnPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk4NzI0MTMyCWZpbGU6cC50YXIuZ3oJdmVyc2lvbjowLjIuMAphYXY2ajdRVXVnUVQxcVo3eC9Lbkp0cnJMRmVNME02K2dDVlRxdU1lK1UwYlBRMUFJK1pJVzQ4aUd3Y1dMUy9GYWZrQk52TkxhNlFoMUtKT2RCRitBUT09Cg==";
    const OTHER_SIGNATURE: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVSdHIwOW10elQzVDVwZ0hMa2VpNGpmSXFvVzhBdnpqb0E5aVlmSkZhdmlzeTlkM2lKcER3OGxCL2VqN1lYUjdXRWZyK0ludnl0MFRDOVJKTWgrcklJZXN4SUZ0T3pKZWc4PQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk4NzI0MTMyCWZpbGU6cGIudGFyLmd6CXZlcnNpb246MC4yLjAKNmZjQWpKY1pud0kzRFVuM0w5ZitrRWVkWWhDZnhMUU8wME9VVm1IUVFWd0wxKytRZGpSckYzYitURTJpVVU1M1NwSlcwc1ZrTGpxNGxSdWlnZU85Qmc9PQo=";

    /// What a GitHub of the test has at each address, and what it was asked.
    type Pages = Vec<(&'static str, Vec<u8>)>;

    struct World {
        app: App<MockRuntime>,
        updates: Updates,
        asked: Arc<Mutex<Vec<String>>>,
        /// What the settings said, one after the other.
        steps: Mutex<Vec<Option<Looking>>>,
        folder: PathBuf,
    }

    impl Drop for World {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.folder);
        }
    }

    impl World {
        /// `pages` hears the address of the server, for what names it.
        fn new(name: &str, pages: impl Fn(&str) -> Pages) -> Self {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let address = format!("http://{}", listener.local_addr().unwrap());
            let (pages, asked) = (pages(&address), Arc::new(Mutex::new(Vec::new())));
            let heard = asked.clone();
            std::thread::spawn(move || {
                for stream in listener.incoming() {
                    let mut stream = stream.unwrap();
                    let mut request = Vec::new();
                    let mut part = [0; 1024];
                    while !request.ends_with(b"\r\n\r\n") {
                        match stream.read(&mut part) {
                            Ok(length) if length > 0 => request.extend_from_slice(&part[..length]),
                            _ => break,
                        }
                    }
                    let request = String::from_utf8(request).unwrap();
                    let path = request.split(' ').nth(1).unwrap_or_default().to_owned();
                    heard.lock().unwrap().push(request);
                    let page = pages.iter().find(|(known, _)| *known == path);
                    let (status, body) = match page {
                        Some((_, body)) => ("200 OK", &body[..]),
                        None => ("404 Not Found", &b"Not Found"[..]),
                    };
                    // A package that is cut says a length that never comes.
                    let is_cut = body.starts_with(b"cut");
                    let length = if is_cut { PACKAGE.len() } else { body.len() };
                    let _ = write!(
                        stream,
                        "HTTP/1.1 {status}\r\ncontent-length: {length}\r\nconnection: close\r\n\r\n"
                    );
                    let _ = stream.write_all(body);
                }
            });
            let mut context = mock_context(noop_assets());
            let settings = json!({
                "pubkey": TEST_KEY,
                "requireSignedVersion": true,
                "dangerousInsecureTransportProtocol": true,
            });
            let plugins = &mut context.config_mut().plugins.0;
            plugins.insert("updater".to_owned(), settings);
            context.package_info_mut().version = "0.1.0".parse().unwrap();
            let app = mock_builder()
                .plugin(tauri_plugin_updater::Builder::new().build())
                .build(context)
                .unwrap();
            let folder = format!("whatsnext-updating-{}-{name}", std::process::id());
            let folder = std::env::temp_dir().join(folder);
            let source = Source::at(&address);
            let updates = Updates::new(folder.clone(), "0.1.0".to_owned(), None, source);
            Self {
                app,
                updates,
                asked,
                steps: Mutex::default(),
                folder,
            }
        }

        fn look(&self, tests: bool) -> Found {
            let (updates, steps) = (&self.updates, &self.steps);
            let changed = || steps.lock().unwrap().push(updates.looking());
            let look = self.updates.look(self.app.handle(), tests, true, &changed);
            tauri::async_runtime::block_on(look)
        }

        fn waits(&self) -> Option<String> {
            self.updates.waits().map(|kept| kept.version)
        }
    }

    const EVERYONE: &str = "/releases/latest/download/latest.json";
    const FILE: &str = "/releases/download/app-v0.2.0/WhatsNext.app.tar.gz";

    fn manifest(address: &str, version: &str, signature: &str) -> Vec<u8> {
        let platform = json!({ "url": format!("{address}{FILE}"), "signature": signature });
        json!({ "version": version, "platforms": { "darwin-aarch64": platform } })
            .to_string()
            .into_bytes()
    }

    fn offers(version: &str, signature: &str, package: &[u8]) -> impl Fn(&str) -> Pages {
        move |address| {
            vec![
                (EVERYONE, manifest(address, version, signature)),
                (FILE, package.to_vec()),
            ]
        }
    }

    #[test]
    fn a_newer_version_is_brought_once_and_waits() {
        let world = World::new("newer", offers("0.2.0", SIGNATURE, PACKAGE));
        assert_eq!(world.look(false), Found::Newer);
        let kept = world.updates.waits().unwrap();
        assert_eq!(kept.version, "0.2.0");
        assert_eq!(world.updates.shelf.package(&kept).unwrap(), PACKAGE);
        assert_eq!(world.updates.learn(), Some(Told::Ready));
        assert_eq!(world.look(false), Found::Newer);
        let asked = world.asked.lock().unwrap();
        assert_eq!(asked.len(), 3, "the package comes only once");
        // Nothing of the person, of this computer or of this version.
        for request in asked.iter() {
            let mut names: Vec<_> = request
                .lines()
                .skip(1)
                .filter_map(|line| line.split_once(": "))
                .collect();
            names.sort_unstable();
            let host = names.iter().position(|(name, _)| *name == "host").unwrap();
            names.remove(host);
            assert!(
                names.iter().all(|(name, value)| matches!(
                    (*name, *value),
                    ("accept", _) | ("user-agent", "WhatsNext")
                )),
                "{request}"
            );
            assert!(!request.contains("0.1.0"));
        }
    }

    #[test]
    fn each_step_of_a_look_is_said() {
        use Looking::{Asking, Bringing, Nothing, Unreachable};
        let world = World::new("steps", offers("0.2.0", SIGNATURE, PACKAGE));
        world.look(false);
        let brought = [Some(Asking), Some(Bringing), None];
        assert_eq!(*world.steps.lock().unwrap(), brought);
        // It is here already.
        world.look(false);
        assert_eq!(world.steps.lock().unwrap()[3..], [Some(Asking), None]);
        for (name, version, package, last) in [
            ("steps-none", "0.1.0", PACKAGE, &[Nothing][..]),
            ("steps-cut", "0.2.0", b"cut", &[Bringing, Unreachable]),
        ] {
            let world = World::new(name, offers(version, SIGNATURE, package));
            world.look(false);
            let steps: Vec<_> = world
                .steps
                .lock()
                .unwrap()
                .iter()
                .flatten()
                .copied()
                .collect();
            assert_eq!((steps[0], &steps[1..]), (Asking, last), "{name}");
        }
    }

    #[test]
    fn nothing_comes_when_there_is_nothing_newer() {
        for version in ["0.1.0", "0.0.9"] {
            let world = World::new(version, offers(version, SIGNATURE, PACKAGE));
            assert_eq!((world.look(false), world.waits()), (Found::Nothing, None));
            assert_eq!(world.asked.lock().unwrap().len(), 1);
        }
        // Before the first version is out.
        let world = World::new("none", |_| vec![]);
        assert_eq!((world.look(false), world.waits()), (Found::Nothing, None));
    }

    #[test]
    fn a_package_that_is_not_the_one_that_was_signed_is_never_kept() {
        for (name, version, signature, package) in [
            ("other-key", "0.2.0", OTHER_SIGNATURE, PACKAGE),
            ("changed", "0.2.0", SIGNATURE, &b"another package...."[..]),
            ("cut", "0.2.0", SIGNATURE, &b"cut"[..]),
            // An older package, announced as if it were newer.
            ("number", "0.9.0", SIGNATURE, PACKAGE),
        ] {
            let world = World::new(name, offers(version, signature, package));
            assert_eq!(world.look(false), Found::Unreachable, "{name}");
            assert_eq!(world.waits(), None, "{name}");
            assert_eq!(world.updates.learn(), None, "{name}");
        }
    }

    #[test]
    fn only_who_tests_gets_a_version_that_is_not_for_everyone() {
        let world = World::new("tests", |address| {
            let file = json!([{ "name": "latest.json" }]);
            let list: Value = json!([
                { "tag_name": "emoji-font-9", "draft": false, "assets": file },
                { "tag_name": "app-v0.2.0", "draft": false, "assets": file },
                { "tag_name": "app-v0.1.0", "draft": false, "assets": file },
            ]);
            vec![
                (EVERYONE, manifest(address, "0.1.0", SIGNATURE)),
                ("/list?per_page=100", list.to_string().into_bytes()),
                (
                    "/releases/download/app-v0.2.0/latest.json",
                    manifest(address, "0.2.0", SIGNATURE),
                ),
                (FILE, PACKAGE.to_vec()),
            ]
        });
        assert_eq!((world.look(false), world.waits()), (Found::Nothing, None));
        assert_eq!(world.look(true), Found::Newer);
        assert_eq!(world.waits().as_deref(), Some("0.2.0"));
        // Back to what everyone has, which this app has already.
        assert_eq!((world.look(false), world.waits()), (Found::Nothing, None));
    }

    #[test]
    fn a_file_from_anywhere_else_is_not_asked_for() {
        let world = World::new("elsewhere", |address| {
            let text = String::from_utf8(manifest(address, "0.2.0", SIGNATURE)).unwrap();
            let elsewhere = text.replace("/releases/download/", "/other/");
            vec![(EVERYONE, elsewhere.into_bytes())]
        });
        assert_eq!((world.look(false), world.waits()), (Found::Nothing, None));
        assert_eq!(world.asked.lock().unwrap().len(), 1);
    }

    #[test]
    fn without_internet_what_waits_stays() {
        let world = World::new("offline", offers("0.2.0", SIGNATURE, PACKAGE));
        assert_eq!(world.look(false), Found::Newer);
        let nowhere = Updates::new(
            world.folder.clone(),
            "0.1.0".to_owned(),
            None,
            Source::at("http://127.0.0.1:1"),
        );
        for tests in [false, true] {
            let look = nowhere.look(world.app.handle(), tests, false, &|| ());
            assert_eq!(tauri::async_runtime::block_on(look), Found::Unreachable);
            assert_eq!(world.waits().as_deref(), Some("0.2.0"));
            // Nobody asked, so nothing is said of it.
            assert_eq!(nowhere.looking(), None);
        }
    }
}
