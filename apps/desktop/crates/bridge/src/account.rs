//! One account: its link, its confirmed number and its journal. Nothing here is shared with
//! another account.

use std::collections::HashMap;
use std::convert::Infallible;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use serde::de::IgnoredAny;
use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;
use tokio::sync::{Notify, Semaphore, oneshot, watch};
use tokio::time::{Instant, sleep, timeout};

use crate::action::{ActionCommand, Failed};
use crate::cli::Trouble;
use crate::help::{self, Help, Next};
use crate::journal::Beat;
use crate::media::{Media, MediaRequest, fetch};
use crate::number::account_number;
use crate::power::Power;
use crate::private::socket_path;
use crate::protocol::{
    Answer, Fault, Include, ReadCommand, act, exchange, prepare, prepare_action, within,
};
use crate::settings::{AccountSettings, Detail, Place, RemoteDirectory};
use crate::tunnel::{Tunnel, remote_directory};
use crate::upload::{Offered, Progress, Upload, finish, settled};
use crate::{Event, Options, Sink};

/// Calls of the interface at once, per account. The journal has its own turn, so slow calls
/// never stop it.
const CALLS: usize = 4;
/// Actions at once, per account, so that none waits for the reads.
const ACTIONS: usize = 4;
/// Before asking again a runtime that streams all the files it can.
const MEDIA_BUSY_WAIT: Duration = Duration::from_millis(500);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Status {
    Connecting,
    Connected,
    Offline,
    WrongAccount,
    /// The person turned it off here: nothing is asked of its runtime.
    Inactive,
}

/// What the interface knows about an account.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountState {
    /// The expected number, which identifies the account everywhere in the app.
    pub account: String,
    pub name: String,
    /// The SSH host, or null for a runtime on this machine.
    pub host: Option<String>,
    pub status: Status,
    /// Whether the runtime is connected to WhatsApp; null while that is unknown.
    pub online: Option<bool>,
    pub reason: Option<String>,
    /// For the person to run, never run here.
    pub command: Option<String>,
    /// What the person can ask of the app about it.
    pub next: Option<Next>,
    /// Its runtime goes on when the app ends.
    pub keep_running: bool,
    /// Its runtime, on this machine, was turned on by someone else, who turns it off.
    pub outside: bool,
    /// The app itself made it. Agents can count on any other.
    pub added_here: bool,
}

/// A confirmed runtime. Without one, nothing is asked.
#[derive(Clone, PartialEq, Eq)]
struct Link {
    socket: Arc<Path>,
    /// The account's own, on its machine.
    directory: Arc<str>,
    pid: Option<u64>,
}

/// What the journal answered.
struct Read {
    sequence: u64,
    online: bool,
    out: bool,
    /// Whether the runtime knows how to wait for a change.
    waited: bool,
}

pub struct Account {
    settings: AccountSettings,
    options: Arc<Options>,
    visible: Arc<AtomicBool>,
    sink: Sink,
    current: Mutex<(AccountState, Option<Link>)>,
    /// Why the app could not turn its runtime on.
    trouble: Mutex<Option<Trouble>>,
    /// The app turned its runtime on.
    is_own: AtomicBool,
    /// Actions that wait for their answer.
    acting: AtomicUsize,
    calls: Semaphore,
    actions: Semaphore,
    /// Apart from the actions, so that a text does not wait for a large file. Stickers too.
    uploads: Semaphore,
    /// Also apart: a forward can bring a file and send it up again before it answers.
    forwards: Semaphore,
    /// Ends the current wait, to read the journal now: the window came back, or the link was lost.
    pub wake: Notify,
    /// Every time the journal's position was known, also when it did not move.
    pub beats: watch::Sender<Beat>,
}

impl Account {
    pub fn new(
        settings: AccountSettings,
        options: Arc<Options>,
        visible: Arc<AtomicBool>,
        sink: Sink,
    ) -> Self {
        let state = AccountState {
            account: settings.number.clone(),
            name: settings.name.clone(),
            host: match &settings.place {
                Place::Local(_) => None,
                Place::Remote { host, .. } => Some(host.clone()),
            },
            status: if settings.active {
                Status::Connecting
            } else {
                Status::Inactive
            },
            online: None,
            reason: None,
            command: None,
            next: None,
            keep_running: settings.keep_running,
            outside: false,
            added_here: settings.added_here,
        };
        Self {
            settings,
            options,
            visible,
            sink,
            current: Mutex::new((state, None)),
            trouble: Mutex::default(),
            is_own: AtomicBool::default(),
            acting: AtomicUsize::new(0),
            calls: Semaphore::new(CALLS),
            actions: Semaphore::new(ACTIONS),
            uploads: Semaphore::new(1),
            forwards: Semaphore::new(1),
            wake: Notify::new(),
            beats: watch::Sender::default(),
        }
    }

    fn current(&self) -> MutexGuard<'_, (AccountState, Option<Link>)> {
        self.current.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn state(&self) -> AccountState {
        self.current().0.clone()
    }

    pub fn number(&self) -> &str {
        &self.settings.number
    }

    /// Its data directory, when its runtime is on this machine.
    pub fn directory(&self) -> Option<&Path> {
        match &self.settings.place {
            Place::Local(directory) => Some(directory),
            Place::Remote { .. } => None,
        }
    }

    /// Counts one action until what it returns is dropped.
    pub fn acts(&self) -> Acting<'_> {
        self.acting.fetch_add(1, Ordering::Relaxed);
        Acting(&self.acting)
    }

    pub fn is_acting(&self) -> bool {
        self.acting.load(Ordering::Relaxed) > 0
    }

    pub fn detail(&self) -> Detail {
        self.settings.notifications
    }

    fn link(&self) -> Option<Link> {
        self.current().1.clone()
    }

    fn set(&self, status: Status, online: Option<bool>, help: Option<Help>, link: Option<Link>) {
        let (reason, command, next) = help.map_or((None, None, None), |help| {
            (Some(help.reason), help.command, help.next)
        });
        self.change(|current| {
            current.1 = link;
            current.0 = AccountState {
                status,
                online,
                reason,
                command,
                next,
                ..current.0.clone()
            };
        });
    }

    /// Tells the interface when what it knows is another thing.
    fn change(&self, change: impl FnOnce(&mut (AccountState, Option<Link>))) {
        let state = {
            let mut current = self.current();
            let before = current.0.clone();
            change(&mut current);
            if current.0 == before {
                return;
            }
            current.0.clone()
        };
        (self.sink)(Event::State(state));
    }

    pub fn rename(&self, name: &str) {
        self.change(|(state, _)| name.clone_into(&mut state.name));
    }

    pub fn set_keep_running(&self, keep: bool) {
        self.change(|(state, _)| state.keep_running = keep);
    }

    /// Nothing is asked from here on, and what is asked is refused.
    pub fn set_inactive(&self) {
        self.set(Status::Inactive, None, None, None);
    }

    pub fn set_connecting(&self) {
        self.set(Status::Connecting, None, None, None);
    }

    /// Makes sure that its runtime is on, when it is on this machine.
    pub async fn turn_on(&self, power: &Arc<Power>) {
        let Some(directory) = self.directory() else {
            return;
        };
        let trouble = power.on(directory).await.err();
        *self.trouble() = trouble;
        let is_own = power.owns(directory);
        self.is_own.store(is_own, Ordering::Relaxed);
        self.change(|(state, _)| state.outside = trouble.is_none() && !is_own);
        self.wake.notify_one();
    }

    fn trouble(&self) -> MutexGuard<'_, Option<Trouble>> {
        self.trouble.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Reads the journal at once, for a new beat, instead of waiting for a change.
    pub fn read_now(&self) {
        if self.state().status == Status::Connected {
            self.wake.notify_one();
        }
    }

    /// Between reads of a journal that is not waited for.
    pub fn interval(&self) -> Duration {
        if self.visible.load(Ordering::Relaxed) {
            self.options.interval
        } else {
            self.options.hidden_interval
        }
    }

    fn lose(&self, directory: &str, fault: &Fault) {
        let status = match fault {
            Fault::WrongAccount => Status::WrongAccount,
            Fault::Restarted => Status::Connecting,
            _ => Status::Offline,
        };
        let trouble = *self.trouble();
        let is_own = self.is_own.load(Ordering::Relaxed);
        let help = help::runtime(&self.settings, directory, fault, trouble, is_own);
        self.set(status, None, Some(help), None);
    }

    /// Keeps the account connected for as long as the app runs.
    pub async fn run(&self) -> Infallible {
        match &self.settings.place {
            Place::Local(directory) => {
                // The settings already checked the length.
                let socket = socket_path(directory).unwrap_or_default();
                self.serve(&socket, &directory.to_string_lossy()).await
            }
            Place::Remote { host, directory } => self.keep_tunnel(host, directory).await,
        }
    }

    async fn keep_tunnel(&self, host: &str, directory: &RemoteDirectory) -> Infallible {
        let mut found = None;
        let mut retry = self.options.retry;
        loop {
            let reason = match self.open_tunnel(host, directory, &mut found).await {
                Ok((mut tunnel, remote)) => {
                    retry = self.options.retry;
                    let socket = tunnel.socket().to_owned();
                    tokio::select! {
                        reason = tunnel.ended(host) => reason,
                        never = self.serve(&socket, &remote) => match never {},
                    }
                }
                Err(reason) => reason,
            };
            self.set(Status::Offline, None, Some(help::ssh(host, reason)), None);
            self.wait(retry).await;
            retry = (retry * 2).min(self.options.max_retry);
        }
    }

    async fn open_tunnel(
        &self,
        host: &str,
        directory: &RemoteDirectory,
        found: &mut Option<String>,
    ) -> Result<(Tunnel, String), String> {
        let Options { ssh, open, .. } = &*self.options;
        let remote = match found {
            Some(remote) => remote,
            None => found.insert(remote_directory(ssh, host, directory, *open).await?),
        };
        let tunnel = Tunnel::open(ssh, host, remote, *open).await?;
        Ok((tunnel, remote.clone()))
    }

    /// Confirms the account and watches its journal, again after every loss.
    async fn serve(&self, socket: &Path, directory: &str) -> Infallible {
        let socket: Arc<Path> = socket.into();
        let directory: Arc<str> = directory.into();
        loop {
            let (fault, wait) = match self.confirm(&socket, &directory).await {
                Ok(sequence) => match self.watch(sequence).await {
                    // It answered a moment ago, so confirm the new process at once.
                    Fault::Restarted => (Fault::Restarted, Duration::ZERO),
                    fault => (fault, self.options.retry),
                },
                Err(fault) => (fault, self.options.retry),
            };
            self.lose(&directory, &fault);
            self.wait(if fault == Fault::WrongAccount {
                self.options.max_retry
            } else {
                wait
            })
            .await;
        }
    }

    /// Allows other commands only after `status` named the expected account. Returns the
    /// journal position from before the interface reads anything, so no change is missed.
    async fn confirm(&self, socket: &Arc<Path>, directory: &Arc<str>) -> Result<u64, Fault> {
        let answer = self.ask(socket, &ReadCommand::Status {}, None).await?;
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Linked {
            account_jid: Option<String>,
            has_linked_credentials: Option<bool>,
        }
        let linked: Linked =
            serde_json::from_str(answer.data.get()).map_err(|_| Fault::Protocol)?;
        // While a pairing code waits, the number is already there but nothing is linked.
        if linked.has_linked_credentials == Some(false) {
            return Err(Fault::NotPaired);
        }
        let jid = linked.account_jid.ok_or(Fault::NotPaired)?;
        if account_number(&jid) != Some(&self.settings.number) {
            return Err(Fault::WrongAccount);
        }
        self.check_version(socket).await?;
        let link = Link {
            socket: socket.clone(),
            directory: directory.clone(),
            pid: answer.pid,
        };
        let Read {
            sequence,
            online,
            out,
            ..
        } = self.journal(&link, 0, None).await?;
        let help = self.out(&link, out).await?;
        self.set(Status::Connected, Some(online), help, Some(link));
        self.beats.send_replace(Beat::now(sequence));
        Ok(sequence)
    }

    /// Tells a runtime too old for the app. It ignores options it does not know, and `include`
    /// came after `expectAccount` and `tail` (whatscli-next #56), so a row without its fields
    /// proves it. With no chat stored, it cannot be told.
    async fn check_version(&self, socket: &Path) -> Result<(), Fault> {
        let command = ReadCommand::Chats {
            limit: 1,
            offset: 0,
            include: vec![Include::Contact, Include::LastMessage],
            unread: None,
            archived: None,
            with_messages: None,
            pinned: None,
        };
        let answer = self
            .ask(socket, &command, Some(&self.settings.number))
            .await
            .map_err(|fault| match fault {
                // The request is right, so this runtime does not know it.
                Fault::Refused("INVALID_ARGUMENT") => Fault::Outdated,
                fault => fault,
            })?;
        let rows: Vec<HashMap<String, IgnoredAny>> =
            serde_json::from_str(answer.data.get()).map_err(|_| Fault::Protocol)?;
        let known =
            |row: &HashMap<_, _>| row.contains_key("contact") && row.contains_key("lastMessage");
        if rows.iter().all(known) {
            Ok(())
        } else {
            Err(Fault::Outdated)
        }
    }

    /// Asks to be answered when the journal moves, again and again, until the link is lost. A
    /// runtime that cannot wait, or not now, is read at intervals.
    async fn watch(&self, mut known: u64) -> Fault {
        let options = &*self.options;
        let mut pause = options.rest;
        let mut is_moving = false;
        let mut at_once = false;
        // `None` for a runtime that does not know how. A newer one is another process.
        let mut waits_from = Some(Instant::now());
        loop {
            at_once |= self.wait(pause).await;
            // A call found out first that this is no longer the confirmed runtime.
            let Some(link) = self.link() else {
                return if self.state().status == Status::WrongAccount {
                    Fault::WrongAccount
                } else {
                    Fault::Restarted
                };
            };
            let can_wait = waits_from.is_some_and(|from| Instant::now() >= from);
            let wait = if at_once || !can_wait {
                None
            } else if self.visible.load(Ordering::Relaxed) {
                Some(options.wait)
            } else {
                Some(options.hidden_wait)
            };
            at_once = false;
            pause = Duration::ZERO;
            let asked = Beat::now(known);
            let read = tokio::select! {
                read = self.journal(&link, known, wait) => read,
                () = self.wake.notified(), if wait.is_some() => {
                    at_once = true;
                    continue;
                }
            };
            let read = match read {
                Ok(read) => read,
                Err(Fault::TooManyWaits) => {
                    waits_from = Some(Instant::now() + options.max_retry);
                    continue;
                }
                Err(fault) => return fault,
            };
            let beat = Beat::now(read.sequence);
            // The computer slept, and this is from before: a beat says what is known now.
            if wait.is_some_and(|wait| asked.is_older(beat, wait + options.timeout)) {
                at_once = true;
                continue;
            }
            let help = match self.out(&link, read.out).await {
                Ok(help) => help,
                Err(fault) => return fault,
            };
            if self.link().as_ref() == Some(&link) {
                self.set(Status::Connected, Some(read.online), help, Some(link));
                self.beats.send_replace(beat);
            }
            let moved = read.sequence != known;
            if moved {
                known = read.sequence;
                (self.sink)(Event::Changed {
                    account: self.settings.number.clone(),
                });
            }
            if wait.is_some() && !read.waited {
                waits_from = None;
            }
            // Hidden, only the first change after a quiet time, and what came right after it, are
            // told at once: a busy account wakes the computer no more than at intervals.
            let is_busy = moved && is_moving && !self.visible.load(Ordering::Relaxed);
            pause = if !can_wait || waits_from.is_none() || is_busy {
                self.interval()
            } else {
                options.rest
            };
            is_moving = moved;
        }
    }

    /// Whether the phone can link this computer again, once WhatsApp took it out. Only of an account
    /// of this machine, and only when the runtime heard it from WhatsApp itself.
    async fn out(&self, link: &Link, out: bool) -> Result<Option<Help>, Fault> {
        if !out || self.directory().is_none() {
            return Ok(None);
        }
        let number = Some(self.number());
        let answer = self
            .ask(&link.socket, &ReadCommand::Status {}, number)
            .await?;
        let status: HashMap<String, Box<RawValue>> =
            serde_json::from_str(answer.data.get()).map_err(|_| Fault::Protocol)?;
        match status.get("relink") {
            Some(relink) if relink.get() == "null" => Ok(None),
            // From before it could. One of the app's own only has to be turned on again.
            None if self.is_own.load(Ordering::Relaxed) => Err(Fault::Outdated),
            _ => Ok(Some(help::out())),
        }
    }

    /// Reads the journal's position or, with `wait`, hears of the first change after `known`, for
    /// up to that long.
    async fn journal(
        &self,
        link: &Link,
        known: u64,
        wait: Option<Duration>,
    ) -> Result<Read, Fault> {
        #[derive(Deserialize)]
        struct Entry {
            sequence: u64,
        }
        let after = if wait.is_some() { known } else { 0 };
        let command = ReadCommand::Events {
            after,
            tail: Some(1),
            kind: None,
            wait_ms: wait.map(|wait| wait.as_millis() as u64),
        };
        let limit = self.options.timeout + wait.unwrap_or_default();
        let answer = exchange(&link.socket, &command, Some(&self.settings.number));
        let answer = within(limit, answer).await?;
        if answer.pid != link.pid {
            return Err(Fault::Restarted);
        }
        let entries: Vec<Entry> =
            serde_json::from_str(answer.data.get()).map_err(|_| Fault::Protocol)?;
        Ok(Read {
            sequence: entries.last().map_or(after, |entry| entry.sequence),
            online: answer.online,
            out: answer.out,
            waited: answer.waited,
        })
    }

    async fn ask(
        &self,
        socket: &Path,
        command: &ReadCommand,
        expect: Option<&str>,
    ) -> Result<Answer, Fault> {
        within(self.options.timeout, exchange(socket, command, expect)).await
    }

    /// One read for the interface. The time limit includes the wait for a turn.
    pub async fn call(&self, command: &ReadCommand) -> Result<Box<RawValue>, Fault> {
        // The runtime may have to bring all the contacts first, which holds nothing else here.
        let slow = matches!(command, ReadCommand::SavedContact { .. });
        let work = async {
            let _turn = if slow {
                None
            } else {
                Some(self.calls.acquire().await)
            };
            let link = self.link().ok_or(Fault::NotConnected)?;
            let answer = exchange(&link.socket, command, Some(&self.settings.number)).await;
            let fault = match answer {
                Ok(answer) if answer.pid == link.pid => return Ok(answer.data),
                Ok(_) => Fault::Restarted,
                Err(fault) => fault,
            };
            self.doubt(&link, &fault);
            Err(fault)
        };
        let limit = if slow {
            self.options.action_timeout
        } else {
            self.options.timeout
        };
        within(limit, work).await
    }

    /// One file for the interface, which decides how many come at once.
    pub async fn media(
        &self,
        request: &MediaRequest,
        arrived: impl Fn(usize),
    ) -> Result<Media, Fault> {
        loop {
            let link = self.link().ok_or(Fault::NotConnected)?;
            let result = fetch(
                &link.socket,
                request,
                &self.settings.number,
                link.pid,
                self.options.media_wait,
                &arrived,
            )
            .await;
            match &result {
                // Other files, or one just cancelled, hold every place there.
                Err(Fault::MediaBusy) => sleep(MEDIA_BUSY_WAIT).await,
                Err(fault) => {
                    self.doubt(&link, fault);
                    return result;
                }
                Ok(_) => return result,
            }
        }
    }

    /// Another process or account answered: nothing more is asked until it is confirmed again.
    fn doubt(&self, link: &Link, fault: &Fault) {
        if matches!(fault, Fault::Restarted | Fault::WrongAccount)
            && self.link().as_ref() == Some(link)
        {
            self.lose(&link.directory, fault);
            self.wake.notify_one();
        }
    }

    /// Does one thing, once. Nothing is tried again, also when the link is lost midway.
    pub async fn act(&self, command: &ActionCommand) -> Result<Box<RawValue>, Failed> {
        if let ActionCommand::Forward { .. } = command {
            return self
                .carry(command, &self.forwards, Fault::ForwardOutdated)
                .await;
        }
        if let ActionCommand::SendSticker { .. } = command {
            return self
                .carry(command, &self.uploads, Fault::StickersOutdated)
                .await;
        }
        let before = async {
            let turn = self.actions.acquire().await;
            let link = self.link().ok_or(Fault::NotConnected)?;
            let ready = prepare_action(&link.socket, command, &self.settings.number).await?;
            Ok((turn, link, ready))
        };
        let (_turn, link, ready) = within(self.options.timeout, before)
            .await
            .map_err(Failed::unsent)?;
        let answer = timeout(self.options.action_timeout, act(ready))
            .await
            .unwrap_or(Err(Failed::unknown(Fault::Timeout)));
        let answer = answer.and_then(settled).map_err(|failed| {
            if command.mentions() && is_unknown(&failed) {
                Failed::unsent(Fault::MentionsOutdated)
            } else {
                failed
            }
        });
        self.told(&link, answer)
    }

    /// Asks once for what sends a file that the runtime has, after the ones asked before it.
    /// `outdated` is for a runtime that does not know the command.
    async fn carry(
        &self,
        command: &ActionCommand,
        turns: &Semaphore,
        outdated: Fault,
    ) -> Result<Box<RawValue>, Failed> {
        let _turn = turns.acquire().await;
        loop {
            let link = self
                .link()
                .ok_or_else(|| Failed::unsent(Fault::NotConnected))?;
            let ready = prepare_action(&link.socket, command, &self.settings.number);
            let ready = within(self.options.timeout, ready)
                .await
                .map_err(Failed::unsent)?;
            let answer = timeout(self.options.upload_wait, act(ready))
                .await
                .unwrap_or(Err(Failed::unknown(Fault::Timeout)));
            match answer.and_then(settled) {
                // A file is on its way there. The runtime recorded nothing of this one.
                Err(failed) if failed.reason == Some("too-many-uploads") => {
                    sleep(MEDIA_BUSY_WAIT).await;
                }
                Err(failed) if is_unknown(&failed) => return Err(Failed::unsent(outdated)),
                answer => return self.told(&link, answer),
            }
        }
    }

    fn told(&self, link: &Link, answer: Result<Answer, Failed>) -> Result<Box<RawValue>, Failed> {
        match answer {
            Ok(answer) => {
                // The runtime checked the account itself, so what it did is done.
                if answer.pid != link.pid {
                    self.doubt(link, &Fault::Restarted);
                }
                Ok(answer.data)
            }
            Err(failed) => {
                self.doubt(link, &failed.fault);
                Err(failed)
            }
        }
    }

    /// Sends one file, once, after the ones asked before it. Until its last byte `stopped`
    /// cancels it, which proves that nothing was sent.
    pub async fn send_media(
        &self,
        upload: &Upload,
        stopped: oneshot::Receiver<()>,
        tell: impl Fn(Progress),
    ) -> Result<Box<RawValue>, Failed> {
        let offer = async {
            let turn = self.uploads.acquire().await;
            loop {
                let link = self
                    .link()
                    .ok_or_else(|| Failed::unsent(Fault::NotConnected))?;
                let command = upload.command();
                let ready = prepare(&link.socket, &command, Some(&self.settings.number));
                let ready = within(self.options.timeout, ready)
                    .await
                    .map_err(Failed::unsent)?;
                match upload.offer(ready, self.options.media_wait, &tell).await {
                    // Another client of the runtime is sending. It took nothing of this one.
                    Err(failed) if failed.reason == Some("too-many-uploads") => {
                        sleep(MEDIA_BUSY_WAIT).await;
                    }
                    Err(failed) => {
                        self.doubt(&link, &failed.fault);
                        return Err(failed);
                    }
                    Ok(offered) => return Ok((turn, link, offered)),
                }
            }
        };
        let (_turn, link, offered) = tokio::select! {
            offered = offer => offered?,
            _ = stopped => return Err(Failed::unsent(Fault::Cancelled)),
        };
        let answer = match offered {
            Offered::Known(answer) => Ok(answer),
            Offered::Held(stream, id) => finish(stream, &id, self.options.upload_wait, &tell).await,
        };
        self.told(&link, answer)
    }

    /// Whether it was woken before the end.
    async fn wait(&self, time: Duration) -> bool {
        timeout(time, self.wake.notified()).await.is_ok()
    }
}

/// Counts one action until it ends, however it ends.
pub struct Acting<'a>(&'a AtomicUsize);

impl Drop for Acting<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::Relaxed);
    }
}

/// The request is right, so a runtime that calls it wrong does not know it yet.
fn is_unknown(failed: &Failed) -> bool {
    failed.fault == Fault::Refused("INVALID_ARGUMENT") && failed.reason.is_none()
}
