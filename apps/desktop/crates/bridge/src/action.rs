//! What the owner can do in an account. The list is closed and apart from the reads: nothing
//! here can be asked as a read, and no read can act. Nothing is ever tried twice.

use serde::{Deserialize, Deserializer, Serialize};

use crate::protocol::Fault;

/// Every key made by the app starts so, which tells the owner's actions from an agent's.
const KEY: &str = "whatscli-desktop-";
/// The CLI's own limits (`src/protocol.ts`).
pub(crate) const MAX_TEXT: usize = 64 * 1024;
const MAX_ID: usize = 200;
const MAX_NAME: usize = 256;
const MAX_WAIT_MS: u32 = 30_000;
/// One emoji can join many characters. The runtime checks that it is exactly one.
const MAX_EMOJI: usize = 128;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(
    tag = "command",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum ActionCommand {
    Send {
        key: String,
        jid: String,
        text: Words,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        quote: Option<Selector>,
    },
    React {
        key: String,
        jid: String,
        target: Selector,
        /// This, or `remove: true`.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        emoji: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        remove: Option<bool>,
        wait_ack_ms: u32,
    },
    /// Sends the content of a stored message again, to one chat of the same account.
    Forward {
        key: String,
        jid: String,
        source: Source,
    },
    /// Sends one of the stickers that the account has, by the SHA-256 of its file.
    SendSticker {
        key: String,
        jid: String,
        sticker: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        quote: Option<Selector>,
        /// True when the person chose to send only the picture of one that has a sound.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        without_sound: Option<bool>,
    },
    /// Puts a sticker among the favorites of WhatsApp, or takes it out. It is `sticker`, the SHA-256
    /// of its file, or that of one message, `jid` with `target`.
    FavoriteSticker {
        key: String,
        value: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        sticker: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        jid: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        target: Option<Selector>,
    },
    /// At the top of the list of the account, or no longer there.
    Pin {
        key: String,
        jid: String,
        value: bool,
        /// Answered once it is saved, and not when WhatsApp has it. An older runtime ignores it.
        queued: bool,
    },
    /// Deletes a stored message, for everyone in the chat or only on the account's devices.
    Delete {
        key: String,
        jid: String,
        target: Selector,
        r#for: Whom,
        /// Only for everyone, which is a message as any other.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        wait_ack_ms: Option<u32>,
    },
    /// Changes the text or the caption of an own message, for everyone in the chat.
    Edit {
        key: String,
        jid: String,
        target: Selector,
        text: Words,
        wait_ack_ms: u32,
    },
    /// Only on the account's devices.
    Star {
        key: String,
        jid: String,
        target: Selector,
        value: bool,
    },
    /// Pins a stored message for everyone in the chat, or unpins it.
    PinMessage {
        key: String,
        jid: String,
        target: Selector,
        value: bool,
        /// Only of a pin.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        duration: Option<PinDuration>,
        wait_ack_ms: u32,
    },
    /// Puts a person in the contacts of the account, or changes one who is there: in WhatsApp,
    /// and in the phone too when it says so.
    SaveContact {
        key: String,
        /// Of the number, never a LID.
        jid: String,
        first_name: String,
        last_name: String,
        /// Null only when nobody knew it before either.
        #[serde(deserialize_with = "required")]
        on_phone: Option<bool>,
        was: Seen,
    },
    Archive {
        key: String,
        jid: String,
        value: bool,
        #[serde(deserialize_with = "required")]
        if_latest_incoming: Option<String>,
        /// Messages without content do not refuse it. An older runtime ignores it.
        allow_unavailable: bool,
        /// As in a pin.
        queued: bool,
    },
    MarkRead {
        key: String,
        jid: String,
        value: bool,
        #[serde(deserialize_with = "required")]
        if_latest_incoming: Option<String>,
        /// As in an archive.
        allow_unavailable: bool,
        /// As in a pin.
        queued: bool,
    },
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub enum PinDuration {
    #[serde(rename = "24h")]
    Day,
    #[serde(rename = "7d")]
    Week,
    #[serde(rename = "forever")]
    Forever,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Whom {
    Everyone,
    Me,
}

/// A text, or one that mentions people of its group. They go in its place, and not beside it: an
/// older runtime refuses that, where it would send the text alone.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(untagged)]
pub enum Words {
    Plain(String),
    Mentioning(Mentioning),
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Mentioning {
    /// With `@` and the digits of each one, and `@all` for everyone.
    text: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    mentions: Vec<String>,
    /// Never false for the runtime: it is there or not.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    mentions_everyone: bool,
}

impl Words {
    pub(crate) fn valid(&self, jid: &str) -> bool {
        match self {
            Self::Plain(text) => valid_text(text),
            Self::Mentioning(Mentioning {
                text,
                mentions,
                mentions_everyone,
            }) => {
                let person = |one: &String| valid_chat(one) && !one.ends_with("@g.us");
                valid_text(text)
                    && jid.ends_with("@g.us")
                    && (*mentions_everyone || !mentions.is_empty())
                    && mentions.iter().all(person)
            }
        }
    }

    pub(crate) fn mentions(&self) -> bool {
        matches!(self, Self::Mentioning(_))
    }
}

/// One exact message of the chat.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Selector {
    id: String,
    from_me: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    participant: Option<String>,
}

/// One exact message, and the chat that stores it.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Source {
    jid: String,
    id: String,
    from_me: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    participant: Option<String>,
}

/// What `saved-contact` said of a contact, which must still be so when it is changed.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(untagged)]
pub enum Seen {
    Saved(Saved),
    Not(NotSaved),
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Saved {
    saved: bool,
    first_name: String,
    last_name: String,
    #[serde(deserialize_with = "required")]
    on_phone: Option<bool>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NotSaved {
    saved: bool,
}

impl Seen {
    /// Whether it says what it is, and lets the switch of the phone be left as it is.
    fn valid(&self, on_phone: Option<bool>) -> bool {
        match self {
            Self::Saved(was) => was.saved && (on_phone.is_some() || was.on_phone.is_none()),
            Self::Not(was) => !was.saved && on_phone.is_some(),
        }
    }
}

/// Null is an answer, as in "there is no incoming message", but leaving the field out is not.
fn required<'de, D: Deserializer<'de>, T: Deserialize<'de>>(
    value: D,
) -> Result<Option<T>, D::Error> {
    Option::deserialize(value)
}

impl ActionCommand {
    /// Whether its text names people, which an older runtime does not know.
    pub(crate) fn mentions(&self) -> bool {
        matches!(self, Self::Send { text, .. } | Self::Edit { text, .. } if text.mentions())
    }

    /// Refuses what the interface should never ask, before any socket is touched.
    pub fn check(&self) -> Result<(), Fault> {
        let (key, jid, valid) = match self {
            Self::Send {
                key,
                jid,
                text,
                quote,
            } => (
                key,
                jid,
                text.valid(jid) && quote.as_ref().is_none_or(Selector::valid),
            ),
            Self::React {
                key,
                jid,
                target,
                emoji,
                remove,
                wait_ack_ms,
            } => (
                key,
                jid,
                target.valid()
                    && *wait_ack_ms <= MAX_WAIT_MS
                    && match (emoji, remove) {
                        (Some(emoji), None) => !emoji.is_empty() && emoji.len() <= MAX_EMOJI,
                        (None, Some(remove)) => *remove,
                        _ => false,
                    },
            ),
            Self::Forward { key, jid, source } => (key, jid, source.valid()),
            Self::SendSticker {
                key,
                jid,
                sticker,
                quote,
                ..
            } => (
                key,
                jid,
                valid_hash(sticker) && quote.as_ref().is_none_or(Selector::valid),
            ),
            // The only one that can be of no chat.
            Self::FavoriteSticker {
                key,
                sticker,
                jid,
                target,
                ..
            } => {
                let named = match (sticker, jid, target) {
                    (Some(hash), None, None) => valid_hash(hash),
                    (None, Some(jid), Some(target)) => valid_chat(jid) && target.valid(),
                    _ => false,
                };
                return if named && valid_key(key) {
                    Ok(())
                } else {
                    Err(Fault::NotAllowed)
                };
            }
            Self::Pin {
                key, jid, queued, ..
            } => (key, jid, *queued),
            Self::Delete {
                key,
                jid,
                target,
                r#for,
                wait_ack_ms,
            } => (
                key,
                jid,
                target.valid()
                    && match (r#for, wait_ack_ms) {
                        (Whom::Everyone, Some(wait)) => target.from_me && *wait <= MAX_WAIT_MS,
                        (Whom::Me, None) => true,
                        _ => false,
                    },
            ),
            Self::Edit {
                key,
                jid,
                target,
                text,
                wait_ack_ms,
            } => (
                key,
                jid,
                target.valid() && target.from_me && text.valid(jid) && *wait_ack_ms <= MAX_WAIT_MS,
            ),
            Self::Star {
                key, jid, target, ..
            } => (key, jid, target.valid()),
            Self::PinMessage {
                key,
                jid,
                target,
                value,
                duration,
                wait_ack_ms,
            } => (
                key,
                jid,
                target.valid() && *value == duration.is_some() && *wait_ack_ms <= MAX_WAIT_MS,
            ),
            Self::SaveContact {
                key,
                jid,
                first_name,
                last_name,
                on_phone,
                was,
            } => (
                key,
                jid,
                jid.ends_with("@s.whatsapp.net")
                    && valid_name(first_name)
                    && (last_name.is_empty() || valid_name(last_name))
                    && was.valid(*on_phone),
            ),
            Self::Archive {
                key,
                jid,
                if_latest_incoming,
                allow_unavailable,
                queued,
                ..
            }
            | Self::MarkRead {
                key,
                jid,
                if_latest_incoming,
                allow_unavailable,
                queued,
                ..
            } => (
                key,
                jid,
                *queued && *allow_unavailable && if_latest_incoming.as_deref().is_none_or(valid_id),
            ),
        };
        if valid && valid_key(key) && valid_chat(jid) {
            Ok(())
        } else {
            Err(Fault::NotAllowed)
        }
    }
}

impl Selector {
    pub(crate) fn valid(&self) -> bool {
        valid_id(&self.id) && self.participant.as_deref().is_none_or(valid_chat)
    }
}

impl Source {
    fn valid(&self) -> bool {
        valid_chat(&self.jid)
            && valid_id(&self.id)
            && self.participant.as_deref().is_none_or(valid_chat)
    }
}

fn valid_text(text: &str) -> bool {
    !text.trim().is_empty() && text.len() <= MAX_TEXT
}

/// Of a person, on one line, as the CLI takes it.
fn valid_name(name: &str) -> bool {
    !name.trim().is_empty()
        && name.len() <= MAX_NAME
        && !name
            .chars()
            .any(|one| one.is_control() || matches!(one, '\u{2028}' | '\u{2029}'))
}

fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= MAX_ID
}

/// A SHA-256 as the CLI writes it.
pub(crate) fn valid_hash(hash: &str) -> bool {
    hash.len() == 64
        && hash
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

/// The prefix and a UUID, so that no two actions share a key.
pub(crate) fn valid_key(key: &str) -> bool {
    key.strip_prefix(KEY).is_some_and(|id| {
        id.len() == 36
            && id.bytes().enumerate().all(|(index, byte)| match index {
                8 | 13 | 18 | 23 => byte == b'-',
                _ => byte.is_ascii_hexdigit(),
            })
    })
}

/// A person or a group: never status posts or channels.
pub(crate) fn valid_chat(jid: &str) -> bool {
    let Some((user, server)) = jid.split_once('@') else {
        return false;
    };
    let digits = |extra: &[u8]| {
        !user.is_empty()
            && user.len() <= 64
            && user
                .bytes()
                .all(|byte| byte.is_ascii_digit() || extra.contains(&byte))
    };
    match server {
        "s.whatsapp.net" | "lid" => digits(b""),
        "g.us" => digits(b"-"),
        _ => false,
    }
}

/// Whether an action that failed can have happened.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Sent {
    /// It was never asked, or the runtime said that it refused.
    No,
    /// It was asked, and nobody knows what came of it. It must not be asked again.
    Unknown,
}

/// Why an action has no answer.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Failed {
    pub fault: Fault,
    pub sent: Sent,
    /// The runtime's reason for refusing, when it is one the app knows.
    pub reason: Option<&'static str>,
}

impl Failed {
    /// Before a byte was written.
    pub fn unsent(fault: Fault) -> Self {
        Self {
            fault,
            sent: Sent::No,
            reason: None,
        }
    }

    /// It was recorded, and the runtime proved that a contact was not changed.
    pub(crate) fn contact(reason: &'static str) -> Self {
        Self {
            reason: Some(reason),
            ..Self::unsent(Fault::Refused("PRECONDITION_FAILED"))
        }
    }

    pub fn unknown(fault: Fault) -> Self {
        Self {
            fault,
            sent: Sent::Unknown,
            reason: None,
        }
    }

    /// The runtime answered that it did not do it. Only these codes prove that nothing was
    /// done; a failure inside the runtime can come after the message left.
    pub fn refused(code: Option<&str>, reason: Option<&str>) -> Self {
        let code = match code {
            Some("ACCOUNT_MISMATCH") => return Self::unsent(Fault::WrongAccount),
            Some("INVALID_ARGUMENT") => "INVALID_ARGUMENT",
            Some("KEY_CONFLICT") => "KEY_CONFLICT",
            Some("PRECONDITION_FAILED") => "PRECONDITION_FAILED",
            code => return Self::unknown(Fault::Refused(crate::protocol::known_code(code))),
        };
        Self {
            fault: Fault::Refused(code),
            sent: Sent::No,
            reason: REASONS.into_iter().find(|known| Some(*known) == reason),
        }
    }
}

/// `details.reason` of the CLI's refusals. Anything else is not passed on.
const REASONS: [&str; 54] = [
    "connection-not-open",
    "recipient-not-allowed",
    "recipient-not-observed",
    "mapping-conflict",
    "newer-incoming",
    "unavailable-incoming",
    "incomplete-message-key",
    "no-timestamped-message",
    "target-not-reactable",
    "cross-domain-route",
    "community-announcement-group",
    "mentioned-not-in-group",
    "group-not-verified",
    "too-many-uploads",
    "upload-incomplete",
    "upload-stalled",
    "upload-mismatch",
    "unsupported-media-type",
    "not-forwardable",
    "sticker-not-kept",
    "not-a-sticker",
    "unsupported-sticker",
    "sticker-link-missing",
    "sound-not-brought",
    "sound-unknown",
    "unsupported-sound",
    "view-once",
    "source-changed",
    "media-not-brought",
    "media-expired",
    "media-unavailable",
    "media-reupload-timeout",
    "media-stalled",
    "media-too-large",
    "runtime-stopping",
    "too-many-pinned",
    "archived-chat",
    "not-own-message",
    "not-deletable",
    "too-old-to-delete",
    "not-starrable",
    "not-pinnable",
    "too-many-pinned-messages",
    "only-admins-can-pin",
    "not-editable",
    "forwarded-message",
    "same-text",
    "edited-later",
    "too-old-to-edit",
    "contact-changed",
    "contacts-busy",
    "contacts-not-read",
    "unknown-contact-fields",
    "saved-without-number",
];
