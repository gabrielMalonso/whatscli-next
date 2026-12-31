//! The command that sends a file, whose bytes come from the page in one body with what describes it.

use serde::Deserialize;
use serde_json::Value;
use serde_json::value::RawValue;
use tauri::ipc::{Channel, InvokeBody, JavaScriptChannelId, Request};
use tauri::{State, Webview};
use whatscli_bridge::{Failed, Fault, Progress};

use crate::{ActionFailure, Shell};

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
pub async fn send_media(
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
