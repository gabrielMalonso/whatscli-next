//! The window. It gives the interface three commands over the bridge, and nothing else.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use serde::Serialize;
use serde_json::Value;
use serde_json::value::RawValue;
use tauri::ipc::Channel;
use tauri::{Manager, RunEvent, State, WebviewWindowBuilder};
use whatscli_bridge::{AccountState, Bridge, Event, Options, settings};

/// What the interface hears. `accounts` comes first, with all of them.
#[derive(Clone, Serialize)]
#[serde(untagged)]
enum Message {
    Accounts {
        r#type: &'static str,
        accounts: Vec<AccountState>,
    },
    Event(Event),
}

#[derive(Default)]
struct Listener(Mutex<Option<Channel<Message>>>);

impl Listener {
    fn lock(&self) -> MutexGuard<'_, Option<Channel<Message>>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

struct Shell {
    /// Or why there are no accounts.
    bridge: Result<Bridge, String>,
    listener: Arc<Listener>,
}

#[derive(Serialize)]
struct Failure {
    code: &'static str,
    message: &'static str,
}

/// Replaces the listener of a page that was reloaded.
#[tauri::command]
fn subscribe(shell: State<'_, Shell>, channel: Channel<Message>) -> Result<(), String> {
    let bridge = shell.bridge.as_ref().map_err(Clone::clone)?;
    // Held while sending, so no event is lost between the first states and what follows.
    let mut listener = shell.listener.lock();
    let first = Message::Accounts {
        r#type: "accounts",
        accounts: bridge.states(),
    };
    channel.send(first).map_err(|error| error.to_string())?;
    *listener = Some(channel);
    Ok(())
}

/// Reads from one account. The bridge refuses anything that is not a known read.
#[tauri::command]
async fn call(
    shell: State<'_, Shell>,
    account: String,
    command: Value,
) -> Result<Box<RawValue>, Failure> {
    let fault = match &shell.bridge {
        Ok(bridge) => match bridge.call(&account, command).await {
            Ok(data) => return Ok(data),
            Err(fault) => fault,
        },
        Err(_) => whatscli_bridge::Fault::UnknownAccount,
    };
    Err(Failure {
        code: fault.code(),
        message: fault.message(),
    })
}

#[tauri::command]
fn set_visible(shell: State<'_, Shell>, visible: bool) {
    if let Ok(bridge) = &shell.bridge {
        bridge.set_visible(visible);
    }
}

/// The accounts file, in the app's data directory unless the environment names another.
fn settings_path(app: &tauri::App) -> tauri::Result<PathBuf> {
    match std::env::var_os("WHATSCLI_DESKTOP_SETTINGS") {
        Some(path) => Ok(path.into()),
        None => Ok(app.path().app_data_dir()?.join("accounts.json")),
    }
}

fn setup(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let listener = Arc::new(Listener::default());
    let path = settings_path(app)?;
    let bridge = settings::load(&path)
        .map_err(|error| format!("{error}\n{}", path.display()))
        .map(|accounts| {
            let listener = listener.clone();
            let sink = Arc::new(move |event| {
                if let Some(channel) = &*listener.lock() {
                    // A closed page has nothing to hear.
                    let _ = channel.send(Message::Event(event));
                }
            });
            tauri::async_runtime::block_on(async {
                Bridge::start(accounts, Options::default(), sink)
            })
        });
    app.manage(Shell { bridge, listener });
    let config = &app.config().app.windows[0];
    WebviewWindowBuilder::from_config(app.handle(), config)?
        // The window shows only the app itself, wherever a link points.
        .on_navigation(|url| {
            url.scheme() == "tauri"
                || (tauri::is_dev() && url.as_str().starts_with("http://localhost:1420/"))
        })
        .build()?;
    Ok(())
}

fn main() {
    tauri::Builder::default()
        .setup(setup)
        .invoke_handler(tauri::generate_handler![subscribe, call, set_visible])
        .build(tauri::generate_context!())
        .expect("the window can open")
        .run(|app, event| {
            if let RunEvent::Exit = event
                && let Some(shell) = app.try_state::<Shell>()
                && let Ok(bridge) = &shell.bridge
            {
                tauri::async_runtime::block_on(bridge.shutdown());
            }
        });
}
