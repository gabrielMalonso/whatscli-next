//! Serves the two invented accounts until interrupted, and writes a settings file for the app.
//!
//! `fictional-server [--large] [DIRECTORY]`: `--large` gives the first account thousands of chats.

use std::fs;
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, PoisonError};

use fictional_server::{World, listen, serve};
use serde_json::json;
use tokio::io::{AsyncBufReadExt, BufReader};

type Failure = Box<dyn std::error::Error>;

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<(), Failure> {
    // Short on purpose: a socket path must fit in 100 bytes.
    let mut arguments = std::env::args_os().skip(1).peekable();
    let large = arguments
        .next_if(|argument| argument == "--large")
        .is_some();
    let root = match arguments.next() {
        Some(path) => std::path::absolute(path)?,
        None => std::env::temp_dir()
            .canonicalize()?
            .join("whatscli-ficticio"),
    };
    let mut accounts = Vec::new();
    let mut worlds = Vec::new();
    for (index, mut world) in World::pair().into_iter().enumerate() {
        if large && index == 0 {
            world.grow();
        }
        let directory: PathBuf = root.join((index + 1).to_string());
        fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(&directory)?;
        let socket = directory.join("control.sock");
        if std::os::unix::net::UnixStream::connect(&socket).is_ok() {
            return Err(format!("{} already has a server", directory.display()).into());
        }
        // Only a socket left by an earlier run: anything else makes `listen` fail.
        if fs::symlink_metadata(&socket).is_ok_and(|stat| {
            use std::os::unix::fs::FileTypeExt;
            stat.file_type().is_socket()
        }) {
            fs::remove_file(&socket)?;
        }
        let listener = listen(&socket)?;
        accounts.push(json!({
            "name": world.name,
            "dataDir": directory,
            "expectAccount": format!("+{}", world.number),
        }));
        let world = Arc::new(Mutex::new(world));
        worlds.push(world.clone());
        tokio::spawn(serve(listener, world));
    }
    let settings = root.join("accounts.json");
    let _ = fs::remove_file(&settings);
    let file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&settings)?;
    serde_json::to_writer_pretty(file, &json!({ "accounts": accounts }))?;

    println!("Two invented accounts are being served. In another terminal, open the app with:");
    println!(
        "  WHATSCLI_DESKTOP_SETTINGS='{}' pnpm app",
        settings.display()
    );
    println!("Type 1 or 2, and optionally a text, to receive a message there. Ctrl+C ends.");
    let mut lines = BufReader::new(tokio::io::stdin()).lines();
    while let Some(line) = lines.next_line().await? {
        let (account, text) = match line.trim().split_once(' ') {
            Some((account, text)) => (account, Some(text)),
            None => (line.trim(), None),
        };
        match account {
            "1" | "2" => {
                let world = &worlds[usize::from(account == "2")];
                let chat = world
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner)
                    .receive(text);
                println!("Received in account {account}, chat {chat}");
            }
            _ => println!("Type 1 or 2, and optionally a text."),
        }
    }
    // Without a terminal, keep serving.
    std::future::pending().await
}
