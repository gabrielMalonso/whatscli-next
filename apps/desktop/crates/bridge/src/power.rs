//! The runtimes of this computer that the app turns on, and turns off again. It turns off only
//! what it turned on: a runtime of an agent, of a terminal or of a supervisor is never its own, but
//! in the directory that the app chose for an account that is being added.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use tokio::task::JoinSet;
use tokio::time::sleep;

use crate::cli::{Cli, Trouble, script_in, usual_places};
use crate::private::{self, socket_path};
use crate::protocol::{Fault, prepare, read_bytes, send, within};
use crate::saved;

const MAX_BYTES: u64 = 64 * 1024;
/// For a runtime to say how it is, or that it will stop.
const ANSWER: Duration = Duration::from_secs(3);
/// For one that is stopping to be gone, and then another can start.
const STOPPING: Duration = Duration::from_secs(20);
const AGAIN: Duration = Duration::from_millis(200);
/// For one that stopped so that the app could change its version: some minutes in all.
const RESUMES: u32 = 30;
const RESUME_AGAIN: Duration = Duration::from_secs(5);
/// For the runtime to reach WhatsApp before the account is unlinked.
const ONLINE: Duration = Duration::from_secs(40);
/// The runtime itself gives WhatsApp 20 s, and the connection 3 s to end.
const UNLINK: Duration = Duration::from_secs(30);

/// All that the app may ask of a runtime to turn it on and off, apart from what it reads and
/// does in the chats. The interface can reach none of them by name.
#[derive(Serialize)]
#[serde(tag = "command", rename_all = "kebab-case")]
pub(crate) enum PowerCommand<'a> {
    Status,
    Stop,
    Unlink {
        phone: &'a str,
    },
    /// The image itself, and no file. An older runtime ignores `inline`.
    PairQr {
        inline: bool,
    },
    PairCode {
        phone: &'a str,
    },
    /// Links again the account with this number, which the phone took this computer out of.
    Relink {
        phone: &'a str,
        #[serde(skip_serializing_if = "Option::is_none")]
        cancel: Option<bool>,
    },
}

/// A runtime that the app turned on.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Started {
    directory: PathBuf,
    /// Its process.
    pid: u64,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
struct Known {
    /// The folder of whatscli-next, when the person had to say where it is.
    cli: Option<PathBuf>,
    started: Vec<Started>,
    /// The name, for the CLI, of an account that was not added to its end, or the path of its
    /// directory. The next one to be added takes it.
    pairing: Option<String>,
    /// The directories whose runtimes stopped only for the app to change its version. The app that
    /// opens next turns them on again, whichever version it is.
    paused: Vec<PathBuf>,
}

/// How a runtime says it is.
#[derive(Debug, Deserialize)]
pub(crate) struct Told {
    pub ok: bool,
    code: Option<String>,
    pid: Option<u64>,
    connection: Option<String>,
    recovery: Option<Recovery>,
}

#[derive(Debug, Deserialize)]
struct Recovery {
    state: Option<String>,
    reason: Option<String>,
    #[serde(default)]
    attempt: u64,
}

impl Told {
    pub fn is(&self, state: &str) -> bool {
        self.recovery
            .as_ref()
            .is_some_and(|recovery| recovery.state.as_deref() == Some(state))
    }

    pub fn is_open(&self) -> bool {
        self.connection.as_deref() == Some("open")
    }

    /// Whether WhatsApp could not be reached twice in a row. The first time can also be the end of
    /// a connection that had no more QRs to give.
    pub fn is_unreachable(&self) -> bool {
        self.recovery.as_ref().is_some_and(|recovery| {
            recovery.attempt > 1
                && recovery.reason.as_deref() == Some("connection-lost-or-timed-out")
        })
    }

    /// A command that it does not know, from before it existed.
    pub fn is_unknown(&self) -> bool {
        self.code.as_deref() == Some("INVALID_ARGUMENT")
    }

    pub fn is_out(&self) -> bool {
        self.recovery
            .as_ref()
            .is_some_and(|recovery| recovery.reason.as_deref() == Some("logged-out"))
    }
}

pub struct Power {
    path: PathBuf,
    /// The folder with the runtime and the Node.js that came inside the app, if it brings them.
    embedded: Option<PathBuf>,
    /// Where programs are, or `None` for the usual places.
    programs: Option<Vec<PathBuf>>,
    known: Mutex<Known>,
    /// One thing at a time in each directory.
    turns: Mutex<HashMap<PathBuf, Arc<tokio::sync::Mutex<()>>>>,
}

async fn ask(
    directory: &Path,
    command: &PowerCommand<'_>,
    expect: Option<&str>,
    limit: Duration,
) -> Result<Told, Fault> {
    let line = line(directory, command, expect, limit).await?;
    serde_json::from_slice(&line).map_err(|_| Fault::Protocol)
}

/// Asks a runtime of an account that is being added. `None` when it refused.
pub(crate) async fn ask_new<Data: DeserializeOwned>(
    directory: &Path,
    command: &PowerCommand<'_>,
    limit: Duration,
) -> Result<(Told, Option<Data>), Fault> {
    #[derive(Deserialize)]
    struct Answer<Data> {
        data: Data,
    }
    let line = line(directory, command, None, limit).await?;
    let told: Told = serde_json::from_slice(&line).map_err(|_| Fault::Protocol)?;
    if !told.ok {
        return Ok((told, None));
    }
    // What serde says could carry the QR: it is not told.
    let Answer { data } = serde_json::from_slice(&line).map_err(|_| Fault::Protocol)?;
    Ok((told, Some(data)))
}

async fn line(
    directory: &Path,
    command: &PowerCommand<'_>,
    expect: Option<&str>,
    limit: Duration,
) -> Result<Vec<u8>, Fault> {
    let socket = socket_path(directory).map_err(|_| Fault::Unusable)?;
    let work = async {
        let (_, mut stream) = send(prepare(&socket, command, expect).await?).await?;
        read_bytes(&mut stream).await
    };
    within(limit, work).await
}

impl Power {
    /// What cannot be read is let go: then nothing that runs is the app's.
    pub fn open(path: PathBuf, embedded: Option<PathBuf>, programs: Option<Vec<PathBuf>>) -> Self {
        let text = private::read(&path, MAX_BYTES).ok();
        let known = text.and_then(|text| serde_json::from_str(&text).ok());
        Self {
            path,
            embedded,
            programs,
            known: Mutex::new(known.unwrap_or_default()),
            turns: Mutex::default(),
        }
    }

    fn known(&self) -> MutexGuard<'_, Known> {
        self.known.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn change(&self, change: impl FnOnce(&mut Known)) -> Result<(), Fault> {
        let mut known = self.known();
        let mut next = known.clone();
        change(&mut next);
        if next == *known {
            return Ok(());
        }
        // Also when it cannot be written: until the app ends, it is still so.
        *known = next;
        let text = serde_json::to_vec_pretty(&*known).map_err(|_| Fault::NotKept)?;
        saved::write_private(&self.path, &text).map_err(|_| Fault::NotKept)
    }

    fn note(&self, directory: &Path, pid: Option<u64>) {
        // Not written, a crash of the app leaves this one on.
        let _ = self.change(|known| {
            known.started.retain(|one| one.directory != directory);
            known.started.extend(pid.map(|pid| Started {
                directory: directory.to_owned(),
                pid,
            }));
        });
    }

    /// Whether the app turned on the runtime of this directory.
    pub fn owns(&self, directory: &Path) -> bool {
        let known = self.known();
        known.started.iter().any(|one| one.directory == directory)
    }

    fn is_own(&self, directory: &Path, pid: Option<u64>) -> bool {
        let known = self.known();
        let mut started = known.started.iter();
        started.any(|one| one.directory == directory && Some(one.pid) == pid)
    }

    /// The runtimes that the app turned on, as it knows them: the directory and the process.
    pub fn started(&self) -> Vec<(PathBuf, u64)> {
        let known = self.known();
        let started = known.started.iter();
        started
            .map(|one| (one.directory.clone(), one.pid))
            .collect()
    }

    /// Asks these to stop, to turn them on again once the app has changed its version. That they
    /// are to come back is on the disk before the first one hears of it: without that, none does.
    pub async fn pause(self: &Arc<Self>, directories: Vec<PathBuf>) -> Result<(), Fault> {
        self.change(|known| known.paused.clone_from(&directories))?;
        let mut asked = JoinSet::new();
        for directory in directories {
            let power = self.clone();
            asked.spawn(async move { power.off(&directory).await });
        }
        asked.join_all().await;
        Ok(())
    }

    pub fn paused(&self) -> Vec<PathBuf> {
        self.known().paused.clone()
    }

    /// Turns one of those on again. One that took too long to stop can still be on its way out.
    pub async fn resume(self: &Arc<Self>, directory: &Path) {
        for _ in 0..RESUMES {
            // The person can turn the account off meanwhile.
            if !self.paused().iter().any(|one| one == directory) {
                return;
            }
            if self.on(directory).await != Err(Trouble::Failed) {
                break;
            }
            sleep(RESUME_AGAIN).await;
        }
        self.resumed(directory);
    }

    pub fn resumed(&self, directory: &Path) {
        // Not written, it is only turned on once more.
        let _ = self.change(|known| known.paused.retain(|one| one != directory));
    }

    fn turn(&self, directory: &Path) -> Arc<tokio::sync::Mutex<()>> {
        let mut turns = self.turns.lock().unwrap_or_else(PoisonError::into_inner);
        turns.entry(directory.to_owned()).or_default().clone()
    }

    /// The folder where the person says that whatscli-next is.
    pub fn choose_cli(&self, folder: PathBuf) -> Result<(), Fault> {
        script_in(&folder).ok_or(Fault::NotTheCli)?;
        self.change(|known| known.cli = Some(folder))
    }

    /// The account that is being added, by the name that the CLI has for it or by its path.
    pub fn pairing(&self) -> Option<String> {
        self.known().pairing.clone()
    }

    pub fn set_pairing(&self, place: Option<String>) -> Result<(), Fault> {
        self.change(|known| known.pairing = place)
    }

    /// Makes sure that a runtime is on. It goes on to its end also when nobody waits any more,
    /// so that one it turned on is always known.
    pub async fn on(self: &Arc<Self>, directory: &Path) -> Result<(), Trouble> {
        self.start(directory, false).await
    }

    /// The same for the account that is being added, whose directory the CLI makes.
    pub async fn on_new(self: &Arc<Self>, directory: &Path) -> Result<(), Trouble> {
        self.start(directory, true).await
    }

    async fn start(self: &Arc<Self>, directory: &Path, new: bool) -> Result<(), Trouble> {
        let (power, directory) = (self.clone(), directory.to_owned());
        let work = tokio::spawn(async move { power.turn_on(&directory, new).await });
        work.await.unwrap_or(Err(Trouble::Failed))
    }

    async fn turn_on(&self, directory: &Path, new: bool) -> Result<(), Trouble> {
        let turn = self.turn(directory);
        let _turn = turn.lock().await;
        let since = Instant::now();
        loop {
            match ask(directory, &PowerCommand::Status, None, ANSWER).await {
                Ok(told) if told.is("stopping") => {}
                Ok(told) => {
                    let own = new || self.is_own(directory, told.pid);
                    self.note(directory, told.pid.filter(|_| own));
                    return Ok(());
                }
                // One that was stopping closes its socket as it goes.
                Err(Fault::Closed) => {}
                Err(Fault::NotRunning) => break,
                // Something is there: who follows the account says what is wrong with it.
                Err(_) => return Ok(()),
            }
            if since.elapsed() > STOPPING {
                return Err(Trouble::Failed);
            }
            sleep(AGAIN).await;
        }
        self.note(directory, None);
        // `start` would make an empty account, also in a directory that was only mistyped.
        if !new && !directory.join("probe.sqlite").is_file() {
            return Err(Trouble::NoAccount);
        }
        let chosen = self.known().cli.clone();
        let places = self.programs.clone().unwrap_or_else(usual_places);
        let cli = Cli::find(chosen.as_deref(), self.embedded.as_deref(), &places).await?;
        // Without proof that it is the app's, it is not: then it stays on.
        self.note(directory, cli.start(directory).await?);
        Ok(())
    }

    /// Asks a runtime that the app turned on to stop. It then ends by itself, in order.
    pub async fn off(&self, directory: &Path) {
        self.stop(directory, false).await;
    }

    /// The same for the account that is being added. The app chose its directory, so whatever is
    /// on there is its own, also when `start` failed or the app ended before it knew the process.
    pub async fn off_new(&self, directory: &Path) {
        self.stop(directory, true).await;
    }

    async fn stop(&self, directory: &Path, new: bool) {
        let turn = self.turn(directory);
        let _turn = turn.lock().await;
        if !new && !self.owns(directory) {
            return;
        }
        match ask(directory, &PowerCommand::Status, None, ANSWER).await {
            Ok(told) if new || self.is_own(directory, told.pid) => {
                let told = ask(directory, &PowerCommand::Stop, None, ANSWER).await;
                if told.is_ok_and(|told| told.ok) {
                    self.note(directory, None);
                }
            }
            Ok(_) | Err(Fault::NotRunning) => self.note(directory, None),
            // Still the app's: the next time it opens, it can ask again.
            Err(_) => {}
        }
    }

    /// Takes this computer out of the linked devices of the account. Only WhatsApp's word counts.
    pub async fn unlink(self: &Arc<Self>, directory: &Path, number: &str) -> Result<(), Fault> {
        self.on(directory).await.map_err(|_| Fault::NotRunning)?;
        let since = Instant::now();
        loop {
            let told = ask(directory, &PowerCommand::Status, Some(number), ANSWER).await?;
            if !told.ok {
                return Err(match told.code.as_deref() {
                    Some("ACCOUNT_MISMATCH") => Fault::WrongAccount,
                    _ => Fault::NotUnlinked,
                });
            }
            if told.is_out() {
                return Ok(());
            }
            if told.is_open() {
                break;
            }
            if told.is("intervention-required") || since.elapsed() > ONLINE {
                return Err(Fault::NotUnlinked);
            }
            sleep(AGAIN).await;
        }
        let unlink = PowerCommand::Unlink { phone: number };
        match ask(directory, &unlink, Some(number), UNLINK).await {
            Ok(told) if told.ok => Ok(()),
            _ => Err(Fault::NotUnlinked),
        }
    }
}
