//! What an account's journal recorded since it was last read.

use std::collections::{HashMap, HashSet};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::Value;

use crate::account::Account;
use crate::protocol::{Fault, ReadCommand};

/// After this long without the journal, what arrived meanwhile is no longer news.
const MISSED_MS: i64 = 60_000;
/// Journal entries the runtime gives at once.
const ENTRIES: usize = 100;

/// The journal's position, and when it was read, in milliseconds of the wall clock: other
/// clocks stop while the computer sleeps.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Beat {
    pub sequence: u64,
    pub at: i64,
}

impl Beat {
    pub fn now(sequence: u64) -> Self {
        let since = SystemTime::now().duration_since(UNIX_EPOCH);
        Self {
            sequence,
            at: since.map_or(0, |time| time.as_millis() as i64),
        }
    }

    /// Whether more than `limit` passed until `later`, or the clock was changed.
    pub fn is_older(self, later: Self, limit: Duration) -> bool {
        u128::from(later.at.abs_diff(self.at)) > limit.as_millis()
    }

    /// From where to read on, unless too much time passed or the journal is another one.
    pub fn after(self, heard: Option<Self>) -> Option<Self> {
        heard.filter(|heard| {
            heard.sequence <= self.sequence && self.at.abs_diff(heard.at) <= MISSED_MS as u64
        })
    }
}

#[derive(Default)]
pub struct Journal {
    /// When each message was stored, by the JID and ID it is stored under.
    pub arrived: HashMap<String, HashMap<String, i64>>,
    /// Chats where anything happened, also an edit or a deletion.
    pub touched: HashSet<String>,
    /// Chats deleted, or left without messages.
    pub cleared: HashSet<String>,
}

/// People and groups, by the CLI's own rule (`recipientJid` in `src/identity.ts`): the runtime
/// refuses to read any other. Not status posts, channels, or WhatsApp's own chat.
pub fn is_chat(jid: &str) -> bool {
    let is_number = |text: &str| {
        !text.is_empty() && !text.starts_with('0') && text.bytes().all(|byte| byte.is_ascii_digit())
    };
    let is_digits = |text: &str| !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit());
    match jid.split_once('@') {
        Some((user, "s.whatsapp.net")) => is_number(user) && (8..=15).contains(&user.len()),
        Some((user, "lid")) => is_number(user),
        Some((user, "g.us")) => match user.split_once('-') {
            Some((owner, created)) => is_number(owner) && is_digits(created),
            None => is_number(user),
        },
        _ => false,
    }
}

#[derive(Deserialize)]
struct Entry {
    sequence: u64,
    at: i64,
    data: Value,
}

/// `messages.upsert`, or `messages.delete`, which can also be about a whole chat.
#[derive(Deserialize)]
struct Change {
    r#type: Option<String>,
    #[serde(default)]
    keys: Vec<Key>,
    jid: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Key {
    remote_jid: Option<String>,
    id: Option<String>,
    from_me: Option<bool>,
}

pub async fn read<T: DeserializeOwned>(
    account: &Account,
    command: ReadCommand,
) -> Result<T, Fault> {
    let answer = account.call(&command).await?;
    serde_json::from_str(answer.get()).map_err(|_| Fault::Protocol)
}

/// The same about one chat. What the runtime refuses for it must not silence the others.
pub async fn read_one<T: DeserializeOwned>(
    account: &Account,
    command: ReadCommand,
) -> Result<Option<T>, Fault> {
    match read(account, command).await {
        Ok(answer) => Ok(Some(answer)),
        Err(Fault::Refused(_)) => Ok(None),
        Err(fault) => Err(fault),
    }
}

/// The entries of one kind after `heard`, up to `beat`: the next beat tells the rest.
async fn entries(
    account: &Account,
    kind: &str,
    heard: Beat,
    beat: Beat,
) -> Result<Vec<Entry>, Fault> {
    let mut found = Vec::new();
    let mut after = heard.sequence;
    while after < beat.sequence {
        let command = ReadCommand::Events {
            after,
            tail: None,
            kind: Some(kind.to_owned()),
            wait_ms: None,
        };
        let page: Vec<Entry> = read(account, command).await?;
        let full = page.len() >= ENTRIES;
        for entry in page {
            if entry.sequence <= after {
                return Err(Fault::Protocol);
            }
            after = entry.sequence;
            if after <= beat.sequence {
                found.push(entry);
            }
        }
        if !full {
            break;
        }
    }
    Ok(found)
}

/// `deletions` only matter to what is on show.
pub async fn journal(
    account: &Account,
    heard: Beat,
    beat: Beat,
    deletions: bool,
) -> Result<Journal, Fault> {
    let mut journal = Journal::default();
    // An entry this version does not understand says nothing, and the others still count.
    let change = |data| serde_json::from_value::<Change>(data).ok();
    for entry in entries(account, "messages.upsert", heard, beat).await? {
        let Some(change) = change(entry.data) else {
            continue;
        };
        // `append` is history, own sends and what waited for a reconnection.
        let live = change.r#type.as_deref() == Some("notify");
        for key in change.keys {
            let (Some(jid), Some(id)) = (key.remote_jid, key.id) else {
                continue;
            };
            if !is_chat(&jid) {
                continue;
            }
            if live && key.from_me == Some(false) {
                let ids = journal.arrived.entry(jid.clone()).or_default();
                ids.insert(id, entry.at);
            }
            journal.touched.insert(jid);
        }
    }
    if deletions {
        for entry in entries(account, "messages.delete", heard, beat).await? {
            let Some(change) = change(entry.data) else {
                continue;
            };
            let keys = change.keys.into_iter();
            journal
                .touched
                .extend(keys.filter_map(|key| key.remote_jid));
            journal.cleared.extend(change.jid);
        }
        for entry in entries(account, "chats.delete", heard, beat).await? {
            let jids = serde_json::from_value::<Vec<String>>(entry.data);
            journal.cleared.extend(jids.unwrap_or_default());
        }
    }
    Ok(journal)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_came_during_a_minute_without_the_journal_is_no_news() {
        let beat = |sequence, at| Beat { sequence, at };
        let heard = Some(beat(5, 100_000));
        assert_eq!(beat(9, 160_000).after(heard), heard);
        assert_eq!(beat(9, 160_001).after(heard), None);
        // The clock was changed, the journal is another one, or the app has just opened.
        assert_eq!(beat(9, 30_000).after(heard), None);
        assert_eq!(beat(4, 101_000).after(heard), None);
        assert_eq!(beat(9, 101_000).after(None), None);
    }

    #[test]
    fn only_chats_the_runtime_can_read_count() {
        for jid in [
            "12025550101@s.whatsapp.net",
            "9000100002@lid",
            "120363000000001000@g.us",
            "12025550101-1500000000@g.us",
        ] {
            assert!(is_chat(jid), "{jid}");
        }
        for jid in [
            "0@s.whatsapp.net",
            "1234567@s.whatsapp.net",
            "12025550101:3@s.whatsapp.net",
            "status@broadcast",
            "120363000000001000@newsletter",
            "x@g.us",
            "",
        ] {
            assert!(!is_chat(jid), "{jid}");
        }
    }
}
