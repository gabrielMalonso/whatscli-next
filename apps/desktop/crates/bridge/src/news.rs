//! What just arrived and must be notified, and how many chats are unread. It follows the
//! terminal interface's rules (`apps/tui/src/tui-notify.ts` and `tui-arrivals.ts`), with one
//! notification for each chat. It only reads, and only when a journal moves.

use std::collections::{HashMap, HashSet};
use std::convert::Infallible;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use tokio::sync::watch::Receiver;
use tokio::time::sleep;

use crate::account::{Account, AccountState, Status};
use crate::counts::{Count, label};
use crate::journal::{Beat, Journal, journal, read_one};
use crate::kept;
use crate::muted::Muted;
use crate::preferences::{self, Preferences};
use crate::protocol::{Fault, ReadCommand, StateFilter};
use crate::settings::Detail;
use crate::snoozed::Snoozed;
use crate::telling::{HIDDEN, PAGE, Told, chats, messages, tell};
use crate::wording::{Message, Row, is_group};

/// A chat is quiet this long before it makes itself heard again.
const QUIET_MS: i64 = 30_000;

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
    /// Whether it also makes a sound.
    pub sound: bool,
}

pub type NewsSink = Arc<dyn Fn(News) + Send + Sync>;

/// A notification on show.
#[derive(Clone)]
struct Shown {
    chat: String,
    jids: Vec<String>,
    /// The message it is about.
    id: String,
    title: String,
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

impl Desk {
    fn new(account: String) -> Self {
        Self {
            account,
            count: Count::Waiting,
            shown: Vec::new(),
            bursts: HashMap::new(),
        }
    }
}

struct Desks {
    all: Vec<Desk>,
    /// The chat the interface has on screen: account and JID.
    open: Option<(String, String)>,
    focused: bool,
    badge: Option<String>,
    preferences: Preferences,
}

/// Every account's notifications, and what the owner is looking at.
pub struct Newsroom {
    sink: NewsSink,
    muted: Arc<Muted>,
    snoozed: Arc<Snoozed>,
    desks: Mutex<Desks>,
}

/// What was read about a chat with a notification, or with something that arrived.
struct Update {
    row: Option<Row>,
    jids: Vec<String>,
    /// The newest message that is news, or the one on show when it was read again.
    message: Option<Told>,
    /// All of its messages were deleted.
    cleared: bool,
}

fn overlap(some: &[String], others: &[String]) -> bool {
    some.iter().any(|jid| others.contains(jid))
}

impl Desks {
    /// Whether the settings let a message that arrives in this chat notify now.
    fn allows(&self, jid: &str) -> bool {
        let Preferences { notify, groups, .. } = self.preferences;
        notify && (groups || !is_group(jid)) && !self.preferences.is_quiet(preferences::hour_now())
    }

    fn is_watched(&self, account: &str, jids: &[String]) -> bool {
        self.focused
            && self
                .open
                .as_ref()
                .is_some_and(|(open, jid)| open == account && jids.contains(jid))
    }
}

impl Newsroom {
    pub fn new(
        accounts: impl Iterator<Item = String>,
        (muted, snoozed): (Arc<Muted>, Arc<Snoozed>),
        preferences: Preferences,
        sink: NewsSink,
    ) -> Self {
        let all = accounts.map(Desk::new);
        Self {
            sink,
            muted,
            snoozed,
            desks: Mutex::new(Desks {
                all: all.collect(),
                open: None,
                focused: false,
                badge: None,
                preferences,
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
        self.tell_badge(desks);
    }

    fn tell_badge(&self, desks: &mut Desks) {
        if let Some(badge) = label(desks.all.iter().map(|desk| desk.count))
            && badge != desks.badge
        {
            desks.badge.clone_from(&badge);
            (self.sink)(News::Badge(badge));
        }
    }

    /// An account that the person turned on, or added.
    pub fn add(&self, account: &str) {
        let mut desks = self.lock();
        if desks.all.iter().all(|desk| desk.account != account) {
            desks.all.push(Desk::new(account.to_owned()));
        }
    }

    /// One that they turned off or removed: it counts no more, and nothing of it stays on show.
    pub fn remove(&self, account: &str) {
        let mut desks = self.lock();
        let gone: Vec<Desk> = desks
            .all
            .extract_if(.., |desk| desk.account == account)
            .collect();
        for shown in gone.into_iter().flat_map(|desk| desk.shown) {
            (self.sink)(News::Withdraw {
                account: account.to_owned(),
                chat: shown.chat,
            });
        }
        self.tell_badge(&mut desks);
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

    /// What is on show goes when it says more than is now wanted.
    pub fn set_preferences(&self, wanted: Preferences) {
        let mut desks = self.lock();
        let (notify, text) = (wanted.notify, wanted.text);
        let before = std::mem::replace(&mut desks.preferences, wanted);
        if (before.notify && !notify) || (before.text && !text) {
            for desk in &mut desks.all {
                for Shown { chat, .. } in std::mem::take(&mut desk.shown) {
                    (self.sink)(News::Withdraw {
                        account: desk.account.clone(),
                        chat,
                    });
                }
            }
        }
    }

    /// What the notifications of an account say: the least that its settings and the app's allow.
    fn detail(&self, account: &Account) -> Detail {
        let Preferences { notify, text, .. } = self.lock().preferences;
        match account.detail() {
            _ if !notify => Detail::Off,
            Detail::Text if !text => Detail::Name,
            detail => detail,
        }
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

    /// Whether a chat of the main list notifies. One that the owner muted here does not.
    fn notifies(&self, account: &str, row: &Row, jids: &[String]) -> bool {
        row.is_listed()
            && self.lock().allows(&row.jid)
            && !self.muted.has(account, jids, kept::now())
    }

    /// Whether the owner put it off here. A message that comes brings it back.
    fn is_snoozed(&self, account: &str, row: &Row) -> bool {
        let jids = row.jids();
        self.snoozed
            .has(account, &jids, row.incoming(), kept::now())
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
        let preferences = desks.preferences.clone();
        let row = update.row.as_ref();
        let allowed = row.is_some_and(|row| desks.allows(&row.jid));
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
        if update.cleared {
            self.withdraw(desk, jids);
            return;
        }
        let (Some(row), Some(told)) = (update.row, update.message) else {
            return;
        };
        let Some(mut body) = told.body else {
            self.withdraw(desk, jids);
            return;
        };
        // They can have changed since it was read.
        if told.is_new && !allowed {
            return;
        }
        if !preferences.text {
            HIDDEN.clone_into(&mut body);
        }
        let (mut alert, mut title) = (false, row.title());
        if told.is_new {
            // The chat can have had the person's other JID as name.
            let last = jids.iter().filter_map(|jid| desk.bursts.remove(jid)).max();
            desk.bursts.insert(row.jid.clone(), now);
            alert = last.is_none_or(|last| now - last >= QUIET_MS);
        } else {
            let mut shown = desk.shown.iter();
            match shown.find(|shown| shown.id == told.id && shown.body != body) {
                // The row of one chat, unlike the list's, does not say its name.
                Some(shown) => title.clone_from(&shown.title),
                None => return,
            }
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
            title: title.clone(),
            body: body.clone(),
        });
        (self.sink)(News::Show(Notice {
            account: account.to_owned(),
            title,
            chat: row.jid,
            body,
            alert,
            sound: alert && preferences.sound,
        }));
    }
}

/// Everything is read before anything is told, so trying again tells nothing twice.
async fn look(
    account: &Account,
    room: &Newsroom,
    heard: Option<Beat>,
    beat: Beat,
) -> Result<(), Fault> {
    let number = account.number();
    let detail = room.detail(account);
    let on_show = room.shown(number);
    let journal = match heard {
        Some(heard) if detail != Detail::Off => {
            journal(account, heard, beat, !on_show.is_empty()).await?
        }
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
            if ids.is_empty() || !room.notifies(number, &row, &jids) {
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
                message: Some(tell(account, &row.jid, message, true, detail).await?),
                row: Some(row),
                jids,
                cleared: false,
            });
        }
    }
    for Shown { id, jids, .. } in on_show {
        if updates.iter().any(|update| overlap(&update.jids, &jids)) {
            continue;
        }
        let listed = unread.iter().find(|row| jids.contains(&row.jid));
        let jid = &jids[0];
        let row = match listed {
            Some(row) => Some(row.clone()),
            // Not known to be unread is not the same as read.
            None => {
                let command = ReadCommand::Chat { jid: jid.clone() };
                match read_one(account, command).await? {
                    Some(row) => row,
                    None => continue,
                }
            }
        };
        let mut told = None;
        if jids.iter().any(|jid| journal.touched.contains(jid)) {
            let messages = messages(account, jid).await?;
            let same = |message: &&Message| message.id.as_ref() == Some(&id);
            if let Some(message) = messages.iter().find(same) {
                told = Some(tell(account, jid, message, false, detail).await?);
            }
        }
        updates.push(Update {
            row,
            cleared: jids.iter().any(|jid| journal.cleared.contains(jid)),
            jids,
            message: told,
        });
    }

    for update in updates {
        room.update(number, update, beat.at);
    }
    let shown: HashSet<&String> = unread
        .iter()
        .filter(|row| row.is_listed() && !room.is_snoozed(number, row))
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

/// Tells the news of one account while it is on. Take `beats` before the account can connect.
pub async fn follow(
    account: Arc<Account>,
    room: Arc<Newsroom>,
    mut beats: Receiver<Beat>,
) -> Infallible {
    let mut heard = None;
    let mut away: Vec<(Vec<String>, i64)> = Vec::new();
    let mut failed = false;
    loop {
        // What the journal does not tell: a read to try again, and a snoozed chat that comes back.
        let due = if failed {
            Some(account.interval())
        } else {
            let first = away.iter().map(|(_, until)| *until).min();
            first.map(|until| Duration::from_millis((until - kept::now()).max(0) as u64))
        };
        let beat = tokio::select! {
            beat = beats.changed() => beat,
            () = sleep(due.unwrap_or_default()), if due.is_some() => {
                account.read_now();
                beats.changed().await
            }
        };
        if beat.is_err() {
            // The account holds the other end, so this cannot happen.
            std::future::pending::<()>().await;
        }
        let beat = *beats.borrow_and_update();
        let from = beat.after(heard);
        heard = Some(beat);
        let still = from.is_some_and(|from| from.sequence == beat.sequence);
        // The journal says nothing of a chat that is snoozed here, nor when it comes back.
        let before = std::mem::replace(&mut away, room.snoozed.times(account.number(), beat.at));
        if still && before == away && room.is_counted(account.number()) {
            continue;
        }
        failed = look(&account, &room, from, beat).await.is_err();
        if failed {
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
            let chosen = (
                Arc::new(Muted::open(None, &[])),
                Arc::new(Snoozed::open(None, &[])),
            );
            Self {
                room: Newsroom::new(accounts, chosen, Preferences::default(), sink),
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
                cleared: false,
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
    fn what_was_read_before_a_choice_is_told_by_it() {
        let desktop = Desktop::new();
        let usual = Preferences::default();
        let arrive = |wanted, chat: &str| {
            desktop.room.set_preferences(wanted);
            desktop.arrive(ONE, json!({ "jid": chat }), "Segredo", 0);
            let told = desktop.take().into_iter();
            told.filter_map(|news| match news {
                News::Show(notice) => Some(notice.body),
                _ => None,
            })
            .collect::<Vec<_>>()
        };
        let group = "120363000000001000@g.us";
        let groups = Preferences {
            groups: false,
            ..usual.clone()
        };
        let notify = Preferences {
            notify: false,
            ..usual.clone()
        };
        let text = Preferences {
            text: false,
            ..usual.clone()
        };
        assert!(arrive(groups, group).is_empty());
        assert!(arrive(notify, CHAT).is_empty());
        assert_eq!(arrive(text, CHAT), [HIDDEN]);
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

    #[tokio::test(flavor = "multi_thread")]
    async fn what_came_during_a_long_gap_is_counted_and_not_told() {
        use crate::Options;
        use crate::settings::{AccountSettings, Place};
        use std::sync::atomic::AtomicBool;

        let directory = std::env::temp_dir()
            .canonicalize()
            .unwrap()
            .join(format!("wn-gap-{}", std::process::id()));
        std::os::unix::fs::DirBuilderExt::mode(&mut std::fs::DirBuilder::new(), 0o700)
            .create(&directory)
            .unwrap();
        let [world, _] = fictional_server::World::pair();
        let world = Arc::new(Mutex::new(world));
        let listener = fictional_server::listen(&directory.join("control.sock")).unwrap();
        tokio::spawn(fictional_server::serve(listener, world.clone()));
        let settings = AccountSettings {
            name: "A".to_owned(),
            number: ONE.to_owned(),
            account: None,
            place: Place::Local(directory.clone()),
            notifications: Detail::Text,
            active: true,
            keep_running: false,
            added_here: false,
        };
        // It reads the journal once, and the beats after that are the test's.
        let options = Options {
            rest: Duration::from_secs(600),
            ..Options::default()
        };
        let visible = Arc::new(AtomicBool::new(true));
        let account = Account::new(settings, Arc::new(options), visible, Arc::new(|_| {}));
        let account = Arc::new(account);
        let desktop = Desktop::new();
        let (told, room) = (desktop.told.clone(), Arc::new(desktop.room));
        let following = follow(account.clone(), room.clone(), account.beats.subscribe());
        let running = account.clone();
        tokio::spawn(async move { match running.run().await {} });
        let until = async |done: &dyn Fn() -> bool| {
            for _ in 0..500 {
                if done() {
                    return;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
            panic!("it never happens");
        };
        until(&|| account.state().status == Status::Connected).await;
        tokio::spawn(following); // Late, and still it hears the first beat.
        until(&|| room.is_counted(ONE)).await;
        let first = *account.beats.borrow();
        let mut beat = first;
        let bodies = || -> Vec<String> {
            let told = told.lock().unwrap();
            let shown = told.iter().filter_map(|news| match news {
                News::Show(notice) => Some(notice.body.clone()),
                _ => None,
            });
            shown.collect()
        };
        for (text, gap) in [("missed", 60_001), ("heard", 60_000)] {
            let chat = "12025550103@s.whatsapp.net";
            let content = json!({ "text": text });
            world.lock().unwrap().bring(chat, content, "notify");
            beat = Beat {
                sequence: beat.sequence + 1,
                at: beat.at + gap,
            };
            room.set_count(&mut room.lock(), ONE, Count::Unknown);
            account.beats.send_replace(beat);
            until(&|| room.is_counted(ONE)).await;
        }
        assert_eq!(bodies(), ["heard"]);
        std::fs::remove_dir_all(&directory).unwrap();
    }
}
