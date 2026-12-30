//! The folder where what the person downloads goes: the one of the system, until they choose
//! another. It is not among the preferences, because the page says those, and it never says a path.

use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};

use serde::{Deserialize, Serialize};

use crate::private;
use crate::protocol::Fault;
use crate::saved;

const MAX_BYTES: u64 = 16 * 1024;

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
}
