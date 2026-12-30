//! The commands that save a file of a message, and the folder where it goes.

use std::io;
use std::path::PathBuf;

use serde::Deserialize;
use tauri::ipc::Channel;
use tauri::{App, Manager, State, WebviewWindow};
use whatscli_bridge::downloads::{self, Downloads};
use whatscli_bridge::{MediaRequest, saved};

use crate::{Failure, Shell, ask_system};

const NO_FOLDER: Failure = Failure {
    code: "SAVE_FOLDER",
    message: "Sem acesso à pasta.",
};
const NOT_WRITTEN: Failure = Failure {
    code: "SAVE_FAILED",
    message: "Não foi possível gravar nesse lugar.",
};

/// The folder of the system, or the usual one where the system names none, as a Linux without a
/// desktop.
fn usual(app: &App) -> Option<PathBuf> {
    let paths = app.path();
    let home = || paths.home_dir().map(|home| home.join("Downloads"));
    paths.download_dir().or_else(|_| home()).ok()
}

/// What the page says of the place: never a path.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Place {
    /// A suggestion.
    name: String,
    /// The person wants to choose it, this time.
    ask: bool,
    /// The ticket of a folder that they chose for several, with `place_for_several`.
    folder: Option<String>,
}

enum To {
    /// Whatever is there was seen by the person in the dialog.
    File(PathBuf),
    /// Beside what is there, and never in its place. Without it the app says `Failure`.
    Folder(PathBuf, Failure),
}

/// Saves one file of a message in the folder of the downloads, or where the person chooses, and
/// never opens it. It is brought into memory first, and written only when it is proven whole.
/// False when they chose no place.
#[tauri::command]
pub async fn save_media(
    window: WebviewWindow,
    shell: State<'_, Shell>,
    account: String,
    ticket: String,
    request: MediaRequest,
    place: Place,
    arrived: Channel<Option<usize>>,
) -> Result<bool, Failure> {
    let bridge = shell.bridge()?;
    let name = saved::file_name(&place.name);
    let to = if let Some(folder) = place.folder {
        // It is of these files only, so another folder of the downloads would not help.
        let folder = shell.downloads.asked(&folder).ok_or(NOT_WRITTEN)?;
        To::Folder(folder, NOT_WRITTEN)
    } else if place.ask || bridge.preferences().ask_where {
        let suggested = name.clone();
        let ask = |dialog: rfd::AsyncFileDialog| dialog.set_file_name(suggested).save_file();
        match ask_system(&window, ask).await {
            Some(path) => To::File(path),
            None => return Ok(false),
        }
    } else {
        // Before a large file comes for nothing.
        let folder = shell.downloads.folder().filter(|folder| folder.is_dir());
        To::Folder(folder.ok_or(NO_FOLDER)?, NO_FOLDER)
    };
    let tell = |bytes| drop(arrived.send(Some(bytes)));
    tell(0);
    let media = bridge
        .media(&account, ticket.clone(), request, tell)
        .await?;
    // From here on it can no longer be cancelled.
    let _ = arrived.send(None);
    let write = move || match to {
        To::File(path) => saved::write_whole(&path, &media.bytes)
            .map(|()| path)
            .map_err(|_| NOT_WRITTEN),
        To::Folder(folder, without) => {
            saved::write_new(&folder, &name, &media.bytes).map_err(|error| match error.kind() {
                // It went meanwhile, or the system does not let the app in.
                io::ErrorKind::NotFound | io::ErrorKind::PermissionDenied => without,
                _ => NOT_WRITTEN,
            })
        }
    };
    let written = tauri::async_runtime::spawn_blocking(write).await;
    let path = written.map_err(|_| NOT_WRITTEN)??;
    shell.downloads.wrote(ticket, path);
    Ok(true)
}

/// Asks once for the folder of several files, if the person or the settings want to choose it. True
/// when `ticket` now names one, false when they go to the downloads, and None when the person gave up.
#[tauri::command]
pub async fn place_for_several(
    window: WebviewWindow,
    shell: State<'_, Shell>,
    ticket: String,
    ask: bool,
) -> Result<Option<bool>, Failure> {
    if !ask && !shell.bridge()?.preferences().ask_where {
        return Ok(Some(false));
    }
    let ask = |dialog: rfd::AsyncFileDialog| dialog.pick_folder();
    let Some(folder) = ask_system(&window, ask).await else {
        return Ok(None);
    };
    shell.downloads.ask(ticket, folder);
    Ok(Some(true))
}

/// Shows in their folder the files that these tickets saved.
#[tauri::command]
pub async fn show_downloads(shell: State<'_, Shell>, tickets: Vec<String>) -> Result<(), Failure> {
    let paths = shell.downloads.places(&tickets);
    let show = move || downloads::show(&paths);
    match tauri::async_runtime::spawn_blocking(show).await {
        Ok(Ok(())) => Ok(()),
        _ => Err(Failure {
            code: "SHOW_FAILED",
            message: "Não foi possível mostrar o arquivo.",
        }),
    }
}

/// The name of the folder of the downloads, without where it is.
#[tauri::command]
pub fn downloads_folder(shell: State<'_, Shell>) -> Option<String> {
    shell.downloads.name()
}

/// Asks the person for another folder. Its name, or None when they chose none.
#[tauri::command]
pub async fn choose_downloads(
    window: WebviewWindow,
    shell: State<'_, Shell>,
) -> Result<Option<String>, Failure> {
    let ask = |dialog: rfd::AsyncFileDialog| dialog.pick_folder();
    let Some(folder) = ask_system(&window, ask).await else {
        return Ok(None);
    };
    shell.downloads.choose(folder)?;
    Ok(shell.downloads.name())
}

/// Those of this app, kept in `file`.
pub fn open(app: &App, file: PathBuf) -> Downloads {
    Downloads::open(file, usual(app))
}
