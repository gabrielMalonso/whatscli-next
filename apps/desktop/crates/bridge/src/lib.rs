//! Several running whatscli-next runtimes at once, one private socket per account: what they
//! know, and the few actions of the owner. It knows nothing about the window. It turns on and off
//! only runtimes of this machine, for the accounts that the person has on, and upgrades none.

mod account;
mod action;
mod adding;
mod cli;
mod counts;
pub mod downloads;
mod drafts;
mod help;
mod journal;
mod kept;
pub mod links;
mod media;
mod muted;
mod news;
mod number;
mod pairing;
mod power;
mod preferences;
mod private;
mod protocol;
mod relinking;
mod roster;
pub mod saved;
pub mod settings;
mod snoozed;
pub mod swapping;
mod telling;
pub mod transcription;
mod tunnel;
pub mod updates;
mod upload;
mod wording;

use std::collections::{BTreeMap, HashMap, VecDeque};
use std::fs::DirBuilder;
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex as Lock, MutexGuard, PoisonError, RwLock};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use serde_json::value::RawValue;
use tokio::sync::{Mutex, oneshot};
use tokio::task::JoinSet;
use tokio::time::{sleep, timeout};

use account::Account;
pub use account::{AccountState, Status};
pub use action::{ActionCommand, Failed, Sent};
use adding::Adding;
pub use cli::brings_runtime;
use drafts::Drafts;
pub use help::Next;
pub use media::{Media, MediaRequest, Show, type_of};
use muted::Muted;
pub use muted::{Lasts, Mute};
use news::Newsroom;
pub use news::{News, NewsSink, Notice};
pub use pairing::Step;
use power::Power;
pub use preferences::{Background, Color, Hour, Preferences, Theme, Zoom};
pub use protocol::{Fault, ReadCommand};
use roster::Roster;
use settings::{AccountSettings, Place, account_label};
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
    /// The person took it out of the app.
    Removed {
        account: String,
    },
}

/// What the person changes in one account, and nothing else of the accounts file.
#[derive(Debug, Deserialize)]
#[serde(
    tag = "change",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Change {
    Activate {},
    Deactivate {},
    /// Its runtime was off, or could not be turned on before.
    TurnOn {},
    /// Its runtime, which the app turned on, is older than what the app has now.
    Restart {},
    Rename {
        name: String,
    },
    KeepRunning {
        value: bool,
    },
    /// `unlink` also takes it out of the linked devices of the phone. Its data stays on this
    /// computer.
    Remove {
        unlink: bool,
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
    /// How long a runtime holds the request that hears of the next change, while the window is
    /// visible and while it is hidden. A dead link is noticed after this and `timeout`.
    pub wait: Duration,
    pub hidden_wait: Duration,
    /// Between an answer and the next wait: what comes meanwhile is one change.
    pub rest: Duration,
    /// Between journal reads of a runtime that cannot wait. The hidden one is also the rest of a
    /// hidden window while changes keep coming.
    pub interval: Duration,
    pub hidden_interval: Duration,
    /// How long an account that is being added goes on asking for QRs with the window hidden.
    pub pairing_hidden: Duration,
    /// Before trying again, doubling up to `max_retry` while ssh cannot connect.
    pub retry: Duration,
    pub max_retry: Duration,
    /// For ssh to connect.
    pub open: Duration,
    /// Hears what to notify and how many chats are unread. Without it, nothing is read for it.
    pub news: Option<NewsSink>,
    /// The file with what was written and did not go. Without it that lasts as long as the app.
    pub drafts: Option<PathBuf>,
    /// The file with the chats that the owner muted. Without it they last as long as the app.
    pub muted: Option<PathBuf>,
    /// The file with what the person chose in the settings. Without it, that lasts as long as
    /// the app.
    pub preferences: Option<PathBuf>,
    /// The same with the chats that the owner snoozed.
    pub snoozed: Option<PathBuf>,
    /// The accounts file, where what the person changes in an account is kept.
    pub accounts: Option<PathBuf>,
    /// The file with the runtimes that the app turned on. Without it, it turns none on or off.
    pub runtimes: Option<PathBuf>,
    /// The folder with the runtime and the Node.js that came inside the app, if it brings them.
    pub embedded: Option<PathBuf>,
    /// Where to look for whatscli-next and Node.js otherwise. `None` is the usual places.
    pub programs: Option<Vec<PathBuf>>,
}

impl Default for Options {
    fn default() -> Self {
        Self {
            ssh: "ssh".into(),
            timeout: Duration::from_secs(8),
            action_timeout: Duration::from_secs(120),
            media_wait: Duration::from_secs(65),
            upload_wait: Duration::from_secs(160),
            wait: Duration::from_secs(10),
            hidden_wait: Duration::from_secs(25),
            rest: Duration::from_millis(200),
            interval: Duration::from_secs(1),
            hidden_interval: Duration::from_secs(10),
            pairing_hidden: Duration::from_secs(5 * 60),
            retry: Duration::from_secs(3),
            max_retry: Duration::from_secs(30),
            open: Duration::from_secs(15),
            news: None,
            drafts: None,
            muted: None,
            preferences: None,
            snoozed: None,
            accounts: None,
            runtimes: None,
            embedded: None,
            programs: None,
        }
    }
}

/// How many tickets given up early are remembered.
const GIVEN_UP: usize = 256;

/// How long the end of the app waits for the runtimes to hear that they stop.
const TURN_OFF: Duration = Duration::from_secs(5);

/// An account, and what follows it while it is on.
struct Held {
    account: Arc<Account>,
    work: Mutex<JoinSet<()>>,
    /// One change at a time.
    changing: Mutex<()>,
    /// Gives up linking the account again when it is dropped.
    relinking: Lock<Option<oneshot::Sender<()>>>,
    relink_turn: Mutex<()>,
}

impl Held {
    fn new(account: Arc<Account>, work: JoinSet<()>) -> Self {
        Self {
            account,
            work: Mutex::new(work),
            changing: Mutex::default(),
            relinking: Lock::default(),
            relink_turn: Mutex::default(),
        }
    }
}

pub struct Bridge {
    accounts: RwLock<Vec<Arc<Held>>>,
    adding: Lock<Adding>,
    options: Arc<Options>,
    visible: Arc<AtomicBool>,
    newsroom: Option<Arc<Newsroom>>,
    sink: Sink,
    roster: Roster,
    power: Option<Arc<Power>>,
    drafts: Arc<Drafts>,
    muted: Arc<Muted>,
    preferences: preferences::Kept,
    snoozed: Arc<Snoozed>,
    /// The files on their way, by the ticket the interface gave each.
    media: Lock<HashMap<String, oneshot::Sender<()>>>,
    /// The last tickets given up without a file on its way: one to send can still be coming
    /// from the interface.
    given_up: Lock<VecDeque<String>>,
}

impl Bridge {
    /// Connects to every account that is on, each on its own, and turns on the runtimes of this
    /// machine that are off. Needs a running tokio runtime.
    pub fn start(settings: Vec<AccountSettings>, options: Options, sink: Sink) -> Self {
        if settings
            .iter()
            .any(|account| matches!(account.place, Place::Remote { .. }))
        {
            private::sweep();
        }
        // On a new Mac nobody else makes the folder of the app, where the first account goes. When it
        // cannot be made, whoever writes there says so.
        if let Some(folder) = options.accounts.as_deref().and_then(Path::parent) {
            let _ = DirBuilder::new().recursive(true).mode(0o700).create(folder);
        }
        let numbers: Vec<_> = settings.iter().map(|one| one.number.clone()).collect();
        let drafts = Arc::new(Drafts::open(options.drafts.clone(), &numbers));
        let muted = Arc::new(Muted::open(options.muted.clone(), &numbers));
        let snoozed = Arc::new(Snoozed::open(options.snoozed.clone(), &numbers));
        let preferences = preferences::Kept::open(options.preferences.clone());
        let newsroom = options.news.clone().map(|news| {
            let on = settings.iter().filter(|one| one.active);
            Arc::new(Newsroom::new(
                on.map(|one| one.number.clone()),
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
        let roster = Roster::new(options.accounts.clone());
        let power = options.runtimes.clone().map(|path| {
            let (embedded, programs) = (options.embedded.clone(), options.programs.clone());
            Arc::new(Power::open(path, embedded, programs))
        });
        let options = Arc::new(options);
        let visible = Arc::new(AtomicBool::new(true));
        let accounts = settings.into_iter().map(|settings| {
            let active = settings.active;
            let account = Arc::new(Account::new(
                settings,
                options.clone(),
                visible.clone(),
                sink.clone(),
            ));
            let work = if active {
                follow(&account, newsroom.as_ref(), power.as_ref())
            } else {
                JoinSet::new()
            };
            Arc::new(Held::new(account, work))
        });
        let bridge = Self {
            accounts: RwLock::new(accounts.collect()),
            adding: Lock::default(),
            options: options.clone(),
            visible,
            newsroom,
            sink,
            roster,
            power,
            drafts,
            muted,
            preferences,
            snoozed,
            media: Lock::default(),
            given_up: Lock::default(),
        };
        // Left on by a crash.
        if let (Some(power), Some((_, directory))) = (bridge.power.clone(), bridge.pending()) {
            tokio::spawn(async move { power.off_new(&directory).await });
        }
        if let Some(power) = &bridge.power {
            let pending = bridge.pending().map(|(_, directory)| directory);
            for directory in power.paused() {
                if Some(&directory) == pending.as_ref() {
                    // The one that is being added comes back when the person goes on with it.
                    power.resumed(&directory);
                    continue;
                }
                let power = power.clone();
                tokio::spawn(async move { power.resume(&directory).await });
            }
        }
        bridge
    }

    /// Whether each account that is on already said how it is, and what stopped for the app to
    /// change its version is on again.
    pub fn is_settled(&self) -> bool {
        let is_paused = self
            .power
            .as_ref()
            .is_some_and(|power| !power.paused().is_empty());
        let states = self.states();
        !is_paused && states.iter().all(|one| one.status != Status::Connecting)
    }

    fn accounts(&self) -> Vec<Arc<Held>> {
        self.accounts
            .read()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    /// Every account, in the order of the settings.
    pub fn states(&self) -> Vec<AccountState> {
        self.accounts()
            .iter()
            .map(|held| held.account.state())
            .collect()
    }

    /// Reads from one account. The request is checked before any socket is touched.
    pub async fn call(&self, account: &str, request: Value) -> Result<Box<RawValue>, Fault> {
        let command: ReadCommand =
            serde_json::from_value(request).map_err(|_| Fault::NotAllowed)?;
        self.find(account)?.call(&command).await
    }

    fn held(&self, account: &str) -> Result<Arc<Held>, Fault> {
        self.accounts()
            .into_iter()
            .find(|held| held.account.number() == account)
            .ok_or(Fault::UnknownAccount)
    }

    fn find(&self, account: &str) -> Result<Arc<Account>, Fault> {
        Ok(self.held(account)?.account.clone())
    }

    /// Does what the person asked of one account. It is kept in the accounts file and counts at
    /// once.
    pub async fn manage(&self, account: &str, change: Change) -> Result<(), Fault> {
        let held = self.held(account)?;
        let _one = held.changing.lock().await;
        // It can have been removed while this waited.
        let held = self.held(account)?;
        let is_on = held.account.state().status != Status::Inactive;
        match change {
            Change::Activate {} if !is_on => {
                self.roster.set(account, "active", None)?;
                self.turn_on(&held).await;
            }
            Change::Deactivate {} if is_on => {
                self.free(&held)?;
                self.roster.set(account, "active", Some(false.into()))?;
                self.turn_off(&held).await;
            }
            Change::Activate {} | Change::Deactivate {} => {}
            Change::TurnOn {} => {
                if let Some(power) = self.power.as_ref().filter(|_| is_on) {
                    held.account.set_connecting();
                    held.account.turn_on(power).await;
                }
            }
            Change::Restart {} => {
                self.free(&held)?;
                let own = self.power.as_ref().zip(held.account.directory());
                let own = own.filter(|(power, directory)| is_on && power.owns(directory));
                let (power, directory) = own.ok_or(Fault::NotAllowed)?;
                held.account.set_connecting();
                power.off(directory).await;
                held.account.turn_on(power).await;
            }
            Change::Rename { name } => {
                let name = account_label(&name).ok_or(Fault::NotAllowed)?;
                self.roster.set(account, "name", Some(name.into()))?;
                held.account.rename(name);
            }
            Change::KeepRunning { value } => {
                let keep = value.then_some(true.into());
                self.roster.set(account, "keepRunning", keep)?;
                held.account.set_keep_running(value);
            }
            Change::Remove { unlink } => {
                self.free(&held)?;
                self.stop_relinking(account).await;
                if unlink {
                    self.unlink(&held.account, is_on).await?;
                }
                self.roster.remove(account)?;
                self.turn_off(&held).await;
                self.accounts
                    .write()
                    .unwrap_or_else(PoisonError::into_inner)
                    .retain(|one| !Arc::ptr_eq(one, &held));
                // Not written, they are let go when the app opens.
                let _ = self.drafts.keep(account, None, true);
                (self.sink)(Event::Removed {
                    account: account.to_owned(),
                });
            }
        }
        Ok(())
    }

    /// Puts the accounts in this order, here and in the accounts file. Nothing else of them
    /// changes: what each one does goes on. It must name all of them, each one once.
    pub fn arrange(&self, accounts: &[String]) -> Result<(), Fault> {
        let place = |number: &str| accounts.iter().position(|one| one == number);
        let held = self.accounts();
        if held.len() != accounts.len()
            || held.iter().any(|one| place(one.account.number()).is_none())
        {
            return Err(Fault::NotAllowed);
        }
        self.roster.arrange(accounts)?;
        self.accounts
            .write()
            .unwrap_or_else(PoisonError::into_inner)
            // One that was added just now stays the last.
            .sort_by_key(|one| place(one.account.number()).unwrap_or(accounts.len()));
        Ok(())
    }

    /// What was asked to be sent is not cut in the middle.
    fn free(&self, held: &Held) -> Result<(), Fault> {
        if held.account.is_acting() {
            return Err(Fault::Busy);
        }
        Ok(())
    }

    async fn turn_on(&self, held: &Held) {
        held.account.set_connecting();
        if let Some(newsroom) = &self.newsroom {
            newsroom.add(held.account.number());
        }
        *held.work.lock().await =
            follow(&held.account, self.newsroom.as_ref(), self.power.as_ref());
    }

    async fn turn_off(&self, held: &Held) {
        self.stop_relinking(held.account.number()).await;
        held.work.lock().await.shutdown().await;
        held.account.set_inactive();
        if let Some(newsroom) = &self.newsroom {
            newsroom.remove(held.account.number());
        }
        if let (Some(power), Some(directory)) = (&self.power, held.account.directory()) {
            power.resumed(directory);
            power.off(directory).await;
        }
    }

    /// Only for a runtime of this machine: on another one, agents go on with the account.
    async fn unlink(&self, account: &Account, is_on: bool) -> Result<(), Fault> {
        let (Some(power), Some(directory)) = (&self.power, account.directory()) else {
            return Err(Fault::NotAllowed);
        };
        let done = power.unlink(directory, account.number()).await;
        if done.is_err() && !is_on {
            // It was turned on only for this.
            power.off(directory).await;
        }
        done
    }

    /// The folder of whatscli-next, which the person had to say. What waited for it goes on.
    pub async fn choose_cli(&self, folder: PathBuf) -> Result<(), Fault> {
        let power = self.power.as_ref().ok_or(Fault::NotAllowed)?;
        power.choose_cli(folder)?;
        for held in self.accounts() {
            let state = held.account.state();
            if state.next == Some(Next::ChooseCli) {
                self.manage(&state.account, Change::TurnOn {}).await?;
            }
        }
        Ok(())
    }

    /// Does one of the owner's actions in one account. It is checked before any socket is
    /// touched, done at most once, and a failure says whether it can have happened.
    pub async fn act(&self, account: &str, request: Value) -> Result<Box<RawValue>, Failed> {
        let command: ActionCommand =
            serde_json::from_value(request).map_err(|_| Failed::unsent(Fault::NotAllowed))?;
        command.check().map_err(Failed::unsent)?;
        let account = self.find(account).map_err(Failed::unsent)?;
        let _acting = account.acts();
        account.act(&command).await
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
        let account = self.find(account).map_err(Failed::unsent)?;
        let _acting = account.acts();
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
        self.accounts().iter().any(|held| held.account.is_acting())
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

    /// Hears of a busy account less often while nobody sees the window.
    pub fn set_visible(&self, visible: bool) {
        if !self.visible.swap(visible, Ordering::Relaxed) && visible {
            for held in self.accounts() {
                held.account.wake.notify_one();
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

    /// What was written and did not go, by the number of each account, as the interface gave it.
    pub fn drafts(&self) -> BTreeMap<String, Value> {
        self.drafts.all()
    }

    /// Keeps what an account has written, in the place of what it had. With `now` it is on the disk
    /// when this returns. Of an account that left the app there is nothing to keep.
    pub fn keep_drafts(&self, account: &str, kept: Option<Value>, now: bool) -> Result<(), Fault> {
        if self.find(account).is_err() {
            return Ok(());
        }
        self.drafts.keep(account, kept, now)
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
        let found = self.find(account)?;
        let kept = self.snoozed.set(account, jids, until, kept::now())?;
        // The number changes, and nothing in the journal says it.
        found.read_now();
        Ok(kept)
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
    /// was just made gets `grace` to reach its runtime, which then finishes it on its own. The
    /// runtimes that the app turned on stop, but those that the person wants to go on, and those
    /// that still do something.
    pub async fn shutdown(&self, grace: Duration) {
        self.drafts.write();
        let _ = timeout(grace, async {
            while self.is_acting() {
                sleep(Duration::from_millis(20)).await;
            }
        })
        .await;
        let mut ends = JoinSet::new();
        if let (Some(power), Some((_, directory))) = (self.power.clone(), self.pending()) {
            ends.spawn(async move { power.off_new(&directory).await });
        }
        for held in self.accounts() {
            let power = self.power.clone();
            self.stop_relinking(held.account.number()).await;
            ends.spawn(async move {
                held.work.lock().await.shutdown().await;
                // The runtime itself finishes what it was asked to do, and the app that opens
                // next still knows that it is its own.
                if let (Some(power), Some(directory)) = (power, held.account.directory())
                    && !held.account.state().keep_running
                    && !held.account.is_acting()
                {
                    power.off(directory).await;
                }
            });
        }
        // What is left is known when the app opens again.
        let _ = timeout(TURN_OFF, ends.join_all()).await;
    }
}

/// Turns on the runtime of an account, when it is of this machine, and follows it.
fn follow(
    account: &Arc<Account>,
    newsroom: Option<&Arc<Newsroom>>,
    power: Option<&Arc<Power>>,
) -> JoinSet<()> {
    let mut work = JoinSet::new();
    if let Some(newsroom) = newsroom {
        // Before the account can connect.
        let beats = account.beats.subscribe();
        let news = news::follow(account.clone(), newsroom.clone(), beats);
        work.spawn(async move { match news.await {} });
    }
    let (account, power) = (account.clone(), power.cloned());
    work.spawn(async move {
        if let Some(power) = power {
            account.turn_on(&power).await;
        }
        match account.run().await {}
    });
    work
}
