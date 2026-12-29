//! A link of a message that the person clicked, for the system's browser. The page already
//! looked at it; what it says is checked again here.

use std::io;
use std::os::unix::process::CommandExt;
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::thread;
use std::time::Duration;

use url::Url;

/// Browsers take about this much.
const MAX_ADDRESS: usize = 8192;
/// A program that cannot open an address says so within this time.
const MOMENT: Duration = Duration::from_secs(5);

/// The address as a browser reads it, or None for anything but a page of the web. It starts
/// with its scheme and has no spaces, so no program can take it for an option.
pub fn checked(address: &str) -> Option<String> {
    if address.len() > MAX_ADDRESS {
        return None;
    }
    let url = Url::parse(address).ok()?;
    let host = url.host_str().is_some_and(|host| !host.is_empty());
    (matches!(url.scheme(), "http" | "https") && host).then(|| url.into())
}

/// Hands a checked address to the system. There is no shell. The browser is in a group of its
/// own, so it stays when the app ends. On Linux the program can be the browser itself, which
/// runs until the person closes it: after a moment without a failure, it opened.
pub fn open(address: &str) -> io::Result<()> {
    let program = if cfg!(target_os = "macos") {
        "/usr/bin/open"
    } else {
        "xdg-open"
    };
    let mut browser = Command::new(program)
        .arg(address)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .process_group(0)
        .spawn()?;
    let (ended, end) = mpsc::channel();
    // It also takes the end of a browser that stays, which would be left as a zombie.
    thread::spawn(move || {
        let _ = ended.send(browser.wait());
    });
    match end.recv_timeout(MOMENT) {
        Ok(Ok(status)) if !status.success() => Err(io::Error::other("the system did not open it")),
        Ok(Err(error)) => Err(error),
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_pages_of_the_web_open() {
        for (address, opened) in [
            (
                "https://exemplo.invalid/a?b=1#c",
                "https://exemplo.invalid/a?b=1#c",
            ),
            ("HTTP://Exemplo.invalid", "http://exemplo.invalid/"),
            // Letters that look like others show what they are.
            (
                "https://ехаmplе.invalid/",
                "https://xn--mpl-5cdye1i.invalid/",
            ),
            (
                "https://exemplo.invalid/a b\"$(x)",
                "https://exemplo.invalid/a%20b%22$(x)",
            ),
        ] {
            assert_eq!(checked(address).as_deref(), Some(opened), "{address}");
        }
        for address in [
            "",
            "exemplo.invalid",
            "file:///etc/passwd",
            "javascript:alert(1)",
            "tauri://localhost/",
            "x-apple.systempreferences:",
            "--help",
            "-a Terminal",
            "https://",
            "http:",
            &format!("https://exemplo.invalid/{}", "a".repeat(MAX_ADDRESS)),
        ] {
            assert_eq!(checked(address), None, "{address}");
        }
    }
}
