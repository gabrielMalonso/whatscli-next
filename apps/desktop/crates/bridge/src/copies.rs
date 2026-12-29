//! The copies that Apple's PDF viewer leaves behind. Its "Open with Preview" writes the document
//! to `WebKitPDFs-XXXXXX/` in the user's temporary folder, one folder for all the documents of a
//! run, and nobody removes it. The app does, when it ends, and only the files that are certainly
//! such copies: made while a document was open here, by this user, and still with the same bytes.
//! Other apps with a web view leave folders with the same name.

use std::collections::HashSet;
use std::fs::{self, OpenOptions};
use std::io::{self, Read};
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant, SystemTime};

use sha2::{Digest, Sha256};

const PREFIX: &str = "WebKitPDFs-";

/// What tells one document from another, without keeping it.
type Mark = (u64, [u8; 32]);

#[derive(Default)]
struct Seen {
    documents: HashSet<Mark>,
    /// When a document was open. The last one can still be.
    spans: Vec<(SystemTime, Option<SystemTime>)>,
}

pub struct Copies {
    /// Where the viewer leaves them. None where it is another viewer, which leaves nothing.
    folder: Option<PathBuf>,
    seen: Mutex<Seen>,
}

impl Copies {
    pub fn new(folder: Option<PathBuf>) -> Self {
        Self {
            folder,
            seen: Mutex::default(),
        }
    }

    fn seen(&self) -> MutexGuard<'_, Seen> {
        self.seen.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The page has this document, and may show it at any time from now on.
    pub fn brought(&self, bytes: &[u8]) {
        if self.folder.is_some() {
            let mark = (bytes.len() as u64, Sha256::digest(bytes).into());
            self.seen().documents.insert(mark);
        }
    }

    /// A document is about to be shown.
    pub fn opened(&self) {
        self.closed();
        self.seen().spans.push((SystemTime::now(), None));
    }

    pub fn closed(&self) {
        if let Some((_, end @ None)) = self.seen().spans.last_mut() {
            *end = Some(SystemTime::now());
        }
    }

    /// Removes the copies, for as long as `limit`. A file that raises any doubt stays as it is.
    pub fn remove(&self, limit: Duration) {
        let seen = self.seen();
        // Nothing was open, so nothing is looked for.
        let Some(folder) = self.folder.as_ref().filter(|_| !seen.spans.is_empty()) else {
            return;
        };
        let start = Instant::now();
        for folder in entries(folder).into_iter().filter(|path| is_viewers(path)) {
            let mut removed = false;
            for file in entries(&folder) {
                if start.elapsed() > limit {
                    return;
                }
                if seen.is_copy(&file).unwrap_or(false) {
                    // What cannot be removed stays, and there is nobody left to tell.
                    removed |= fs::remove_file(file).is_ok();
                }
            }
            // An empty folder where no copy was can be of another app that still runs.
            if removed {
                // Fails when anything is left inside.
                let _ = fs::remove_dir(folder);
            }
        }
    }
}

/// Listed whole at once, because removing while a listing goes on can hide the rest of it.
fn entries(folder: &Path) -> Vec<PathBuf> {
    let entries = fs::read_dir(folder).into_iter().flatten().flatten();
    entries.map(|entry| entry.path()).collect()
}

fn own_user() -> u32 {
    // SAFETY: getuid has no preconditions and cannot fail.
    unsafe { libc::getuid() }
}

/// A folder as the viewer makes them, and not a symbolic link to one.
fn is_viewers(path: &Path) -> bool {
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    name.starts_with(PREFIX)
        && fs::symlink_metadata(path).is_ok_and(|stat| stat.is_dir() && stat.uid() == own_user())
}

impl Seen {
    fn is_copy(&self, path: &Path) -> io::Result<bool> {
        let file = OpenOptions::new()
            .read(true)
            // Neither follows a symbolic link nor waits for whoever writes into a pipe.
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(path)?;
        let stat = file.metadata()?;
        let size = stat.len();
        let made = stat.created()?;
        let open_then = |(start, end): &(SystemTime, Option<SystemTime>)| {
            *start <= made && end.is_none_or(|end| made <= end)
        };
        if !stat.is_file()
            || stat.uid() != own_user()
            || !self.spans.iter().any(open_then)
            || !self.documents.iter().any(|(length, _)| *length == size)
        {
            return Ok(false);
        }
        let mut bytes = Vec::new();
        file.take(size + 1).read_to_end(&mut bytes)?;
        let mark = (bytes.len() as u64, Sha256::digest(&bytes).into());
        Ok(self.documents.contains(&mark))
    }
}

/// The user's temporary folder as macOS knows it, whatever the environment says. None on other
/// systems, whose viewer leaves no copy.
#[cfg(target_os = "macos")]
pub fn viewer_folder() -> Option<PathBuf> {
    use std::ffi::OsString;
    use std::os::unix::ffi::OsStringExt;
    let mut path = vec![0_u8; libc::PATH_MAX as usize];
    // SAFETY: the buffer is writable and has the length that is given with it.
    let length = unsafe {
        libc::confstr(
            libc::_CS_DARWIN_USER_TEMP_DIR,
            path.as_mut_ptr().cast(),
            path.len(),
        )
    };
    // The length counts the zero at the end; 0 is a failure, and more than the buffer is a cut.
    if length < 2 || length > path.len() {
        return None;
    }
    path.truncate(length - 1);
    Some(OsString::from_vec(path).into())
}

#[cfg(not(target_os = "macos"))]
pub fn viewer_folder() -> Option<PathBuf> {
    None
}

#[cfg(test)]
mod tests {
    use std::os::unix::fs::symlink;
    use std::thread::sleep;
    use std::time::Duration;

    use super::*;

    const PDF: &[u8] = b"%PDF-1.7 fictional";
    const OTHER: &[u8] = b"%PDF-1.7 another one";
    const LIMIT: Duration = Duration::from_secs(5);

    fn write(path: PathBuf, bytes: &[u8]) -> PathBuf {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, bytes).unwrap();
        path
    }

    /// The clock of files is a little behind.
    fn moment() {
        sleep(Duration::from_millis(30));
    }

    #[test]
    fn only_certain_copies_go() {
        let root = std::env::temp_dir().join(format!("wn-copies-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        let copies = Copies::new(Some(root.clone()));
        copies.brought(PDF);
        copies.brought(OTHER);
        let mut go = vec![];
        let mut stay = vec![write(root.join("WebKitPDFs-a/before.pdf"), PDF)];
        moment();
        // No document was open, so not even this is looked at.
        copies.remove(LIMIT);
        assert!(stay[0].exists());

        copies.opened();
        moment();
        // The viewer puts all the copies of a run in one folder.
        go.push(write(root.join("WebKitPDFs-a/Unknown.pdf"), PDF));
        go.push(write(root.join("WebKitPDFs-a/x1-Unknown.pdf"), OTHER));
        go.push(write(root.join("WebKitPDFs-b/Unknown.pdf"), PDF));
        // Changed in Preview, also when the size is the same.
        stay.push(write(
            root.join("WebKitPDFs-a/longer.pdf"),
            b"%PDF-1.7 fictional, edited",
        ));
        stay.push(write(
            root.join("WebKitPDFs-a/edited.pdf"),
            b"%PDF-1.7 Fictional",
        ));
        stay.push(write(root.join("Another-app/Unknown.pdf"), PDF));
        fs::create_dir(root.join("WebKitPDFs-empty")).unwrap();
        stay.push(root.join("WebKitPDFs-empty"));
        // Links to a document of the person, as the file and as the folder.
        let kept = write(root.join("Documents/kept.pdf"), PDF);
        let link = root.join("WebKitPDFs-a/link.pdf");
        symlink(&kept, &link).unwrap();
        symlink(root.join("Documents"), root.join("WebKitPDFs-link")).unwrap();
        stay.extend([kept, link, root.join("WebKitPDFs-link")]);
        moment();
        copies.closed();

        moment();
        stay.push(write(root.join("WebKitPDFs-a/between.pdf"), PDF));
        moment();
        copies.opened();
        moment();
        // Still open when the app ends.
        go.push(write(root.join("WebKitPDFs-a/x2-Unknown.pdf"), PDF));
        copies.remove(LIMIT);

        for path in go {
            assert!(!path.exists(), "{}", path.display());
        }
        for path in stay {
            assert!(fs::symlink_metadata(&path).is_ok(), "{}", path.display());
        }
        // Empty now, so it goes too.
        assert!(!root.join("WebKitPDFs-b").exists());
        fs::remove_dir_all(&root).unwrap();
    }
}
