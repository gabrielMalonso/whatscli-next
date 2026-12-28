//! Reads several running whatscli-next runtimes at once, one private socket per account.
//! It knows nothing about the window, and never starts, stops or changes a runtime.

mod account;
mod help;
mod private;
mod protocol;
pub mod settings;
mod tunnel;

use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;
use serde_json::value::RawValue;
use tokio::sync::Mutex;
use tokio::task::JoinSet;

use account::Account;
pub use account::{AccountState, Status};
pub use protocol::{Fault, ReadCommand};
use settings::{AccountSettings, Place};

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
    /// Between journal reads while the window is visible, and while it is hidden.
    pub interval: Duration,
    pub hidden_interval: Duration,
    /// Before trying again, doubling up to `max_retry` while ssh cannot connect.
    pub retry: Duration,
    pub max_retry: Duration,
    /// For ssh to connect.
    pub open: Duration,
}

impl Default for Options {
    fn default() -> Self {
        Self {
            ssh: "ssh".into(),
            timeout: Duration::from_secs(8),
            interval: Duration::from_secs(1),
            hidden_interval: Duration::from_secs(10),
            retry: Duration::from_secs(3),
            max_retry: Duration::from_secs(30),
            open: Duration::from_secs(15),
        }
    }
}

pub struct Bridge {
    accounts: Vec<Arc<Account>>,
    visible: Arc<AtomicBool>,
    tasks: Mutex<JoinSet<()>>,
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
            let account = account.clone();
            tasks.spawn(async move { match account.run().await {} });
        }
        Self {
            accounts,
            visible,
            tasks: Mutex::new(tasks),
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
        let account = self
            .accounts
            .iter()
            .find(|other| other.state().account == account)
            .ok_or(Fault::UnknownAccount)?;
        account.call(&command).await
    }

    /// Reads the journals less often while nobody sees the window.
    pub fn set_visible(&self, visible: bool) {
        if !self.visible.swap(visible, Ordering::Relaxed) && visible {
            for account in &self.accounts {
                account.wake.notify_one();
            }
        }
    }

    /// Closes every tunnel. A crash or a kill does the same through the kernel.
    pub async fn shutdown(&self) {
        self.tasks.lock().await.shutdown().await;
    }
}
