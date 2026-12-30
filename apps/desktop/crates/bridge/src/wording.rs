//! What a notification says. The rules for names and the words for each kind of message are
//! those of the interface (`src/list/text.ts`, `src/list/rows.ts`, `src/list/previews.ts`).

use std::collections::HashMap;

use serde::Deserialize;
use serde::de::IgnoredAny;
use serde_json::Value;

/// Longer text does not fit in a notification.
const KEPT: usize = 300;

/// One row of `chats`, or the answer of `chat`.
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Row {
    pub jid: String,
    name: Option<String>,
    unread: Option<bool>,
    archived: Option<bool>,
    pending: Option<Pending>,
    joined: Option<Joined>,
    contact: Option<Contact>,
    last_message: Option<IgnoredAny>,
    latest_incoming: Option<Incoming>,
}

#[derive(Clone, Deserialize)]
struct Incoming {
    id: Option<String>,
}

#[derive(Clone, Deserialize)]
struct Pending {
    unread: Option<Intent>,
    archived: Option<Intent>,
}

#[derive(Clone, Deserialize)]
struct Intent {
    value: Option<bool>,
    superseded: Option<IgnoredAny>,
}

#[derive(Clone, Deserialize)]
struct Joined {
    jids: Vec<String>,
}

#[derive(Clone, Default, Deserialize)]
struct Contact {
    phone: Option<String>,
    mapping: Option<String>,
    #[serde(default)]
    labels: Vec<Label>,
}

#[derive(Clone, Deserialize)]
struct Label {
    field: String,
    value: Option<String>,
    jid: Option<String>,
}

/// What was last asked for, unless a newer state retired it; else what was observed.
fn effective(intent: Option<&Intent>, observed: Option<bool>) -> Option<bool> {
    intent
        .filter(|intent| intent.superseded.is_none())
        .and_then(|intent| intent.value)
        .or(observed)
}

impl Row {
    pub fn unread(&self) -> Option<bool> {
        let intent = self.pending.as_ref().and_then(|both| both.unread.as_ref());
        effective(intent, self.unread)
    }

    pub fn archived(&self) -> Option<bool> {
        let intent = self
            .pending
            .as_ref()
            .and_then(|both| both.archived.as_ref());
        effective(intent, self.archived)
    }

    /// Every address of the person, when the runtime joined two chats into this row.
    pub fn jids(&self) -> Vec<String> {
        let mut jids = vec![self.jid.clone()];
        for jid in self.joined.iter().flat_map(|joined| &joined.jids) {
            if !jids.contains(jid) {
                jids.push(jid.clone());
            }
        }
        jids
    }

    /// The newest message that came.
    pub fn incoming(&self) -> Option<&str> {
        self.latest_incoming.as_ref()?.id.as_deref()
    }

    /// WhatsApp Web lists no chat that holds only system notices, and no status posts.
    pub fn is_listed(&self) -> bool {
        self.last_message.is_some() && self.jid != "status@broadcast"
    }

    /// The saved name, else the business name, else the one people gave themselves, else the
    /// number. A number is never read from a LID.
    pub fn title(&self) -> String {
        let nobody = Contact::default();
        let contact = self.contact.as_ref().unwrap_or(&nobody);
        contact.title(&self.jid, self.name.as_deref())
    }
}

impl Contact {
    /// Without the number, which is no name. `chat` is what the chat itself is called.
    fn name(&self, jid: &str, chat: Option<&str>) -> Option<String> {
        let conflict = self.mapping.as_deref() == Some("conflict");
        let label = |field: &str| {
            self.labels
                .iter()
                .filter(|label| label.field == field)
                .filter(|label| !conflict || label.jid.as_deref() == Some(jid))
                .find_map(|label| line(label.value.as_deref()?))
        };
        label("name")
            .or_else(|| line(chat?))
            .or_else(|| label("verifiedName"))
            .or_else(|| label("notify").map(|name| format!("~{name}")))
    }

    fn title(&self, jid: &str, chat: Option<&str>) -> String {
        let phone = || line(self.phone.as_deref()?).map(|phone| format_phone(&phone));
        self.name(jid, chat)
            .or_else(phone)
            .or_else(|| address_phone(jid))
            .unwrap_or_else(|| {
                let unnamed = if is_group(jid) {
                    "Grupo sem nome"
                } else {
                    "Contato sem nome"
                };
                unnamed.to_owned()
            })
    }
}

pub fn is_group(jid: &str) -> bool {
    jid.ends_with("@g.us")
}

/// The answer of `contact`, which gives each label with where it came from.
#[derive(Default, Deserialize)]
pub struct Person {
    phone: Option<String>,
    mapping: Option<Mapping>,
    #[serde(default)]
    contacts: Vec<Source>,
}

#[derive(Deserialize)]
struct Mapping {
    status: Option<String>,
}

#[derive(Deserialize)]
struct Source {
    jid: Option<String>,
    metadata: Option<HashMap<String, Value>>,
}

impl Person {
    /// What a conversation calls this address.
    pub fn title(self, jid: &str) -> String {
        self.contact().title(jid, None)
    }

    /// Only a name that the runtime knows, never a number.
    pub fn name(self, jid: &str) -> Option<String> {
        self.contact().name(jid, None)
    }

    fn contact(self) -> Contact {
        let labels = self.contacts.into_iter().flat_map(|source| {
            let jid = source.jid;
            let fields = source.metadata.unwrap_or_default().into_iter();
            fields.map(move |(field, entry)| Label {
                field,
                value: entry["value"].as_str().map(str::to_owned),
                jid: jid.clone(),
            })
        });
        Contact {
            labels: labels.collect(),
            phone: self.phone,
            mapping: self.mapping.and_then(|mapping| mapping.status),
        }
    }
}

/// One row of `messages`.
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Message {
    pub id: Option<String>,
    /// Who wrote it, in a group.
    pub participant: Option<String>,
    from_me: bool,
    timestamp: Option<i64>,
    deletion: Option<Deletion>,
    text: Option<String>,
    /// Only a runtime that knows them says so, and only when there are any.
    mentions: Option<Vec<String>>,
    /// Everyone in its group, whom the text has as `@all`.
    #[serde(default)]
    mentions_everyone: bool,
    content_type: Option<String>,
    stub_type: Option<i64>,
    edit_of: Option<IgnoredAny>,
    media: Option<Media>,
    /// To be seen once, and its content did not come. Else `media` says it.
    view_once: Option<bool>,
    contacts: Option<Cards>,
}

#[derive(Clone, Deserialize)]
struct Deletion {
    source: Option<IgnoredAny>,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Media {
    file_name: Option<String>,
    view_once: Option<bool>,
}

#[derive(Clone, Deserialize)]
struct Cards {
    #[serde(default)]
    cards: Vec<Card>,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Card {
    display_name: Option<String>,
    name: Option<String>,
}

/// What a message to be seen once says, as in the interface (`onceNotice` of `message.ts`).
const ONCE: &str = "Visualização única · abra no celular";

/// A message that took longer than this to be stored is an old one.
const OLD_SECONDS: i64 = 300;

/// Content that is not a message a person wrote to the chat, or is about another one.
const NOTICES: [&str; 9] = [
    "reactionMessage",
    "encReactionMessage",
    "protocolMessage",
    "senderKeyDistributionMessage",
    "pollUpdateMessage",
    "call",
    "pinInChatMessage",
    "keepInChatMessage",
    "encEventResponseMessage",
];

/// How WhatsApp writes everyone after an `@`, in every language.
const EVERYONE: &str = "all";

impl Message {
    pub fn is_deleted(&self) -> bool {
        self.deletion
            .as_ref()
            .is_some_and(|deletion| deletion.source.is_some())
    }

    /// To be seen once, on the phone.
    fn is_once(&self) -> bool {
        let media = self.media.as_ref().and_then(|media| media.view_once);
        self.view_once == Some(true) || media == Some(true)
    }

    /// Something a person wrote just now, readable, and not an edit or a notice. `stored` is
    /// when the runtime journaled it, in milliseconds.
    pub fn is_new(&self, stored: i64) -> bool {
        !self.from_me
            && !self.is_deleted()
            && self.edit_of.is_none()
            // Any stub is a system notice, or content that did not come yet.
            && self.stub_type.unwrap_or(0) == 0
            && match self.content_type.as_deref() {
                Some(kind) => !NOTICES.contains(&kind),
                None => self.is_once(),
            }
            && self
                .timestamp
                .is_some_and(|at| stored / 1000 - at <= OLD_SECONDS)
    }

    /// Whom the text names, in its order: how each is written after an `@`, and the address,
    /// without the device that some mentions have.
    pub fn mentions(&self) -> Vec<(String, String)> {
        let text = clean(self.text.as_deref().unwrap_or_default());
        let mut found: Vec<(usize, String, String)> = Vec::new();
        for jid in self.mentions.iter().flatten() {
            let Some((user, server)) = jid.split_once('@').filter(|(user, _)| !user.is_empty())
            else {
                continue;
            };
            let person = user.split(':').next().unwrap_or(user);
            for written in [user, person] {
                let other = |(_, known, _): &(usize, String, String)| known != written;
                if let Some(at) = text.find(&format!("@{written}"))
                    && (written == user || found.iter().all(other))
                {
                    found.push((at, written.to_owned(), format!("{person}@{server}")));
                }
                if person == user {
                    break;
                }
            }
        }
        found.sort_by_key(|(at, _, _)| *at);
        let found = found.into_iter();
        found.map(|(_, written, jid)| (written, jid)).collect()
    }

    /// For a message of this chat, before any name is known.
    pub fn names(&self, chat: &str) -> Names {
        let everyone = self
            .mentions_everyone
            .then(|| (EVERYONE.to_owned(), Some("todos".to_owned())));
        Names {
            known: everyone.into_iter().collect(),
            hide: is_group(chat) || self.mentions.is_some(),
        }
    }

    pub fn body(&self, names: &Names) -> String {
        if self.is_once() {
            let kind = self.content_type.as_deref().and_then(media_kind);
            return kind.map_or_else(|| ONCE.to_owned(), |(icon, _)| format!("{icon} {ONCE}"));
        }
        let said = self.text.as_deref().map(clean);
        let said = said.and_then(|text| shorten(&names.put_in(&text)));
        let Some((icon, kind)) = self.content_type.as_deref().and_then(media_kind) else {
            return said.unwrap_or_else(|| "Mensagem".to_owned());
        };
        let card = self.contacts.as_ref().and_then(|list| list.cards.first());
        let named = || {
            let file = self.media.as_ref().and_then(|file| file.file_name.as_ref());
            file.or_else(|| card?.display_name.as_ref())
                .or_else(|| card?.name.as_ref())
                .and_then(|name| line(name))
        };
        let words = said.or_else(named).unwrap_or_else(|| kind.to_owned());
        format!("{icon} {words}")
    }
}

fn media_kind(content_type: &str) -> Option<(&'static str, &'static str)> {
    Some(match content_type {
        "imageMessage" => ("📷", "Foto"),
        "videoMessage" => ("🎥", "Vídeo"),
        "ptvMessage" => ("🎥", "Recado de vídeo"),
        "audioMessage" => ("🎤", "Áudio"),
        "documentMessage" => ("📄", "Documento"),
        "stickerMessage" | "lottieStickerMessage" => ("💟", "Figurinha"),
        "contactMessage" => ("👤", "Contato"),
        "contactsArrayMessage" => ("👤", "Contatos"),
        "locationMessage" => ("📍", "Localização"),
        "liveLocationMessage" => ("📍", "Localização em tempo real"),
        "pollCreationMessage" | "pollCreationMessageV3" => ("📊", "Enquete"),
        _ => return None,
    })
}

/// Unicode's format characters (Cf), but the joiner that emoji need: they are invisible, and
/// some reorder the text around them.
fn is_invisible(letter: char) -> bool {
    letter != '\u{200d}'
        && matches!(letter,
            '\u{ad}' | '\u{600}'..='\u{605}' | '\u{61c}' | '\u{6dd}' | '\u{70f}'
            | '\u{890}'..='\u{891}' | '\u{8e2}' | '\u{180e}' | '\u{200b}'..='\u{200f}'
            | '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{2064}' | '\u{2066}'..='\u{206f}'
            | '\u{feff}' | '\u{fff9}'..='\u{fffb}' | '\u{110bd}' | '\u{110cd}'
            | '\u{13430}'..='\u{1343f}' | '\u{1bca0}'..='\u{1bca3}'
            | '\u{1d173}'..='\u{1d17a}' | '\u{e0001}' | '\u{e0020}'..='\u{e007f}')
}

/// Untrusted text on one line, without what nobody sees.
fn clean(text: &str) -> String {
    let mut result = String::new();
    for letter in text.chars().filter(|letter| !is_invisible(*letter)) {
        if letter.is_whitespace() {
            if !result.is_empty() && !result.ends_with(' ') {
                result.push(' ');
            }
        } else if !letter.is_control() {
            result.push(letter);
        }
    }
    result.truncate(result.trim_end().len());
    result
}

/// Spaces do not count for the limit. `None` when there is nothing.
fn shorten(text: &str) -> Option<String> {
    let mut letters = text
        .char_indices()
        .filter(|(_, letter)| !letter.is_whitespace());
    let kept = match letters.nth(KEPT) {
        Some((end, _)) => format!("{}…", &text[..end]),
        None => text.to_owned(),
    };
    (!kept.is_empty()).then_some(kept)
}

/// Both.
fn line(text: &str) -> Option<String> {
    shorten(&clean(text))
}

/// What to write for each mention of a text. The text itself has only `@` and digits, which can
/// be a LID's or a number's.
#[derive(Default)]
pub struct Names {
    /// By what is written; `None` for whom no name is known.
    known: HashMap<String, Option<String>>,
    /// Whether long digits after an `@` are taken for a mention that is not in `known`: an older
    /// runtime does not say what is one, and in a group they are.
    hide: bool,
}

impl Names {
    pub fn add(&mut self, written: String, name: Option<String>) {
        let known = self.known.entry(written).or_insert_with(|| name.clone());
        // Two addresses are written the same: nothing tells which one it is.
        if *known != name {
            *known = None;
        }
    }

    fn put_in(&self, text: &str) -> String {
        // Digits end where another character comes, and the one word at the end of a word.
        let goes_on = |written: &str, end: &str| {
            end.starts_with(|next: char| {
                next.is_ascii_digit()
                    || (written == EVERYONE && (next.is_ascii_alphabetic() || next == '_'))
            })
        };
        let mut result = String::new();
        let mut rest = text;
        while let Some(at) = rest.find('@') {
            let (before, after) = (&rest[..at], &rest[at + 1..]);
            let inside_word = before.ends_with(|letter: char| letter.is_alphanumeric());
            let digits = after
                .bytes()
                .take_while(|byte| byte.is_ascii_digit())
                .count();
            let mention = self
                .known
                .iter()
                .filter(|(written, _)| {
                    let end = after.strip_prefix(written.as_str());
                    end.is_some_and(|end| !goes_on(written, end))
                })
                .max_by_key(|(written, _)| written.len());
            let (name, length) = match mention {
                Some((written, name)) => (name.as_deref().unwrap_or("contato"), written.len()),
                None if self.hide && digits >= 8 && !inside_word => ("contato", digits),
                None => ("", 0),
            };
            result.push_str(before);
            result.push('@');
            result.push_str(name);
            rest = &after[length..];
        }
        result + rest
    }
}

/// Grouped as WhatsApp writes it, for display only.
fn format_phone(phone: &str) -> String {
    let digits = phone.strip_prefix('+').unwrap_or_default();
    if digits.is_empty() || !digits.bytes().all(|byte| byte.is_ascii_digit()) {
        return phone.to_owned();
    }
    let (country, area) = match digits.len() {
        12 | 13 if digits.starts_with("55") => (2, 2),
        11 if digits.starts_with('1') => (1, 3),
        _ => return phone.to_owned(),
    };
    let (country, rest) = digits.split_at(country);
    let (area, rest) = rest.split_at(area);
    let (start, end) = rest.split_at(rest.len() - 4);
    format!("+{country} {area} {start}-{end}")
}

/// A number only from a phone-number address, never from a LID.
fn address_phone(jid: &str) -> Option<String> {
    let digits = jid.strip_suffix("@s.whatsapp.net")?;
    let valid = !digits.is_empty() && digits.bytes().all(|byte| byte.is_ascii_digit());
    valid.then(|| format_phone(&format!("+{digits}")))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const LID: &str = "9000100002@lid";

    fn message(change: Value) -> Message {
        let mut row = json!({
            "id": "A", "fromMe": false, "timestamp": 1000, "text": "Oi",
            "contentType": "conversation", "stubType": null, "editOf": null,
            "deletion": { "status": "unknown", "source": null },
        });
        for (field, value) in change.as_object().unwrap() {
            row[field] = value.clone();
        }
        serde_json::from_value(row).unwrap()
    }

    #[test]
    fn only_what_a_person_wrote_just_now_is_new() {
        let at = 1000 * 1000;
        assert!(message(json!({})).is_new(at));
        assert!(message(json!({ "stubType": 0 })).is_new(at));
        for (change, what) in [
            (json!({ "fromMe": true }), "own or an agent's"),
            (json!({ "deletion": { "source": "revoke" } }), "deleted"),
            (json!({ "editOf": { "id": "B" } }), "edit"),
            (json!({ "contentType": "reactionMessage" }), "reaction"),
            (json!({ "contentType": "encReactionMessage" }), "reaction"),
            (json!({ "contentType": "protocolMessage" }), "protocol"),
            (json!({ "contentType": "pollUpdateMessage" }), "vote"),
            (json!({ "contentType": "call" }), "call"),
            (json!({ "contentType": "pinInChatMessage" }), "pin"),
            (json!({ "contentType": null }), "without content yet"),
            (json!({ "contentType": null, "stubType": 2 }), "ciphertext"),
            (json!({ "stubType": 39 }), "system notice"),
            (json!({ "timestamp": null }), "without a time"),
        ] {
            assert!(!message(change).is_new(at), "{what}");
        }
        // Its content never comes.
        let once = json!({ "contentType": null, "text": null, "viewOnce": true });
        assert!(message(once).is_new(at));
    }

    #[test]
    fn a_message_stored_five_minutes_later_is_old() {
        assert!(message(json!({})).is_new(1300 * 1000));
        assert!(!message(json!({})).is_new(1301 * 1000));
    }

    #[test]
    fn the_body_is_one_safe_line() {
        let body = |change| message(change).body(&Names::default());
        assert_eq!(body(json!({ "text": " a\n\u{202e}b\t c\u{7} " })), "a b c");
        assert_eq!(body(json!({ "text": null })), "Mensagem");
        assert_eq!(
            body(json!({ "text": null, "contentType": "imageMessage" })),
            "📷 Foto"
        );
        assert_eq!(
            body(json!({ "contentType": "imageMessage", "media": { "fileName": null } })),
            "📷 Oi"
        );
        let file = json!({ "text": null, "contentType": "documentMessage", "media": { "fileName": "a.pdf" } });
        assert_eq!(body(file), "📄 a.pdf");
        let card = json!({ "text": null, "contentType": "contactMessage", "contacts": { "cards": [{ "displayName": null, "name": "Bia" }] } });
        assert_eq!(body(card), "👤 Bia");
        let once = json!({ "text": "Legenda", "contentType": "imageMessage", "media": { "fileName": null, "viewOnce": true } });
        assert_eq!(body(once), "📷 Visualização única · abra no celular");
        let bare = json!({ "text": null, "contentType": null, "viewOnce": true });
        assert_eq!(body(bare), "Visualização única · abra no celular");
        let long = body(json!({ "text": "é".repeat(1000) }));
        assert_eq!(long.chars().count(), KEPT + 1);
    }

    #[test]
    fn a_title_follows_the_list() {
        let title = |jid: &str, name: Value, contact: Value| {
            let row = json!({ "jid": jid, "name": name, "contact": contact });
            serde_json::from_value::<Row>(row).unwrap().title()
        };
        let label = |field: &str, value: &str| json!({ "field": field, "value": value, "jid": "other@lid" });
        let pn = "12025550101@s.whatsapp.net";
        let all = [
            label("notify", "Próprio"),
            label("verifiedName", "Empresa"),
            label("name", "Salvo"),
        ];
        let of =
            |labels: &[Value]| json!({ "phone": null, "mapping": "unknown", "labels": labels });
        assert_eq!(title(pn, Value::Null, of(&all)), "Salvo");
        assert_eq!(title(pn, json!("Conversa"), of(&all[..2])), "Conversa");
        assert_eq!(title(pn, Value::Null, of(&all[..2])), "Empresa");
        assert_eq!(title(pn, Value::Null, of(&all[..1])), "~Próprio");
        assert_eq!(title(pn, Value::Null, Value::Null), "+1 202 555-0101");
        assert_eq!(
            title("9000@lid", Value::Null, Value::Null),
            "Contato sem nome"
        );
        let phone = json!({ "phone": "+12025550101", "mapping": "known", "labels": [] });
        assert_eq!(title("9000@lid", Value::Null, phone), "+1 202 555-0101");
        // No area code of Brazil is 00, so these are nobody's.
        assert_eq!(format_phone("+5500900000000"), "+55 00 90000-0000");
        assert_eq!(format_phone("+550000000000"), "+55 00 0000-0000");
        let group = "12036300000000@g.us";
        assert_eq!(title(group, json!("Clube"), Value::Null), "Clube");
        assert_eq!(title(group, Value::Null, Value::Null), "Grupo sem nome");
        // With contradictory evidence, only what was said of this very address counts.
        let conflict = json!({ "phone": null, "mapping": "conflict", "labels": all });
        assert_eq!(title("9000@lid", Value::Null, conflict), "Contato sem nome");
    }

    #[test]
    fn a_person_in_a_group_is_named_as_in_the_conversation() {
        let person = |jid: &str, phone: Value, metadata: Value| {
            let answer = json!({
                "phone": phone, "mapping": { "status": "unknown" },
                "contacts": [{ "jid": jid, "metadata": metadata }],
            });
            serde_json::from_value::<Person>(answer).unwrap().title(jid)
        };
        let lid = "9000100001@lid";
        let own = json!({ "notify": { "value": "Bia" } });
        assert_eq!(person(lid, Value::Null, own), "~Bia");
        // Neither the LID nor a number taken from it.
        assert_eq!(person(lid, Value::Null, json!({})), "Contato sem nome");
        assert_eq!(
            person(lid, json!("+12025550101"), json!({})),
            "+1 202 555-0101"
        );
    }

    const GROUP: &str = "120363000000001000@g.us";

    /// The text as shown, with the names of these people.
    fn told(chat: &str, text: &str, mentions: Value, people: &[(&str, &str)]) -> String {
        let message = message(json!({ "text": text, "mentions": mentions }));
        let mut names = message.names(chat);
        for (written, jid) in message.mentions() {
            let person = people.iter().find(|(other, _)| *other == jid);
            names.add(written, person.map(|(_, name)| (*name).to_owned()));
        }
        message.body(&names)
    }

    #[test]
    fn everyone_is_named_only_when_the_message_mentions_them() {
        let said = |everyone: Value| {
            let row = json!({ "text": "@all, @allan e @all", "mentionsEveryone": everyone });
            let message = message(row);
            message.body(&message.names(GROUP))
        };
        assert_eq!(said(json!(true)), "@todos, @allan e @todos");
        assert_eq!(said(json!(false)), "@all, @allan e @all");
    }

    #[test]
    fn an_older_runtime_hides_long_digits_only_in_groups() {
        for (text, shown) in [
            ("@9000100001 vem?", "@contato vem?"),
            ("Oi @12025550101, @9000100001", "Oi @contato, @contato"),
            ("bia@12345678.example @7 @ é", "bia@12345678.example @7 @ é"),
        ] {
            assert_eq!(told(GROUP, text, Value::Null, &[]), shown);
            assert_eq!(told(LID, text, Value::Null, &[]), text);
        }
    }

    #[test]
    fn a_mention_is_a_known_name_and_never_digits() {
        let people = [(LID, "Bia")];
        for (text, jid, shown) in [
            ("@9000100002, e (@9000100002)", LID, "@Bia, e (@Bia)"),
            ("@9000\u{200b}100002 oi", LID, "@Bia oi"),
            ("\u{2068}@9000100002\u{2069} oi", LID, "@Bia oi"),
            ("@9000100002 oi", "9000100002:3@lid", "@Bia oi"),
            ("@9000100002:3 oi", "9000100002:3@lid", "@Bia oi"),
            // Nothing says that these digits are that person.
            ("@90001000022 oi", LID, "@contato oi"),
            ("@9000100001 oi", "9000100001@lid", "@contato oi"),
            (
                "@12025550101-1500000000 oi",
                "12025550101-1500000000@g.us",
                "@contato oi",
            ),
            // No address at all.
            ("bia@example.com @ 5", "@lid", "bia@example.com @ 5"),
        ] {
            for chat in [GROUP, "12025550101@s.whatsapp.net"] {
                assert_eq!(told(chat, text, json!([jid]), &people), shown, "{text}");
            }
        }
    }

    #[test]
    fn two_addresses_written_the_same_name_nobody() {
        let number = "9000100002@s.whatsapp.net";
        for mentions in [json!([LID, number]), json!([number, LID])] {
            for people in [&[(LID, "Bia")][..], &[(LID, "Bia"), (number, "Caio")]] {
                let shown = told(GROUP, "@9000100002 oi", mentions.clone(), people);
                assert_eq!(shown, "@contato oi");
            }
        }
    }

    #[test]
    fn mentions_come_in_the_order_of_the_text_and_only_if_there() {
        let mentions = json!(["3@lid", "9000100001@lid", LID]);
        let message = message(json!({ "text": "@9000100002 @9000100001", "mentions": mentions }));
        let written = message.mentions().into_iter().map(|(written, _)| written);
        assert_eq!(written.collect::<Vec<_>>(), ["9000100002", "9000100001"]);
    }

    #[test]
    fn the_limit_does_not_count_spaces_nor_cut_a_mention_to_digits() {
        let words = "a ".repeat(KEPT);
        assert_eq!(told(LID, &words, Value::Null, &[]), words.trim_end());
        let text = format!("{} @9000100002", "a".repeat(KEPT - 4));
        let shown = told(LID, &text, json!([LID]), &[]);
        assert!(shown.ends_with("a @con…"), "{shown}");
    }

    #[test]
    fn a_number_is_no_name() {
        let person = |metadata: Value| {
            let answer = json!({
                "phone": "+12025550101",
                "contacts": [{ "jid": LID, "metadata": metadata }],
            });
            serde_json::from_value::<Person>(answer).unwrap().name(LID)
        };
        assert_eq!(person(json!({})), None);
        let own = json!({ "notify": { "value": "Bia" } });
        assert_eq!(person(own).as_deref(), Some("~Bia"));
    }

    #[test]
    fn a_pending_intent_counts_until_it_is_superseded() {
        let row = |pending: Value| -> Row {
            let row =
                json!({ "jid": "a@lid", "unread": true, "archived": false, "pending": pending });
            serde_json::from_value(row).unwrap()
        };
        assert_eq!(row(json!({})).unread(), Some(true));
        let asked = json!({ "unread": { "value": false }, "archived": { "value": true } });
        assert_eq!(row(asked.clone()).unread(), Some(false));
        assert_eq!(row(asked).archived(), Some(true));
        let old = json!({ "unread": { "value": false, "superseded": { "sequence": 1 } } });
        assert_eq!(row(old).unread(), Some(true));
    }
}
