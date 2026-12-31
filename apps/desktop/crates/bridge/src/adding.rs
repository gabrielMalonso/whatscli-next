//! Adding an account from the app. One at a time, and in no list until the person names it.

use std::path::PathBuf;
use std::sync::{Arc, MutexGuard, PoisonError};

use serde_json::json;
use tokio::sync::oneshot;

use crate::account::Account;
use crate::pairing::{self, Step};
use crate::power::Power;
use crate::protocol::Fault;
use crate::settings::{self, account_label, phone_digits};
use crate::{Bridge, Event, Held, follow};

/// The account that is being added.
#[derive(Default)]
pub(crate) struct Adding {
    /// Ends the look at the runtime when it is dropped.
    stop: Option<oneshot::Sender<()>>,
    /// The number that WhatsApp confirmed.
    linked: Option<String>,
}

impl Bridge {
    fn adding(&self) -> MutexGuard<'_, Adding> {
        self.adding.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The last account that was not added to its end: its name for the CLI, or its path when it
    /// is not where the CLI keeps names, and its directory.
    pub(crate) fn pending(&self) -> Option<(String, PathBuf)> {
        let place = self.power.as_ref()?.pairing()?;
        let directory = settings::directory_in(&place).ok()?;
        // A crash can come between the accounts file and this one.
        let is_added = |held: &Arc<Held>| held.account.directory() == Some(directory.as_path());
        (!self.accounts().iter().any(is_added)).then_some((place, directory))
    }

    /// The same, or a new one that nothing on this computer uses.
    fn place(&self, power: &Power) -> Result<PathBuf, Fault> {
        if let Some((_, directory)) = self.pending() {
            return Ok(directory);
        }
        for number in 1.. {
            let name = format!("app-{number}");
            let usual = settings::directory_of(&name).map_err(|_| Fault::NotStarted)?;
            let short = settings::short_directory_of(&name).map_err(|_| Fault::NotStarted)?;
            // A name is of one account only, in whichever of the two places it is.
            if [&usual, &short].map(|path| path.symlink_metadata().is_ok()) != [false, false] {
                continue;
            }
            let short = short.to_string_lossy().into_owned();
            for place in [name, short] {
                if let Ok(directory) = settings::directory_in(&place) {
                    power.set_pairing(Some(place))?;
                    return Ok(directory);
                }
            }
            return Err(Fault::HomeTooLong);
        }
        Err(Fault::NotStarted)
    }

    /// Tells the QR and what comes of it, until the phone confirms, or until this is called again
    /// or [`Self::stop_pairing`] is. It also ends, and says so, once the window was hidden for
    /// long, so that a forgotten one does not ask WhatsApp for QRs for hours.
    pub async fn pair(&self, tell: impl Fn(Step)) -> Result<(), Fault> {
        let power = self.power.as_ref().ok_or(Fault::NotAllowed)?;
        let (stop, mut stopped) = oneshot::channel();
        *self.adding() = Adding {
            stop: Some(stop),
            linked: None,
        };
        let watched = (&*self.visible, self.options.pairing_hidden);
        let mut again = true;
        let (directory, number) = loop {
            let directory = self.place(power)?;
            let result = tokio::select! {
                // First, so that nothing is turned on for who gave up.
                biased;
                _ = &mut stopped => return Ok(()),
                result = pairing::follow(power, &directory, watched, &tell) => result,
            };
            match result {
                Ok(Some(number)) => break (directory, number),
                Ok(None) => {
                    *self.adding() = Adding::default();
                    power.off_new(&directory).await;
                    tell(Step::Paused);
                    return Ok(());
                }
                Err(fault) => {
                    let over = fault != Fault::NotPaired || !again;
                    if over {
                        // Then it can be given up, also when the phone has confirmed: the next
                        // try goes on from there.
                        *self.adding() = Adding::default();
                    }
                    power.off_new(&directory).await;
                    if over {
                        return Err(fault);
                    }
                    // The phone took it out before it had a name: its directory is spent.
                    power.set_pairing(None)?;
                    again = false;
                }
            }
        };
        if self.find(&number).is_ok() {
            // The phone would keep a device that nobody uses.
            let gone = power.unlink(&directory, &number).await;
            power.off_new(&directory).await;
            // Only now can it be given up: that would cut the unlinking.
            *self.adding() = Adding::default();
            // When WhatsApp does not say so, the next try comes back here.
            gone?;
            power.set_pairing(None)?;
            tell(Step::AlreadyHere { number });
            return Ok(());
        }
        self.adding().linked = Some(number.clone());
        tell(Step::Linked { number });
        Ok(())
    }

    /// The code to type in the phone with this number.
    pub async fn pairing_code(&self, phone: &str) -> Result<String, Fault> {
        let phone = phone_digits(phone).ok_or(Fault::NotAPhone)?;
        let (_, directory) = self.pending().ok_or(Fault::NotAllowed)?;
        pairing::code(&directory, phone).await
    }

    /// Gives up, and leaves nothing on. False when the phone has confirmed: that account is
    /// linked, and waits for its name. Without a connection it can be left, and the next try goes on
    /// from there.
    pub async fn stop_pairing(&self) -> bool {
        let (Some(power), Some((_, directory))) = (&self.power, self.pending()) else {
            return true;
        };
        let waits = self.adding().stop.is_some();
        if waits && pairing::is_arriving(&directory).await {
            return false;
        }
        *self.adding() = Adding::default();
        // It can be another directory by now.
        if let Some((_, directory)) = self.pending() {
            // It can still be on its way, and nobody waits for that.
            let power = power.clone();
            tokio::spawn(async move { power.off_new(&directory).await });
        }
        true
    }

    /// Puts the account that the phone confirmed in the list, with the name that the person gave.
    pub fn finish_pairing(&self, name: &str) -> Result<(), Fault> {
        let power = self.power.as_ref().ok_or(Fault::NotAllowed)?;
        let name = account_label(name).ok_or(Fault::NotAllowed)?;
        // Held to the end: a second one finds nothing to add.
        let mut adding = self.adding();
        let number = adding.linked.clone().ok_or(Fault::NotAllowed)?;
        let (place, _) = self.pending().ok_or(Fault::NotAllowed)?;
        let field = if settings::is_path(&place) {
            "dataDir"
        } else {
            "account"
        };
        let row = json!({
            "name": name,
            field: place,
            "expectAccount": format!("+{number}"),
            "addedHere": true,
        });
        let settings = settings::account(&row).map_err(|_| Fault::NotAllowed)?;
        self.roster.add(row)?;
        *adding = Adding::default();
        // Not kept, `pending` still knows that this one was added.
        let _ = power.set_pairing(None);
        let account = Arc::new(Account::new(
            settings,
            self.options.clone(),
            self.visible.clone(),
            self.sink.clone(),
        ));
        if let Some(newsroom) = &self.newsroom {
            newsroom.add(account.number());
        }
        // Before it is followed, so that no state of an unknown account comes first.
        (self.sink)(Event::State(account.state()));
        let work = follow(&account, self.newsroom.as_ref(), self.power.as_ref());
        self.accounts
            .write()
            .unwrap_or_else(PoisonError::into_inner)
            .push(Arc::new(Held::new(account, work)));
        Ok(())
    }
}
