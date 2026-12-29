//! The chats that the owner muted in this app. Only its own notifications look here.

use serde::{Deserialize, Serialize};

use crate::kept::{Choice, Kept};
use crate::protocol::Fault;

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

impl Choice for Mute {
    const NAME: &'static str = "muted";

    fn account(&self) -> &str {
        &self.account
    }

    fn jids(&self) -> &[String] {
        &self.jids
    }

    fn lasts(&self, now: i64) -> bool {
        self.until.is_none_or(|until| until > now)
    }
}

pub(crate) type Muted = Kept<Mute>;

impl Muted {
    /// Mutes a chat from now on, or unmutes it with `None`.
    pub fn set(
        &self,
        account: &str,
        jids: Vec<String>,
        lasts: Option<Lasts>,
        now: i64,
    ) -> Result<Vec<Mute>, Fault> {
        let mute = lasts.map(|lasts| Mute {
            account: account.to_owned(),
            jids: jids.clone(),
            until: match lasts {
                Lasts::Hours => Some(now + 8 * HOUR_MS),
                Lasts::Week => Some(now + 7 * 24 * HOUR_MS),
                Lasts::Always => None,
            },
        });
        self.put(account, &jids, mute, now)
    }

    pub fn has(&self, account: &str, jids: &[String], now: i64) -> bool {
        self.of(account, jids, now).is_some()
    }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::os::unix::fs::PermissionsExt;

    use super::*;
    use crate::kept::now;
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
