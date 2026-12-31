//! A new account, from its empty directory to the number that WhatsApp confirmed. Until the person
//! gives it a name it is in no list, and the directory waits for the next try: nothing is erased.

use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use serde::de::IgnoredAny;
use serde::{Deserialize, Serialize};
use tokio::time::sleep;

use crate::cli::Trouble;
use crate::number::account_number;
use crate::power::{Power, PowerCommand, Told, ask_new};
use crate::protocol::Fault;

/// Between looks at the runtime. A QR lasts 20 s at least.
const LOOK: Duration = Duration::from_secs(1);
/// For a runtime that was on and does not answer.
const LOST: Duration = Duration::from_secs(20);
/// For WhatsApp to take the new account, once the phone read the QR.
const LINKING: Duration = Duration::from_secs(60);
const ANSWER: Duration = Duration::from_secs(5);
/// For WhatsApp to give a code.
const CODE: Duration = Duration::from_secs(30);

/// Where a new account is, for the interface. Whoever has the QR or the code links the account:
/// they go only to the page, and are kept nowhere.
#[derive(Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "step", rename_all = "kebab-case")]
pub enum Step {
    /// The runtime is on its way, or WhatsApp has not given a QR yet.
    Waiting,
    /// WhatsApp cannot be reached. The runtime goes on trying.
    Offline,
    /// The image, in base64.
    Qr { png: String },
    /// The code that was asked for is no longer good.
    CodeOver,
    /// The window was hidden for too long: nothing is asked of WhatsApp until the person wants it.
    Paused,
    /// The phone read it, and WhatsApp is being reached as the account.
    Linking,
    /// The number, digits only, as WhatsApp gave it.
    Linked { number: String },
    /// Another number read the QR of an account that was there: nothing was linked or changed.
    OtherNumber,
    /// The phone confirmed a number that the app already has: nothing was added.
    AlreadyHere { number: String },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Status {
    #[serde(default)]
    has_linked_credentials: bool,
    account_jid: Option<String>,
    #[serde(default)]
    qr_available: bool,
    relink: Option<Relink>,
}

/// How the link of an account that was out goes. `ended`: why the last try came to nothing.
#[derive(Deserialize)]
struct Relink {
    state: String,
    ended: Option<String>,
}

#[derive(Deserialize)]
struct Image {
    png: Option<String>,
}

#[derive(Deserialize)]
struct Code {
    code: String,
}

/// Turns on the runtime of the new account and tells each step until it is linked. Then it gives
/// the number, or [`Fault::NotPaired`] when the phone took it out before it had a name. `None`
/// when nobody saw the window for `hidden` and the phone had not read anything: whoever asked
/// turns the runtime off.
pub async fn follow(
    power: &Arc<Power>,
    directory: &Path,
    (visible, hidden): (&AtomicBool, Duration),
    tell: impl Fn(Step),
) -> Result<Option<String>, Fault> {
    tell(Step::Waiting);
    power.on_new(directory).await.map_err(|why| match why {
        Trouble::NoCli => Fault::NoCli,
        Trouble::NoNode => Fault::NoNode,
        Trouble::NoAccount | Trouble::Failed => Fault::NotStarted,
    })?;
    let ended = watch(Link::New(directory), (visible, hidden), tell);
    Ok(match ended.await? {
        Some(Step::Linked { number }) => Some(number),
        _ => None,
    })
}

/// Links again an account whose runtime is on. The number is known, so nothing is told at its end:
/// the account itself connects. As in [`follow`], `None` is for a window that nobody saw.
pub async fn again(
    directory: &Path,
    number: &str,
    seen: (&AtomicBool, Duration),
    tell: impl Fn(Step),
) -> Result<Option<Step>, Fault> {
    tell(Step::Waiting);
    let ask = PowerCommand::Relink {
        phone: number,
        cancel: None,
    };
    let (told, _) = ask_new::<IgnoredAny>(directory, &ask, ANSWER).await?;
    if told.is_unknown() {
        return Err(Fault::CliOutdated);
    }
    watch(Link::Again(directory, number), seen, tell).await
}

/// Gives it up. When the phone has confirmed, the account is linked all the same.
pub async fn give_up(directory: &Path, number: &str) {
    let ask = PowerCommand::Relink {
        phone: number,
        cancel: Some(true),
    };
    let _ = ask_new::<IgnoredAny>(directory, &ask, ANSWER).await;
}

/// What is being linked: a new account, or, by its number, one that was out.
enum Link<'a> {
    New(&'a Path),
    Again(&'a Path, &'a str),
}

impl Link<'_> {
    async fn look(&self) -> Result<Option<Step>, Fault> {
        match self {
            Self::New(directory) => look(directory).await,
            Self::Again(directory, number) => look_again(directory, number).await,
        }
    }

    async fn is_linked(&self) -> bool {
        match self {
            Self::New(directory) => is_linked(directory).await,
            Self::Again(directory, _) => status(directory).await.is_ok_and(|(_, status)| {
                status.relink.is_none_or(|relink| relink.state == "linking")
            }),
        }
    }
}

/// Tells each step until the last one, which it gives.
async fn watch(
    link: Link<'_>,
    (visible, hidden): (&AtomicBool, Duration),
    tell: impl Fn(Step),
) -> Result<Option<Step>, Fault> {
    let mut shown = Step::Waiting;
    let mut answered = Instant::now();
    let mut seen = Instant::now();
    let mut had_qr = false;
    let mut linking = None;
    loop {
        match link.look().await {
            Ok(step) => {
                answered = Instant::now();
                // The QR and the code go with the connection that they were for.
                if matches!(step, Some(Step::Waiting | Step::Offline)) && had_qr {
                    tell(Step::CodeOver);
                    had_qr = false;
                }
                if matches!(
                    step,
                    Some(Step::Linked { .. } | Step::OtherNumber | Step::Paused)
                ) {
                    return Ok(step);
                }
                if step == Some(Step::Offline) {
                    linking = None;
                }
                if step == Some(Step::Linking)
                    && linking.get_or_insert_with(Instant::now).elapsed() > LINKING
                {
                    return Err(Fault::NotStarted);
                }
                if let Some(step) = step.filter(|step| *step != shown) {
                    had_qr |= matches!(step, Step::Qr { .. });
                    tell(step.clone());
                    shown = step;
                }
            }
            Err(fault @ (Fault::CliOutdated | Fault::NotPaired | Fault::NotStarted)) => {
                return Err(fault);
            }
            Err(_) if answered.elapsed() > LOST => return Err(Fault::NotStarted),
            Err(_) => {}
        }
        // What the phone has read goes to its end, seen or not.
        if visible.load(Ordering::Relaxed) || linking.is_some() {
            seen = Instant::now();
        } else if seen.elapsed() > hidden && !link.is_linked().await {
            return Ok(None);
        }
        sleep(LOOK).await;
    }
}

async fn status(directory: &Path) -> Result<(Told, Status), Fault> {
    let (told, status) = ask_new(directory, &PowerCommand::Status, ANSWER).await?;
    Ok((told, status.ok_or(Fault::Protocol)?))
}

/// `None` when the QR changed as it was asked for: the next look has the new one.
async fn look(directory: &Path) -> Result<Option<Step>, Fault> {
    let (told, status) = status(directory).await?;
    if told.is_out() {
        return Err(Fault::NotPaired);
    }
    if status.has_linked_credentials {
        // A LID is never read as a number.
        let number = status.account_jid.as_deref().and_then(account_number);
        let number = number.filter(|_| told.is_open()).map(str::to_owned);
        return Ok(Some(match number {
            Some(number) => Step::Linked { number },
            None if told.is_unreachable() => Step::Offline,
            None => Step::Linking,
        }));
    }
    if told.is("intervention-required") {
        return Err(Fault::NotStarted);
    }
    if !status.qr_available {
        return Ok(Some(if told.is_unreachable() {
            Step::Offline
        } else {
            Step::Waiting
        }));
    }
    qr(directory).await
}

/// The same for an account that was out. It is linked once that is over.
async fn look_again(directory: &Path, number: &str) -> Result<Option<Step>, Fault> {
    let (told, status) = status(directory).await?;
    let Some(Relink { state, ended }) = status.relink else {
        let number = number.to_owned();
        return match told.is_out() {
            // It said so, and then the runtime was started again, or asked to connect.
            true => Err(Fault::NotStarted),
            false => Ok(Some(Step::Linked { number })),
        };
    };
    match (state.as_str(), ended.as_deref()) {
        ("available", Some("other-number")) => Ok(Some(Step::OtherNumber)),
        ("available", None | Some("unattended")) => Ok(Some(Step::Paused)),
        ("available", _) => Err(Fault::NotStarted),
        ("linking", _) => Ok(Some(Step::Linking)),
        ("offline", _) => Ok(Some(Step::Offline)),
        _ if status.qr_available => qr(directory).await,
        _ => Ok(Some(Step::Waiting)),
    }
}

/// The QR that is good now, or `None` when it changed as it was asked for.
async fn qr(directory: &Path) -> Result<Option<Step>, Fault> {
    let ask = PowerCommand::PairQr { inline: true };
    let (_, image) = ask_new::<Image>(directory, &ask, ANSWER).await?;
    let Some(Image { png }) = image else {
        return Ok(None);
    };
    let png = png.ok_or(Fault::CliOutdated)?;
    Ok(Some(Step::Qr { png }))
}

/// Whether the phone has confirmed, with or without a connection now.
pub async fn is_linked(directory: &Path) -> bool {
    status(directory)
        .await
        .is_ok_and(|(told, status)| status.has_linked_credentials && !told.is_out())
}

/// The same, with WhatsApp in reach to say the number soon. Without it, whoever waits can leave.
pub async fn is_arriving(directory: &Path) -> bool {
    status(directory).await.is_ok_and(|(told, status)| {
        status.has_linked_credentials && !told.is_out() && !told.is_unreachable()
    })
}

/// A code to type in the phone with this number, in place of the QR.
pub async fn code(directory: &Path, phone: &str) -> Result<String, Fault> {
    let ask = PowerCommand::PairCode { phone };
    let (_, code) = ask_new::<Code>(directory, &ask, CODE).await?;
    Ok(code.ok_or(Fault::NoCode)?.code)
}
