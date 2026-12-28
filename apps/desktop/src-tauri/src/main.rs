//! The window. It gives the interface seven commands over the bridge, and nothing else.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(target_os = "macos")]
mod notify;

#[cfg(target_os = "macos")]
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::Value;
use serde_json::value::RawValue;
#[cfg(target_os = "macos")]
use tauri::AppHandle;
use tauri::ipc::{Channel, Response};
use tauri::{Manager, RunEvent, State, WebviewWindowBuilder, WindowEvent};
use whatscli_bridge::{
    AccountState, Bridge, Event, Failed, Fault, MediaRequest, Options, Sent, settings,
};
#[cfg(target_os = "macos")]
use whatscli_bridge::{News, NewsSink};

/// How long the end of the app waits for actions on their way, before the tunnels close.
const LAST_ACTIONS: Duration = Duration::from_secs(2);
/// How long a second request to close counts as the answer to the notice.
const WARNED: Duration = Duration::from_secs(10);

/// What the interface hears. `accounts` comes first, with all of them.
#[derive(Clone, Serialize)]
#[serde(untagged)]
enum Message {
    Accounts {
        r#type: &'static str,
        accounts: Vec<AccountState>,
    },
    /// The window was asked to close while an action is on its way.
    Closing {
        r#type: &'static str,
    },
    /// The notification of a chat was clicked.
    #[cfg(target_os = "macos")]
    Open {
        r#type: &'static str,
        account: String,
        jid: String,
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
    /// When the person heard that closing now means not seeing how an action ends.
    warned: Mutex<Option<Instant>>,
    /// A chat whose notification was clicked before there was a page to open it.
    #[cfg(target_os = "macos")]
    clicked: Mutex<Option<Message>>,
    #[cfg(target_os = "macos")]
    notifications: Option<notify::Notifications>,
}

#[derive(Serialize)]
struct Failure {
    code: &'static str,
    message: &'static str,
}

impl From<Fault> for Failure {
    fn from(fault: Fault) -> Self {
        Self {
            code: fault.code(),
            message: fault.message(),
        }
    }
}

impl Shell {
    fn bridge(&self) -> Result<&Bridge, Failure> {
        let bridge = self.bridge.as_ref();
        bridge.map_err(|_| Fault::UnknownAccount.into())
    }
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
    // A new page has nothing open.
    bridge.set_open_chat(None);
    #[cfg(target_os = "macos")]
    if let Some(clicked) = shell
        .clicked
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .take()
    {
        let _ = channel.send(clicked);
    }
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
    Ok(shell.bridge()?.call(&account, command).await?)
}

/// Brings one file of a message, in memory only: its type, a zero byte, and its bytes.
#[tauri::command]
async fn media(
    shell: State<'_, Shell>,
    account: String,
    ticket: String,
    request: MediaRequest,
) -> Result<Response, Failure> {
    let media = shell.bridge()?.media(&account, ticket, request).await?;
    let mut answer = Vec::with_capacity(media.mimetype.len() + 1 + media.bytes.len());
    answer.extend_from_slice(media.mimetype.as_bytes());
    answer.push(0);
    answer.extend_from_slice(&media.bytes);
    Ok(Response::new(answer))
}

/// The interface no longer needs that file.
#[tauri::command]
fn cancel_media(shell: State<'_, Shell>, ticket: &str) {
    if let Ok(bridge) = &shell.bridge {
        bridge.cancel_media(ticket);
    }
}

#[derive(Serialize)]
struct ActionFailure {
    code: &'static str,
    message: &'static str,
    sent: Sent,
    reason: Option<&'static str>,
}

/// Does one action in one account, at most once. The bridge refuses anything that is not in
/// its list of actions.
#[tauri::command]
async fn act(
    shell: State<'_, Shell>,
    account: String,
    command: Value,
) -> Result<Box<RawValue>, ActionFailure> {
    let result = match &shell.bridge {
        Ok(bridge) => bridge.act(&account, command).await,
        Err(_) => Err(Failed::unsent(Fault::UnknownAccount)),
    };
    result.map_err(|failed| ActionFailure {
        code: failed.fault.code(),
        message: failed.fault.message(),
        sent: failed.sent,
        reason: failed.reason,
    })
}

#[tauri::command]
fn set_visible(shell: State<'_, Shell>, visible: bool) {
    if let Ok(bridge) = &shell.bridge {
        bridge.set_visible(visible);
    }
}

/// The chat on screen, which needs no notification while the window has the keyboard.
#[tauri::command]
fn set_open_chat(shell: State<'_, Shell>, open: Option<(String, String)>) {
    if let Ok(bridge) = &shell.bridge {
        bridge.set_open_chat(open);
    }
}

/// Brings the window forward, also from the Dock, and asks the page to open the chat.
#[cfg(target_os = "macos")]
fn open_clicked(app: &AppHandle, account: &str, jid: &str) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
    let Some(shell) = app.try_state::<Shell>() else {
        return;
    };
    let open = Message::Open {
        r#type: "open",
        account: account.to_owned(),
        jid: jid.to_owned(),
    };
    // Held until the click is kept, so a page that subscribes meanwhile finds it.
    let listener = shell.listener.lock();
    let sent = listener
        .as_ref()
        .is_some_and(|channel| channel.send(open.clone()).is_ok());
    if !sent {
        *shell.clicked.lock().unwrap_or_else(PoisonError::into_inner) = Some(open);
    }
}

/// The number for the icon, also while there is no window to set it through.
#[cfg(target_os = "macos")]
#[derive(Clone, Default)]
struct Badge(Arc<Mutex<Option<String>>>);

#[cfg(target_os = "macos")]
impl Badge {
    fn set(&self, app: &AppHandle, badge: Option<String>) {
        *self.0.lock().unwrap_or_else(PoisonError::into_inner) = badge;
        self.apply(app);
    }

    fn apply(&self, app: &AppHandle) {
        // Held meanwhile, so an older number never comes last.
        let badge = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.set_badge_label(badge.clone());
        }
    }
}

/// Hands the news to the system. Only macOS for now.
#[cfg(target_os = "macos")]
fn news(
    app: &AppHandle,
    icon: Badge,
    notifications: Option<notify::Notifications>,
    names: HashMap<String, String>,
) -> NewsSink {
    let app = app.clone();
    Arc::new(move |news| match (news, notifications) {
        (News::Badge(badge), _) => icon.set(&app, badge),
        (News::Show(notice), Some(notifications)) => {
            let name = names.get(&notice.account).filter(|_| names.len() > 1);
            notifications.show(&notice, name.map(String::as_str));
        }
        (News::Withdraw { account, chat }, Some(notifications)) => {
            notifications.withdraw(&account, &chat);
        }
        (_, None) => {}
    })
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
    #[cfg(target_os = "macos")]
    let badge = Badge::default();
    #[cfg(target_os = "macos")]
    let notifications = {
        let app = app.handle().clone();
        notify::Notifications::start(move |account, jid| {
            let (handle, account, jid) = (app.clone(), account.to_owned(), jid.to_owned());
            let _ = app.run_on_main_thread(move || open_clicked(&handle, &account, &jid));
        })
    };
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
            #[cfg(target_os = "macos")]
            let news = {
                let names = accounts
                    .iter()
                    .map(|one| (one.number.clone(), one.name.clone()));
                Some(news(
                    app.handle(),
                    badge.clone(),
                    notifications,
                    names.collect(),
                ))
            };
            #[cfg(not(target_os = "macos"))]
            let news = None;
            let options = Options {
                news,
                ..Options::default()
            };
            tauri::async_runtime::block_on(async { Bridge::start(accounts, options, sink) })
        });
    app.manage(Shell {
        bridge,
        listener,
        warned: Mutex::default(),
        #[cfg(target_os = "macos")]
        clicked: Mutex::default(),
        #[cfg(target_os = "macos")]
        notifications,
    });
    let config = &app.config().app.windows[0];
    let window = WebviewWindowBuilder::from_config(app.handle(), config)?;
    // WebKitGTK gives no WebDriver to a private window, so the end-to-end tests ask for a normal
    // one, with the variable that Tauri itself reads to allow WebDriver. Only on Linux, where
    // they run: elsewhere the window is always private.
    #[cfg(target_os = "linux")]
    let window = if std::env::var_os("TAURI_WEBVIEW_AUTOMATION").is_some_and(|on| on == "true") {
        window.incognito(false)
    } else {
        window
    };
    window
        // The window shows only the app itself, wherever a link points.
        .on_navigation(|url| {
            url.scheme() == "tauri"
                || (tauri::is_dev() && url.as_str().starts_with("http://localhost:1420/"))
        })
        .build()?;
    #[cfg(target_os = "macos")]
    badge.apply(app.handle());
    Ok(())
}

/// Holds the first request to close while an action is on its way, so its end is seen. The
/// runtime finishes what it was asked to do also without the app.
fn may_close(shell: &Shell) -> bool {
    let acting = shell.bridge.as_ref().is_ok_and(Bridge::is_acting);
    let mut warned = shell.warned.lock().unwrap_or_else(PoisonError::into_inner);
    if !acting || warned.is_some_and(|at| at.elapsed() < WARNED) {
        return true;
    }
    *warned = Some(Instant::now());
    let listener = shell.listener.lock();
    // Without a page to say it, closing must still work.
    listener.as_ref().is_none_or(|channel| {
        channel
            .send(Message::Closing { r#type: "closing" })
            .is_err()
    })
}

fn main() {
    tauri::Builder::default()
        .setup(setup)
        .on_window_event(|window, event| {
            if let WindowEvent::Focused(focused) = event
                && let Some(shell) = window.try_state::<Shell>()
                && let Ok(bridge) = &shell.bridge
            {
                bridge.set_focused(*focused);
            }
            if let WindowEvent::CloseRequested { api, .. } = event
                && let Some(shell) = window.try_state::<Shell>()
                && !may_close(&shell)
            {
                api.prevent_close();
            }
        })
        .invoke_handler(tauri::generate_handler![
            subscribe,
            call,
            act,
            media,
            cancel_media,
            set_visible,
            set_open_chat
        ])
        .build(tauri::generate_context!())
        .expect("the window can open")
        .run(|app, event| {
            if let RunEvent::Exit = event
                && let Some(shell) = app.try_state::<Shell>()
            {
                if let Ok(bridge) = &shell.bridge {
                    tauri::async_runtime::block_on(bridge.shutdown(LAST_ACTIONS));
                }
                #[cfg(target_os = "macos")]
                if let Some(notifications) = shell.notifications {
                    notifications.withdraw_all();
                }
            }
        });
}
