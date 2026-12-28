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
    content_type: Option<String>,
    stub_type: Option<i64>,
    edit_of: Option<IgnoredAny>,
    media: Option<Media>,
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

impl Message {
    pub fn is_deleted(&self) -> bool {
        self.deletion
            .as_ref()
            .is_some_and(|deletion| deletion.source.is_some())
    }

    /// Something a person wrote just now, readable, and not an edit or a notice. `stored` is
    /// when the runtime journaled it, in milliseconds.
    pub fn is_new(&self, stored: i64) -> bool {
        !self.from_me
            && !self.is_deleted()
            && self.edit_of.is_none()
            // Any stub is a system notice, or content that did not come yet.
            && self.stub_type.unwrap_or(0) == 0
            && self
                .content_type
                .as_deref()
                .is_some_and(|kind| !NOTICES.contains(&kind))
            && self
                .timestamp
                .is_some_and(|at| stored / 1000 - at <= OLD_SECONDS)
    }

    /// Whom the text names, each written in it as `@` and what is before the `@` of the JID.
    pub fn mentions(&self) -> impl Iterator<Item = (&str, &str)> {
        let text = self.text.as_deref().unwrap_or_default();
        let jids = self.mentions.iter().flatten();
        jids.filter_map(|jid| Some((jid.split_once('@')?.0, jid.as_str())))
            .filter(move |(user, _)| text.contains(&format!("@{user}")))
    }

    pub fn body(&self, names: &Names) -> String {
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

/// `None` when there is nothing.
fn shorten(text: &str) -> Option<String> {
    let mut result: String = text.chars().take(KEPT).collect();
    if result.len() < text.len() {
        result.push('…');
    }
    (!result.is_empty()).then_some(result)
}

/// Both.
fn line(text: &str) -> Option<String> {
    shorten(&clean(text))
}

/// What to write for each mention of a text. The text itself has only `@` and digits, which can
/// be a LID's or a number's.
#[derive(Default)]
pub struct Names {
    /// By those digits; `None` for whom no name is known.
    known: HashMap<String, Option<String>>,
    /// An older runtime does not say what is a mention. In a group, long digits are.
    group: bool,
}

impl Names {
    pub fn new(chat: &str) -> Self {
        Self {
            known: HashMap::new(),
            group: is_group(chat),
        }
    }

    pub fn add(&mut self, user: &str, name: Option<String>) {
        self.known.insert(user.to_owned(), name);
    }

    fn put_in(&self, text: &str) -> String {
        let mut result = String::new();
        let mut rest = text;
        while let Some(at) = rest.find('@') {
            let (before, after) = rest.split_at(at);
            let digits = after[1..]
                .bytes()
                .take_while(|byte| byte.is_ascii_digit())
                .count();
            let (user, end) = after[1..].split_at(digits);
            let inside_word = before.ends_with(|letter: char| letter.is_alphanumeric());
            let written = match self.known.get(user) {
                Some(name) => name.as_deref().unwrap_or("contato"),
                None if self.group && digits >= 8 && !inside_word => "contato",
                None => user,
            };
            result.push_str(before);
            result.push('@');
            result.push_str(written);
            rest = end;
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

    #[test]
    fn a_mention_is_a_known_name_and_never_digits() {
        let group = "120363000000001000@g.us";
        let put = |names: &Names, text: &str| names.put_in(text);
        // From an older runtime, only long digits in a group.
        let old = Names::new(group);
        for (text, shown) in [
            ("@9000100001 vem?", "@contato vem?"),
            ("Oi @12025550101, @9000100001", "Oi @contato, @contato"),
            ("bia@12345678.example @7 @ é", "bia@12345678.example @7 @ é"),
        ] {
            assert_eq!(put(&old, text), shown);
        }
        assert_eq!(put(&Names::new(LID), "@9000100001"), "@9000100001");
        for chat in [group, LID] {
            let mut names = Names::new(chat);
            names.add("9000100002", Some("Bia".to_owned()));
            names.add("9000100001", None);
            assert_eq!(
                put(&names, "@9000100002, e @9000100001? (@9000100002)"),
                "@Bia, e @contato? (@Bia)"
            );
            // Longer digits are not that mention.
            assert!(!put(&names, "@90001000022").contains("Bia"));
        }
    }

    #[test]
    fn a_mention_cut_by_the_limit_leaves_no_digits() {
        let text = format!("{} @9000100002", "a".repeat(KEPT - 5));
        let message = message(json!({ "text": text, "mentions": [LID] }));
        let mentions: Vec<_> = message.mentions().collect();
        assert_eq!(mentions, [("9000100002", LID)]);
        let mut names = Names::new(LID);
        names.add("9000100002", None);
        let body = message.body(&names);
        assert!(body.ends_with(" @con…"), "{body}");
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
