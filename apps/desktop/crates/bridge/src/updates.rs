//! A version of the app that is newer than this one: where it is told, and what waits on the disk
//! until the app opens again. Whether its signature is good is for who reads it to check.

use std::fs::{self, DirBuilder, File, OpenOptions, Permissions, TryLockError};
use std::io::{self, Read};
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::transcription::agent;
use crate::{private, saved};

/// Where the versions are, and the list of all releases, with those for who tests.
const RELEASES: &str = "https://github.com/gabrielMalonso/whatscli-next/releases";
const LIST: &str = "https://api.github.com/repos/gabrielMalonso/whatscli-next/releases";
/// GitHub answers nobody without a name. It is the same in every copy of the app.
pub const USER_AGENT: &str = "WhatsNext";
const MANIFEST: &str = "latest.json";
const TAG: &str = "app-v";
const LIST_WAIT: Duration = Duration::from_secs(30);
/// A hundred releases, each with its notes.
const MAX_LIST: u64 = 16 * 1024 * 1024;
const MAX_KEPT: u64 = 1024 * 1024;
/// Some six times the package of today.
pub const MAX_PACKAGE: u64 = 300 * 1024 * 1024;

const KEPT: &str = "update.json";
const LOCK: &str = "lock";
/// The line that nobody crosses back: see [`Shelf::draw_line`].
const LINE: &str = "line";
const CROSSED: &str = "line-crossed";
const UNDONE: &str = "line-undone";
const LOCK_AGAIN: Duration = Duration::from_millis(50);

/// There was no answer: without internet, or GitHub is down.
#[derive(Debug, PartialEq, Eq)]
pub struct Unreachable;

/// The three numbers of a version, in the order in which they compare. Nothing else is a version.
pub fn numbers(version: &str) -> Option<[u64; 3]> {
    let mut parts = version.split('.').map(|part| {
        let plain = part.bytes().all(|byte| byte.is_ascii_digit())
            && (part.len() == 1 || !part.starts_with('0'));
        plain.then(|| part.parse().ok()).flatten()
    });
    let mut next = || parts.next().flatten();
    let all = [next()?, next()?, next()?];
    parts.next().is_none().then_some(all)
}

/// Where the app asks for versions. It sends nothing of the person or of this app.
#[derive(Clone)]
pub struct Source {
    releases: String,
    list: String,
    secure: bool,
}

impl Source {
    pub fn github() -> Self {
        Self {
            releases: RELEASES.to_owned(),
            list: LIST.to_owned(),
            secure: true,
        }
    }

    /// A server of a test, which answers as GitHub does. The app that people get has no way here.
    pub fn at(server: &str) -> Self {
        Self {
            releases: format!("{server}/releases"),
            list: format!("{server}/list"),
            secure: false,
        }
    }

    pub fn is_secure(&self) -> bool {
        self.secure
    }

    /// What everyone gets: the release that GitHub calls the latest.
    pub fn for_everyone(&self) -> String {
        format!("{}/latest/download/{MANIFEST}", self.releases)
    }

    /// Whether a file is of these releases. The app brings one from nowhere else.
    pub fn has(&self, address: &str) -> bool {
        address
            .strip_prefix(&self.releases)
            .is_some_and(|rest| rest.starts_with("/download/"))
    }

    /// What who tests gets: the largest version of all, whatever GitHub calls it, or none. An
    /// error is only of the way there. It waits for the network, so it needs a thread of its own.
    pub fn for_tests(&self) -> Result<Option<String>, Unreachable> {
        let list = format!("{}?per_page=100", self.list);
        let mut answer = agent(self.secure, LIST_WAIT)
            .get(&list)
            .header("user-agent", USER_AGENT)
            .header("accept", "application/vnd.github+json")
            .call()
            .map_err(|_| Unreachable)?;
        if answer.status().as_u16() != 200 {
            return Ok(None);
        }
        let body = answer.body_mut().with_config().limit(MAX_LIST);
        let body = body.read_to_vec().map_err(|_| Unreachable)?;
        let newest = serde_json::from_slice(&body).ok();
        let newest = newest.and_then(|releases: Value| newest_of(&releases));
        Ok(newest.map(|version| format!("{}/download/{TAG}{version}/{MANIFEST}", self.releases)))
    }
}

/// The same repository has other releases, such as the font with the emoji.
fn newest_of(releases: &Value) -> Option<String> {
    let versions = releases.as_array()?.iter().filter_map(|release| {
        let version = release["tag_name"].as_str()?.strip_prefix(TAG)?;
        let numbers = numbers(version)?;
        let mut files = release["assets"].as_array()?.iter();
        let is_whole = files.any(|file| file["name"] == MANIFEST);
        (is_whole && release["draft"] != true).then(|| (numbers, version.to_owned()))
    });
    versions.max().map(|(_, version)| version)
}

/// A version that waits for the app to open again.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Kept {
    pub version: String,
    /// What `latest.json` said, with the signature of the package. Nobody signed this itself.
    pub manifest: Value,
    /// The person clicked, and waits for it.
    #[serde(default)]
    pub asked: bool,
    /// It began once, and did not come to its end. It then waits for a click.
    #[serde(default)]
    pub tried: bool,
}

/// The private folder with the version that waits, beside the other files of the app.
#[derive(Clone)]
pub struct Shelf {
    folder: PathBuf,
}

impl Shelf {
    pub fn new(folder: PathBuf) -> Self {
        Self { folder }
    }

    pub fn kept(&self) -> Option<Kept> {
        let text = private::read(&self.folder.join(KEPT), MAX_KEPT).ok()?;
        let kept: Kept = serde_json::from_str(&text).ok()?;
        numbers(&kept.version)?;
        Some(kept)
    }

    fn package_of(&self, version: &str) -> PathBuf {
        self.folder.join(format!("{version}.tar.gz"))
    }

    fn make(&self) -> io::Result<()> {
        DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(&self.folder)?;
        fs::set_permissions(&self.folder, Permissions::from_mode(0o700))
    }

    /// The package comes first, so what names it always has it. Without room for all of it, what
    /// was there stays.
    pub fn keep(&self, kept: &Kept, package: &[u8]) -> io::Result<()> {
        self.make()?;
        let path = self.package_of(&kept.version);
        saved::write_private(&path, package)?;
        if let Err(error) = self.write(kept) {
            let _ = fs::remove_file(&path);
            return Err(error);
        }
        self.sweep(&[LOCK, KEPT, &format!("{}.tar.gz", kept.version)]);
        Ok(())
    }

    pub fn write(&self, kept: &Kept) -> io::Result<()> {
        saved::write_private(&self.folder.join(KEPT), &serde_json::to_vec(kept)?)
    }

    /// All of it, or an error: never more than a package can be.
    pub fn package(&self, kept: &Kept) -> io::Result<Vec<u8>> {
        let file = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(self.package_of(&kept.version))?;
        let mut bytes = Vec::new();
        file.take(MAX_PACKAGE).read_to_end(&mut bytes)?;
        Ok(bytes)
    }

    fn sweep(&self, but: &[&str]) {
        for entry in fs::read_dir(&self.folder).into_iter().flatten().flatten() {
            if !but.iter().any(|name| entry.file_name() == *name) {
                let _ = fs::remove_file(entry.path());
            }
        }
    }

    /// Lets the version go. What names it goes first.
    pub fn clear(&self) {
        let _ = fs::remove_file(self.folder.join(KEPT));
        self.sweep(&[LOCK]);
    }

    /// Only one copy of the app changes anything here at a time, for as long as it holds the
    /// answer, or until it ends. `None` when another one did not end in time.
    pub fn lock(&self, patience: Duration) -> io::Result<Option<File>> {
        self.make()?;
        let file = OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(false)
            .mode(0o600)
            .open(self.folder.join(LOCK))?;
        let since = Instant::now();
        loop {
            match file.try_lock() {
                Ok(()) => return Ok(Some(file)),
                Err(TryLockError::Error(error)) => return Err(error),
                Err(TryLockError::WouldBlock) if since.elapsed() >= patience => return Ok(None),
                Err(TryLockError::WouldBlock) => std::thread::sleep(LOCK_AGAIN),
            }
        }
    }

    /// Before the new version opens for the first time. It crosses this line before it turns any
    /// account on, and from there on its database can be one that the older version does not know:
    /// then nothing is undone, ever. Only one of the two can move the file, so they never both go
    /// on, and moving it takes no room on the disk.
    pub(crate) fn draw_line(&self) -> io::Result<()> {
        self.sweep_line();
        saved::write_private(&self.folder.join(LINE), b"")
    }

    fn sweep_line(&self) {
        for name in [CROSSED, UNDONE] {
            let _ = fs::remove_file(self.folder.join(name));
        }
    }

    fn move_line(&self, to: &str) -> bool {
        fs::rename(self.folder.join(LINE), self.folder.join(to)).is_ok()
    }

    /// The new version goes on. False when the older one took its place back, and it must end.
    pub(crate) fn cross_line(&self) -> bool {
        self.move_line(CROSSED) || !self.exists(UNDONE)
    }

    pub(crate) fn is_crossed(&self) -> bool {
        self.exists(CROSSED)
    }

    /// The older version may take its place back, which the new one can then no longer cross.
    pub(crate) fn undo(&self) -> bool {
        self.move_line(UNDONE)
    }

    fn exists(&self, name: &str) -> bool {
        Path::new(&self.folder).join(name).exists()
    }
}

#[cfg(test)]
mod tests {
    use std::io::Write;
    use std::net::TcpListener;
    use std::thread;

    use serde_json::json;

    use super::*;
    use crate::private::TemporaryDirectory;

    fn release(tag: &str, files: &[&str]) -> Value {
        let assets: Vec<_> = files.iter().map(|name| json!({ "name": name })).collect();
        json!({ "tag_name": tag, "draft": false, "prerelease": true, "assets": assets })
    }

    fn kept(version: &str) -> Kept {
        Kept {
            version: version.to_owned(),
            manifest: json!({ "version": version }),
            asked: false,
            tried: false,
        }
    }

    #[test]
    fn a_version_is_three_numbers_that_compare_as_numbers() {
        assert!(numbers("0.10.0") > numbers("0.9.9"));
        for wrong in [
            "",
            "1.2",
            "1.2.3.4",
            "v1.2.3",
            "1.2.3-beta",
            "01.2.3",
            "1..3",
            "+1.2.3",
        ] {
            assert_eq!(numbers(wrong), None, "{wrong}");
        }
    }

    #[test]
    fn another_release_of_the_repository_never_hides_a_version() {
        let mut draft = release("app-v9.0.0", &[MANIFEST]);
        draft["draft"] = true.into();
        let releases = json!([
            release("emoji-font-20", &[MANIFEST]),
            release("v5.0.0", &[MANIFEST]),
            draft,
            release("app-v3.0.0", &["WhatsNext.dmg"]),
            release("app-v0.9.0", &[MANIFEST]),
            release("app-v0.10.0", &["WhatsNext.dmg", MANIFEST]),
            release("app-v0.2.0", &[MANIFEST]),
        ]);
        assert_eq!(newest_of(&releases).as_deref(), Some("0.10.0"));
        assert_eq!(
            newest_of(&json!([release("emoji-font-1", &[MANIFEST])])),
            None
        );
        assert_eq!(
            newest_of(&json!({ "message": "API rate limit exceeded" })),
            None
        );
    }

    /// Answers once, and gives back what it was asked.
    fn server(answer: &str) -> (String, thread::JoinHandle<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        let answer = answer.to_owned();
        let heard = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut request = Vec::new();
            let mut part = [0; 1024];
            while !request.ends_with(b"\r\n\r\n") {
                let length = stream.read(&mut part).unwrap();
                request.extend_from_slice(&part[..length]);
            }
            stream.write_all(answer.as_bytes()).unwrap();
            String::from_utf8(request).unwrap()
        });
        (address, heard)
    }

    #[test]
    fn who_tests_asks_for_the_list_and_says_nothing_of_themselves() {
        let body = json!([release("app-v0.3.0", &[MANIFEST])]).to_string();
        let ok = format!(
            "HTTP/1.1 200 OK\r\ncontent-length: {}\r\n\r\n{body}",
            body.len()
        );
        let (address, heard) = server(&ok);
        let source = Source::at(&address);
        let found = source.for_tests().unwrap().unwrap();
        assert_eq!(
            found,
            format!("{address}/releases/download/app-v0.3.0/latest.json")
        );
        let heard = heard.join().unwrap().to_lowercase();
        let mut lines: Vec<_> = heard.trim_end().lines().collect();
        lines.sort_unstable();
        let host = format!("host: {}", address.trim_start_matches("http://"));
        assert_eq!(
            lines,
            [
                "accept-encoding: identity",
                "accept: application/vnd.github+json",
                "get /list?per_page=100 http/1.1",
                &host,
                "user-agent: whatsnext",
            ]
            .into_iter()
            .filter(|line| lines.contains(line) || !line.starts_with("accept-encoding"))
            .collect::<Vec<_>>()
        );
        // GitHub is up, but asks to come back later.
        let (address, _heard) = server("HTTP/1.1 403 Forbidden\r\ncontent-length: 0\r\n\r\n");
        assert_eq!(Source::at(&address).for_tests(), Ok(None));
        assert_eq!(
            Source::at("http://127.0.0.1:1").for_tests(),
            Err(Unreachable)
        );
    }

    #[test]
    fn only_files_of_the_releases_are_brought() {
        let source = Source::github();
        assert!(source.has(&format!(
            "{RELEASES}/download/app-v0.2.0/WhatsNext.app.tar.gz"
        )));
        for other in [
            "https://example.com/releases/download/app-v0.2.0/WhatsNext.app.tar.gz",
            "https://github.com/gabrielMalonso/whatscli-next/releases.example/download/x",
        ] {
            assert!(!source.has(other), "{other}");
        }
    }

    #[test]
    fn what_waits_is_private_and_a_newer_one_takes_its_place() {
        let root = TemporaryDirectory::new().unwrap();
        let folder = root.path().join("updates");
        let shelf = Shelf::new(folder.clone());
        assert_eq!(shelf.kept(), None);
        assert!(!folder.exists(), "looking leaves nothing behind");
        shelf.keep(&kept("0.2.0"), b"two").unwrap();
        shelf.keep(&kept("0.3.0"), b"three").unwrap();
        assert_eq!(shelf.kept(), Some(kept("0.3.0")));
        assert_eq!(shelf.package(&kept("0.3.0")).unwrap(), b"three");
        assert!(shelf.package(&kept("0.2.0")).is_err());
        let mode = |path: &Path| fs::metadata(path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(&folder), 0o700);
        assert_eq!(mode(&shelf.package_of("0.3.0")), 0o600);
        shelf.clear();
        assert_eq!(fs::read_dir(&folder).unwrap().count(), 0);
    }

    #[test]
    fn without_room_for_the_package_nothing_changes() {
        let root = TemporaryDirectory::new().unwrap();
        let shelf = Shelf::new(root.path().join("updates"));
        shelf.keep(&kept("0.2.0"), b"two").unwrap();
        // A folder in its place: the last step of the write fails, as with a full disk.
        fs::create_dir_all(shelf.package_of("0.3.0").join("inside")).unwrap();
        assert!(shelf.keep(&kept("0.3.0"), b"three").is_err());
        assert_eq!(shelf.kept(), Some(kept("0.2.0")));
        assert_eq!(shelf.package(&kept("0.2.0")).unwrap(), b"two");
    }

    #[test]
    fn only_one_of_the_two_versions_goes_on() {
        let root = TemporaryDirectory::new().unwrap();
        let shelf = Shelf::new(root.path().join("updates"));
        shelf.make().unwrap();
        shelf.draw_line().unwrap();
        assert!(!shelf.is_crossed());
        assert!(shelf.cross_line());
        assert!(shelf.is_crossed() && !shelf.undo());
        // It opens again, before what is left of the change was cleaned.
        assert!(shelf.cross_line());
        shelf.draw_line().unwrap();
        assert!(shelf.undo());
        assert!(!shelf.cross_line() && !shelf.is_crossed());
    }
}
