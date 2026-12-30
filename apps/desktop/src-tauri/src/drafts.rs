//! What was written and did not go, between the page and the file that keeps it.

use std::collections::BTreeMap;

use serde_json::Value;
use tauri::State;

use crate::{Failure, Shell};

/// What was written in each account and did not go, from before the app ended.
#[tauri::command]
pub fn drafts(shell: State<'_, Shell>) -> Result<BTreeMap<String, Value>, Failure> {
    Ok(shell.bridge()?.drafts())
}

/// Not in the main thread, because it can wait for the disk.
#[tauri::command(async)]
pub fn keep_drafts(
    shell: State<'_, Shell>,
    account: &str,
    kept: Option<Value>,
    now: bool,
) -> Result<(), Failure> {
    Ok(shell.bridge()?.keep_drafts(account, kept, now)?)
}
