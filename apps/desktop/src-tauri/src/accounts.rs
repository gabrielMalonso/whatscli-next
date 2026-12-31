//! The commands with which the person manages the accounts of this app, and adds one.

use std::sync::atomic::Ordering;

use tauri::ipc::Channel;
use tauri::{State, WebviewWindow};
use whatscli_bridge::{Change, Fault, Step};

use crate::{Failure, Shell, ask_system};

/// Changes one account in this app: on or off, its name, or out of it. Only what [`Change`] lists.
#[tauri::command]
pub async fn manage_account(
    shell: State<'_, Shell>,
    account: String,
    change: Change,
) -> Result<(), Failure> {
    let ends = matches!(change, Change::Deactivate {} | Change::Remove { .. });
    if ends && shell.waiting.load(Ordering::Relaxed) {
        return Err(Fault::Busy.into());
    }
    Ok(shell.bridge()?.manage(&account, change).await?)
}

/// Puts the accounts in another order, by their numbers. No account is turned on, off or connected
/// again for it.
#[tauri::command]
pub async fn arrange_accounts(
    shell: State<'_, Shell>,
    accounts: Vec<String>,
) -> Result<(), Failure> {
    Ok(shell.bridge()?.arrange(&accounts)?)
}

/// Asks the person for the folder of whatscli-next. False when they chose none. The page never
/// learns the path.
#[tauri::command]
pub async fn choose_cli(window: WebviewWindow, shell: State<'_, Shell>) -> Result<bool, Failure> {
    let ask = |dialog: rfd::AsyncFileDialog| dialog.pick_folder();
    let Some(folder) = ask_system(&window, ask).await else {
        return Ok(false);
    };
    shell.bridge()?.choose_cli(folder).await?;
    Ok(true)
}

/// Tells the page the QR of a new account and what comes of it. A second call ends the first.
#[tauri::command]
pub async fn pair(shell: State<'_, Shell>, channel: Channel<Step>) -> Result<(), Failure> {
    let tell = |step| drop(channel.send(step));
    Ok(shell.bridge()?.pair(tell).await?)
}

/// Tells the page the QR that links again an account that the phone took out, and what comes of it.
#[tauri::command]
pub async fn relink(
    shell: State<'_, Shell>,
    account: String,
    channel: Channel<Step>,
) -> Result<(), Failure> {
    let tell = |step| drop(channel.send(step));
    Ok(shell.bridge()?.relink(&account, tell).await?)
}

/// The code to type in the phone in place of that QR.
#[tauri::command]
pub async fn relinking_code(shell: State<'_, Shell>, account: String) -> Result<String, Failure> {
    Ok(shell.bridge()?.relinking_code(&account).await?)
}

/// Gives it up, and the account stays as it was.
#[tauri::command]
pub async fn stop_relinking(shell: State<'_, Shell>, account: String) -> Result<(), Failure> {
    shell.bridge()?.stop_relinking(&account).await;
    Ok(())
}

/// The code to type in the phone with this number, in place of the QR.
#[tauri::command]
pub async fn pairing_code(shell: State<'_, Shell>, phone: String) -> Result<String, Failure> {
    Ok(shell.bridge()?.pairing_code(&phone).await?)
}

/// Gives up the new account. False when the phone has confirmed it, and only its name is missing.
#[tauri::command]
pub async fn stop_pairing(shell: State<'_, Shell>) -> Result<bool, Failure> {
    Ok(shell.bridge()?.stop_pairing().await)
}

/// Puts the new account in the app, with the name that the person gave.
#[tauri::command]
pub async fn finish_pairing(shell: State<'_, Shell>, name: String) -> Result<(), Failure> {
    Ok(shell.bridge()?.finish_pairing(&name)?)
}
