//! The runtimes of this computer that the app turns on, and turns off again. It turns off only
//! what it turned on: a runtime of an agent, of a terminal or of a supervisor is never its own.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tokio::time::{sleep, timeout};

use crate::cli::{Cli, Trouble, script_in, usual_places};
use crate::private::{self, socket_path};
use crate::protocol::{Fault, prepare, read_bytes, send};
use crate::saved;

const MAX_BYTES: u64 = 64 * 1024;
/// For a runtime to say how it is, or that it will stop.
const ANSWER: Duration = Duration::from_secs(3);
/// For one that is stopping to be gone, and then another can start.
const STOPPING: Duration = Duration::from_secs(20);
const AGAIN: Duration = Duration::from_millis(200);
/// For the runtime to reach WhatsApp before the account is unlinked.
const ONLINE: Duration = Duration::from_secs(40);
/// The runtime itself gives WhatsApp 20 s, and the connection 3 s to end.
const UNLINK: Duration = Duration::from_secs(30);

/// All that the app may ask of a runtime to turn it on and off, apart from what it reads and
/// does in the chats. The interface can reach none of them by name.
#[derive(Serialize)]
#[serde(tag = "command", rename_all = "lowercase")]
enum PowerCommand<'a> {
    Status,
    Stop,
    Unlink { phone: &'a str },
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
}

/// How a runtime says it is.
#[derive(Debug, Deserialize)]
struct Told {
    ok: bool,
    code: Option<String>,
    pid: Option<u64>,
    connection: Option<String>,
    recovery: Option<Recovery>,
}

#[derive(Debug, Deserialize)]
struct Recovery {
    state: Option<String>,
    reason: Option<String>,
}

impl Told {
    fn is(&self, state: &str) -> bool {
        self.recovery
            .as_ref()
            .is_some_and(|recovery| recovery.state.as_deref() == Some(state))
    }

    fn is_out(&self) -> bool {
        self.recovery
            .as_ref()
            .is_some_and(|recovery| recovery.reason.as_deref() == Some("logged-out"))
    }
}

pub struct Power {
    /// `None` keeps it only while the app runs.
    path: Option<PathBuf>,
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
    let socket = socket_path(directory).map_err(|_| Fault::Unusable)?;
    let work = async {
        let (_, mut stream) = send(prepare(&socket, command, expect).await?).await?;
        let line = read_bytes(&mut stream).await?;
        serde_json::from_slice(&line).map_err(|_| Fault::Protocol)
    };
    timeout(limit, work).await.unwrap_or(Err(Fault::Timeout))
}

impl Power {
    /// What cannot be read is let go: then nothing that runs is the app's.
    pub fn open(path: Option<PathBuf>, programs: Option<Vec<PathBuf>>) -> Self {
        let text = path
            .as_ref()
            .and_then(|path| private::read(path, MAX_BYTES).ok());
        let known = text.and_then(|text| serde_json::from_str(&text).ok());
        Self {
            path,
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
        let Some(path) = &self.path else {
            return Ok(());
        };
        let text = serde_json::to_vec_pretty(&*known).map_err(|_| Fault::NotKept)?;
        saved::write_private(path, &text).map_err(|_| Fault::NotKept)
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

    fn turn(&self, directory: &Path) -> Arc<tokio::sync::Mutex<()>> {
        let mut turns = self.turns.lock().unwrap_or_else(PoisonError::into_inner);
        turns.entry(directory.to_owned()).or_default().clone()
    }

    /// The folder where the person says that whatscli-next is.
    pub fn choose_cli(&self, folder: PathBuf) -> Result<(), Fault> {
        script_in(&folder).ok_or(Fault::NotTheCli)?;
        self.change(|known| known.cli = Some(folder))
    }

    /// Makes sure that a runtime is on. It goes on to its end also when nobody waits any more,
    /// so that one it turned on is always known.
    pub async fn on(self: &Arc<Self>, directory: &Path) -> Result<(), Trouble> {
        let (power, directory) = (self.clone(), directory.to_owned());
        let work = tokio::spawn(async move { power.turn_on(&directory).await });
        work.await.unwrap_or(Err(Trouble::Failed))
    }

    async fn turn_on(&self, directory: &Path) -> Result<(), Trouble> {
        let turn = self.turn(directory);
        let _turn = turn.lock().await;
        let since = Instant::now();
        loop {
            match ask(directory, &PowerCommand::Status, None, ANSWER).await {
                Ok(told) if told.is("stopping") => {}
                Ok(told) => {
                    let own = self.is_own(directory, told.pid);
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
        if !directory.join("probe.sqlite").is_file() {
            return Err(Trouble::NoAccount);
        }
        let chosen = self.known().cli.clone();
        let places = self.programs.clone().unwrap_or_else(usual_places);
        let cli = Cli::find(chosen.as_deref(), &places).await?;
        // Without proof that it is the app's, it is not: then it stays on.
        self.note(directory, cli.start(directory).await?);
        Ok(())
    }

    /// Asks a runtime that the app turned on to stop. It then ends by itself, in order.
    pub async fn off(&self, directory: &Path) {
        let turn = self.turn(directory);
        let _turn = turn.lock().await;
        if !self.owns(directory) {
            return;
        }
        match ask(directory, &PowerCommand::Status, None, ANSWER).await {
            Ok(told) if self.is_own(directory, told.pid) => {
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
            if told.connection.as_deref() == Some("open") {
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
