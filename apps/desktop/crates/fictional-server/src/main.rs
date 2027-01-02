//! Serves the two invented accounts until interrupted, and writes a settings file for the app.
//!
//! `fictional-server [--large] [DIRECTORY]`: `--large` gives the first account thousands of chats.

use std::fs;
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, PoisonError};

use fictional_server::{Mood, World, listen, serve};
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
    println!("Start the text with @Name to choose the chat by a word of its name: 1 @Clube Oi!");
    println!("Only @ is the newest chat.");
    println!("Start it with ! to change how the account answers: 1 !normal, 1 !slow 5 (seconds),");
    println!("!refuse, !uncertain, !lost (sent, but no answer),");
    println!(
        "!refuse-later 1 (WhatsApp refuses an archive, read or pin after the answer, in seconds),"
    );
    println!("!no-queue (from before those were queued: the answer comes at their end), !queue,");
    println!("!not-uploaded (a file does not get to WhatsApp), !offline, !online,");
    println!(
        "!phone out (it takes this computer out), then !phone unreached, back, read (the QR),"
    );
    println!("other (another number reads it) or linked,");
    println!("!history 40 (that much of the history came, in percent, up to 100),");
    println!("!read (everything, on the phone), !seen (everyone read yours),");
    println!("!reads-off, !reads-on (the account's read receipts),");
    println!("!unsend (your newest message in each group is deleted),");
    println!("!mention (your newest message of now in each chat mentions someone),");
    println!("!pin Name (the account pins the newest message of that chat), !pinned Name (another");
    println!("person does), !unpin Name,");
    println!(
        "!call Name incoming voice offered (a call in that chat, or outgoing, video; the same"
    );
    println!("line with completed, not-answered and so on ends the last one that did not end),");
    println!("!says 125 Text (that number, 1202555 and it, writes in the Clube do Bal\u{e3}o), or");
    println!("!says lid9 Text (someone whose number nobody knows),");
    println!("!official Text (WhatsApp itself writes in its own chat),");
    println!("!years Name 50000 (that many messages of the two years before, in that chat),");
    println!("!face 0 to 3 (another picture of the account), !face (none),");
    println!(
        "!older (quotes only what has text, knows neither --has, dates nor the texts of chats, and"
    );
    println!("refuses to archive or read a chat with a message without content),");
    println!("!agents 60 (that many visits of agents, back from now), !idle (they never came),");
    println!(
        "!stickers read (the favorite stickers are known now), !stickers none (there is none),"
    );
    println!("!stickers phone (that of the messages is a favorite now), !stickers phone-out,");
    println!("!stickers agent (an agent makes it one),");
    println!("!stickers sound-gone (their sounds no longer come), !stickers sound-unknown (nobody");
    println!("knows which favorites have one), !stickers sound-refused (WhatsApp would not take");
    println!("them), !stickers sound (as at first),");
    println!("!split and !join (the first person's number and LID).");
    let mut lines = BufReader::new(tokio::io::stdin()).lines();
    while let Some(line) = lines.next_line().await? {
        let (account, text) = match line.trim().split_once(' ') {
            Some((account, text)) => (account, Some(text)),
            None => (line.trim(), None),
        };
        match account {
            "1" | "2" => {
                let world = &worlds[usize::from(account == "2")];
                let mut world = world.lock().unwrap_or_else(PoisonError::into_inner);
                if let Some(order) = text.and_then(|text| text.strip_prefix('!')) {
                    if obey(&mut world, order) {
                        println!("Account {account}: {order}");
                    } else {
                        println!("Unknown order.");
                    }
                    continue;
                }
                let chat = match text.and_then(|text| text.strip_prefix('@')) {
                    Some(rest) => {
                        let (name, text) = rest.split_once(' ').unwrap_or((rest, ""));
                        world.receive_from(name, Some(text).filter(|text| !text.is_empty()))
                    }
                    None => Some(world.receive(text)),
                };
                match chat {
                    Some(chat) => println!("Received in account {account}, chat {chat}"),
                    None => println!("No chat has that name."),
                }
            }
            _ => println!("Type 1 or 2, and optionally a text."),
        }
    }
    // Without a terminal, keep serving.
    std::future::pending().await
}

fn obey(world: &mut World, order: &str) -> bool {
    let (order, rest) = order.split_once(' ').unwrap_or((order, ""));
    match order {
        "normal" => world.set_mood(Mood::Normal),
        "slow" => world.set_mood(Mood::Slow(rest.parse().unwrap_or(5))),
        "refuse" => world.set_mood(Mood::Refuse),
        "uncertain" => world.set_mood(Mood::Uncertain),
        "refuse-later" => world.set_mood(Mood::RefuseLater(rest.parse().unwrap_or(1))),
        "no-queue" => world.set_queue(false),
        "queue" => world.set_queue(true),
        "lost" => world.set_mood(Mood::Lost),
        "not-uploaded" => world.set_mood(Mood::NotUploaded),
        "older" => world.set_mood(Mood::Older),
        "offline" => world.set_online(false),
        "online" => world.set_online(true),
        "phone" => return world.phone_does(rest),
        "history" => world.bring_history(rest.parse().unwrap_or(100)),
        "read" => world.read_all(),
        "seen" => world.see_all(),
        "reads-off" => world.show_reads(false),
        "reads-on" => world.show_reads(true),
        "unsend" => world.unsend(),
        "mention" => world.mention(),
        "pin" => return world.notice_pin(rest, true, true),
        "pinned" => return world.notice_pin(rest, false, true),
        "call" => return world.call(rest),
        "unpin" => return world.notice_pin(rest, true, false),
        "says" => {
            let (who, text) = rest.split_once(' ').unwrap_or((rest, "Oi"));
            return world.write_in_group(who, text);
        }
        "official" => world.write_officially(rest),
        "years" => {
            let (name, count) = rest.rsplit_once(' ').unwrap_or((rest, "50000"));
            return world.grow_old(name, count.parse().unwrap_or(50_000));
        }
        "face" => return world.set_face(rest),
        "agents" => world.employ(rest.parse().unwrap_or(60)),
        "idle" => world.employ(0),
        "stickers" => return world.set_stickers(rest),
        "split" => world.set_joined(false),
        "join" => world.set_joined(true),
        _ => return false,
    }
    true
}
