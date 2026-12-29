//! The CLI's rules for private paths (`src/paths.ts` and `src/private-paths.ts`), checked
//! before every connection to a socket.

use std::fs::{self, DirBuilder, Metadata, OpenOptions};
use std::io::{self, Read};
use std::os::unix::fs::{DirBuilderExt, FileTypeExt, MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};

/// Room under macOS's 104 bytes, and the same limit as the CLI.
const MAX_SOCKET_PATH: usize = 100;
const PREFIX: &str = "wcd-";

pub fn socket_path(directory: &Path) -> Result<PathBuf, String> {
    let path = directory.join("control.sock");
    if path.as_os_str().len() > MAX_SOCKET_PATH {
        return Err(format!(
            "o caminho do socket passa de {MAX_SOCKET_PATH} bytes. Use uma pasta com caminho mais curto."
        ));
    }
    Ok(path)
}

fn own_uid() -> u32 {
    // SAFETY: getuid has no preconditions and cannot fail.
    unsafe { libc::getuid() }
}

fn is_private(stat: &Metadata) -> bool {
    stat.uid() == own_uid() && stat.mode() & 0o077 == 0
}

/// The socket and its directory are private to this user, and nobody else can replace
/// anything above them. A missing path keeps its `NotFound` error.
pub fn check_socket(socket: &Path) -> io::Result<()> {
    let refused = || io::Error::from(io::ErrorKind::PermissionDenied);
    let directory = socket.parent().ok_or_else(refused)?;
    for ancestor in directory.ancestors() {
        let stat = fs::symlink_metadata(ancestor)?;
        let shared_temporary = stat.uid() == 0 && stat.mode() & 0o1000 != 0;
        if !stat.is_dir()
            || (stat.uid() != 0 && stat.uid() != own_uid())
            || (stat.mode() & 0o022 != 0 && !shared_temporary)
        {
            return Err(refused());
        }
    }
    let stat = fs::symlink_metadata(socket)?;
    if !is_private(&fs::symlink_metadata(directory)?)
        || !is_private(&stat)
        || !stat.file_type().is_socket()
    {
        return Err(refused());
    }
    Ok(())
}

/// Why a private file was not read.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Unread {
    Missing,
    Unopened,
    /// Not a regular file of this user.
    NotOwn,
    /// Other users may open it.
    Shared,
    Unreadable,
    TooLarge,
}

/// Reads a text file that only this user may open.
pub fn read(path: &Path, max: u64) -> Result<String, Unread> {
    let file = OpenOptions::new()
        .read(true)
        // O_NONBLOCK: a pipe in its place must not hold the app.
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
        .map_err(|error| match error.kind() {
            io::ErrorKind::NotFound => Unread::Missing,
            _ => Unread::Unopened,
        })?;
    let stat = file.metadata().map_err(|_| Unread::Unreadable)?;
    if !stat.is_file() || stat.uid() != own_uid() {
        return Err(Unread::NotOwn);
    }
    if !is_private(&stat) {
        return Err(Unread::Shared);
    }
    let mut text = String::new();
    file.take(max + 1)
        .read_to_string(&mut text)
        .map_err(|_| Unread::Unreadable)?;
    if text.len() as u64 > max {
        return Err(Unread::TooLarge);
    }
    Ok(text)
}

/// A new 0700 directory that is removed when dropped. A killed app leaves its own behind,
/// so the name carries the process and `sweep` removes it on the next start.
pub struct TemporaryDirectory(PathBuf);

impl TemporaryDirectory {
    pub fn new() -> io::Result<Self> {
        static NEXT: AtomicU32 = AtomicU32::new(0);
        let base = std::env::temp_dir().canonicalize()?;
        loop {
            let number = NEXT.fetch_add(1, Ordering::Relaxed);
            let path = base.join(format!("{PREFIX}{}-{number}", std::process::id()));
            // Creating never follows or reuses something already there.
            match DirBuilder::new().mode(0o700).create(&path) {
                Ok(()) => return Ok(Self(path)),
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
                Err(error) => return Err(error),
            }
        }
    }

    pub fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TemporaryDirectory {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

/// Removes the directories of apps that no longer run.
pub fn sweep() {
    let Ok(entries) = fs::read_dir(std::env::temp_dir()) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(process) = name
            .to_str()
            .and_then(|name| name.strip_prefix(PREFIX)?.split_once('-'))
            .and_then(|(process, _)| process.parse::<libc::pid_t>().ok())
            .filter(|process| *process > 0)
        else {
            continue;
        };
        // SAFETY: signal 0 only asks whether the process exists.
        let gone = unsafe { libc::kill(process, 0) } != 0
            && io::Error::last_os_error().raw_os_error() == Some(libc::ESRCH);
        // Not following links: this is the entry itself.
        let ours = entry
            .metadata()
            .is_ok_and(|stat| stat.is_dir() && is_private(&stat));
        if gone && ours {
            let _ = fs::remove_dir_all(entry.path());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;
    use std::os::unix::net::UnixListener;

    #[test]
    fn only_a_private_socket_is_used() {
        let directory = TemporaryDirectory::new().unwrap();
        let socket = socket_path(directory.path()).unwrap();
        assert_eq!(
            check_socket(&socket).unwrap_err().kind(),
            io::ErrorKind::NotFound
        );
        let _listener = UnixListener::bind(&socket).unwrap();
        let mode = |path: &Path, mode| {
            fs::set_permissions(path, PermissionsExt::from_mode(mode)).unwrap();
        };
        mode(&socket, 0o600);
        check_socket(&socket).unwrap();
        mode(&socket, 0o666);
        assert!(check_socket(&socket).is_err());
        mode(&socket, 0o600);
        mode(directory.path(), 0o755);
        assert!(check_socket(&socket).is_err());
        mode(directory.path(), 0o700);
        fs::remove_file(&socket).unwrap();
        fs::write(&socket, "").unwrap();
        mode(&socket, 0o600);
        assert!(check_socket(&socket).is_err());
    }
}
