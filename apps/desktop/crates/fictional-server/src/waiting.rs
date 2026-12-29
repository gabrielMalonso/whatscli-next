//! `events` with `waitMs`, as the runtime's `src/runtime-event-waits.ts`.

use std::io;
use std::sync::PoisonError;
use std::time::Duration;

use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::UnixStream;
use tokio::time::{Instant, sleep_until};

use crate::{Shared, World};

/// At once, for each account.
pub const MAX_WAITS: usize = 16;

impl World {
    /// How many requests wait for an event now.
    pub fn waits(&self) -> usize {
        self.waits
    }

    /// The runtime begins to stop: every wait ends, and nothing more is answered but `status`.
    pub fn stop(&mut self) {
        self.stopping = true;
        self.logged.send_replace(());
    }

    /// Another process takes its place, with the same data.
    pub fn start(&mut self) {
        self.stopping = false;
        self.pid += 1;
    }
}

/// Answers when there is something, when the time ends or when the account stops.
pub(crate) async fn answer(
    stream: &mut UnixStream,
    line: &str,
    request: &Value,
    world: &Shared,
) -> io::Result<()> {
    let lock = || world.lock().unwrap_or_else(PoisonError::into_inner);
    let refuse = |code: &str, reason: &str| {
        json!({
            "id": request["id"], "ok": false, "error": reason, "code": code,
            "details": { "reason": reason },
        })
    };
    let started = Instant::now();
    let (mut logged, first) = {
        let mut world = lock();
        let mut first = world.answer(line);
        let time = request["waitMs"].as_u64();
        if !time.is_some_and(|time| (1..=60_000).contains(&time)) {
            first = refuse("INVALID_ARGUMENT", "wrong-wait");
        } else if first["data"] == json!([]) {
            if world.waits < MAX_WAITS {
                world.waits += 1;
                first = Value::Null;
            } else {
                first = refuse("PRECONDITION_FAILED", "too-many-event-waits");
            }
        } else if first["ok"] == true {
            first["waitedMs"] = json!(0);
        }
        (world.logged.subscribe(), first)
    };
    let answer = if first.is_null() {
        let end = started + Duration::from_millis(request["waitMs"].as_u64().unwrap_or_default());
        let answer = loop {
            let is_over = tokio::select! {
                _ = logged.changed() => false,
                () = sleep_until(end) => true,
                // The client left.
                _ = stream.read_u8() => break None,
            };
            let mut world = lock();
            // The process that stops still answers what waited, with nothing.
            let stopping = std::mem::take(&mut world.stopping);
            let mut answer = world.answer(line);
            world.stopping = stopping;
            if stopping {
                answer["recovery"]["state"] = json!("stopping");
            }
            if is_over || stopping || answer["data"] != json!([]) {
                answer["waitedMs"] = json!(started.elapsed().as_millis() as u64);
                break Some(answer);
            }
        };
        lock().waits -= 1;
        answer
    } else {
        Some(first)
    };
    match answer {
        Some(answer) => stream.write_all(format!("{answer}\n").as_bytes()).await,
        None => Ok(()),
    }
}
