//! What changing the app asks of macOS. The new one is made ready in a hidden folder beside this
//! one, and only then takes its place: the updater of Tauri never writes over an app that is in
//! use, so it also never comes to the point where it would ask for the password of the Mac.

use std::ffi::{CString, OsStr};
use std::fs::{self, DirBuilder};
use std::io::{self, Read};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use serde::Deserialize;
use tauri::AppHandle;
use whatscli_bridge::brings_runtime;
use whatscli_bridge::swapping::{self, Unfit};
use whatscli_bridge::updates::{Kept, Source};

/// Not `.app`: macOS would list a second WhatsNext.
const BESIDE: &str = ".whatsnext-update";
const PROGRAM: &str = "Contents/MacOS/whatscli-desktop";
const RUNTIME: &str = "Contents/Resources/runtime";
/// For a program of the system, or of the new app, which macOS checks as it first runs.
const ANSWER: Duration = Duration::from_secs(60);
const AGAIN: Duration = Duration::from_millis(10);

pub struct Mac {
    app: AppHandle,
    /// Where this app is, with any name that the person gave it.
    here: PathBuf,
    beside: PathBuf,
    /// What macOS asks of an app to be of the same maker as this one.
    maker: OnceLock<Option<String>>,
    can_exchange: OnceLock<bool>,
}

#[derive(Deserialize)]
struct Info {
    #[serde(rename = "CFBundleIdentifier")]
    identifier: String,
    #[serde(rename = "CFBundleShortVersionString")]
    version: String,
    #[serde(rename = "CFBundleExecutable")]
    program: String,
}

/// What a program says, once it ended well and in time. It never waits for more than that.
fn answer(program: &Path, args: &[&OsStr]) -> Option<String> {
    let mut child = Command::new(program)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let since = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if since.elapsed() < ANSWER => std::thread::sleep(AGAIN),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    };
    let mut said = String::new();
    // All of these say little: it is in the pipe already.
    child.stdout.take()?.read_to_string(&mut said).ok()?;
    status.success().then_some(said)
}

fn info(app: &Path) -> Option<Info> {
    let path = app.join("Contents/Info.plist");
    let args = ["-convert", "json", "-o", "-"].map(OsStr::new);
    let args = [&args[..], &[path.as_os_str()]].concat();
    serde_json::from_str(&answer(Path::new("/usr/bin/plutil"), &args)?).ok()
}

fn c_path(path: &Path) -> io::Result<CString> {
    Ok(CString::new(path.as_os_str().as_bytes())?)
}

fn can_write(path: &Path) -> bool {
    // SAFETY: the path ends in zero and lives through the call, which only reads it.
    c_path(path).is_ok_and(|path| unsafe { libc::access(path.as_ptr(), libc::W_OK) } == 0)
}

fn exchange(one: &Path, other: &Path) -> io::Result<()> {
    let (one, other) = (c_path(one)?, c_path(other)?);
    // SAFETY: both paths end in zero and live through the call, which only reads them.
    match unsafe { libc::renamex_np(one.as_ptr(), other.as_ptr(), libc::RENAME_SWAP) } {
        0 => Ok(()),
        _ => Err(io::Error::last_os_error()),
    }
}

impl Mac {
    /// Only an app with its runtime inside, in a folder where it can be changed. The disk image and
    /// the random place of a downloaded app were refused before (`place.rs`).
    pub fn find(app: &tauri::App) -> Option<Self> {
        let program = std::env::current_exe().ok()?.canonicalize().ok()?;
        let here = program.ancestors().nth(3)?;
        let is_app = here.join(PROGRAM) == program && brings_runtime(&here.join(RUNTIME));
        (is_app && can_write(here) && can_write(here.parent()?)).then(|| Self {
            app: app.handle().clone(),
            here: here.to_owned(),
            beside: here.with_file_name(BESIDE),
            maker: OnceLock::new(),
            can_exchange: OnceLock::new(),
        })
    }

    fn new_app(&self) -> PathBuf {
        self.beside.join("new")
    }

    /// `None` for an app that was not signed with a certificate of Apple.
    fn maker(&self) -> Option<&str> {
        let ask = || {
            let args = ["-d", "-r-"].map(OsStr::new);
            let args = [&args[..], &[self.here.as_os_str()]].concat();
            let said = answer(Path::new("/usr/bin/codesign"), &args)?;
            let rule = said.lines().find_map(|line| line.split_once("=> "))?.1;
            let is_known = rule.contains("anchor apple") && rule.contains("subject.OU");
            is_known.then(|| rule.to_owned())
        };
        self.maker.get_or_init(ask).as_deref()
    }

    fn make_beside(&self) -> io::Result<()> {
        DirBuilder::new().mode(0o700).create(&self.beside)
    }

    /// Whether this app can change at all, before anything is brought for it.
    pub fn is_fit(&self) -> bool {
        self.maker().is_some() && *self.can_exchange.get_or_init(|| self.exchanges())
    }

    /// Not every disk can put one folder in the place of another in one step. Asked with two empty
    /// ones, where the apps will be.
    fn exchanges(&self) -> bool {
        // One that waits is there: this was asked before it came.
        if self.beside.exists() {
            return true;
        }
        let [one, other] = ["one", "other"].map(|name| self.beside.join(name));
        let can = self
            .make_beside()
            .and_then(|()| fs::create_dir(&one))
            .and_then(|()| fs::create_dir(&other))
            .and_then(|()| exchange(&one, &other))
            .is_ok();
        for path in [&one, &other, &self.beside] {
            let _ = fs::remove_dir(path);
        }
        can
    }

    /// Whether what came out of the package is this app, of the same maker, as it was announced.
    fn is_this_app(&self, kept: &Kept) -> bool {
        let new = self.new_app();
        info(&new).is_some_and(|info| {
            info.identifier == self.app.config().identifier
                && info.version == kept.version
                && new.join(PROGRAM).ends_with(&info.program)
        }) && brings_runtime(&new.join(RUNTIME))
    }

    /// Asked of macOS, and then of the two programs themselves: a version that does not even begin
    /// on this Mac is known before any account stops. With `--version` neither reads anything of
    /// the person.
    fn begins(&self, kept: &Kept) -> bool {
        let new = self.new_app();
        let Some(maker) = self.maker() else {
            return false;
        };
        let maker = format!("-R={maker}");
        let args = ["--verify", "--deep", "--strict", &maker].map(OsStr::new);
        let args = [&args[..], &[new.as_os_str()]].concat();
        let version = |program: &str| answer(&new.join(program), &[OsStr::new("--version")]);
        answer(Path::new("/usr/bin/codesign"), &args).is_some()
            && version(PROGRAM).is_some_and(|said| said.trim() == kept.version)
            && version(&format!("{RUNTIME}/node")).is_some()
    }
}

impl swapping::Machine for Mac {
    fn running(&self) -> Vec<u64> {
        let own = std::process::id().cast_signed();
        // SAFETY: without a place for the answer, it only says how many there are.
        let count = unsafe { libc::proc_listallpids(std::ptr::null_mut(), 0) };
        // Some can begin meanwhile.
        let mut pids = vec![0_i32; usize::try_from(count).unwrap_or(0) + 512];
        let bytes = i32::try_from(size_of_val(&pids[..])).unwrap_or(i32::MAX);
        // SAFETY: the buffer has that many bytes, and the call writes only whole numbers in it.
        let count = unsafe { libc::proc_listallpids(pids.as_mut_ptr().cast(), bytes) };
        pids.truncate(usize::try_from(count).unwrap_or(0));
        let mut path = vec![0_u8; libc::PROC_PIDPATHINFO_MAXSIZE as usize];
        let mut runs_here = |pid: i32| {
            // SAFETY: the buffer has as many bytes as the call may write.
            let length =
                unsafe { libc::proc_pidpath(pid, path.as_mut_ptr().cast(), path.len() as u32) };
            let length = usize::try_from(length).unwrap_or(0);
            Path::new(OsStr::from_bytes(&path[..length])).starts_with(&self.here)
        };
        pids.into_iter()
            .filter(|pid| *pid > 0 && *pid != own && runs_here(*pid))
            .filter_map(|pid| u64::try_from(pid).ok())
            .collect()
    }

    fn on_disk(&self) -> Option<String> {
        Some(info(&self.here)?.version)
    }

    fn prepare(&self, kept: &Kept, package: &[u8]) -> Result<(), Unfit> {
        self.clean();
        // It only gives the updater this app and its key: nothing is asked of that address.
        let address = Source::github().for_everyone();
        let program = self.new_app().join(PROGRAM);
        let update = super::updater(&self.app, &address)
            .and_then(|updater| updater.executable_path(program).build())
            .map_err(|_| Unfit::Failed)?
            .restore_update(kept.manifest.clone());
        let Ok(Some(update)) = update else {
            return Err(Unfit::Package);
        };
        if update.version != kept.version || update.verify(package).is_err() {
            return Err(Unfit::Package);
        }
        // The updater puts the new app in the place of this empty one.
        self.make_beside()
            .and_then(|()| fs::create_dir(self.new_app()))
            .map_err(|_| Unfit::Failed)?;
        update.install(package).map_err(|_| Unfit::Failed)?;
        if !self.is_this_app(kept) {
            return Err(Unfit::Package);
        }
        if !self.begins(kept) {
            return Err(Unfit::Failed);
        }
        Ok(())
    }

    fn exchange(&self) -> io::Result<()> {
        exchange(&self.new_app(), &self.here)
    }

    /// By its place, never by its name, and as Finder does, so that macOS knows it as an app of its
    /// own. That gives it nothing of what this one was told, so what says where the data is goes
    /// along.
    fn open(&self) -> io::Result<()> {
        let mut open = Command::new("/usr/bin/open");
        open.arg("-n").arg(&self.here).stdin(Stdio::null());
        for name in ["HOME", "WHATSCLI_DESKTOP_SETTINGS"] {
            if let Some(value) = std::env::var_os(name) {
                let mut pair = std::ffi::OsString::from(name);
                pair.push("=");
                pair.push(value);
                open.arg("--env").arg(pair);
            }
        }
        match open.status()?.success() {
            true => Ok(()),
            false => Err(io::ErrorKind::Other.into()),
        }
    }

    fn clean(&self) {
        let _ = fs::remove_dir_all(&self.beside);
    }
}
