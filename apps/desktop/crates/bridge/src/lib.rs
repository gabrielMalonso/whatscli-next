//! Several running whatscli-next runtimes at once, one private socket per account: what they
//! know, and the few actions of the owner. It knows nothing about the window, and never
//! starts, stops or upgrades a runtime.

mod account;
mod action;
pub mod copies;
mod help;
mod journal;
mod kept;
pub mod links;
mod media;
mod muted;
mod news;
mod preferences;
mod private;
mod protocol;
pub mod saved;
pub mod settings;
mod snoozed;
mod telling;
pub mod transcription;
mod tunnel;
mod upload;
mod wording;

use std::collections::{HashMap, VecDeque};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex as Lock, MutexGuard, PoisonError};
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;
use serde_json::value::RawValue;
use tokio::sync::{Mutex, oneshot};
use tokio::task::JoinSet;
use tokio::time::{sleep, timeout};

use account::Account;
pub use account::{AccountState, Status};
pub use action::{ActionCommand, Failed, Sent};
pub use media::{Media, MediaRequest};
use muted::Muted;
pub use muted::{Lasts, Mute};
use news::Newsroom;
pub use news::{News, NewsSink, Notice};
pub use preferences::{Color, Hour, Preferences};
pub use protocol::{Fault, ReadCommand};
use settings::{AccountSettings, Place};
use snoozed::Snoozed;
pub use snoozed::{Snooze, Until};
pub use upload::Progress;
use upload::Upload;

/// Something the interface must know. Every event names its account.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "type", rename_all = "kebab-case")]
pub enum Event {
    State(AccountState),
    /// The account's journal moved: what was read before may be old.
    Changed {
        account: String,
    },
}

pub type Sink = Arc<dyn Fn(Event) + Send + Sync>;

pub struct Options {
    /// The `ssh` to run, by name or path.
    pub ssh: PathBuf,
    /// For one request, including the wait for a turn.
    pub timeout: Duration,
    /// For the answer to an action. The runtime can wait for WhatsApp that long, and the CLI's
    /// own clients wait the same.
    pub action_timeout: Duration,
    /// For each part of a file. The runtime itself gives WhatsApp and the phone 60 s each.
    pub media_wait: Duration,
    /// For each silence once the runtime has a whole file: it hangs up after 150 s without a word.
    pub upload_wait: Duration,
    /// Between journal reads while the window is visible, and while it is hidden.
    pub interval: Duration,
    pub hidden_interval: Duration,
    /// Before trying again, doubling up to `max_retry` while ssh cannot connect.
    pub retry: Duration,
    pub max_retry: Duration,
    /// For ssh to connect.
    pub open: Duration,
    /// Hears what to notify and how many chats are unread. Without it, nothing is read for it.
    pub news: Option<NewsSink>,
    /// The file with the chats that the owner muted. Without it they last as long as the app.
    pub muted: Option<PathBuf>,
    /// The file with what the person chose in the settings. Without it, that lasts as long as
    /// the app.
    pub preferences: Option<PathBuf>,
    /// The same with the chats that the owner snoozed.
    pub snoozed: Option<PathBuf>,
}

impl Default for Options {
    fn default() -> Self {
        Self {
            ssh: "ssh".into(),
            timeout: Duration::from_secs(8),
            action_timeout: Duration::from_secs(120),
            media_wait: Duration::from_secs(65),
            upload_wait: Duration::from_secs(160),
            interval: Duration::from_secs(1),
            hidden_interval: Duration::from_secs(10),
            retry: Duration::from_secs(3),
            max_retry: Duration::from_secs(30),
            open: Duration::from_secs(15),
            news: None,
            muted: None,
            preferences: None,
            snoozed: None,
        }
    }
}

/// How many tickets given up early are remembered.
const GIVEN_UP: usize = 256;

pub struct Bridge {
    accounts: Vec<Arc<Account>>,
    visible: Arc<AtomicBool>,
    tasks: Mutex<JoinSet<()>>,
    acting: AtomicUsize,
    newsroom: Option<Arc<Newsroom>>,
    muted: Arc<Muted>,
    preferences: preferences::Kept,
    snoozed: Arc<Snoozed>,
    /// The files on their way, by the ticket the interface gave each.
    media: Lock<HashMap<String, oneshot::Sender<()>>>,
    /// The last tickets given up without a file on its way: one to send can still be coming
    /// from the interface.
    given_up: Lock<VecDeque<String>>,
}

/// Counts one action until it ends, however it ends.
struct Acting<'a>(&'a AtomicUsize);

impl Drop for Acting<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::Relaxed);
    }
}

impl Bridge {
    /// Connects to every account, each on its own. Needs a running tokio runtime.
    pub fn start(settings: Vec<AccountSettings>, options: Options, sink: Sink) -> Self {
        if settings
            .iter()
            .any(|account| matches!(account.place, Place::Remote { .. }))
        {
            private::sweep();
        }
        let numbers: Vec<_> = settings.iter().map(|one| one.number.clone()).collect();
        let muted = Arc::new(Muted::open(options.muted.clone(), &numbers));
        let snoozed = Arc::new(Snoozed::open(options.snoozed.clone(), &numbers));
        let preferences = preferences::Kept::open(options.preferences.clone());
        let newsroom = options.news.clone().map(|news| {
            let numbers = numbers.into_iter();
            Arc::new(Newsroom::new(
                numbers,
                (muted.clone(), snoozed.clone()),
                preferences.get(),
                news,
            ))
        });
        let sink: Sink = match newsroom.clone() {
            None => sink,
            Some(newsroom) => Arc::new(move |event| {
                if let Event::State(state) = &event {
                    newsroom.state(state);
                }
                sink(event);
            }),
        };
        let options = Arc::new(options);
        let visible = Arc::new(AtomicBool::new(true));
        let accounts: Vec<_> = settings
            .into_iter()
            .map(|settings| {
                Arc::new(Account::new(
                    settings,
                    options.clone(),
                    visible.clone(),
                    sink.clone(),
                ))
            })
            .collect();
        let mut tasks = JoinSet::new();
        for account in &accounts {
            if let Some(newsroom) = newsroom.clone() {
                let account = account.clone();
                tasks.spawn(async move { match news::follow(account, newsroom).await {} });
            }
            let account = account.clone();
            tasks.spawn(async move { match account.run().await {} });
        }
        Self {
            accounts,
            visible,
            tasks: Mutex::new(tasks),
            acting: AtomicUsize::new(0),
            newsroom,
            muted,
            preferences,
            snoozed,
            media: Lock::default(),
            given_up: Lock::default(),
        }
    }

    /// Every account, in the order of the settings.
    pub fn states(&self) -> Vec<AccountState> {
        self.accounts
            .iter()
            .map(|account| account.state())
            .collect()
    }

    /// Reads from one account. The request is checked before any socket is touched.
    pub async fn call(&self, account: &str, request: Value) -> Result<Box<RawValue>, Fault> {
        let command: ReadCommand =
            serde_json::from_value(request).map_err(|_| Fault::NotAllowed)?;
        self.find(account)?.call(&command).await
    }

    fn find(&self, account: &str) -> Result<&Account, Fault> {
        self.accounts
            .iter()
            .find(|other| other.state().account == account)
            .map(Arc::as_ref)
            .ok_or(Fault::UnknownAccount)
    }

    /// Does one of the owner's actions in one account. It is checked before any socket is
    /// touched, done at most once, and a failure says whether it can have happened.
    pub async fn act(&self, account: &str, request: Value) -> Result<Box<RawValue>, Failed> {
        self.acting.fetch_add(1, Ordering::Relaxed);
        let _acting = Acting(&self.acting);
        let command: ActionCommand =
            serde_json::from_value(request).map_err(|_| Failed::unsent(Fault::NotAllowed))?;
        command.check().map_err(Failed::unsent)?;
        self.find(account)
            .map_err(Failed::unsent)?
            .act(&command)
            .await
    }

    /// Sends one file of the owner, at most once. `request` describes it and is checked before any
    /// socket is touched. `cancel_media` with its ticket gives it up until its last byte leaves,
    /// also when it comes before the file does.
    pub async fn send_media(
        &self,
        account: &str,
        ticket: String,
        request: Value,
        bytes: Vec<u8>,
        tell: impl Fn(Progress),
    ) -> Result<Box<RawValue>, Failed> {
        self.acting.fetch_add(1, Ordering::Relaxed);
        let _acting = Acting(&self.acting);
        let account = self.find(account).map_err(Failed::unsent)?;
        let (stop, stopped) = oneshot::channel();
        {
            let mut tickets = self.tickets();
            let mut given_up = self.given_up();
            if let Some(early) = given_up.iter().position(|one| *one == ticket) {
                given_up.remove(early);
                return Err(Failed::unsent(Fault::Cancelled));
            }
            tickets.insert(ticket.clone(), stop);
        }
        let upload = tokio::task::spawn_blocking(move || Upload::new(request, bytes)).await;
        let result = match upload.unwrap_or(Err(Fault::NotAllowed)) {
            Ok(upload) => account.send_media(&upload, stopped, tell).await,
            Err(fault) => Err(Failed::unsent(fault)),
        };
        self.tickets().remove(&ticket);
        result
    }

    /// Whether an action still waits for its answer.
    pub fn is_acting(&self) -> bool {
        self.acting.load(Ordering::Relaxed) > 0
    }

    /// Brings one file of a message, until `cancel_media` names its ticket. `arrived` hears
    /// how many bytes are here, now and then.
    pub async fn media(
        &self,
        account: &str,
        ticket: String,
        request: MediaRequest,
        arrived: impl Fn(usize),
    ) -> Result<Media, Fault> {
        let account = self.find(account)?;
        let (stop, stopped) = oneshot::channel();
        // Using a ticket again drops the earlier `stop`, which ends that transfer.
        self.tickets().insert(ticket.clone(), stop);
        let result = tokio::select! {
            result = account.media(&request, arrived) => result,
            _ = stopped => return Err(Fault::Closed),
        };
        self.tickets().remove(&ticket);
        result
    }

    pub fn cancel_media(&self, ticket: &str) {
        let mut tickets = self.tickets();
        if tickets.remove(ticket).is_none() {
            let mut given_up = self.given_up();
            given_up.push_back(ticket.to_owned());
            if given_up.len() > GIVEN_UP {
                given_up.pop_front();
            }
        }
    }

    fn given_up(&self) -> MutexGuard<'_, VecDeque<String>> {
        self.given_up.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn tickets(&self) -> MutexGuard<'_, HashMap<String, oneshot::Sender<()>>> {
        self.media.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Reads the journals less often while nobody sees the window.
    pub fn set_visible(&self, visible: bool) {
        if !self.visible.swap(visible, Ordering::Relaxed) && visible {
            for account in &self.accounts {
                account.wake.notify_one();
            }
        }
    }

    /// The chat on screen, by account and JID. While the window has the keyboard, it needs no
    /// notification.
    pub fn set_open_chat(&self, open: Option<(String, String)>) {
        if let Some(newsroom) = &self.newsroom {
            newsroom.set_open(open);
        }
    }

    /// Whether the window has the keyboard.
    pub fn set_focused(&self, focused: bool) {
        if let Some(newsroom) = &self.newsroom {
            newsroom.set_focused(focused);
        }
    }

    /// The chats that the owner muted here, in every account.
    pub fn muted(&self) -> Vec<Mute> {
        self.muted.all()
    }

    /// Mutes a chat for the notifications of this app, or unmutes it with `None`. No runtime is
    /// asked, so it also works while the account is down.
    pub fn mute(
        &self,
        account: &str,
        jids: Vec<String>,
        lasts: Option<Lasts>,
    ) -> Result<Vec<Mute>, Fault> {
        self.find(account)?;
        self.muted.set(account, jids, lasts, kept::now())
    }

    /// The chats that the owner snoozed here, in every account.
    pub fn snoozed(&self) -> Vec<Snooze> {
        self.snoozed.all()
    }

    /// Takes a chat out of this app's list until a time, or brings it back with `None`. As
    /// [`Self::mute`], it asks no runtime.
    pub fn snooze(
        &self,
        account: &str,
        jids: Vec<String>,
        until: Option<Until>,
    ) -> Result<Vec<Snooze>, Fault> {
        self.find(account)?;
        self.snoozed.set(account, jids, until, kept::now())
    }

    /// What the person chose in the settings.
    pub fn preferences(&self) -> Preferences {
        self.preferences.get()
    }

    /// Keeps them, and notifies by them from now on.
    pub fn set_preferences(&self, wanted: Preferences) -> Result<(), Fault> {
        self.preferences.set(&wanted)?;
        if let Some(newsroom) = &self.newsroom {
            newsroom.set_preferences(wanted);
        }
        Ok(())
    }

    /// Closes every tunnel. A crash or a kill does the same through the kernel. A request that
    /// was just made gets `grace` to reach its runtime, which then finishes it on its own.
    pub async fn shutdown(&self, grace: Duration) {
        let _ = timeout(grace, async {
            while self.is_acting() {
                sleep(Duration::from_millis(20)).await;
            }
        })
        .await;
        self.tasks.lock().await.shutdown().await;
    }
}
