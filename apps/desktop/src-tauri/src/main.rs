//! The window. It gives the interface the commands listed in `main`, and nothing else.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod accounts;
mod closing;
mod downloads;
mod drafts;
#[cfg(target_os = "macos")]
mod full_screen;
mod look;
#[cfg(target_os = "macos")]
mod notify;
#[cfg(target_os = "macos")]
mod place;
mod spelling;

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use serde_json::value::RawValue;
#[cfg(target_os = "macos")]
use tauri::AppHandle;
use tauri::http::HeaderValue;
use tauri::http::header::{CONTENT_SECURITY_POLICY, CONTENT_TYPE};
use tauri::ipc::{Channel, InvokeBody, JavaScriptChannelId, Request, Response};
use tauri::webview::{PermissionKind, PermissionResponse};
use tauri::{Manager, RunEvent, State, Webview, WebviewWindow, WebviewWindowBuilder, WindowEvent};
use whatscli_bridge::downloads::Downloads;
use whatscli_bridge::transcription::{Transcriber, Untold, Words};
use whatscli_bridge::{
    AccountState, Bridge, Event, Failed, Fault, Lasts, MediaRequest, Mute, Options, Preferences,
    Progress, Sent, Show, Snooze, Until, links, saved, settings,
};
#[cfg(target_os = "macos")]
use whatscli_bridge::{News, NewsSink, Status};

/// How long the end of the app waits for actions on their way, before the tunnels close.
const LAST_ACTIONS: Duration = Duration::from_secs(2);
/// What a script that runs apart from the page may do: load only the app's own, and WASM.
const WORKER_POLICY: HeaderValue =
    HeaderValue::from_static("default-src 'none'; script-src 'self' 'wasm-unsafe-eval'");

/// What the interface hears. `accounts` comes first, with all of them.
#[derive(Clone, Serialize)]
#[serde(untagged)]
enum Message {
    Accounts {
        r#type: &'static str,
        accounts: Vec<AccountState>,
        /// The chats that the owner muted here, in all of them.
        muted: Vec<Mute>,
        /// The chats that the owner snoozed here.
        snoozed: Vec<Snooze>,
    },
    /// The app was asked to end, and stays until it is asked again.
    Closing {
        r#type: &'static str,
        /// Whether something on its way would be lost.
        loses: bool,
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
    /// The page still has something to send, which would be lost.
    waiting: AtomicBool,
    warned: closing::Warned,
    /// A chat whose notification was clicked before there was a page to open it.
    #[cfg(target_os = "macos")]
    clicked: Mutex<Option<Message>>,
    #[cfg(target_os = "macos")]
    notifications: Option<notify::Notifications>,
    #[cfg(target_os = "macos")]
    full_screen: AtomicBool,
    /// The app hides once its window is out of full screen.
    #[cfg(target_os = "macos")]
    hiding: AtomicBool,
    downloads: Downloads,
    transcriber: Arc<Transcriber>,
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

impl From<Untold> for Failure {
    fn from(untold: Untold) -> Self {
        Self {
            code: untold.code(),
            message: untold.message(),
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
        muted: bridge.muted(),
        snoozed: bridge.snoozed(),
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

/// Brings one file of a message, in memory only: its bytes, its type, and one byte with the
/// length of the type. At the end, so a large file is not copied to make room for it.
#[tauri::command]
async fn media(
    shell: State<'_, Shell>,
    account: String,
    ticket: String,
    request: MediaRequest,
    arrived: Channel<usize>,
) -> Result<Response, Failure> {
    let arrived = |bytes| drop(arrived.send(bytes));
    let bridge = shell.bridge()?;
    let media = bridge.media(&account, ticket, request, arrived).await?;
    // A file to save is not for the page.
    let mimetype = media.mimetype.ok_or(Fault::MediaType)?;
    let mut answer = media.bytes;
    answer.extend_from_slice(mimetype.as_bytes());
    answer.push(mimetype.len() as u8);
    Ok(Response::new(answer))
}

/// The type of a file that the person chose and did not send, by the rule of those that come. Its
/// bytes are the body: the first ones, or all of a text.
#[tauri::command]
async fn type_of(request: Request<'_>) -> Result<&'static str, Failure> {
    let show = request.headers().get("show");
    let show: Option<Show> = show.and_then(|show| serde_json::from_slice(show.as_bytes()).ok());
    let (Some(show), InvokeBody::Raw(bytes)) = (show, request.body()) else {
        return Err(Fault::NotAllowed.into());
    };
    Ok(whatscli_bridge::type_of(show, bytes).ok_or(Fault::MediaType)?)
}

/// The interface no longer needs that file.
#[tauri::command]
fn cancel_media(shell: State<'_, Shell>, ticket: &str) {
    if let Ok(bridge) = &shell.bridge {
        bridge.cancel_media(ticket);
    }
}

/// What the person chose in a dialog of the system, or None. The page never learns the path.
async fn ask_system<Answer>(
    window: &WebviewWindow,
    ask: impl FnOnce(rfd::AsyncFileDialog) -> Answer + Send + 'static,
) -> Option<PathBuf>
where
    Answer: Future<Output = Option<rfd::FileHandle>> + Send + 'static,
{
    let (tell, mut told) = tauri::async_runtime::channel(1);
    let owner = window.clone();
    let ask = move || {
        // Only the main thread may open it.
        let dialog = ask(rfd::AsyncFileDialog::new().set_parent(&owner));
        tauri::async_runtime::spawn(async move { tell.send(dialog.await).await });
    };
    window.run_on_main_thread(ask).ok()?;
    Some(told.recv().await??.path().to_owned())
}

/// The words of an audio of a message, from Groq. The audio goes from here straight there: the
/// page only says which message it is, and never sees the key.
#[tauri::command]
async fn transcribe(
    shell: State<'_, Shell>,
    account: String,
    ticket: String,
    request: MediaRequest,
) -> Result<Words, Failure> {
    let transcriber = shell.transcriber.clone();
    transcriber.check_key()?;
    let bridge = shell.bridge()?;
    let media = bridge.media(&account, ticket, request, |_| ()).await?;
    let mimetype = media.mimetype.ok_or(Fault::MediaType)?;
    let ask = move || transcriber.words(&media.bytes, mimetype);
    match tauri::async_runtime::spawn_blocking(ask).await {
        Ok(words) => Ok(words?),
        Err(_) => Err(Untold::Answer.into()),
    }
}

/// Keeps the key of Groq that the person typed, or forgets the one there is. It never goes back
/// to the page.
#[tauri::command]
fn set_groq_key(shell: State<'_, Shell>, key: Option<&str>) -> Result<(), Failure> {
    match key {
        Some(key) => shell.transcriber.keep_key(key)?,
        None => shell.transcriber.forget_key()?,
    }
    Ok(())
}

/// Whether a key of Groq is kept, for the settings: never the key itself.
#[tauri::command]
fn has_groq_key(shell: State<'_, Shell>) -> Result<bool, Failure> {
    Ok(shell.transcriber.has_key()?)
}

/// Mutes a chat for the notifications of this app alone, or unmutes it. Returns every muted one.
#[tauri::command]
fn set_muted(
    shell: State<'_, Shell>,
    account: &str,
    jids: Vec<String>,
    lasts: Option<Lasts>,
) -> Result<Vec<Mute>, Failure> {
    Ok(shell.bridge()?.mute(account, jids, lasts)?)
}

/// What the person chose in the settings of this app.
#[tauri::command]
fn preferences(shell: State<'_, Shell>) -> Result<Preferences, Failure> {
    Ok(shell.bridge()?.preferences())
}

/// Keeps all of it, on this computer. A value that the app does not know is refused.
#[tauri::command]
fn set_preferences(
    window: WebviewWindow,
    shell: State<'_, Shell>,
    preferences: Preferences,
) -> Result<(), Failure> {
    shell.bridge()?.set_preferences(preferences.clone())?;
    look::draw_at(window.as_ref(), preferences.zoom);
    look::dress(&window, &preferences);
    Ok(())
}

/// Takes a chat out of the list of this app alone, or brings it back. Returns every snoozed one.
#[tauri::command]
fn set_snoozed(
    shell: State<'_, Shell>,
    account: &str,
    jids: Vec<String>,
    until: Option<Until>,
) -> Result<Vec<Snooze>, Failure> {
    Ok(shell.bridge()?.snooze(account, jids, until)?)
}

/// Opens a link of a message in the system's browser, because the person clicked on it. The app
/// itself asks the address for nothing.
#[tauri::command]
async fn open_link(address: String) -> Result<(), Failure> {
    let failure = || Failure {
        code: "LINK_FAILED",
        message: "Não foi possível abrir o link.",
    };
    let address = links::checked(&address).ok_or_else(failure)?;
    match tauri::async_runtime::spawn_blocking(move || links::open(&address)).await {
        Ok(Ok(())) => Ok(()),
        _ => Err(failure()),
    }
}

#[derive(Serialize)]
struct ActionFailure {
    code: &'static str,
    message: &'static str,
    sent: Sent,
    reason: Option<&'static str>,
}

impl From<Failed> for ActionFailure {
    fn from(failed: Failed) -> Self {
        Self {
            code: failed.fault.code(),
            message: failed.fault.message(),
            sent: failed.sent,
            reason: failed.reason,
        }
    }
}

/// Does one action in one account, at most once. The bridge refuses anything that is not in
/// its list of actions.
#[tauri::command]
async fn act(
    shell: State<'_, Shell>,
    account: String,
    command: Value,
) -> Result<Box<RawValue>, ActionFailure> {
    match &shell.bridge {
        Ok(bridge) => Ok(bridge.act(&account, command).await?),
        Err(_) => Err(Failed::unsent(Fault::UnknownAccount).into()),
    }
}

/// What comes before the bytes of a file to send.
#[derive(Deserialize)]
struct SendHead {
    account: String,
    ticket: String,
    request: Value,
    progress: String,
}

/// The length of the head, the head, and the file. In one body, because only a whole body
/// arrives as bytes.
fn parts(body: &InvokeBody) -> Option<(SendHead, &[u8])> {
    let InvokeBody::Raw(body) = body else {
        return None;
    };
    let (length, rest) = body.split_first_chunk::<4>()?;
    let (head, file) = rest.split_at_checked(u32::from_be_bytes(*length) as usize)?;
    Some((serde_json::from_slice(head).ok()?, file))
}

/// Sends one file that the person chose, at most once. `cancel_media` with its ticket gives it
/// up until its last byte leaves.
#[tauri::command]
async fn send_media(
    webview: Webview,
    shell: State<'_, Shell>,
    request: Request<'_>,
) -> Result<Box<RawValue>, ActionFailure> {
    let refused = || ActionFailure::from(Failed::unsent(Fault::NotAllowed));
    let (head, file) = parts(request.body()).ok_or_else(refused)?;
    let progress: JavaScriptChannelId = head.progress.parse().map_err(|_| refused())?;
    let progress: Channel<Value> = progress.channel_on(webview);
    let tell = |now| {
        let _ = progress.send(match now {
            Progress::Left(bytes) => bytes.into(),
            Progress::Whole => "whole".into(),
            Progress::Uploaded => "uploaded".into(),
        });
    };
    let bridge = shell.bridge.as_ref();
    let bridge = bridge.map_err(|_| Failed::unsent(Fault::UnknownAccount))?;
    let sent = bridge.send_media(
        &head.account,
        head.ticket,
        head.request,
        file.to_vec(),
        tell,
    );
    Ok(sent.await?)
}

/// What waits its turn in the page is on no socket yet, and closing would lose it unseen.
#[tauri::command]
fn set_waiting(shell: State<'_, Shell>, waiting: bool) {
    shell.waiting.store(waiting, Ordering::Relaxed);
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

#[cfg(target_os = "macos")]
fn show(app: &AppHandle) {
    // The red button hides the whole app, and then its window cannot take the focus.
    let _ = app.show();
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

/// Brings the window forward, also from the Dock, and asks the page to open the chat.
#[cfg(target_os = "macos")]
fn open_clicked(app: &AppHandle, account: &str, jid: &str) {
    show(app);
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
fn news(app: &AppHandle, icon: Badge, notifications: Option<notify::Notifications>) -> NewsSink {
    let app = app.clone();
    Arc::new(move |news| match (news, notifications) {
        (News::Badge(badge), _) => icon.set(&app, badge),
        (News::Show(notice), Some(notifications)) => {
            let shell = app.try_state::<Shell>();
            let bridge = shell.as_ref().and_then(|shell| shell.bridge().ok());
            let accounts = bridge.map(Bridge::states).unwrap_or_default();
            let mut names = accounts.iter().filter(|_| accounts.len() > 1);
            let own = names.find(|one| one.account == notice.account);
            notifications.show(&notice, own.map(|one| one.name.as_str()));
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

/// The runtime and the Node.js inside the app, where `scripts/app-bundle.ts` puts them. The plain
/// executable of `pnpm app` and `pnpm app:build` has none.
fn embedded(app: &tauri::App) -> Option<PathBuf> {
    let folder = app.path().resource_dir().ok()?.join("runtime");
    folder.is_dir().then_some(folder)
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
                #[cfg(target_os = "macos")]
                if let Event::State(state) = &event
                    && state.status == Status::Connected
                    && let Some(notifications) = notifications
                {
                    notifications.ask();
                }
                if let Some(channel) = &*listener.lock() {
                    // A closed page has nothing to hear.
                    let _ = channel.send(Message::Event(event));
                }
            });
            #[cfg(target_os = "macos")]
            let news = Some(news(app.handle(), badge.clone(), notifications));
            #[cfg(not(target_os = "macos"))]
            let news = None;
            let options = Options {
                news,
                // Beside the accounts, each in a file of its own.
                drafts: Some(path.with_file_name("drafts.json")),
                muted: Some(path.with_file_name("muted.json")),
                preferences: Some(path.with_file_name("preferences.json")),
                snoozed: Some(path.with_file_name("snoozed.json")),
                runtimes: Some(path.with_file_name("runtimes.json")),
                accounts: Some(path.clone()),
                embedded: embedded(app),
                ..Options::default()
            };
            tauri::async_runtime::block_on(async { Bridge::start(accounts, options, sink) })
        });
    #[cfg(target_os = "macos")]
    full_screen::on_left({
        let app = app.handle().clone();
        move || {
            let shell = app.try_state::<Shell>();
            if shell.is_some_and(|shell| shell.hiding.swap(false, Ordering::Relaxed)) {
                let _ = app.hide();
            }
        }
    });
    let chosen = bridge
        .as_ref()
        .map_or_else(|_| Preferences::default(), Bridge::preferences);
    app.manage(Shell {
        // Beside the accounts, each in a file of its own.
        downloads: downloads::open(app, path.with_file_name("downloads.json")),
        transcriber: Arc::new(Transcriber::new(path.with_file_name("groq.key"))),
        bridge,
        listener,
        waiting: AtomicBool::new(false),
        warned: closing::Warned::default(),
        #[cfg(target_os = "macos")]
        clicked: Mutex::default(),
        #[cfg(target_os = "macos")]
        notifications,
        #[cfg(target_os = "macos")]
        full_screen: AtomicBool::new(false),
        #[cfg(target_os = "macos")]
        hiding: AtomicBool::new(false),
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
    #[cfg(target_os = "macos")]
    spelling::turn_on();
    // Before anything is drawn, so that nothing flashes or moves.
    let window = window
        .theme(look::window_theme(chosen.theme))
        .background_color(look::window_color(&chosen))
        .initialization_script(look::say_colors(&chosen));
    #[cfg(target_os = "macos")]
    let window = window
        .initialization_script(look::say_buttons(true))
        .initialization_script(look::say_zoom(chosen.zoom));
    let window = window
        // The window shows only the app itself, wherever a link points.
        .on_navigation(|url| {
            url.scheme() == "tauri"
                || (tauri::is_dev() && url.as_str().starts_with("http://localhost:1420/"))
        })
        // Tauri gives a policy only to the page, and a worker takes none from it. PDF.js reads in
        // one what anybody can have sent, so it has no network either.
        .on_web_resource_request(|_, response| {
            let headers = response.headers_mut();
            if headers
                .get(CONTENT_TYPE)
                .is_some_and(|kind| kind.as_bytes().starts_with(b"text/javascript"))
            {
                headers.insert(CONTENT_SECURITY_POLICY, WORKER_POLICY);
            }
        })
        // Without this the web view would give the page the camera too. The system still asks the
        // person for the microphone, where it does so.
        .on_permission_request(|_, kind| match kind {
            PermissionKind::Microphone => PermissionResponse::Allow,
            _ => PermissionResponse::Deny,
        })
        // WebKit's menus can write to the disk.
        .on_download(|_, _| false)
        .build()?;
    #[cfg(target_os = "linux")]
    look::system::on_change({
        let window = window.clone();
        move || {
            let shell = window.try_state::<Shell>();
            if let Some(Ok(bridge)) = shell.as_ref().map(|shell| &shell.bridge) {
                look::dress(&window, &bridge.preferences());
            }
        }
    });
    look::draw_at(window.as_ref(), chosen.zoom);
    #[cfg(target_os = "linux")]
    spelling::turn_on(&window);
    #[cfg(target_os = "macos")]
    badge.apply(app.handle());
    #[cfg(target_os = "macos")]
    closing::quit::ask_first(app.handle())?;
    Ok(())
}

fn main() {
    #[cfg(target_os = "macos")]
    if place::must_move() {
        return;
    }
    tauri::Builder::default()
        .setup(setup)
        .on_window_event(|window, event| {
            if let WindowEvent::Focused(focused) = event
                && let Some(shell) = window.try_state::<Shell>()
                && let Ok(bridge) = &shell.bridge
            {
                bridge.set_focused(*focused);
            }
            if let WindowEvent::ThemeChanged(theme) = event
                && let Some(shell) = window.try_state::<Shell>()
                && let Ok(bridge) = &shell.bridge
                && let Some(page) = window.get_webview_window("main")
            {
                let color = look::color_in(*theme, bridge.preferences().background);
                let _ = page.set_background_color(Some(color));
            }
            // Going in or out of full screen always changes the size.
            #[cfg(target_os = "macos")]
            if let WindowEvent::Resized(_) = event
                && let Some(shell) = window.try_state::<Shell>()
                && let Ok(full) = window.is_fullscreen()
                && shell.full_screen.swap(full, Ordering::Relaxed) != full
                && let Some(page) = window.get_webview_window("main")
            {
                let _ = page.eval(look::say_buttons(!full));
            }
            // As the other apps of a Mac do: the accounts stay on, and the Dock brings it back.
            #[cfg(target_os = "macos")]
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                // Hidden in full screen, it would leave its black space behind.
                if window.is_fullscreen().unwrap_or(false)
                    && let Some(shell) = window.try_state::<Shell>()
                {
                    shell.hiding.store(true, Ordering::Relaxed);
                    let _ = window.set_fullscreen(false);
                } else {
                    let _ = window.app_handle().hide();
                }
                return;
            }
            if let WindowEvent::CloseRequested { api, .. } = event
                && let Some(shell) = window.try_state::<Shell>()
                && !closing::may_end(&shell, closing::Asked::Click)
            {
                api.prevent_close();
            }
        })
        .invoke_handler(tauri::generate_handler![
            subscribe,
            call,
            act,
            accounts::manage_account,
            accounts::arrange_accounts,
            accounts::choose_cli,
            accounts::pair,
            accounts::pairing_code,
            accounts::stop_pairing,
            accounts::finish_pairing,
            accounts::relink,
            accounts::relinking_code,
            accounts::stop_relinking,
            send_media,
            media,
            type_of,
            cancel_media,
            downloads::save_media,
            downloads::downloads_folder,
            downloads::choose_downloads,
            downloads::show_downloads,
            downloads::place_for_several,
            open_link,
            transcribe,
            set_groq_key,
            has_groq_key,
            set_muted,
            drafts::drafts,
            drafts::keep_drafts,
            preferences,
            set_preferences,
            set_snoozed,
            set_visible,
            set_waiting,
            set_open_chat
        ])
        .build(tauri::generate_context!())
        .expect("the window can open")
        .run(|app, event| {
            let RunEvent::Exit = event else {
                return;
            };
            let shell = app.try_state::<Shell>();
            if let Some(shell) = &shell
                && let Ok(bridge) = &shell.bridge
            {
                tauri::async_runtime::block_on(bridge.shutdown(LAST_ACTIONS));
            }
            // Kept to the end of the process.
            std::mem::forget(saved::last_write());
            #[cfg(target_os = "macos")]
            if let Some(notifications) = shell.and_then(|shell| shell.notifications) {
                notifications.withdraw_all();
            }
        });
}
