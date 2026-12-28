//! What just arrived and must be notified, and how many chats are unread. It follows the
//! terminal interface's rules (`apps/tui/src/tui-notify.ts` and `tui-arrivals.ts`), with one
//! notification for each chat. It only reads, and only when a journal moves.

use std::collections::{HashMap, HashSet};
use std::convert::Infallible;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Deserialize;
use serde::de::DeserializeOwned;

use crate::account::{Account, AccountState, Status};
use crate::protocol::{Fault, Include, OtherState, ReadCommand, StateFilter};
use crate::settings::Detail;
use crate::wording::{Message, Person, Row, is_group};

/// After this long without the journal, what arrived meanwhile is no longer news.
const MISSED_MS: i64 = 60_000;
/// A chat is quiet this long before it makes itself heard again.
const QUIET_MS: i64 = 30_000;
/// Chats read at once, as the interface does.
const PAGE: u32 = 100;
/// Journal entries the runtime gives at once.
const ENTRIES: usize = 100;
/// The newest messages of a chat among which the ones that arrived are looked for.
const MESSAGES: u32 = 20;

/// For the system, not for the interface.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum News {
    /// Shows it in the place of the chat's earlier one.
    Show(Notice),
    /// The chat was opened, read or archived, or the message was deleted.
    Withdraw { account: String, chat: String },
    /// For the app's icon: nothing, a number, or that it is not known.
    Badge(Option<String>),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Notice {
    pub account: String,
    /// The JID that opens it.
    pub chat: String,
    pub title: String,
    pub body: String,
    /// False while the chat is still talking: the text changes without a sound or a banner.
    pub alert: bool,
}

pub type NewsSink = Arc<dyn Fn(News) + Send + Sync>;

/// The journal's position, and when it was read, in milliseconds of the wall clock: other
/// clocks stop while the computer sleeps.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Beat {
    pub sequence: u64,
    pub at: i64,
}

impl Beat {
    pub fn now(sequence: u64) -> Self {
        let since = SystemTime::now().duration_since(UNIX_EPOCH);
        Self {
            sequence,
            at: since.map_or(0, |time| time.as_millis() as i64),
        }
    }

    /// From where to read on, unless too much time passed or the journal is another one.
    fn after(self, heard: Option<Self>) -> Option<Self> {
        heard.filter(|heard| {
            heard.sequence <= self.sequence && self.at.abs_diff(heard.at) <= MISSED_MS as u64
        })
    }
}

/// Unread chats of one account, as far as it is known.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Count {
    /// The app has just opened.
    Waiting,
    Unknown,
    Known {
        count: usize,
        more: bool,
    },
}

/// The number on the icon, for all accounts together. What is not known is never left out
/// silently: `3+` is at least three, and `?` is nothing known. `None` while the app opens.
fn label(counts: impl Iterator<Item = Count>) -> Option<Option<String>> {
    let (mut sum, mut uncertain) = (0, false);
    for count in counts {
        match count {
            Count::Waiting => return None,
            Count::Unknown => uncertain = true,
            Count::Known { count, more } => {
                sum += count;
                uncertain |= more;
            }
        }
    }
    Some(match (sum, uncertain) {
        (0, false) => None,
        (0, true) => Some("?".to_owned()),
        (sum, false) => Some(sum.to_string()),
        (sum, true) => Some(format!("{sum}+")),
    })
}

/// A notification on show.
#[derive(Clone)]
struct Shown {
    chat: String,
    jids: Vec<String>,
    /// The message it is about.
    id: String,
    body: String,
}

/// One account's notifications. Nothing in it is shared with another account.
struct Desk {
    account: String,
    count: Count,
    shown: Vec<Shown>,
    /// When each chat last had a message, until it is read here.
    bursts: HashMap<String, i64>,
}

struct Desks {
    all: Vec<Desk>,
    /// The chat the interface has on screen: account and JID.
    open: Option<(String, String)>,
    focused: bool,
    badge: Option<String>,
}

/// Every account's notifications, and what the owner is looking at.
pub struct Newsroom {
    sink: NewsSink,
    desks: Mutex<Desks>,
}

/// What was read about a chat with a notification, or with something that arrived.
struct Update {
    row: Option<Row>,
    jids: Vec<String>,
    /// The newest message that is news, or the one on show when it was read again.
    message: Option<Told>,
}

struct Told {
    id: String,
    /// `None` once it is deleted.
    body: Option<String>,
    is_new: bool,
}

fn overlap(some: &[String], others: &[String]) -> bool {
    some.iter().any(|jid| others.contains(jid))
}

impl Desks {
    fn is_watched(&self, account: &str, jids: &[String]) -> bool {
        self.focused
            && self
                .open
                .as_ref()
                .is_some_and(|(open, jid)| open == account && jids.contains(jid))
    }
}

impl Newsroom {
    pub fn new(accounts: impl Iterator<Item = String>, sink: NewsSink) -> Self {
        let all = accounts.map(|account| Desk {
            account,
            count: Count::Waiting,
            shown: Vec::new(),
            bursts: HashMap::new(),
        });
        Self {
            sink,
            desks: Mutex::new(Desks {
                all: all.collect(),
                open: None,
                focused: false,
                badge: None,
            }),
        }
    }

    // Held while telling the sink, so a notification never comes after its withdrawal.
    fn lock(&self) -> MutexGuard<'_, Desks> {
        self.desks.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn set_count(&self, desks: &mut Desks, account: &str, count: Count) {
        for desk in &mut desks.all {
            if desk.account == account {
                desk.count = count;
            }
        }
        if let Some(badge) = label(desks.all.iter().map(|desk| desk.count))
            && badge != desks.badge
        {
            desks.badge.clone_from(&badge);
            (self.sink)(News::Badge(badge));
        }
    }

    pub fn state(&self, state: &AccountState) {
        // While it confirms a runtime again, a moment, the last number stays.
        if matches!(state.status, Status::Offline | Status::WrongAccount) {
            self.set_count(&mut self.lock(), &state.account, Count::Unknown);
        }
    }

    pub fn set_open(&self, open: Option<(String, String)>) {
        let mut desks = self.lock();
        desks.open = open;
        self.look(&mut desks);
    }

    pub fn set_focused(&self, focused: bool) {
        let mut desks = self.lock();
        desks.focused = focused;
        self.look(&mut desks);
    }

    /// What the owner sees now needs no notification, and is no longer a burst.
    fn look(&self, desks: &mut Desks) {
        let Some((account, jid)) = desks.open.clone().filter(|_| desks.focused) else {
            return;
        };
        if let Some(desk) = desks.all.iter_mut().find(|desk| desk.account == account) {
            self.withdraw(desk, &[jid]);
        }
    }

    fn withdraw(&self, desk: &mut Desk, jids: &[String]) {
        for jid in jids {
            desk.bursts.remove(jid);
        }
        for shown in desk
            .shown
            .extract_if(.., |shown| overlap(&shown.jids, jids))
        {
            for jid in &shown.jids {
                desk.bursts.remove(jid);
            }
            (self.sink)(News::Withdraw {
                account: desk.account.clone(),
                chat: shown.chat,
            });
        }
    }

    fn is_counted(&self, account: &str) -> bool {
        let desks = self.lock();
        let desk = desks.all.iter().find(|desk| desk.account == account);
        desk.is_some_and(|desk| matches!(desk.count, Count::Known { .. }))
    }

    fn shown(&self, account: &str) -> Vec<Shown> {
        let desks = self.lock();
        let desk = desks.all.iter().find(|desk| desk.account == account);
        desk.map_or_else(Vec::new, |desk| desk.shown.clone())
    }

    fn update(&self, account: &str, update: Update, now: i64) {
        let mut desks = self.lock();
        let jids = &update.jids;
        let watched = desks.is_watched(account, jids);
        let Some(desk) = desks.all.iter_mut().find(|desk| desk.account == account) else {
            return;
        };
        let gone = update
            .row
            .as_ref()
            .is_none_or(|row| row.unread() == Some(false) || row.archived() == Some(true));
        if watched || gone {
            self.withdraw(desk, jids);
            return;
        }
        let (Some(row), Some(told)) = (update.row, update.message) else {
            return;
        };
        let Some(body) = told.body else {
            self.withdraw(desk, jids);
            return;
        };
        let mut alert = false;
        if told.is_new {
            // The chat can have had the person's other JID as name.
            let last = jids.iter().filter_map(|jid| desk.bursts.remove(jid)).max();
            desk.bursts.insert(row.jid.clone(), now);
            alert = last.is_none_or(|last| now - last >= QUIET_MS);
        } else if !desk
            .shown
            .iter()
            .any(|shown| shown.id == told.id && shown.body != body)
        {
            return;
        }
        for old in desk
            .shown
            .extract_if(.., |shown| overlap(&shown.jids, jids))
        {
            if old.chat != row.jid {
                (self.sink)(News::Withdraw {
                    account: account.to_owned(),
                    chat: old.chat,
                });
            }
        }
        desk.shown.push(Shown {
            chat: row.jid.clone(),
            jids: jids.clone(),
            id: told.id,
            body: body.clone(),
        });
        (self.sink)(News::Show(Notice {
            account: account.to_owned(),
            title: row.title(),
            chat: row.jid,
            body,
            alert,
        }));
    }
}

#[derive(Default)]
struct Journal {
    /// When each message was stored, by the JID and ID it is stored under.
    arrived: HashMap<String, HashMap<String, i64>>,
    /// Chats where anything happened, also an edit or a deletion.
    touched: HashSet<String>,
}

/// People and groups: not status posts or channels.
fn is_chat(jid: &str) -> bool {
    jid.ends_with("@s.whatsapp.net") || jid.ends_with("@lid") || is_group(jid)
}

/// Whether a chat of the main list notifies. A muted one does too, for now: the runtime does
/// not know which chats are muted. When its rows say so, they are left out here.
fn notifies(row: &Row) -> bool {
    row.is_listed()
}

#[derive(Deserialize)]
struct Entry {
    sequence: u64,
    at: i64,
    data: Upsert,
}

#[derive(Deserialize)]
struct Upsert {
    r#type: Option<String>,
    #[serde(default)]
    keys: Vec<Key>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Key {
    remote_jid: Option<String>,
    id: Option<String>,
    from_me: Option<bool>,
}

async fn read<T: DeserializeOwned>(account: &Account, command: ReadCommand) -> Result<T, Fault> {
    let answer = account.call(&command).await?;
    serde_json::from_str(answer.get()).map_err(|_| Fault::Protocol)
}

/// What the journal recorded after `heard`, up to `beat`: the next beat tells the rest.
async fn journal(account: &Account, heard: Beat, beat: Beat) -> Result<Journal, Fault> {
    let mut journal = Journal::default();
    let mut after = heard.sequence;
    while after < beat.sequence {
        let command = ReadCommand::Events {
            after,
            tail: None,
            kind: Some("messages.upsert".to_owned()),
        };
        let entries: Vec<Entry> = read(account, command).await?;
        let full = entries.len() >= ENTRIES;
        for entry in entries {
            if entry.sequence <= after {
                return Err(Fault::Protocol);
            }
            after = entry.sequence;
            if after > beat.sequence {
                break;
            }
            // `append` is history, own sends and what waited for a reconnection.
            let live = entry.data.r#type.as_deref() == Some("notify");
            for key in entry.data.keys {
                let (Some(jid), Some(id)) = (key.remote_jid, key.id) else {
                    continue;
                };
                if !is_chat(&jid) {
                    continue;
                }
                if live && key.from_me == Some(false) {
                    let ids = journal.arrived.entry(jid.clone()).or_default();
                    ids.insert(id, entry.at);
                }
                journal.touched.insert(jid);
            }
        }
        if !full {
            break;
        }
    }
    Ok(journal)
}

async fn chats(account: &Account, unread: Option<StateFilter>) -> Result<Vec<Row>, Fault> {
    let command = ReadCommand::Chats {
        limit: PAGE,
        offset: 0,
        include: vec![Include::Contact, Include::LastMessage],
        unread,
        archived: Some(StateFilter::Other(OtherState::NotTrue)),
    };
    read(account, command).await
}

async fn messages(account: &Account, jid: &str) -> Result<Vec<Message>, Fault> {
    let command = ReadCommand::Messages {
        jid: jid.to_owned(),
        limit: MESSAGES,
        offset: 0,
        include: Vec::new(),
    };
    read(account, command).await
}

/// What the notification says about a message: in a group, also who wrote it.
async fn tell(
    account: &Account,
    chat: &str,
    message: &Message,
    is_new: bool,
) -> Result<Told, Fault> {
    let body = if message.is_deleted() {
        None
    } else if account.detail() != Detail::Text {
        Some("Nova mensagem".to_owned())
    } else if let Some(jid) = message.participant.as_ref().filter(|_| is_group(chat)) {
        let command = ReadCommand::Contact { jid: jid.clone() };
        // Someone the runtime does not know, or cannot look up, still wrote the message.
        let person = match read::<Option<Person>>(account, command).await {
            Ok(person) => person,
            Err(Fault::Refused(_)) => None,
            Err(fault) => return Err(fault),
        };
        let name = person.unwrap_or_default().title(jid);
        Some(format!("{name}: {}", message.body()))
    } else {
        Some(message.body())
    };
    Ok(Told {
        id: message.id.clone().unwrap_or_default(),
        body,
        is_new,
    })
}

/// Everything is read before anything is told, so trying again tells nothing twice.
async fn look(
    account: &Account,
    room: &Newsroom,
    heard: Option<Beat>,
    beat: Beat,
) -> Result<(), Fault> {
    let number = account.number();
    let journal = match heard {
        Some(heard) if account.detail() != Detail::Off => journal(account, heard, beat).await?,
        _ => Journal::default(),
    };
    let unread = chats(account, Some(StateFilter::Is(true))).await?;
    let mut updates: Vec<Update> = Vec::new();
    if !journal.arrived.is_empty() {
        // Their newest activity puts these chats on the main list's first page.
        for row in chats(account, None).await? {
            let jids = row.jids();
            let ids: HashMap<&String, i64> = jids
                .iter()
                .filter_map(|jid| journal.arrived.get(jid))
                .flat_map(|ids| ids.iter().map(|(id, at)| (id, *at)))
                .collect();
            if ids.is_empty() || !notifies(&row) {
                continue;
            }
            let messages = messages(account, &row.jid).await?;
            let is_news = |message: &&Message| {
                let id = message.id.as_ref();
                id.and_then(|id| ids.get(id))
                    .is_some_and(|stored| message.is_new(*stored))
            };
            // An edit or a reaction is no news, but can be about the message on show.
            let Some(message) = messages.iter().find(is_news) else {
                continue;
            };
            updates.push(Update {
                message: Some(tell(account, &row.jid, message, true).await?),
                row: Some(row),
                jids,
            });
        }
    }
    for Shown { id, jids, .. } in room.shown(number) {
        if updates.iter().any(|update| overlap(&update.jids, &jids)) {
            continue;
        }
        let listed = unread.iter().find(|row| jids.contains(&row.jid));
        let jid = &jids[0];
        let row = match listed {
            Some(row) => Some(row.clone()),
            // Not known to be unread is not the same as read.
            None => read(account, ReadCommand::Chat { jid: jid.clone() }).await?,
        };
        let mut told = None;
        if jids.iter().any(|jid| journal.touched.contains(jid)) {
            let messages = messages(account, jid).await?;
            let on_show = |message: &&Message| message.id.as_ref() == Some(&id);
            if let Some(message) = messages.iter().find(on_show) {
                told = Some(tell(account, jid, message, false).await?);
            }
        }
        updates.push(Update {
            row,
            jids,
            message: told,
        });
    }

    for update in updates {
        room.update(number, update, beat.at);
    }
    let shown: HashSet<&String> = unread
        .iter()
        .filter(|row| row.is_listed())
        .map(|row| &row.jid)
        .collect();
    let count = Count::Known {
        count: shown.len(),
        more: unread.len() >= PAGE as usize,
    };
    let mut desks = room.lock();
    // An answer from before a disconnection says nothing about now.
    if account.state().status == Status::Connected {
        room.set_count(&mut desks, number, count);
    }
    Ok(())
}

/// Tells the news of one account for as long as the app runs.
pub async fn follow(account: Arc<Account>, room: Arc<Newsroom>) -> Infallible {
    let mut beats = account.beats.subscribe();
    let mut heard = None;
    loop {
        if beats.changed().await.is_err() {
            // The account holds the other end, so this cannot happen.
            std::future::pending::<()>().await;
        }
        let beat = *beats.borrow_and_update();
        let from = beat.after(heard);
        heard = Some(beat);
        let still = from.is_some_and(|from| from.sequence == beat.sequence);
        if still && room.is_counted(account.number()) {
            continue;
        }
        if look(&account, &room, from, beat).await.is_err() {
            // The next beat tries again from the same place.
            heard = from.or(heard);
            let mut desks = room.lock();
            room.set_count(&mut desks, account.number(), Count::Unknown);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const ONE: &str = "12025550100";
    const TWO: &str = "12025550150";
    const CHAT: &str = "12025550101@s.whatsapp.net";
    const LID: &str = "9000100002@lid";

    struct Desktop {
        room: Newsroom,
        told: Arc<Mutex<Vec<News>>>,
    }

    impl Desktop {
        fn new() -> Self {
            let told = Arc::new(Mutex::new(Vec::new()));
            let log = told.clone();
            let sink = Arc::new(move |news| log.lock().unwrap().push(news));
            let accounts = [ONE, TWO].map(str::to_owned).into_iter();
            Self {
                room: Newsroom::new(accounts, sink),
                told,
            }
        }

        fn take(&self) -> Vec<News> {
            std::mem::take(&mut self.told.lock().unwrap())
        }

        fn arrive(&self, account: &str, row: serde_json::Value, id: &str, now: i64) {
            let row: Row = serde_json::from_value(row).unwrap();
            let update = Update {
                jids: row.jids(),
                row: Some(row),
                message: Some(Told {
                    id: id.to_owned(),
                    body: Some(id.to_owned()),
                    is_new: true,
                }),
            };
            self.room.update(account, update, now);
        }

        /// Whether each notification shown since the last time made itself heard.
        fn alerts(&self) -> Vec<bool> {
            let told = self.take().into_iter();
            told.filter_map(|news| match news {
                News::Show(notice) => Some(notice.alert),
                _ => None,
            })
            .collect()
        }

        fn count(&self, account: &str, count: Count) {
            self.room.set_count(&mut self.room.lock(), account, count);
        }
    }

    fn withdrawn(account: &str, chat: &str) -> News {
        News::Withdraw {
            account: account.to_owned(),
            chat: chat.to_owned(),
        }
    }

    #[test]
    fn what_came_during_a_minute_without_the_journal_is_no_news() {
        let beat = |sequence, at| Beat { sequence, at };
        let heard = Some(beat(5, 100_000));
        assert_eq!(beat(9, 160_000).after(heard), heard);
        assert_eq!(beat(9, 160_001).after(heard), None);
        // The clock was changed, the journal is another one, or the app has just opened.
        assert_eq!(beat(9, 30_000).after(heard), None);
        assert_eq!(beat(4, 101_000).after(heard), None);
        assert_eq!(beat(9, 101_000).after(None), None);
    }

    #[test]
    fn a_chat_is_heard_again_only_after_thirty_quiet_seconds() {
        let desktop = Desktop::new();
        for now in [0, 29_999, 59_998] {
            desktop.arrive(ONE, json!({ "jid": CHAT }), "A", now);
        }
        assert_eq!(desktop.alerts(), [true, false, false]);
        desktop.arrive(ONE, json!({ "jid": CHAT }), "B", 89_998);
        assert_eq!(desktop.alerts(), [true]);
        // Another chat, and the same chat of another account, have their own quiet.
        desktop.arrive(ONE, json!({ "jid": LID }), "C", 90_000);
        desktop.arrive(TWO, json!({ "jid": CHAT }), "D", 90_000);
        assert_eq!(desktop.alerts(), [true, true]);
    }

    #[test]
    fn only_the_open_chat_of_a_focused_window_is_watched() {
        let desktop = Desktop::new();
        let open = |account: &str| Some((account.to_owned(), CHAT.to_owned()));
        let arrive = |now| {
            desktop.arrive(ONE, json!({ "jid": CHAT }), "A", now);
            desktop.alerts()
        };
        desktop.room.set_open(open(ONE));
        assert_eq!(arrive(0), [true]);
        desktop.room.set_focused(true);
        assert_eq!(desktop.take(), [withdrawn(ONE, CHAT)]);
        assert!(arrive(1000).is_empty());
        // Reading it here ended the burst.
        desktop.room.set_focused(false);
        assert_eq!(arrive(2000), [true]);
        desktop.room.set_open(open(TWO));
        desktop.room.set_focused(true);
        assert!(desktop.take().is_empty());
        assert_eq!(arrive(60_000), [true]);
        desktop.room.set_open(None);
        assert!(desktop.take().is_empty());
    }

    #[test]
    fn a_person_joined_meanwhile_keeps_one_notification() {
        let desktop = Desktop::new();
        desktop.arrive(ONE, json!({ "jid": CHAT }), "A", 0);
        desktop.take();
        let joined = json!({ "jid": LID, "joined": { "jids": [LID, CHAT] } });
        desktop.arrive(ONE, joined, "B", 1000);
        let told = desktop.take();
        assert_eq!(told[0], withdrawn(ONE, CHAT));
        assert!(matches!(&told[1], News::Show(notice) if notice.chat == LID && !notice.alert));
        // It is open under the other address.
        desktop
            .room
            .set_open(Some((ONE.to_owned(), CHAT.to_owned())));
        desktop.room.set_focused(true);
        assert_eq!(desktop.take(), [withdrawn(ONE, LID)]);
    }

    #[test]
    fn the_number_never_hides_what_is_not_known() {
        let known = |count, more| Count::Known { count, more };
        for (counts, expected) in [
            ([Count::Waiting, known(3, false)], None),
            ([known(0, false), known(0, false)], Some(None)),
            ([known(1, false), known(2, false)], Some(Some("3"))),
            ([known(3, false), Count::Unknown], Some(Some("3+"))),
            ([known(99, true), known(2, false)], Some(Some("101+"))),
            ([known(0, false), Count::Unknown], Some(Some("?"))),
            ([Count::Unknown, Count::Unknown], Some(Some("?"))),
        ] {
            let expected = expected.map(|badge| badge.map(str::to_owned));
            assert_eq!(label(counts.into_iter()), expected);
        }
    }

    #[test]
    fn the_number_is_told_once_all_accounts_are_known_and_only_when_it_changes() {
        let desktop = Desktop::new();
        let known = |count| Count::Known { count, more: false };
        let badge = |text: &str| vec![News::Badge(Some(text.to_owned()))];
        desktop.count(ONE, known(3));
        assert!(desktop.take().is_empty());
        desktop.count(TWO, Count::Unknown);
        assert_eq!(desktop.take(), badge("3+"));
        desktop.count(TWO, known(0));
        assert_eq!(desktop.take(), badge("3"));
        desktop.count(TWO, known(0));
        assert!(desktop.take().is_empty());
        desktop.count(ONE, known(0));
        assert_eq!(desktop.take(), [News::Badge(None)]);
    }
}
