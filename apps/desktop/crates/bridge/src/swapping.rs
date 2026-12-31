//! Changes the app for the version that waits, as it opens and before any account is on. What the
//! system does is behind [`Machine`]; the order, and what is left when a step fails, is here.
//!
//! | It stops while                | What the next one to open finds                                  |
//! | ----------------------------- | ---------------------------------------------------------------- |
//! | the new app is made ready     | This version, whole. It says that it did not work                |
//! | the accounts stop             | The same, and the accounts that were on come back                |
//! | the two are exchanged         | One or the other, whole: it is one step of the file system       |
//! | the new one opens             | The new one, which turns the accounts on                         |

use std::io;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::Serialize;
use tokio::time::sleep;

use crate::power::Power;
use crate::updates::{Kept, Shelf, numbers};

/// What the person hears about it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Told {
    /// It goes in with a click, or when the app next opens.
    Ready,
    /// It did not go in, and this version goes on.
    Failed,
}

/// What the app does next.
#[derive(Debug, PartialEq, Eq)]
pub enum Opening {
    GoesOn(Option<Told>),
    /// The new version is the one that is open now.
    Ends,
}

/// Why the new app was not made ready.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Unfit {
    /// The package is not whole, not of who makes the app, or not what it says. It is let go.
    Package,
    /// Anything else, such as a full disk.
    Failed,
}

pub trait Machine {
    /// The processes that run from inside this app, but this one.
    fn running(&self) -> Vec<u64>;
    /// The version that is now where this app was opened from.
    fn on_disk(&self) -> Option<String>;
    /// Puts the new app beside this one, and checks it. Nothing in use changes.
    fn prepare(&self, kept: &Kept, package: &[u8]) -> Result<(), Unfit>;
    /// Puts each of the two in the place of the other, in one step. Twice, it is as before.
    fn exchange(&self) -> io::Result<()>;
    /// Opens the app that is there now.
    fn open(&self) -> io::Result<()>;
    /// Removes what stands beside the app.
    fn clean(&self);
}

/// How long each thing can take.
pub struct Patience {
    /// Another copy of the app that is changing it.
    pub other: Duration,
    /// Who runs from inside the app, when nobody asked for it now.
    pub silent: Duration,
    /// The same after a click, and for the accounts to stop. The runtime gives itself 20 s.
    pub leaving: Duration,
    /// For the new version to begin, and then to say that it goes on.
    pub beginning: Duration,
    pub opening: Duration,
    pub again: Duration,
}

impl Default for Patience {
    fn default() -> Self {
        Self {
            other: Duration::from_secs(60),
            silent: Duration::from_secs(3),
            leaving: Duration::from_secs(25),
            beginning: Duration::from_secs(20),
            opening: Duration::from_secs(60),
            again: Duration::from_millis(50),
        }
    }
}

pub struct Swap<'a, M> {
    pub shelf: &'a Shelf,
    /// This one.
    pub version: &'a str,
    /// The file with what the app turned on.
    pub runtimes: PathBuf,
    /// Without one nothing changes, and the app only says what waits.
    pub machine: Option<&'a M>,
    pub patience: Patience,
}

impl<M: Machine> Swap<'_, M> {
    /// Must end before the app turns any account on.
    pub async fn run(&self) -> Opening {
        let Some(kept) = self.shelf.kept() else {
            return Opening::GoesOn(None);
        };
        if numbers(&kept.version) <= numbers(self.version) {
            // From here on the older version never comes back: this one can now change a database.
            return if kept.version != self.version || self.shelf.cross_line() || self.is_there() {
                Opening::GoesOn(None)
            } else {
                Opening::Ends
            };
        }
        let Some(machine) = self.machine else {
            return Opening::GoesOn(Some(if kept.asked || kept.tried {
                Told::Failed
            } else {
                Told::Ready
            }));
        };
        if kept.tried && !kept.asked {
            return Opening::GoesOn(Some(Told::Failed));
        }
        // To the end of this process, or of this function.
        let Ok(Some(_lock)) = self.shelf.lock(self.patience.other) else {
            return self.later(&kept);
        };
        let on_disk = machine.on_disk();
        if on_disk.as_deref().is_some_and(|one| one != self.version) {
            // Another copy of the app changed it while this one waited.
            return match machine.open() {
                Ok(()) => Opening::Ends,
                Err(_) => Opening::GoesOn(None),
            };
        }
        // It can have failed there.
        match self.shelf.kept() {
            Some(now) if now == kept => self.change(machine, kept).await,
            Some(_) => Opening::GoesOn(Some(Told::Failed)),
            None => Opening::GoesOn(None),
        }
    }

    /// The older version said that it takes its place back. Whether it did is known once it lets go
    /// of the lock: this one can also be here since, brought by hand.
    fn is_there(&self) -> bool {
        let _lock = self.shelf.lock(self.patience.other);
        let on_disk = self.machine.and_then(Machine::on_disk);
        on_disk.is_none_or(|one| one == self.version)
    }

    /// Nothing began, so there is nothing to say, unless the person waits for it.
    fn later(&self, kept: &Kept) -> Opening {
        if !kept.asked {
            return Opening::GoesOn(Some(Told::Ready));
        }
        let kept = Kept {
            asked: false,
            tried: true,
            ..kept.clone()
        };
        let _ = self.shelf.write(&kept);
        Opening::GoesOn(Some(Told::Failed))
    }

    async fn change(&self, machine: &M, kept: Kept) -> Opening {
        let power = Arc::new(Power::open(self.runtimes.clone(), None, None));
        // Another window of the app, or a runtime that someone else turned on with what is in it.
        // Neither is ours to stop, and both would go on with files of another version.
        let limit = if kept.asked {
            self.patience.leaving
        } else {
            self.patience.silent
        };
        let is_ours = |pid: &u64| power.started().iter().any(|(_, own)| own == pid);
        if !self
            .waits(limit, || machine.running().iter().all(is_ours))
            .await
        {
            return self.later(&kept);
        }
        // A crash from here on is found as a version that was tried: the app never goes on trying
        // by itself each time that it opens.
        let trying = Kept {
            asked: false,
            tried: true,
            ..kept.clone()
        };
        if self.shelf.write(&trying).is_err() {
            return self.later(&kept);
        }
        let failed = || {
            machine.clean();
            Opening::GoesOn(Some(Told::Failed))
        };
        let ready = match self.shelf.package(&trying) {
            Ok(package) => machine.prepare(&trying, &package),
            Err(_) => Err(Unfit::Package),
        };
        match ready {
            Ok(()) => {}
            Err(Unfit::Failed) => return failed(),
            Err(Unfit::Package) => {
                machine.clean();
                self.shelf.clear();
                return Opening::GoesOn(kept.asked.then_some(Told::Failed));
            }
        }
        if self.shelf.draw_line().is_err() {
            return failed();
        }

        // Only now does an account stop. Whoever opens next, this version or the new one, turns on
        // what stops here.
        let running = machine.running();
        let started = power.started().into_iter();
        let inside: Vec<_> = started.filter(|(_, pid)| running.contains(pid)).collect();
        let directories = inside.iter().map(|(directory, _)| directory.clone());
        let paused = power.pause(directories.collect()).await;
        // One that does not even answer is not on its way out, so nobody waits for it.
        let is_stuck = power.started().iter().any(|one| inside.contains(one));
        if paused.is_err()
            || is_stuck
            || !self
                .waits(self.patience.leaving, || machine.running().is_empty())
                .await
            || machine.exchange().is_err()
        {
            return failed();
        }
        if self.goes_on(machine).await {
            return Opening::Ends;
        }
        // The new version turned no account on, and no longer can.
        match machine.exchange() {
            Ok(()) => failed(),
            // It is still the one that is there.
            Err(_) => Opening::Ends,
        }
    }

    /// Opens the new version, and says whether it is the one to go on. False only when it ended, or
    /// never began, before it could turn an account on.
    async fn goes_on(&self, machine: &M) -> bool {
        let since = Instant::now();
        let has_opened = machine.open().is_ok();
        let mut began = false;
        while has_opened && since.elapsed() < self.patience.opening {
            if self.shelf.is_crossed() {
                return true;
            }
            let runs = !machine.running().is_empty();
            began |= runs;
            if !runs && (began || since.elapsed() >= self.patience.beginning) {
                break;
            }
            sleep(self.patience.again).await;
        }
        // One that is slow but runs is never taken away.
        (began && !machine.running().is_empty()) || !self.shelf.undo()
    }

    async fn waits(&self, limit: Duration, done: impl Fn() -> bool) -> bool {
        let since = Instant::now();
        while !done() {
            if since.elapsed() >= limit {
                return false;
            }
            sleep(self.patience.again).await;
        }
        true
    }
}

/// Once the accounts are on again: removes the older version, or what a change that failed left.
/// It waits for the copy of the app that made the change to end, so it needs a thread of its own.
pub fn settle(shelf: &Shelf, version: &str, machine: &impl Machine) {
    if shelf.kept().is_none() {
        return;
    }
    let Ok(Some(_lock)) = shelf.lock(Patience::default().other) else {
        return;
    };
    machine.clean();
    let kept = shelf.kept();
    if kept.is_some_and(|kept| numbers(&kept.version) <= numbers(version)) {
        shelf.clear();
    }
}
