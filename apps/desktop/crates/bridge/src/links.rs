//! A link of a message that the person clicked, for the system's browser or mail program. The page already
//! looked at it; what it says is checked again here.

use std::ffi::OsStr;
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

/// The address as a browser reads it, or None for anything but a page of the web or somebody's
/// mail. It starts
/// with its scheme and has no spaces, so no program can take it for an option.
pub fn checked(address: &str) -> Option<String> {
    if address.len() > MAX_ADDRESS {
        return None;
    }
    if let Some(person) = address.strip_prefix("mailto:") {
        return is_mail(person).then(|| address.to_owned());
    }
    let url = Url::parse(address).ok()?;
    let host = url.host_str().is_some_and(|host| !host.is_empty());
    (matches!(url.scheme(), "http" | "https") && host).then(|| url.into())
}

/// One mailbox and its server, and nothing more: a mail link can also carry copies, a subject, a
/// text and files, which would be the words of who sent the message.
fn is_mail(person: &str) -> bool {
    let plain = |text: &str, others: &str| {
        !text.is_empty()
            && text
                .chars()
                .all(|letter| letter.is_ascii_alphanumeric() || others.contains(letter))
    };
    person.split_once('@').is_some_and(|(mailbox, server)| {
        plain(mailbox, "._+-")
            && server.contains('.')
            && server.split('.').all(|part| plain(part, "-"))
    })
}

/// Hands a checked address to the system.
pub fn open(address: &str) -> io::Result<()> {
    hand([address])
}

/// What the system uses to open something. There is no shell. The browser is in a group of its
/// own, so it stays when the app ends. On Linux the program can be the browser itself, which
/// runs until the person closes it: after a moment without a failure, it opened.
pub(crate) fn hand(arguments: impl IntoIterator<Item = impl AsRef<OsStr>>) -> io::Result<()> {
    let program = if cfg!(target_os = "macos") {
        "/usr/bin/open"
    } else {
        "xdg-open"
    };
    let mut browser = Command::new(program)
        .args(arguments)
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
    fn of_a_mail_link_only_one_address_opens() {
        for address in [
            "mailto:fulano@example.com",
            "mailto:a.b+c_d-e@x-y.example.com.br",
        ] {
            assert_eq!(checked(address).as_deref(), Some(address));
        }
        for person in [
            "",
            "fulano",
            "@example.com",
            "fulano@",
            "fulano@example",
            "fulano@example.",
            "fulano@.com",
            "fulano@example.com?subject=oi",
            "fulano@example.com?body=oi&attach=/etc/passwd",
            "fulano@example.com&cc=outro@example.com",
            "fulano@example.com,outro@example.com",
            "fulano@example.com;outro@example.com",
            "fulano@outro@example.com",
            "fulano%0Acc@example.com",
            "fulano@example.com%3Fbody",
            "fulano@example.com\nBcc: outro@example.com",
            "fulano@example.com ",
            "fulano@example.com/x",
            "\"fulano\"@example.com",
            "fulano@exámple.com",
        ] {
            assert_eq!(checked(&format!("mailto:{person}")), None, "{person}");
        }
        assert_eq!(checked("MAILTO:fulano@example.com?body=oi"), None);
    }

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
