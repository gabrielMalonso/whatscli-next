//! The chats that the owner snoozed in this app: out of its list until a time, or until someone
//! writes there.

use serde::{Deserialize, Serialize};

use crate::kept::{Choice, Kept};
use crate::protocol::Fault;

/// The furthest that the app offers is the Monday after this one.
const FURTHEST_MS: i64 = 8 * 24 * 3_600_000;
const MAX_ID: usize = 256;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Snooze {
    /// The number of the account.
    pub account: String,
    /// Every address of the chat.
    pub jids: Vec<String>,
    /// In milliseconds. A moment, whatever the clock says there.
    pub until: i64,
    /// The ID of the newest message that had come: with another one, someone wrote.
    pub incoming: Option<String>,
    /// The activity of the chat, in seconds: the interface finds its row by it.
    pub activity: Option<i64>,
}

/// What the interface says of a chat to snooze.
#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Until {
    pub until: i64,
    pub incoming: Option<String>,
    pub activity: Option<i64>,
}

impl Choice for Snooze {
    const NAME: &'static str = "snoozed";

    fn account(&self) -> &str {
        &self.account
    }

    fn jids(&self) -> &[String] {
        &self.jids
    }

    fn lasts(&self, now: i64) -> bool {
        self.until > now
    }
}

pub(crate) type Snoozed = Kept<Snooze>;

impl Snoozed {
    /// Snoozes a chat, or brings it back with `None`.
    pub fn set(
        &self,
        account: &str,
        jids: Vec<String>,
        until: Option<Until>,
        now: i64,
    ) -> Result<Vec<Snooze>, Fault> {
        let is_wrong = |one: &Until| {
            let id = one.incoming.as_deref().unwrap_or_default();
            one.until <= now || one.until > now + FURTHEST_MS || id.len() > MAX_ID
        };
        if until.as_ref().is_some_and(is_wrong) {
            return Err(Fault::NotAllowed);
        }
        let snooze = until.map(|one| Snooze {
            account: account.to_owned(),
            jids: jids.clone(),
            until: one.until,
            incoming: one.incoming,
            activity: one.activity,
        });
        self.put(account, &jids, snooze, now)
    }

    /// Whether a chat is away: its time did not come, and nobody wrote since.
    pub fn has(&self, account: &str, jids: &[String], incoming: Option<&str>, now: i64) -> bool {
        self.of(account, jids, now)
            .is_some_and(|snooze| snooze.incoming.as_deref() == incoming)
    }

    /// Changes when a chat of the account is snoozed or its time comes.
    pub fn times(&self, account: &str, now: i64) -> Vec<(Vec<String>, i64)> {
        let all = self.all().into_iter();
        all.filter(|one| one.account == account && one.lasts(now))
            .map(|one| (one.jids, one.until))
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ONE: &str = "12025550100";
    const TWO: &str = "12025550150";
    const NUMBER: &str = "12025550102@s.whatsapp.net";
    const LID: &str = "9000100002@lid";

    fn some(jids: &[&str]) -> Vec<String> {
        jids.iter().map(|jid| (*jid).to_owned()).collect()
    }

    fn until(until: i64) -> Option<Until> {
        let incoming = Some("A".to_owned());
        Some(Until {
            until,
            incoming,
            activity: Some(5),
        })
    }

    #[test]
    fn a_chat_is_away_until_its_time_or_until_someone_writes() {
        let snoozed = Snoozed::open(None, &some(&[ONE, TWO]));
        let both = some(&[LID, NUMBER]);
        snoozed.set(ONE, both, until(100), 0).unwrap();
        let has = |account, jid, id, now| snoozed.has(account, &some(&[jid]), id, now);
        assert!(has(ONE, LID, Some("A"), 0) && has(ONE, NUMBER, Some("A"), 99));
        assert!(!has(ONE, LID, Some("A"), 100));
        assert!(!has(ONE, LID, Some("B"), 0) && !has(ONE, LID, None, 0));
        assert!(!has(TWO, LID, Some("A"), 0));
        assert_eq!(snoozed.times(ONE, 99).len(), 1);
        assert!(snoozed.times(ONE, 100).is_empty() && snoozed.times(TWO, 0).is_empty());
        // Another time takes the place of the first, and one address brings back the whole chat.
        let kept = snoozed.set(ONE, some(&[NUMBER]), until(200), 0).unwrap();
        assert_eq!(kept.len(), 1);
        assert!(has(ONE, NUMBER, Some("A"), 150));
        assert!(
            snoozed
                .set(ONE, some(&[NUMBER]), None, 0)
                .unwrap()
                .is_empty()
        );
    }

    #[test]
    fn a_time_that_passed_or_is_too_far_is_refused() {
        let snoozed = Snoozed::open(None, &some(&[ONE]));
        for wrong in [-1, 0, FURTHEST_MS + 1] {
            let refused = snoozed.set(ONE, some(&[LID]), until(wrong), 0);
            assert_eq!(refused, Err(Fault::NotAllowed));
        }
        assert!(
            snoozed
                .set(ONE, some(&[LID]), until(FURTHEST_MS), 0)
                .is_ok()
        );
    }
}
