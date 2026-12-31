//! Linking again, from the app, an account of this computer that the phone took out. The account
//! stays in its place, with its chats, and only its own number can link it.

use std::path::PathBuf;
use std::sync::PoisonError;

use tokio::sync::oneshot;

use crate::pairing::{self, Step};
use crate::protocol::Fault;
use crate::{Bridge, Next};

impl Bridge {
    /// The directory of an account that can be linked again.
    fn out(&self, account: &str) -> Result<PathBuf, Fault> {
        let account = self.find(account)?;
        if account.state().next != Some(Next::Relink) {
            return Err(Fault::NotAllowed);
        }
        Ok(account.directory().ok_or(Fault::NotAllowed)?.to_owned())
    }

    /// Tells the QR and what comes of it, until the phone confirms, or until this is called again
    /// or [`Self::stop_relinking`] is. Given up, or hidden for long, the account is as it was.
    pub async fn relink(&self, account: &str, tell: impl Fn(Step)) -> Result<(), Fault> {
        let held = self.held(account)?;
        let (stop, stopped) = oneshot::channel();
        // Dropped, the one before gives up, and then lets this one begin.
        *held
            .relinking
            .lock()
            .unwrap_or_else(PoisonError::into_inner) = Some(stop);
        let _turn = held.relink_turn.lock().await;
        let directory = self.out(account)?;
        let seen = (&*self.visible, self.options.pairing_hidden);
        let result = tokio::select! {
            biased;
            _ = stopped => {
                pairing::give_up(&directory, account).await;
                return Ok(());
            }
            result = pairing::again(&directory, account, seen, &tell) => result,
        };
        held.account.read_now();
        match result {
            Ok(Some(Step::Linked { .. })) => Ok(()),
            Ok(step) => {
                pairing::give_up(&directory, account).await;
                tell(step.unwrap_or(Step::Paused));
                Ok(())
            }
            Err(fault) => {
                pairing::give_up(&directory, account).await;
                Err(fault)
            }
        }
    }

    /// The code to type in the phone in place of the QR. The number is that of the account.
    pub async fn relinking_code(&self, account: &str) -> Result<String, Fault> {
        pairing::code(&self.out(account)?, account).await
    }

    /// Gives it up, and waits until it is so.
    pub async fn stop_relinking(&self, account: &str) {
        let Ok(held) = self.held(account) else {
            return;
        };
        let stop = held
            .relinking
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .take();
        if stop.is_some() {
            drop(stop);
            let _turn = held.relink_turn.lock().await;
        }
    }
}
