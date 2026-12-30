//! What was written in this app and did not go yet, kept in a private file so that it comes back
//! after the app ends. The interface says what it is and reads it with care; here it is only kept,
//! apart for each account. Nothing of it goes to a log.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::thread;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::private::{self, Unread};
use crate::protocol::Fault;
use crate::saved;

/// Of the file. Something new that an older app can leave out does not change it.
const VERSION: u64 = 1;
const MAX_BYTES: usize = 8 * 1024 * 1024;
/// How long after a change the file is written, with all that changed meanwhile.
const LATER: Duration = Duration::from_secs(1);

#[derive(Serialize, Deserialize)]
struct Whole {
    version: u64,
    /// By the number of the account.
    accounts: BTreeMap<String, Value>,
}

#[derive(Default)]
struct State {
    /// `None` when there is a file that this app must leave as it is, as one of a newer version.
    accounts: Option<BTreeMap<String, Value>>,
    /// The file does not have the last change yet.
    behind: bool,
    /// Something will write it in a moment.
    awaited: bool,
    failed: bool,
}

pub(crate) struct Drafts {
    /// `None` keeps them only while the app runs.
    path: Option<PathBuf>,
    state: Mutex<State>,
}

/// What the file has. `None` leaves it as it is: it is not of this user alone, or is of a newer
/// version. One that is broken goes aside, and nothing is written over it.
fn read(path: &Path) -> Option<BTreeMap<String, Value>> {
    let text = match private::read(path, MAX_BYTES as u64) {
        Ok(text) => text,
        Err(Unread::Missing) => return Some(BTreeMap::new()),
        Err(_) => return None,
    };
    let file: Value = serde_json::from_str(&text).unwrap_or_default();
    if file["version"].as_u64().is_some_and(|one| one > VERSION) {
        return None;
    }
    if let Ok(Whole { accounts, .. }) = serde_json::from_value(file) {
        return Some(accounts);
    }
    fs::rename(path, path.with_extension("broken.json")).ok()?;
    Some(BTreeMap::new())
}

impl Drafts {
    /// Lets go of those of accounts that the app no longer has.
    pub fn open(path: Option<PathBuf>, numbers: &[String]) -> Self {
        if let Some(directory) = path.as_deref().and_then(Path::parent) {
            saved::sweep(directory);
        }
        let mut accounts = path.as_deref().map_or_else(|| Some(BTreeMap::new()), read);
        let mut behind = false;
        if let Some(accounts) = &mut accounts {
            let before = accounts.len();
            accounts.retain(|account, _| numbers.contains(account));
            behind = accounts.len() < before;
        }
        let state = State {
            accounts,
            behind,
            ..State::default()
        };
        let drafts = Self {
            path,
            state: Mutex::new(state),
        };
        drafts.write();
        drafts
    }

    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn all(&self) -> BTreeMap<String, Value> {
        self.lock().accounts.clone().unwrap_or_default()
    }

    /// Writes what the file does not have yet, if anything.
    pub fn write(&self) {
        let mut state = self.lock();
        state.awaited = false;
        let (true, Some(accounts), Some(path)) = (state.behind, &state.accounts, &self.path) else {
            return;
        };
        let whole = Whole {
            version: VERSION,
            accounts: accounts.clone(),
        };
        let written = serde_json::to_vec(&whole)
            .is_ok_and(|text| text.len() <= MAX_BYTES && saved::write_private(path, &text).is_ok());
        state.failed = !written;
        state.behind = !written;
    }

    /// Puts this in the place of what the account had, or nothing with `None`. With `now` it is in
    /// the file when this returns, and otherwise in a moment. It fails when the file could not be
    /// written, now or the last time.
    pub fn keep(
        self: &Arc<Self>,
        account: &str,
        kept: Option<Value>,
        now: bool,
    ) -> Result<(), Fault> {
        let mut state = self.lock();
        let accounts = state.accounts.as_mut().ok_or(Fault::NotKept)?;
        match kept {
            Some(kept) => accounts.insert(account.to_owned(), kept),
            None => accounts.remove(account),
        };
        state.behind = true;
        if now {
            drop(state);
            self.write();
            state = self.lock();
        } else if !state.awaited {
            state.awaited = true;
            let drafts = self.clone();
            thread::spawn(move || {
                thread::sleep(LATER);
                drafts.write();
            });
        }
        if state.failed {
            return Err(Fault::NotKept);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use std::os::unix::fs::PermissionsExt;
    use std::time::Instant;

    use serde_json::json;

    use super::*;
    use crate::private::TemporaryDirectory;

    const ONE: &str = "12025550100";
    const TWO: &str = "12025550150";

    fn open(path: &Path, accounts: &[&str]) -> Arc<Drafts> {
        let accounts: Vec<_> = accounts.iter().map(|one| (*one).to_owned()).collect();
        Arc::new(Drafts::open(Some(path.to_owned()), &accounts))
    }

    #[test]
    fn they_are_kept_privately_and_apart_until_their_account_leaves() {
        let directory = TemporaryDirectory::new().unwrap();
        let path = directory.path().join("drafts.json");
        let drafts = open(&path, &[ONE, TWO]);
        assert!(!path.exists());
        drafts.keep(ONE, Some(json!("um")), true).unwrap();
        drafts.keep(TWO, Some(json!("dois")), true).unwrap();
        let mode = fs::metadata(&path).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600);
        let all = open(&path, &[ONE, TWO]).all();
        assert_eq!(json!(all), json!({ ONE: "um", TWO: "dois" }));

        // A killed app can leave a half of it.
        let half = path.with_file_name(".whatsnext-1-1");
        fs::write(&half, "um").unwrap();
        open(&path, &[ONE, TWO]);
        assert!(!half.exists());

        drafts.keep(ONE, None, true).unwrap();
        assert!(!fs::read_to_string(&path).unwrap().contains("um"));
        // Out of the app, it takes what it had with it.
        assert!(open(&path, &[ONE]).all().is_empty());
        assert!(!fs::read_to_string(&path).unwrap().contains("dois"));
    }

    #[test]
    fn what_is_typed_is_written_in_a_moment_or_as_the_app_ends() {
        let directory = TemporaryDirectory::new().unwrap();
        let path = directory.path().join("drafts.json");
        let drafts = open(&path, &[ONE]);
        for text in ["o", "oi"] {
            drafts.keep(ONE, Some(json!(text)), false).unwrap();
        }
        assert!(!path.exists());
        drafts.write();
        assert_eq!(open(&path, &[ONE]).all()[ONE], "oi");

        drafts
            .keep(ONE, Some(json!("oi, tudo bem?")), false)
            .unwrap();
        let start = Instant::now();
        // Opening them again would sweep away the half that is being written.
        while read(&path).unwrap()[ONE] == "oi" {
            assert!(start.elapsed() < Duration::from_secs(20));
            thread::sleep(Duration::from_millis(20));
        }
        assert_eq!(open(&path, &[ONE]).all()[ONE], "oi, tudo bem?");
    }

    #[test]
    fn a_broken_file_goes_aside_and_one_of_a_newer_version_stays() {
        let directory = TemporaryDirectory::new().unwrap();
        let path = directory.path().join("drafts.json");
        let write = |text: &str| {
            fs::write(&path, text).unwrap();
            fs::set_permissions(&path, PermissionsExt::from_mode(0o600)).unwrap();
        };
        for broken in [
            "",
            "{\"version\":1,\"acc",
            "[]",
            r#"{"version":1,"accounts":3}"#,
        ] {
            write(broken);
            let drafts = open(&path, &[ONE]);
            assert!(drafts.all().is_empty());
            drafts.keep(ONE, Some(json!("oi")), true).unwrap();
            assert_eq!(open(&path, &[ONE]).all()[ONE], "oi");
            let aside = path.with_file_name("drafts.broken.json");
            assert_eq!(fs::read_to_string(aside).unwrap(), broken);
        }
        let newer = r#"{"version":2,"accounts":{"12025550100":"x"}}"#;
        write(newer);
        let drafts = open(&path, &[ONE]);
        assert!(drafts.all().is_empty());
        assert_eq!(
            drafts.keep(ONE, Some(json!("oi")), true),
            Err(Fault::NotKept)
        );
        drafts.write();
        assert_eq!(fs::read_to_string(&path).unwrap(), newer);
    }

    #[test]
    fn a_file_that_cannot_be_written_is_said() {
        let directory = TemporaryDirectory::new().unwrap();
        let folder = directory.path().join("folder");
        let path = folder.join("drafts.json");
        let drafts = open(&path, &[ONE]);
        assert_eq!(
            drafts.keep(ONE, Some(json!("oi")), true),
            Err(Fault::NotKept)
        );
        assert_eq!(
            drafts.keep(ONE, Some(json!("oi!")), false),
            Err(Fault::NotKept)
        );
        fs::create_dir(&folder).unwrap();
        drafts.keep(ONE, Some(json!("oi!!")), true).unwrap();
        assert_eq!(open(&path, &[ONE]).all()[ONE], "oi!!");
    }
}
