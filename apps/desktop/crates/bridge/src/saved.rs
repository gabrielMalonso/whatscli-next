//! A file that the person asked to keep: the name it suggests, and how it gets to the disk.

use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use std::sync::{PoisonError, RwLock, RwLockWriteGuard};
use std::time::SystemTime;

/// File systems allow 255 bytes.
const MAX_NAME: usize = 200;
/// Files with the same name in a folder, before it gives up.
const MAX_SAME: u32 = 1000;

/// How the name of a file begins until it is whole.
const BESIDE: &str = ".whatsnext-";
/// Shared by the files being written, which do not wait for each other. The end of the app
/// takes it alone.
static WRITING: RwLock<()> = RwLock::new(());

/// Waits for the files being written, if any. None starts while the answer is kept, so the app
/// that ends with it leaves no half of a file behind.
pub fn last_write() -> RwLockWriteGuard<'static, ()> {
    WRITING.write().unwrap_or_else(PoisonError::into_inner)
}

/// Characters that nobody sees, some of which change the order of the others: with them a
/// name can seem to end in `.pdf` and end in something else.
fn is_hidden(character: char) -> bool {
    character.is_control()
        || matches!(character,
            '\u{ad}' | '\u{61c}' | '\u{180e}' | '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}'
            | '\u{2060}'..='\u{206f}' | '\u{feff}' | '\u{fff9}'..='\u{fffb}' | '\u{e0000}'..='\u{e007f}')
}

/// The declared name as one that is only a name: no folder, nothing hidden, not too long.
pub fn file_name(declared: &str) -> String {
    let visible: String = declared
        .chars()
        .filter(|character| !is_hidden(*character))
        .map(|character| match character {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
            other => other,
        })
        .collect();
    // A name that starts with a dot is of a hidden file.
    let name = visible.trim_start_matches(['.', ' ']);
    let name = name.trim_end_matches(['.', ' ']);
    let (stem, extension) = match name.rfind('.') {
        Some(dot) if name.len() - dot <= 16 => name.split_at(dot),
        _ => (name, ""),
    };
    let mut end = stem.len().min(MAX_NAME - extension.len());
    while !stem.is_char_boundary(end) {
        end -= 1;
    }
    let mut stem = stem[..end].to_owned();
    if extension.is_empty() && name.len() > end {
        // The cut must not make an end that the message did not show, such as `.exe`.
        stem = stem.replace('.', "_");
    }
    match format!("{stem}{extension}") {
        empty if empty.is_empty() => "documento".to_owned(),
        name => name,
    }
}

/// Writes the whole file, readable only by this user, or leaves what was there. It is written
/// beside its place, so nobody ever finds half of it.
pub fn write_whole(path: &Path, bytes: &[u8]) -> io::Result<()> {
    write(folder_of(path)?, bytes, mark, |beside| {
        fs::rename(beside, path)
    })
}

/// The same in a folder, beside what it has: where the name is taken, it gets a number.
pub fn write_new(folder: &Path, name: &str, bytes: &[u8]) -> io::Result<PathBuf> {
    write(folder, bytes, mark, |beside| {
        let path = take_name(folder, name)?;
        // Over the empty file that holds the name, which is ours.
        if let Err(error) = fs::rename(beside, &path) {
            let _ = fs::remove_file(&path);
            return Err(error);
        }
        Ok(path)
    })
}

/// Makes an empty file with that name, or with the first number that is free. Only making it
/// tells: another program can take the name after a look, and macOS can ask for leave to look.
fn take_name(folder: &Path, name: &str) -> io::Result<PathBuf> {
    let (stem, end) = match name.rfind('.') {
        Some(dot) if dot > 0 && !name[dot..].contains(' ') => name.split_at(dot),
        _ => (name, ""),
    };
    let mut path = folder.join(name);
    for number in 2..=MAX_SAME {
        let taken = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&path);
        match taken {
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
                path = folder.join(format!("{stem} ({number}){end}"));
            }
            taken => return taken.map(|_| path),
        }
    }
    Err(io::ErrorKind::AlreadyExists.into())
}

fn folder_of(path: &Path) -> io::Result<&Path> {
    path.parent().ok_or(io::ErrorKind::InvalidInput.into())
}

/// The same for a file of the app itself, which nobody downloaded.
pub fn write_private(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let unmarked = |_: &File, _| Ok(());
    write(folder_of(path)?, bytes, unmarked, |beside| {
        fs::rename(beside, path)
    })?;
    // Without this, a power cut can bring back what was there. Only in a folder of the app: to
    // open one that the person chose, macOS can ask for their leave.
    if let Some(folder) = path.parent() {
        let _ = File::open(folder).and_then(|folder| folder.sync_all());
    }
    Ok(())
}

/// Removes the halves that a killed app left beside its own files.
pub fn sweep(directory: &Path) {
    for entry in fs::read_dir(directory).into_iter().flatten().flatten() {
        if entry.file_name().to_string_lossy().starts_with(BESIDE) {
            let _ = fs::remove_file(entry.path());
        }
    }
}

fn write<Placed>(
    directory: &Path,
    bytes: &[u8],
    mark: fn(&File, u64) -> io::Result<()>,
    place: impl FnOnce(&Path) -> io::Result<Placed>,
) -> io::Result<Placed> {
    let _writing = WRITING.read().unwrap_or_else(PoisonError::into_inner);
    let moment = SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .unwrap_or_default();
    let name = format!("{BESIDE}{}-{}", std::process::id(), moment.as_nanos());
    let beside = directory.join(name);
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&beside)?;
    let written = file
        .write_all(bytes)
        .and_then(|()| mark(&file, moment.as_secs()))
        .and_then(|()| file.sync_all())
        .and_then(|()| place(&beside));
    if written.is_err() {
        // What failed is what the person hears.
        let _ = fs::remove_file(&beside);
    }
    written
}

/// As a browser marks a download, so macOS checks it and asks before it runs anything.
#[cfg(target_os = "macos")]
fn mark(file: &File, seconds: u64) -> io::Result<()> {
    use std::os::fd::AsRawFd;
    let value = format!("0081;{seconds:x};WhatsNext;");
    // SAFETY: the descriptor is open, and both the name and the value outlive the call.
    let result = unsafe {
        libc::fsetxattr(
            file.as_raw_fd(),
            c"com.apple.quarantine".as_ptr(),
            value.as_ptr().cast(),
            value.len(),
            0,
            0,
        )
    };
    if result == 0 {
        return Ok(());
    }
    let error = io::Error::last_os_error();
    // Some disks, such as a server's, have no room for marks.
    if error.raw_os_error() == Some(libc::ENOTSUP) {
        return Ok(());
    }
    Err(error)
}

#[cfg(not(target_os = "macos"))]
fn mark(_file: &File, _seconds: u64) -> io::Result<()> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::os::unix::fs::PermissionsExt;

    use super::*;
    use crate::private::TemporaryDirectory;

    #[test]
    fn a_name_is_only_a_name() {
        for (declared, name) in [
            ("Relatório 2026.pdf", "Relatório 2026.pdf"),
            ("../../.ssh/config", "_.._.ssh_config"),
            ("..\\C:\\nota.txt", "_C__nota.txt"),
            // It reads "fotofdp.exe" backwards from the mark on.
            ("foto\u{202e}fdp.exe", "fotofdp.exe"),
            ("linha\nnova\0.pdf", "linhanova.pdf"),
            (".bashrc", "bashrc"),
            ("...", "documento"),
            ("", "documento"),
        ] {
            assert_eq!(file_name(declared), name, "{declared:?}");
        }
        let long = file_name(&format!("{}.pdf", "é".repeat(400)));
        assert!(long.len() <= MAX_NAME && long.ends_with("é.pdf"));
        assert_eq!(file_name(&"a".repeat(400)).len(), MAX_NAME);
        let cut = file_name(&format!("{}.exe - contrato assinado", "a".repeat(196)));
        assert_eq!(cut, format!("{}_exe", "a".repeat(196)));
    }

    #[test]
    fn a_file_is_whole_and_private_or_what_was_there_stays() {
        let directory = TemporaryDirectory::new().unwrap();
        let root = directory.path();
        let path = root.join("nota.pdf");
        fs::write(&path, "an older and longer file").unwrap();
        write_whole(&path, b"new").unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"new");
        let mode = fs::metadata(&path).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600);
        // A folder is in the way: the last step fails, and nothing stays beside it.
        let taken = root.join("taken");
        fs::create_dir_all(taken.join("inside")).unwrap();
        assert!(write_whole(&taken, b"new").is_err());
        assert!(write_whole(&root.join("missing/nota.pdf"), b"new").is_err());
        assert_eq!(fs::read_dir(root).unwrap().count(), 2);
    }

    #[test]
    fn a_taken_name_gets_a_number_and_nothing_is_replaced() {
        let directory = TemporaryDirectory::new().unwrap();
        let root = directory.path();
        fs::write(root.join("nota.pdf"), "of the person").unwrap();
        // A folder and a link to nowhere take a name too.
        fs::create_dir(root.join("nota (2).pdf")).unwrap();
        std::os::unix::fs::symlink(root.join("nowhere"), root.join("nota (3).pdf")).unwrap();
        for (name, given) in [
            ("nota.pdf", "nota (4).pdf"),
            ("nota.pdf", "nota (5).pdf"),
            ("documento", "documento"),
            ("documento", "documento (2)"),
            ("n. 5 da lista", "n. 5 da lista"),
            ("n. 5 da lista", "n. 5 da lista (2)"),
        ] {
            let path = write_new(root, name, given.as_bytes()).unwrap();
            assert_eq!(path, root.join(given));
            assert_eq!(fs::read_to_string(&path).unwrap(), given);
            let mode = fs::metadata(&path).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        let first = fs::read_to_string(root.join("nota.pdf")).unwrap();
        assert_eq!(first, "of the person");
        assert!(!root.join("nowhere").exists());
        // Nothing hidden stays.
        assert_eq!(fs::read_dir(root).unwrap().count(), 9);
        let missing = write_new(&root.join("missing"), "nota.pdf", b"new");
        assert_eq!(missing.unwrap_err().kind(), io::ErrorKind::NotFound);
    }

    #[test]
    fn the_end_of_the_app_and_a_write_wait_for_each_other() {
        let directory = TemporaryDirectory::new().unwrap();
        let root = directory.path();
        let path = root.join("nota.pdf");
        let end = last_write();
        let writing = std::thread::spawn({
            let path = path.clone();
            move || write_whole(&path, b"new")
        });
        std::thread::sleep(std::time::Duration::from_millis(100));
        // The app is ending: nothing of it is on the disk, not even beside its place.
        assert!(!writing.is_finished());
        assert_eq!(fs::read_dir(root).unwrap().count(), 0);
        drop(end);
        writing.join().unwrap().unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"new");
    }
}
