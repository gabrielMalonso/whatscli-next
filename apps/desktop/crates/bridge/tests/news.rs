//! What a runtime's journal turns into for the system: notifications and the icon's number.

mod support;

use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use fictional_server::World;
use serde_json::{Value, json};
use support::{App, Directory, local, options};
use tokio::sync::mpsc::{UnboundedReceiver, unbounded_channel};
use tokio::time::timeout;
use whatscli_bridge::settings::Detail;
use whatscli_bridge::{Hour, Lasts, News, Notice, Options, Preferences, Until};

const ONE: &str = "12025550100";
/// Read, and with nobody's name but the saved one.
const PERSON: &str = "12025550103@s.whatsapp.net";
const OTHER: &str = "12025550105@s.whatsapp.net";
const GROUP: &str = "120363000000001000@g.us";

struct Desktop {
    world: Arc<Mutex<World>>,
    app: App,
    news: UnboundedReceiver<News>,
    _root: Directory,
}

impl Desktop {
    /// The first fictional account, after its unread chats were counted.
    async fn open(detail: Detail) -> Self {
        let root = Directory::new();
        let directory = root.account("a");
        let [world, _] = World::pair();
        let world = Arc::new(Mutex::new(world));
        let listener = fictional_server::listen(&directory.join("control.sock")).unwrap();
        tokio::spawn(fictional_server::serve(listener, world.clone()));
        let (send, news) = unbounded_channel();
        let options = Options {
            news: Some(Arc::new(move |news| drop(send.send(news)))),
            // Longer than any test, so that no news comes only because a wait ended.
            wait: Duration::from_secs(60),
            ..options()
        };
        let mut account = local(ONE, &directory);
        account.notifications = detail;
        let mut desktop = Self {
            world,
            app: App::start(vec![account], options),
            news,
            _root: root,
        };
        assert!(matches!(desktop.next().await, News::Badge(Some(_))));
        desktop
    }

    fn act(&self, action: impl FnOnce(&mut World)) {
        action(&mut self.world.lock().unwrap_or_else(PoisonError::into_inner));
    }

    async fn next(&mut self) -> News {
        timeout(Duration::from_secs(10), self.news.recv())
            .await
            .expect("something is told")
            .unwrap()
    }

    /// The next one that is not about the number.
    async fn next_notice(&mut self) -> News {
        loop {
            match self.next().await {
                News::Badge(_) => {}
                news => return news,
            }
        }
    }

    async fn shown(&mut self) -> Notice {
        match self.next_notice().await {
            News::Show(notice) => notice,
            other => panic!("expected a notification, not {other:?}"),
        }
    }

    /// Something else arrives, and it is the next thing told: what came before was not.
    async fn nothing_before(&mut self, what: &str) {
        self.act(|world| world.bring(OTHER, json!({ "text": what }), "notify"));
        let notice = self.shown().await;
        assert_eq!((&*notice.chat, &*notice.body), (OTHER, what));
    }
}

fn withdrawn(chat: &str) -> News {
    News::Withdraw {
        account: ONE.to_owned(),
        chat: chat.to_owned(),
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_message_that_arrives_notifies_with_who_and_what() {
    let mut desktop = Desktop::open(Detail::Text).await;
    desktop.act(|world| world.bring(PERSON, json!({ "text": "Olá\ntudo bem?" }), "notify"));
    let notice = desktop.shown().await;
    assert_eq!(notice.account, ONE);
    assert_eq!(notice.chat, PERSON);
    assert_eq!(notice.body, "Olá tudo bem?");
    assert!(notice.alert && !notice.title.is_empty() && !notice.title.contains('@'));
}

#[tokio::test(flavor = "multi_thread")]
async fn only_what_arrives_live_in_a_listed_chat_notifies() {
    let mut desktop = Desktop::open(Detail::Text).await;
    let sent = json!({ "fromMe": true });
    let old = json!({ "timestamp": 1_000 });
    for (what, chat, content, kind) in [
        ("history or a reconnection", PERSON, json!({}), "append"),
        ("own, or an agent's", PERSON, sent, "notify"),
        ("old", PERSON, old, "notify"),
        (
            "reaction",
            GROUP,
            json!({ "contentType": "reactionMessage" }),
            "notify",
        ),
        ("status", "status@broadcast", json!({}), "notify"),
    ] {
        desktop.act(|world| world.bring(chat, content, kind));
        desktop.nothing_before(what).await;
    }
    desktop.act(|world| {
        world.archive(PERSON);
        world.bring(PERSON, json!({}), "notify");
    });
    desktop.nothing_before("archived").await;
    // Told together, the newest comes first: this one is after anything left from before.
    desktop.nothing_before("the end").await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_busy_group_keeps_one_notification_and_is_heard_once() {
    let mut desktop = Desktop::open(Detail::Text).await;
    let known = "12025550103@s.whatsapp.net";
    let unknown = "9000100001@lid";
    let mut last = None;
    for index in 0..40 {
        let author = if index == 39 { unknown } else { known };
        let content = json!({ "text": format!("Mensagem {index}"), "participant": author });
        desktop.act(|world| world.bring(GROUP, content, "notify"));
        if index % 4 == 0 {
            tokio::time::sleep(Duration::from_millis(40)).await;
        }
    }
    let mut alerts = 0;
    while last.as_ref().is_none_or(|notice: &Notice| {
        assert_eq!(notice.chat, GROUP);
        assert_eq!(notice.title, "Clube do Balão");
        !notice.body.ends_with("Mensagem 39")
    }) {
        let notice = desktop.shown().await;
        alerts += usize::from(notice.alert);
        last = Some(notice);
    }
    assert_eq!(alerts, 1);
    // The LID is neither shown nor read as a number.
    assert_eq!(last.unwrap().body, "Contato sem nome: Mensagem 39");
    desktop.act(|world| {
        world.bring(
            GROUP,
            json!({ "text": "Oi", "participant": known }),
            "notify",
        );
    });
    let body = desktop.shown().await.body;
    assert!(body.ends_with(": Oi") && !body.starts_with("Contato") && !body.contains('@'));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_mention_says_the_name_the_runtime_knows() {
    let mut desktop = Desktop::open(Detail::Text).await;
    // Someone saved, someone who is only a LID, and someone who is only a number.
    let mentions = [
        "9000100002@lid",
        "9000100001@lid",
        "12025550121@s.whatsapp.net",
    ];
    let text = "@9000100002 @9000100001 @12025550121 vêm?";
    let content = json!({ "text": text, "participant": PERSON, "mentions": mentions });
    desktop.act(|world| world.bring(GROUP, content, "notify"));
    let body = desktop.shown().await.body;
    let (_, said) = body.split_once(": ").unwrap();
    assert_eq!(said, "@Astronauta Pipoca @contato @contato vêm?");
    // In a direct chat too, but there an older runtime's text stays as it is.
    let content = json!({ "text": "@9000100002", "mentions": ["9000100002@lid"] });
    desktop.act(|world| world.bring(PERSON, content, "notify"));
    assert_eq!(desktop.shown().await.body, "@Astronauta Pipoca");
    let content = json!({ "text": "@9000100002 vem?", "participant": PERSON });
    desktop.act(|world| world.bring(GROUP, content, "notify"));
    assert!(desktop.shown().await.body.ends_with(": @contato vem?"));
}

#[tokio::test(flavor = "multi_thread")]
async fn an_account_can_hide_the_text_or_say_nothing() {
    let mut desktop = Desktop::open(Detail::Name).await;
    for chat in [PERSON, GROUP] {
        desktop.act(|world| world.bring(chat, json!({ "text": "Segredo" }), "notify"));
        let notice = desktop.shown().await;
        assert_eq!(notice.body, "Nova mensagem");
        assert!(!notice.title.contains("Segredo"));
    }
    let mut desktop = Desktop::open(Detail::Off).await;
    desktop.act(|world| world.bring(PERSON, json!({}), "notify"));
    // The number still moves.
    assert!(matches!(desktop.next().await, News::Badge(Some(_))));
    let more = timeout(Duration::from_millis(300), desktop.news.recv()).await;
    assert!(more.is_err(), "{more:?}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_muted_chat_is_counted_and_does_not_notify() {
    let mut desktop = Desktop::open(Detail::Text).await;
    // Muted by the number of a person whose chats the runtime joins under the LID.
    let (number, lid) = ("12025550101@s.whatsapp.net", "9000100002@lid");
    let mute = |desktop: &Desktop, jid: &str, lasts| {
        let kept = desktop.app.bridge.mute(ONE, vec![jid.to_owned()], lasts);
        kept.unwrap().len()
    };
    desktop.act(|world| world.read(PERSON));
    assert_eq!(mute(&desktop, number, Some(Lasts::Hours)), 1);
    assert_eq!(mute(&desktop, PERSON, Some(Lasts::Always)), 2);
    desktop.act(|world| {
        world.bring(lid, json!({ "text": "Oi" }), "notify");
        world.bring(PERSON, json!({ "text": "Oi" }), "notify");
    });
    desktop.nothing_before("muted").await;
    desktop.nothing_before("the end").await;
    assert_eq!(mute(&desktop, PERSON, None), 1);
    desktop.act(|world| world.bring(PERSON, json!({ "text": "De volta" }), "notify"));
    assert_eq!(desktop.shown().await.body, "De volta");
    let elsewhere = desktop.app.bridge.mute("12025550199", vec![], None);
    assert_eq!(elsewhere.unwrap_err().code(), "UNKNOWN_ACCOUNT");
}

#[tokio::test(flavor = "multi_thread")]
async fn the_settings_of_the_app_say_what_notifies_in_every_account() {
    let mut desktop = Desktop::open(Detail::Text).await;
    let set = |desktop: &Desktop, wanted| desktop.app.bridge.set_preferences(wanted).unwrap();
    let usual = Preferences::default();
    let bring = |desktop: &Desktop, chat: &str, text: &str| {
        let content = json!({ "text": text });
        desktop.act(|world| world.bring(chat, content, "notify"));
    };
    bring(&desktop, PERSON, "Segredo");
    let notice = desktop.shown().await;
    assert_eq!((&*notice.body, notice.sound), ("Segredo", true));

    // The text goes, also from what is on show, and so does the sound.
    set(
        &desktop,
        Preferences {
            text: false,
            sound: false,
            groups: false,
            ..usual.clone()
        },
    );
    assert_eq!(desktop.next_notice().await, withdrawn(PERSON));
    bring(&desktop, GROUP, "No grupo");
    bring(&desktop, OTHER, "Segredo");
    let notice = desktop.shown().await;
    assert_eq!((&*notice.chat, &*notice.body), (OTHER, "Nova mensagem"));
    assert!(notice.alert && !notice.sound);

    // One half of the day or the other is now.
    let [midnight, noon] = [0, 12].map(|hour| Hour::try_from(hour).unwrap());
    set(&desktop, usual.clone());
    let mut heard = 0;
    for (quiet_from, quiet_to) in [(midnight, noon), (noon, midnight)] {
        set(
            &desktop,
            Preferences {
                quiet: true,
                quiet_from,
                quiet_to,
                ..usual.clone()
            },
        );
        desktop.act(|world| world.read(PERSON));
        bring(&desktop, PERSON, "Oi");
        let wait = timeout(Duration::from_secs(1), desktop.next_notice());
        heard += usize::from(matches!(wait.await, Ok(News::Show(notice)) if notice.chat == PERSON));
    }
    assert_eq!(heard, 1);

    set(
        &desktop,
        Preferences {
            notify: false,
            ..usual.clone()
        },
    );
    desktop.act(|world| world.read(PERSON));
    while timeout(Duration::from_millis(500), desktop.news.recv())
        .await
        .is_ok()
    {}
    bring(&desktop, PERSON, "Oi");
    // The number still moves, and what came meanwhile is not told later.
    assert!(matches!(desktop.next().await, News::Badge(Some(_))));
    set(&desktop, usual.clone());
    desktop.nothing_before("on again").await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_snoozed_chat_does_not_count_until_its_time_or_until_someone_writes() {
    let mut desktop = Desktop::open(Detail::Text).await;
    async fn number(desktop: &mut Desktop) -> i64 {
        loop {
            if let News::Badge(Some(text)) = desktop.next().await {
                return text.parse().unwrap();
            }
        }
    }
    let snooze = |desktop: &Desktop, lasts: i64| {
        let ask = json!({ "command": "chat", "jid": PERSON, "expectAccount": ONE });
        let world = desktop.world.lock().unwrap();
        let incoming = &world.answer(&ask.to_string())["data"]["latestIncoming"]["id"];
        let now = std::time::SystemTime::now();
        let now = now.duration_since(std::time::UNIX_EPOCH).unwrap();
        let until = Until {
            until: now.as_millis() as i64 + lasts,
            incoming: Some(incoming.as_str().unwrap().to_owned()),
            activity: None,
        };
        let bridge = &desktop.app.bridge;
        let kept = bridge.snooze(ONE, vec![PERSON.to_owned()], Some(until));
        assert_eq!(kept.unwrap(), bridge.snoozed());
    };
    let bring = |text: &str| {
        let content = json!({ "text": text });
        move |world: &mut World| world.bring(PERSON, content, "notify")
    };
    desktop.act(bring("Oi"));
    let unread = number(&mut desktop).await;
    snooze(&desktop, 3_600_000);
    assert_eq!(number(&mut desktop).await, unread - 1);
    // It comes back at once, and is heard as any other.
    desktop.act(bring("Ainda está aí?"));
    assert_eq!(desktop.shown().await.body, "Ainda está aí?");
    assert_eq!(number(&mut desktop).await, unread);
    snooze(&desktop, 1_000);
    assert_eq!(number(&mut desktop).await, unread - 1);
    // Its time comes without anything new in the journal.
    assert_eq!(number(&mut desktop).await, unread);
}

#[tokio::test(flavor = "multi_thread")]
async fn it_goes_away_when_read_archived_or_deleted_elsewhere() {
    let mut desktop = Desktop::open(Detail::Text).await;
    let read: fn(&mut World) = |world| world.read(PERSON);
    let archive: fn(&mut World) = |world| world.archive(PERSON);
    let delete: fn(&mut World) = |world| world.delete(PERSON);
    let delete_here: fn(&mut World) = |world| world.delete_here(PERSON);
    let clear: fn(&mut World) = |world| world.clear(PERSON);
    for action in [read, delete, delete_here, clear, archive] {
        desktop.act(|world| world.bring(PERSON, json!({ "text": "Oi" }), "notify"));
        // Reading or deleting it ended the burst, so each one is heard.
        assert!(desktop.shown().await.alert);
        desktop.act(action);
        assert_eq!(desktop.next_notice().await, withdrawn(PERSON));
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn an_edit_changes_the_text_without_a_sound_and_never_notifies_alone() {
    let mut desktop = Desktop::open(Detail::Text).await;
    desktop.act(|world| world.edit(PERSON, "Editada antes"));
    desktop.nothing_before("edit alone").await;
    desktop.act(|world| {
        world.bring(PERSON, json!({ "text": "Às 3" }), "notify");
        // Then it is not in the unread list, whose rows have the names.
        world.forget_unread(PERSON);
    });
    let title = desktop.shown().await.title;
    desktop.act(|world| world.edit(PERSON, "Às 4"));
    let notice = desktop.shown().await;
    assert_eq!((&*notice.body, notice.alert), ("Às 4", false));
    assert_eq!(notice.title, title);
}

#[tokio::test(flavor = "multi_thread")]
async fn the_open_chat_is_silent_only_while_the_window_has_the_keyboard() {
    let mut desktop = Desktop::open(Detail::Text).await;
    let open = Some((ONE.to_owned(), PERSON.to_owned()));
    desktop.app.bridge.set_open_chat(open);
    desktop.app.bridge.set_focused(true);
    let bring = |world: &mut World| world.bring(PERSON, json!({ "text": "Oi" }), "notify");
    desktop.act(bring);
    desktop.nothing_before("on screen").await;
    desktop.app.bridge.set_focused(false);
    desktop.act(bring);
    assert_eq!(desktop.shown().await.chat, PERSON);
    desktop.app.bridge.set_focused(true);
    assert_eq!(desktop.next_notice().await, withdrawn(PERSON));
}

#[tokio::test(flavor = "multi_thread")]
async fn what_failed_is_read_again_though_nothing_changes() {
    use support::{answer, line, runtime};
    let root = Directory::new();
    let directory = root.account("a");
    let broken = Arc::new(Mutex::new(true));
    let fails = broken.clone();
    runtime(
        &directory,
        Arc::new(move |request: &Value| {
            // Nothing happens there, and the wait goes on.
            if !request["waitMs"].is_null() {
                return None;
            }
            if request["unread"] == true && *fails.lock().unwrap() {
                return line(json!("nonsense"));
            }
            answer(request, ONE, 1)
        }),
    );
    let (send, mut news) = unbounded_channel();
    let options = Options {
        news: Some(Arc::new(move |news| drop(send.send(news)))),
        wait: Duration::from_secs(60),
        ..options()
    };
    let _app = App::start(vec![local(ONE, &directory)], options);
    let badge = |text: &str| Some(News::Badge(Some(text.to_owned())));
    assert_eq!(news.recv().await, badge("?"));
    *broken.lock().unwrap() = false;
    let next = timeout(Duration::from_secs(5), news.recv()).await;
    assert_eq!(next.expect("it is read again"), Some(News::Badge(None)));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_runtime_that_stops_makes_the_number_uncertain() {
    use support::{answer, line, runtime};
    let root = Directory::new();
    let directory = root.account("a");
    let stopped = Arc::new(Mutex::new(false));
    let stop = stopped.clone();
    runtime(
        &directory,
        Arc::new(move |request: &Value| {
            if *stop.lock().unwrap() {
                return line(json!("nonsense"));
            }
            if request["command"] == "chats" && request["unread"] == true {
                let rows = [1, 2, 3].map(|index| {
                    json!({ "jid": format!("{index}@lid"), "contact": null,
                            "lastMessage": { "id": "A" } })
                });
                return line(json!({
                    "id": request["id"], "ok": true, "pid": 1,
                    "connection": "open", "data": rows,
                }));
            }
            answer(request, ONE, 1)
        }),
    );
    let (send, mut news) = unbounded_channel();
    let options = Options {
        news: Some(Arc::new(move |news| drop(send.send(news)))),
        ..options()
    };
    let _app = App::start(vec![local(ONE, &directory)], options);
    let badge = |text: &str| Some(News::Badge(Some(text.to_owned())));
    assert_eq!(news.recv().await, badge("3"));
    *stopped.lock().unwrap() = true;
    assert_eq!(news.recv().await, badge("?"));
    *stopped.lock().unwrap() = false;
    assert_eq!(news.recv().await, badge("3"));
}

/// One chat, with a journal and refusals made for the test.
struct Script {
    beat: u64,
    /// Sequence, chat and message ID of each arrival.
    arrivals: Vec<(u64, &'static str, String)>,
    refused: &'static str,
    broken: bool,
    /// Whom every message mentions, and the people that were looked up.
    mentions: Vec<String>,
    asked: Vec<String>,
}

fn scripted(script: &mut Script, request: &Value) -> Option<Vec<u8>> {
    use support::{answer, line};
    let refuse = |code: &str| line(json!({ "id": request["id"], "ok": false, "code": code }));
    let data = match request["command"].as_str().unwrap() {
        "events" if request["kind"].is_null() => json!([{ "sequence": script.beat }]),
        "events" if request["kind"] == "messages.upsert" => {
            let after = request["after"].as_u64();
            let rows = script.arrivals.iter().filter(|row| Some(row.0) > after);
            rows.take(100)
                .map(|(sequence, jid, id)| {
                    let key = json!({ "remoteJid": jid, "id": id, "fromMe": false });
                    json!({ "sequence": sequence, "at": 1_000_000,
                            "data": { "type": "notify", "keys": [key] } })
                })
                .collect()
        }
        "events" => json!([]),
        "messages" if script.broken => return line(json!("nonsense")),
        "messages" if request["jid"] == script.refused => return refuse("INVALID_ARGUMENT"),
        "messages" => {
            let rows = script.arrivals.iter().rev();
            let users = script
                .mentions
                .iter()
                .map(|jid| jid.split('@').next().unwrap());
            let named: String = users.map(|user| format!(" @{user}")).collect();
            rows.filter(|(_, jid, _)| request["jid"] == *jid)
                .take(20)
                .map(|(_, _, id)| {
                    json!({ "id": id, "fromMe": false, "timestamp": 1_000,
                            "contentType": "conversation", "text": format!("{id}{named}"),
                            "mentions": script.mentions })
                })
                .collect()
        }
        "contact" => {
            let jid = request["jid"].as_str().unwrap();
            script.asked.push(jid.to_owned());
            if jid == script.refused {
                return refuse("INVALID_ARGUMENT");
            }
            json!({ "contacts": [{ "jid": jid, "metadata": { "name": { "value": "Bia" } } }] })
        }
        "chats" => [PERSON, OTHER]
            .map(|jid| json!({ "jid": jid, "contact": null, "lastMessage": { "id": "A" } }))
            .to_vec()
            .into(),
        _ => return answer(request, ONE, 1),
    };
    line(json!({ "id": request["id"], "ok": true, "pid": 1, "connection": "open", "data": data }))
}

fn play(script: Script) -> (Arc<Mutex<Script>>, App, UnboundedReceiver<News>, Directory) {
    let root = Directory::new();
    let directory = root.account("a");
    let script = Arc::new(Mutex::new(script));
    let shared = script.clone();
    support::runtime(
        &directory,
        Arc::new(move |request: &Value| scripted(&mut shared.lock().unwrap(), request)),
    );
    let (send, news) = unbounded_channel();
    let options = Options {
        news: Some(Arc::new(move |news| drop(send.send(news)))),
        ..options()
    };
    (
        script,
        App::start(vec![local(ONE, &directory)], options),
        news,
        root,
    )
}

async fn next_shown(news: &mut UnboundedReceiver<News>) -> Notice {
    let shown = async {
        loop {
            if let News::Show(notice) = news.recv().await.unwrap() {
                return notice;
            }
        }
    };
    timeout(Duration::from_secs(10), shown).await.unwrap()
}

const QUIET: Script = Script {
    beat: 1,
    arrivals: Vec::new(),
    refused: "",
    broken: false,
    mentions: Vec::new(),
    asked: Vec::new(),
};

#[tokio::test(flavor = "multi_thread")]
async fn more_than_a_page_of_the_journal_is_read_to_its_end() {
    let (script, _app, mut news, _root) = play(QUIET);
    assert!(matches!(news.recv().await, Some(News::Badge(_))));
    {
        let mut script = script.lock().unwrap();
        let old = (2..=150).map(|sequence| (sequence, OTHER, format!("{sequence}")));
        script.arrivals = old.collect();
        script.arrivals.push((151, PERSON, "last".to_owned()));
        // The runtime already has one more than the beat says: it is for the next one.
        script.arrivals.push((152, PERSON, "later".to_owned()));
        script.beat = 151;
    }
    let bodies = [next_shown(&mut news).await, next_shown(&mut news).await].map(|one| one.body);
    assert!(bodies.contains(&"last".to_owned()), "{bodies:?}");
    script.lock().unwrap().beat = 152;
    assert_eq!(next_shown(&mut news).await.body, "later");
}

#[tokio::test(flavor = "multi_thread")]
async fn what_could_not_be_read_is_told_once_it_can() {
    let (script, _app, mut news, _root) = play(QUIET);
    assert!(matches!(news.recv().await, Some(News::Badge(_))));
    {
        let mut script = script.lock().unwrap();
        script.arrivals = vec![(2, PERSON, "A".to_owned())];
        (script.beat, script.broken) = (2, true);
    }
    // The number is not known meanwhile.
    assert_eq!(news.recv().await, Some(News::Badge(Some("?".to_owned()))));
    script.lock().unwrap().broken = false;
    assert_eq!(next_shown(&mut news).await.body, "A");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_chat_the_runtime_refuses_does_not_silence_the_others() {
    let (script, _app, mut news, _root) = play(Script {
        refused: PERSON,
        ..QUIET
    });
    assert!(matches!(news.recv().await, Some(News::Badge(_))));
    {
        let mut script = script.lock().unwrap();
        script.arrivals = vec![(2, PERSON, "A".to_owned()), (3, OTHER, "B".to_owned())];
        script.beat = 3;
    }
    assert_eq!(next_shown(&mut news).await.body, "B");
}

#[tokio::test(flavor = "multi_thread")]
async fn few_people_are_looked_up_for_a_message_and_one_refused_stops_nothing() {
    let people = (1..=12).map(|index| format!("900010{index:04}@lid"));
    // The runtime reads nobody by this address.
    let mentions = std::iter::once("0@s.whatsapp.net".to_owned()).chain(people);
    let (script, _app, mut news, _root) = play(Script {
        refused: "9000100001@lid",
        mentions: mentions.collect(),
        ..QUIET
    });
    assert!(matches!(news.recv().await, Some(News::Badge(_))));
    {
        let mut script = script.lock().unwrap();
        script.arrivals = vec![(2, PERSON, "A".to_owned())];
        script.beat = 2;
    }
    let body = next_shown(&mut news).await.body;
    // Ten places: the first two have no name, and neither do those after the tenth.
    let expected = [&["@contato"; 2][..], &["@Bia"; 8], &["@contato"; 3]].concat();
    assert_eq!(body, format!("A {}", expected.join(" ")));
    let asked = script.lock().unwrap().asked.clone();
    let expected = (1..=9).map(|index| format!("900010{index:04}@lid"));
    assert_eq!(asked, expected.collect::<Vec<_>>());
}
