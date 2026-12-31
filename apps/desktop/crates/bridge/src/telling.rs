//! What is read of an account for its notifications, and what one says about a message.

use crate::account::Account;
use crate::journal::{is_chat, read, read_one};
use crate::protocol::{Fault, Include, OtherState, ReadCommand, StateFilter};
use crate::settings::Detail;
use crate::wording::{Message, Person, Row, is_group};

/// Chats read at once, as the interface does.
pub const PAGE: u32 = 100;
/// The newest messages of a chat among which the ones that arrived are looked for.
const MESSAGES: u32 = 20;
/// People looked up for the mentions of one message. A message can name a whole group.
const MENTIONS: usize = 10;
/// In place of a text that is not to be shown.
pub const HIDDEN: &str = "Nova mensagem";

/// What a notification says about one message.
pub struct Told {
    pub id: String,
    /// `None` once it is deleted.
    pub body: Option<String>,
    pub is_new: bool,
}

pub async fn chats(account: &Account, unread: Option<StateFilter>) -> Result<Vec<Row>, Fault> {
    let command = ReadCommand::Chats {
        limit: PAGE,
        offset: 0,
        include: vec![Include::Contact, Include::LastMessage],
        unread,
        archived: Some(StateFilter::Other(OtherState::NotTrue)),
        with_messages: None,
        pinned: None,
    };
    read(account, command).await
}

/// Nothing when the runtime refuses the chat.
pub async fn messages(account: &Account, jid: &str) -> Result<Vec<Message>, Fault> {
    let command = ReadCommand::Messages {
        jid: jid.to_owned(),
        limit: MESSAGES,
        offset: 0,
        include: Vec::new(),
        has: None,
        before_id: None,
        after_id: None,
    };
    Ok(read_one(account, command).await?.unwrap_or_default())
}

/// Someone the runtime does not know, or cannot look up, is a person without a name.
async fn person(account: &Account, jid: &str) -> Result<Person, Fault> {
    let command = ReadCommand::Contact {
        jid: jid.to_owned(),
    };
    let answer: Option<Option<Person>> = read_one(account, command).await?;
    Ok(answer.flatten().unwrap_or_default())
}

/// What the notification says about a message: in a group, also who wrote it.
pub async fn tell(
    account: &Account,
    chat: &str,
    message: &Message,
    is_new: bool,
    detail: Detail,
) -> Result<Told, Fault> {
    let body = if message.is_deleted() {
        None
    } else if detail != Detail::Text {
        Some(HIDDEN.to_owned())
    } else {
        let mut names = message.names(chat);
        for (index, (written, jid)) in message.mentions().into_iter().enumerate() {
            let person = if index < MENTIONS && is_chat(&jid) {
                person(account, &jid).await?
            } else {
                Person::default()
            };
            names.add(written, person.name(&jid));
        }
        let body = message.body(&names);
        match message.participant.as_ref().filter(|_| is_group(chat)) {
            Some(jid) => {
                let author = person(account, jid).await?.title(jid);
                Some(format!("{author}: {body}"))
            }
            None => Some(body),
        }
    };
    Ok(Told {
        id: message.id.clone().unwrap_or_default(),
        body,
        is_new,
    })
}
