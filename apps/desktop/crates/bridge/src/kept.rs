//! What the owner chose for some chats in this app alone: a private file of its own beside the
//! accounts, which neither WhatsApp nor a runtime ever hears about.

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Serialize;
use serde::de::DeserializeOwned;

use crate::journal::is_chat;
use crate::private::{self, Unread};
use crate::protocol::Fault;
use crate::saved;

const MAX_BYTES: usize = 256 * 1024;
/// A person has two at most.
const MAX_ADDRESSES: usize = 4;

/// One chat of one account, and until when.
pub(crate) trait Choice: Clone + Serialize + DeserializeOwned {
    /// The name of the list in its file.
    const NAME: &'static str;
    fn account(&self) -> &str;
    /// Every address of the chat, also the ones it had when it was chosen.
    fn jids(&self) -> &[String];
    fn lasts(&self, now: i64) -> bool;

    fn is_of(&self, account: &str, jids: &[String]) -> bool {
        self.account() == account && self.jids().iter().any(|jid| jids.contains(jid))
    }
}

pub(crate) struct Kept<T> {
    /// `None` keeps them only while the app runs.
    path: Option<PathBuf>,
    /// `None` when there is a file that cannot be understood, which is then left as it is.
    chosen: Mutex<Option<Vec<T>>>,
}

pub(crate) fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |time| time.as_millis() as i64)
}

fn parse<T: Choice>(text: &str) -> Option<Vec<T>> {
    let mut lists: BTreeMap<String, Vec<T>> = serde_json::from_str(text).ok()?;
    lists.remove(T::NAME).filter(|_| lists.is_empty())
}

impl<T: Choice> Kept<T> {
    /// Lets go of what is over, and of accounts that the app no longer has.
    pub fn open(path: Option<PathBuf>, accounts: &[String]) -> Self {
        let before = match path.as_ref() {
            None => Some(Vec::new()),
            Some(path) => match private::read(path, MAX_BYTES as u64) {
                Ok(text) => parse::<T>(&text),
                Err(Unread::Missing) => Some(Vec::new()),
                Err(_) => None,
            },
        };
        let opened = Self {
            path,
            chosen: Mutex::new(None),
        };
        if let Some(before) = before {
            let mut kept = before.clone();
            let now = now();
            kept.retain(|one| {
                accounts.iter().any(|number| number == one.account()) && one.lasts(now)
            });
            if kept.len() < before.len() {
                // Not written, it is let go again the next time.
                let _ = opened.write(&kept);
            }
            *opened.lock() = Some(kept);
        }
        opened
    }

    fn lock(&self) -> MutexGuard<'_, Option<Vec<T>>> {
        self.chosen.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn write(&self, chosen: &[T]) -> Result<(), Fault> {
        let Some(path) = &self.path else {
            return Ok(());
        };
        let lists = BTreeMap::from([(T::NAME, chosen)]);
        let text = serde_json::to_vec_pretty(&lists).map_err(|_| Fault::NotKept)?;
        if text.len() > MAX_BYTES {
            return Err(Fault::NotKept);
        }
        saved::write_private(path, &text).map_err(|_| Fault::NotKept)
    }

    /// Puts this in the place of what was chosen for the chat, or nothing with `None`. Nothing
    /// changes when it cannot be kept. Returns what is chosen now, in every account.
    pub fn put(
        &self,
        account: &str,
        jids: &[String],
        choice: Option<T>,
        now: i64,
    ) -> Result<Vec<T>, Fault> {
        if jids.is_empty() || jids.len() > MAX_ADDRESSES || !jids.iter().all(|jid| is_chat(jid)) {
            return Err(Fault::NotAllowed);
        }
        let mut chosen = self.lock();
        let mut kept = chosen.clone().ok_or(Fault::NotKept)?;
        kept.retain(|one| one.lasts(now) && !one.is_of(account, jids));
        kept.extend(choice);
        self.write(&kept)?;
        *chosen = Some(kept.clone());
        Ok(kept)
    }

    pub fn all(&self) -> Vec<T> {
        self.lock().clone().unwrap_or_default()
    }

    /// What was chosen for a chat, while it lasts.
    pub fn of(&self, account: &str, jids: &[String], now: i64) -> Option<T> {
        let chosen = self.lock();
        let mut chosen = chosen.iter().flatten();
        chosen
            .find(|one| one.lasts(now) && one.is_of(account, jids))
            .cloned()
    }
}
