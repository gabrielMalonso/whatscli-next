//! The chats that the owner muted in this app. Only its own notifications look here: neither
//! WhatsApp nor a runtime ever hears about it.

use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::journal::is_chat;
use crate::private::{self, Unread};
use crate::protocol::Fault;
use crate::saved;

const MAX_BYTES: usize = 256 * 1024;
/// A person has two at most.
const MAX_ADDRESSES: usize = 4;
const HOUR_MS: i64 = 3_600_000;

/// As WhatsApp offers it.
#[derive(Clone, Copy, Debug, Deserialize)]
pub enum Lasts {
    #[serde(rename = "8h")]
    Hours,
    #[serde(rename = "1w")]
    Week,
    #[serde(rename = "always")]
    Always,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Mute {
    /// The number of the account.
    pub account: String,
    /// Every address of the chat, also the ones it had when it was muted.
    pub jids: Vec<String>,
    /// In milliseconds, or `None` until the owner says otherwise.
    pub until: Option<i64>,
}

impl Mute {
    fn is_of(&self, account: &str, jids: &[String]) -> bool {
        self.account == account && self.jids.iter().any(|jid| jids.contains(jid))
    }

    fn lasts(&self, now: i64) -> bool {
        self.until.is_none_or(|until| until > now)
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Kept {
    muted: Vec<Mute>,
}

pub(crate) struct Muted {
    /// `None` keeps them only while the app runs.
    path: Option<PathBuf>,
    /// `None` when there is a file that cannot be understood, which is then left as it is.
    mutes: Mutex<Option<Vec<Mute>>>,
}

pub(crate) fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |time| time.as_millis() as i64)
}

impl Muted {
    /// Lets go of what is over, and of accounts that the app no longer has.
    pub fn open(path: Option<PathBuf>, accounts: &[String]) -> Self {
        let mutes = match path.as_ref() {
            None => Some(Vec::new()),
            Some(path) => match private::read(path, MAX_BYTES as u64) {
                Ok(text) => serde_json::from_str::<Kept>(&text)
                    .ok()
                    .map(|kept| kept.muted),
                Err(Unread::Missing) => Some(Vec::new()),
                Err(_) => None,
            },
        };
        let muted = Self {
            path,
            mutes: Mutex::new(None),
        };
        if let Some(before) = mutes {
            let mut kept = before.clone();
            let now = now();
            kept.retain(|mute| accounts.contains(&mute.account) && mute.lasts(now));
            if kept.len() < before.len() {
                // Not written, it is let go again the next time.
                let _ = muted.write(&kept);
            }
            *muted.lock() = Some(kept);
        }
        muted
    }

    fn lock(&self) -> MutexGuard<'_, Option<Vec<Mute>>> {
        self.mutes.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn write(&self, mutes: &[Mute]) -> Result<(), Fault> {
        let Some(path) = &self.path else {
            return Ok(());
        };
        let muted = mutes.to_vec();
        let text = serde_json::to_vec_pretty(&Kept { muted }).map_err(|_| Fault::NotKept)?;
        if text.len() > MAX_BYTES {
            return Err(Fault::NotKept);
        }
        saved::write_private(path, &text).map_err(|_| Fault::NotKept)
    }

    /// Mutes a chat from now on, or unmutes it with `None`. Nothing changes when it cannot be
    /// kept. Returns what is muted now, in every account.
    pub fn set(
        &self,
        account: &str,
        jids: Vec<String>,
        lasts: Option<Lasts>,
        now: i64,
    ) -> Result<Vec<Mute>, Fault> {
        if jids.is_empty() || jids.len() > MAX_ADDRESSES || !jids.iter().all(|jid| is_chat(jid)) {
            return Err(Fault::NotAllowed);
        }
        let mut mutes = self.lock();
        let mut kept = mutes.clone().ok_or(Fault::NotKept)?;
        kept.retain(|mute| mute.lasts(now) && !mute.is_of(account, &jids));
        if let Some(lasts) = lasts {
            kept.push(Mute {
                account: account.to_owned(),
                jids,
                until: match lasts {
                    Lasts::Hours => Some(now + 8 * HOUR_MS),
                    Lasts::Week => Some(now + 7 * 24 * HOUR_MS),
                    Lasts::Always => None,
                },
            });
        }
        self.write(&kept)?;
        *mutes = Some(kept.clone());
        Ok(kept)
    }

    pub fn all(&self) -> Vec<Mute> {
        self.lock().clone().unwrap_or_default()
    }

    pub fn has(&self, account: &str, jids: &[String], now: i64) -> bool {
        let mutes = self.lock();
        let mut mutes = mutes.iter().flatten();
        mutes.any(|mute| mute.lasts(now) && mute.is_of(account, jids))
    }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::os::unix::fs::PermissionsExt;

    use super::*;
    use crate::private::TemporaryDirectory;

    const ONE: &str = "12025550100";
    const TWO: &str = "12025550150";
    const NUMBER: &str = "12025550102@s.whatsapp.net";
    const LID: &str = "9000100002@lid";
    const GROUP: &str = "120363000000001000@g.us";

    fn some(jids: &[&str]) -> Vec<String> {
        jids.iter().map(|jid| (*jid).to_owned()).collect()
    }

    #[test]
    fn a_chat_is_muted_in_its_account_under_any_address_until_its_time() {
        let muted = Muted::open(None, &some(&[ONE, TWO]));
        let has = |account, jid, now| muted.has(account, &some(&[jid]), now);
        muted
            .set(ONE, some(&[LID, NUMBER]), Some(Lasts::Hours), 0)
            .unwrap();
        muted
            .set(ONE, some(&[GROUP]), Some(Lasts::Week), 0)
            .unwrap();
        assert!(has(ONE, LID, 0) && has(ONE, NUMBER, 8 * HOUR_MS - 1));
        assert!(!has(TWO, LID, 0));
        assert!(!has(ONE, LID, 8 * HOUR_MS));
        assert!(has(ONE, GROUP, 7 * 24 * HOUR_MS - 1) && !has(ONE, GROUP, 7 * 24 * HOUR_MS));
        // Again is one, with the new time, and unmuting by one address is for all of them.
        let kept = muted
            .set(ONE, some(&[NUMBER]), Some(Lasts::Always), 0)
            .unwrap();
        assert_eq!(kept.len(), 2);
        assert!(has(ONE, NUMBER, i64::MAX));
        muted.set(ONE, some(&[LID, NUMBER]), None, 0).unwrap();
        assert!(!has(ONE, NUMBER, 0));
        for wrong in [&[][..], &["status@broadcast"], &[LID, "x"]] {
            let refused = muted.set(ONE, some(wrong), Some(Lasts::Always), 0);
            assert_eq!(refused, Err(Fault::NotAllowed));
        }
    }

    #[test]
    fn it_is_kept_privately_and_lets_go_of_what_is_over_and_of_removed_accounts() {
        let directory = TemporaryDirectory::new().unwrap();
        let path = directory.path().join("muted.json");
        let open = |accounts: &[&str]| Muted::open(Some(path.clone()), &some(accounts));
        let muted = open(&[ONE, TWO]);
        assert!(!path.exists());
        let always = Some(Lasts::Always);
        muted.set(ONE, some(&[LID]), always, now()).unwrap();
        muted.set(TWO, some(&[LID]), always, now()).unwrap();
        // It was over long ago.
        muted
            .set(ONE, some(&[GROUP]), Some(Lasts::Hours), 0)
            .unwrap();
        let mode = fs::metadata(&path).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600);

        let accounts = |muted: Muted| -> Vec<String> {
            muted.all().into_iter().map(|mute| mute.account).collect()
        };
        assert_eq!(accounts(open(&[ONE, TWO])), [ONE, TWO]);
        assert_eq!(accounts(open(&[TWO])), [TWO]);
        // Back again, the account starts without any.
        assert_eq!(accounts(open(&[ONE, TWO])), [TWO]);
    }

    #[test]
    fn a_file_that_is_not_understood_stays_as_it_is() {
        let directory = TemporaryDirectory::new().unwrap();
        let path = directory.path().join("muted.json");
        let text = r#"{ "muted": [], "of a later version": 1 }"#;
        fs::write(&path, text).unwrap();
        for mode in [0o600, 0o644] {
            fs::set_permissions(&path, PermissionsExt::from_mode(mode)).unwrap();
            let muted = Muted::open(Some(path.clone()), &some(&[ONE]));
            let refused = muted.set(ONE, some(&[LID]), Some(Lasts::Always), 0);
            assert_eq!(refused, Err(Fault::NotKept));
            assert!(muted.all().is_empty());
            assert_eq!(fs::read_to_string(&path).unwrap(), text);
        }
    }
}
