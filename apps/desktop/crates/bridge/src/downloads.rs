//! The folder where what the person downloads goes: the one of the system, until they choose
//! another. It is not among the preferences, because the page says those, and it never says a path.

use std::collections::VecDeque;
use std::ffi::OsStr;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};

use serde::{Deserialize, Serialize};

use crate::links;
use crate::private;
use crate::protocol::Fault;
use crate::saved;

const MAX_BYTES: u64 = 16 * 1024;
/// Files that can still be shown in their folder.
const MAX_KEPT: usize = 500;
/// Folders chosen for several files, of which only the last ones can still be in use.
const MAX_ASKED: usize = 20;

/// By the ticket that the page knows each one by, the last one last.
type Kept = Mutex<VecDeque<(String, PathBuf)>>;

fn keep(kept: &Kept, most: usize, ticket: String, path: PathBuf) {
    let mut kept = kept.lock().unwrap_or_else(PoisonError::into_inner);
    if kept.len() == most {
        kept.pop_front();
    }
    kept.push_back((ticket, path));
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Chosen {
    folder: PathBuf,
}

pub struct Downloads {
    /// Keeps what was chosen.
    file: PathBuf,
    usual: Option<PathBuf>,
    chosen: Mutex<Option<PathBuf>>,
    /// Where each file of this run went.
    places: Kept,
    /// The folders chosen for several files at once.
    asked: Kept,
}

impl Downloads {
    /// No file, or one that cannot be read, is the folder of the system.
    #[must_use]
    pub fn open(file: PathBuf, usual: Option<PathBuf>) -> Self {
        let chosen = private::read(&file, MAX_BYTES)
            .ok()
            .and_then(|text| serde_json::from_str::<Chosen>(&text).ok())
            .map(|chosen| chosen.folder)
            .filter(|folder| folder.is_absolute());
        Self {
            file,
            usual,
            chosen: Mutex::new(chosen),
            places: Mutex::default(),
            asked: Mutex::default(),
        }
    }

    /// Where a file goes now. It can be gone, as one of a disk that was taken out.
    #[must_use]
    pub fn folder(&self) -> Option<PathBuf> {
        let chosen = self.chosen.lock().unwrap_or_else(PoisonError::into_inner);
        chosen.clone().or_else(|| self.usual.clone())
    }

    /// Only its last part, for the page.
    #[must_use]
    pub fn name(&self) -> Option<String> {
        self.folder().as_deref().map(name_of)
    }

    /// Nothing changes when it cannot be kept.
    pub fn choose(&self, folder: PathBuf) -> Result<(), Fault> {
        let mut now = self.chosen.lock().unwrap_or_else(PoisonError::into_inner);
        let chosen = Chosen { folder };
        let text = serde_json::to_vec_pretty(&chosen).map_err(|_| Fault::NotKept)?;
        saved::write_private(&self.file, &text).map_err(|_| Fault::NotKept)?;
        *now = Some(chosen.folder);
        Ok(())
    }

    /// A file is there. Its page only has the ticket.
    pub fn wrote(&self, ticket: String, path: PathBuf) {
        keep(&self.places, MAX_KEPT, ticket, path);
    }

    /// The person chose this folder for the files that come with this ticket, and for no other.
    pub fn ask(&self, ticket: String, folder: PathBuf) {
        keep(&self.asked, MAX_ASKED, ticket, folder);
    }

    #[must_use]
    pub fn asked(&self, ticket: &str) -> Option<PathBuf> {
        let asked = self.asked.lock().unwrap_or_else(PoisonError::into_inner);
        let one = asked.iter().find(|(name, _)| name == ticket);
        one.map(|(_, folder)| folder.clone())
    }

    /// Where the files of these tickets went, without those that are gone.
    #[must_use]
    pub fn places(&self, tickets: &[String]) -> Vec<PathBuf> {
        let places = self.places.lock().unwrap_or_else(PoisonError::into_inner);
        let asked = places.iter().filter(|(ticket, _)| tickets.contains(ticket));
        let paths = asked.map(|(_, path)| path.clone());
        paths.filter(|path| path.exists()).collect()
    }
}

/// Shows files in their folder, and never opens them: selected in the Finder, and on Linux, which
/// has no one way to select them, only the folder.
pub fn show(paths: &[PathBuf]) -> io::Result<()> {
    let first = paths.first().ok_or(io::ErrorKind::NotFound)?;
    if cfg!(target_os = "macos") {
        let reveal = [OsStr::new("-R")].into_iter();
        return links::hand(reveal.chain(paths.iter().map(|path| path.as_os_str())));
    }
    links::hand([first.parent().ok_or(io::ErrorKind::NotFound)?])
}

fn name_of(folder: &Path) -> String {
    let name = folder.file_name().unwrap_or(folder.as_os_str());
    name.to_string_lossy().into_owned()
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::os::unix::fs::PermissionsExt;

    use super::*;
    use crate::private::TemporaryDirectory;

    #[test]
    fn it_is_the_one_of_the_system_until_another_is_chosen_and_kept() {
        let directory = TemporaryDirectory::new().unwrap();
        let file = directory.path().join("downloads.json");
        let usual = Some(PathBuf::from("/casa/Downloads"));
        let downloads = Downloads::open(file.clone(), usual.clone());
        assert_eq!(downloads.folder(), usual);
        assert_eq!(downloads.name().as_deref(), Some("Downloads"));

        downloads
            .choose(PathBuf::from("/casa/Fotos do Clube"))
            .unwrap();
        let mode = fs::metadata(&file).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600);
        let again = Downloads::open(file.clone(), usual.clone());
        assert_eq!(again.name().as_deref(), Some("Fotos do Clube"));

        // What cannot be kept changes nothing.
        let nowhere = Downloads::open(directory.path().join("missing/a.json"), usual.clone());
        assert_eq!(nowhere.choose(PathBuf::from("/x")), Err(Fault::NotKept));
        assert_eq!(nowhere.folder(), usual);

        for wrong in ["", "{", r#"{"folder":"relativa"}"#, r#"{"folder":1}"#] {
            fs::write(&file, wrong).unwrap();
            let read = Downloads::open(file.clone(), usual.clone());
            assert_eq!(read.folder(), usual, "{wrong}");
        }
    }

    #[test]
    fn only_a_file_written_in_this_run_and_still_there_has_a_place() {
        let directory = TemporaryDirectory::new().unwrap();
        let root = directory.path();
        let downloads = Downloads::open(root.join("downloads.json"), None);
        let [one, gone] = ["um.pdf", "outro.pdf"].map(|name| root.join(name));
        fs::write(&one, "a").unwrap();
        downloads.wrote("a".to_owned(), one.clone());
        downloads.wrote("b".to_owned(), gone);
        let asked = ["a", "b", "c"].map(str::to_owned);
        assert_eq!(downloads.places(&asked), [one]);
        assert_eq!(show(&[]).unwrap_err().kind(), io::ErrorKind::NotFound);
        for number in 0..MAX_KEPT {
            downloads.wrote(number.to_string(), root.join("um.pdf"));
        }
        assert!(downloads.places(&asked).is_empty());
    }

    #[test]
    fn a_folder_chosen_for_several_files_is_only_of_them() {
        let directory = TemporaryDirectory::new().unwrap();
        let usual = Some(PathBuf::from("/casa/Downloads"));
        let downloads = Downloads::open(directory.path().join("downloads.json"), usual.clone());
        let folder = PathBuf::from("/casa/Fotos do Clube");
        downloads.ask("a".to_owned(), folder.clone());
        assert_eq!(downloads.asked("a"), Some(folder));
        assert_eq!(downloads.asked("b"), None);
        assert_eq!(downloads.folder(), usual);
        assert!(downloads.places(&["a".to_owned()]).is_empty());
        for number in 0..MAX_ASKED {
            downloads.ask(number.to_string(), PathBuf::from("/x"));
        }
        assert_eq!(downloads.asked("a"), None);
    }
}
