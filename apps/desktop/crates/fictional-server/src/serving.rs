//! The socket of an account: one request and one answer for each connection.

use std::io;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::sync::PoisonError;
use std::time::Duration;

use serde_json::Value;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::{UnixListener, UnixStream};

use crate::{Mood, Shared, media, queue, sending, stickers, uploading, waiting};

/// Creates the private socket of one account and answers on it until dropped.
pub fn listen(socket: &Path) -> io::Result<UnixListener> {
    let listener = UnixListener::bind(socket)?;
    std::fs::set_permissions(socket, PermissionsExt::from_mode(0o600))?;
    Ok(listener)
}

pub async fn serve(listener: UnixListener, world: Shared) {
    while let Ok((stream, _)) = listener.accept().await {
        let world = world.clone();
        tokio::spawn(async move {
            let _ = reply(stream, &world).await;
        });
    }
}

async fn reply(mut stream: UnixStream, world: &Shared) -> io::Result<()> {
    let mut line = String::new();
    BufReader::new((&mut stream).take(128 * 1024))
        .read_line(&mut line)
        .await?;
    let request: Value = serde_json::from_str(&line).unwrap_or_default();
    if request["command"] == "send-media" {
        return uploading::receive(&mut stream, &request, world).await;
    }
    let lock = || world.lock().unwrap_or_else(PoisonError::into_inner);
    let waits = !request["waitMs"].is_null() && lock().mood != Mood::Older;
    if request["command"] == "events" && waits {
        return waiting::answer(&mut stream, &line, &request, world).await;
    }
    if request["command"] == "relink" {
        lock().ask_again(&request);
    }
    let sends = ["send", "forward", "send-sticker"]
        .iter()
        .any(|name| request["command"] == *name);
    let answer = if sending::is_action(&request) {
        let mood = lock().mood;
        // A sent message is listed before its answer; a reaction or mark shows once accepted.
        // One that is queued is answered at once.
        let queued = request["queued"] == true && lock().queue;
        if let Mood::Slow(seconds) = mood
            && !sends
            && !queued
        {
            tokio::time::sleep(Duration::from_secs(seconds)).await;
        }
        let answer = lock().act(&request);
        sending::follow(world);
        if request["command"] == "favorite-sticker" {
            stickers::follow(world);
        }
        if queued {
            queue::follow(world, &request, mood);
        }
        if let Mood::Slow(seconds) = mood
            && sends
        {
            tokio::time::sleep(Duration::from_secs(seconds)).await;
        }
        answer
    } else {
        Some(lock().answer(&line))
    };
    let Some(answer) = answer else { return Ok(()) };
    stream.write_all(format!("{answer}\n").as_bytes()).await?;
    let file = lock().file(&line);
    match file {
        Some(file) if answer["ok"] == true => media::stream(&mut stream, &answer["id"], file).await,
        _ => Ok(()),
    }
}
