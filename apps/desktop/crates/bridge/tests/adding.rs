//! Adding an account: its QR or its code, the number that WhatsApp confirms, and its name. The
//! CLI and Node.js are scripts of the test, and no runtime here is a real one.

mod support;

use std::fs;
use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, Once};
use std::time::Duration;

use serde_json::{Value, json};
use support::{App, Directory, answer, count, line, local, programs, runtime, starts, until};
use whatscli_bridge::{Fault, Options, Status, Step};

const ONE: &str = "12025550100";
const NEW: &str = "12025550177";

/// Short, because a socket path must fit in 100 bytes and macOS adds a long folder of its own.
fn home() -> PathBuf {
    let base = if cfg!(target_os = "macos") {
        PathBuf::from("/private/tmp")
    } else {
        std::env::temp_dir().canonicalize().unwrap()
    };
    base.join(format!("wa-{}", std::process::id()))
}

/// The CLI's own directories, which here are of this process and never the person's.
fn accounts() -> PathBuf {
    static SET: Once = Once::new();
    let home = home();
    SET.call_once(|| {
        for name in ["HOME", "XDG_STATE_HOME"] {
            // SAFETY: each test comes here before anything else, and only through the standard
            // library, which takes turns to read and write the environment.
            unsafe { std::env::set_var(name, &home) };
        }
    });
    assert_eq!(std::env::home_dir().as_ref(), Some(&home));
    home.join(if cfg!(target_os = "macos") {
        "Library/Application Support/whatscli-next/accounts"
    } else {
        "whatscli-next/accounts"
    })
}

/// What the phone did with the QR, or with the code.
#[derive(Clone, Copy, PartialEq)]
enum Phone {
    Nothing,
    /// WhatsApp was not reached this many times in a row, with an account that is linked or not.
    Unreached(u64, bool),
    Read,
    Confirmed(&'static str),
}

struct Test {
    root: Directory,
    programs: Vec<PathBuf>,
    phone: Arc<Mutex<Phone>>,
    steps: Mutex<Vec<Step>>,
    /// These directories are the same for every test of the process.
    _turn: tokio::sync::MutexGuard<'static, ()>,
}

impl Drop for Test {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(home());
    }
}

impl Test {
    async fn new() -> Self {
        static TURN: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
        let turn = TURN.lock().await;
        accounts();
        fs::DirBuilder::new().mode(0o700).create(home()).unwrap();
        let root = Directory::new();
        Self {
            programs: programs(&root),
            root,
            phone: Arc::new(Mutex::new(Phone::Nothing)),
            steps: Mutex::default(),
            _turn: turn,
        }
    }

    /// The app's own folder. It is not there before the first account, as on a new computer.
    fn folder(&self) -> PathBuf {
        self.root.0.join("app")
    }

    fn options(&self) -> Options {
        Options {
            accounts: Some(self.folder().join("accounts.json")),
            runtimes: Some(self.folder().join("runtimes.json")),
            programs: Some(self.programs.clone()),
            timeout: Duration::from_secs(5),
            ..support::options()
        }
    }

    fn read(&self, file: &str) -> Value {
        let text = fs::read(self.folder().join(file)).unwrap_or_default();
        serde_json::from_slice(&text).unwrap_or_default()
    }

    fn does(&self, phone: Phone) {
        *self.phone.lock().unwrap() = phone;
    }

    fn told(&self, step: &Step) -> bool {
        self.steps.lock().unwrap().contains(step)
    }

    async fn pair(&self, app: &App) -> Result<(), Fault> {
        let tell = |step| self.steps.lock().unwrap().push(step);
        app.bridge.pair(tell).await
    }

    /// The runtime of the account `app-1`, `app-2`… once the app starts it.
    async fn runtime(&self, name: &str) -> Arc<Mutex<Vec<String>>> {
        let directory = accounts().join(name);
        until("start", || starts(&directory) == 1).await;
        let phone = self.phone.clone();
        let behavior = move |request: &Value| {
            let phone = *phone.lock().unwrap();
            if let Phone::Confirmed(number) = phone
                && request["command"] != "status"
            {
                return answer(request, number, 1);
            }
            let data = match (request["command"].as_str().unwrap(), phone) {
                ("status", Phone::Nothing) => json!({ "qrAvailable": true }),
                ("status", Phone::Unreached(_, linked)) => {
                    json!({ "hasLinkedCredentials": linked })
                }
                ("status", Phone::Read) => json!({ "hasLinkedCredentials": true }),
                ("status", Phone::Confirmed(number)) => json!({
                    "hasLinkedCredentials": true,
                    "accountJid": format!("{number}:2@s.whatsapp.net"),
                }),
                ("pair-qr", _) => {
                    assert_eq!(request["inline"], true);
                    json!({ "png": "aW52ZW50YWRv" })
                }
                ("pair-code", _) => {
                    assert_eq!(request["phone"], NEW);
                    json!({ "code": "ABCD2345" })
                }
                _ => json!({}),
            };
            let open = matches!(phone, Phone::Confirmed(_));
            let recovery = match phone {
                Phone::Unreached(attempt, _) => json!({
                    "state": "waiting-retry", "attempt": attempt,
                    "reason": "connection-lost-or-timed-out",
                }),
                _ => Value::Null,
            };
            line(json!({
                "id": request["id"], "ok": true, "pid": 1, "data": data, "recovery": recovery,
                "connection": if open { "open" } else { "connecting" },
            }))
        };
        runtime(&directory, Arc::new(behavior))
    }
}

fn qr() -> Step {
    Step::Qr {
        png: "aW52ZW50YWRv".to_owned(),
    }
}

#[tokio::test]
async fn a_new_account_goes_from_its_qr_to_the_list_with_the_number_of_whatsapp() {
    let test = Test::new().await;
    let mut app = App::start(vec![], test.options());
    let refused = app.bridge.finish_pairing("Loja");
    assert_eq!(refused, Err(Fault::NotAllowed));
    let (paired, seen) = tokio::join!(test.pair(&app), async {
        let seen = test.runtime("app-1").await;
        until("the QR", || test.told(&qr())).await;
        let wrong = app.bridge.pairing_code("555").await;
        assert_eq!(wrong, Err(Fault::NotAPhone));
        let code = app.bridge.pairing_code(NEW).await;
        assert_eq!(code.as_deref(), Ok("ABCD2345"));
        test.does(Phone::Read);
        until("the phone", || test.told(&Step::Linking)).await;
        // Nothing of it is known yet.
        assert_eq!(test.read("accounts.json"), Value::Null);
        test.does(Phone::Confirmed(NEW));
        seen
    });
    assert_eq!(paired, Ok(()));
    let number = NEW.to_owned();
    assert!(test.told(&Step::Linked { number }));
    // It only waits for its name.
    assert!(!app.bridge.stop_pairing().await);
    assert!(app.bridge.states().is_empty());

    assert_eq!(app.bridge.finish_pairing(" "), Err(Fault::NotAllowed));
    assert_eq!(app.bridge.finish_pairing(" Loja "), Ok(()));
    app.until_status(NEW, Status::Connected).await;
    assert_eq!(
        test.read("accounts.json")["accounts"],
        json!([{ "name": "Loja", "account": "app-1", "expectAccount": format!("+{NEW}"), "addedHere": true }])
    );
    assert_eq!(test.read("runtimes.json")["pairing"], Value::Null);
    let mode = fs::metadata(test.folder()).unwrap().permissions().mode();
    assert_eq!(mode & 0o777, 0o700);
    let state = app.bridge.states().remove(0);
    assert!(state.added_here && !state.outside);
    app.bridge.shutdown(Duration::ZERO).await;
    assert_eq!(count(&seen, "stop"), 1);
    assert_eq!(count(&seen, "unlink"), 0);
}

#[tokio::test]
async fn an_account_given_up_leaves_nothing_on_and_the_next_takes_its_directory() {
    let test = Test::new().await;
    let app = App::start(vec![], test.options());
    let (paired, seen) = tokio::join!(test.pair(&app), async {
        let seen = test.runtime("app-1").await;
        until("the QR", || test.told(&qr())).await;
        assert!(app.bridge.stop_pairing().await);
        seen
    });
    assert_eq!(paired, Ok(()));
    until("stop", || count(&seen, "stop") == 1).await;
    assert!(app.bridge.states().is_empty());
    assert_eq!(test.read("accounts.json"), Value::Null);
    drop(app);

    // As a crash leaves it: on, and with nobody waiting for it.
    let known = json!({
        "started": [{ "directory": accounts().join("app-1"), "pid": 1 }],
        "pairing": "app-1",
    });
    support::write(
        &test.folder().join("runtimes.json"),
        &known.to_string(),
        0o600,
    );
    let app = App::start(vec![], test.options());
    until("stop again", || count(&seen, "stop") == 2).await;
    test.does(Phone::Confirmed(NEW));
    assert_eq!(test.pair(&app).await, Ok(()));
    assert_eq!(app.bridge.finish_pairing("Loja"), Ok(()));
    assert_eq!(
        test.read("accounts.json")["accounts"][0]["account"],
        "app-1"
    );
    assert!(!accounts().join("app-2").exists());
}

#[tokio::test]
async fn an_account_that_the_app_has_is_not_added_twice_and_the_one_there_stays_linked() {
    let test = Test::new().await;
    let directory = test.root.account("1");
    let there = runtime(&directory, Arc::new(|request| answer(request, ONE, 1)));
    let mut app = App::start(vec![local(ONE, &directory)], test.options());
    app.until_status(ONE, Status::Connected).await;
    test.does(Phone::Confirmed(ONE));
    let (paired, seen) = tokio::join!(test.pair(&app), test.runtime("app-1"));
    assert_eq!(paired, Ok(()));
    let number = ONE.to_owned();
    assert!(test.told(&Step::AlreadyHere { number }));
    assert_eq!(count(&seen, "unlink"), 1);
    assert_eq!(count(&seen, "stop"), 1);
    assert_eq!(count(&there, "unlink") + count(&there, "stop"), 0);
    assert!(app.bridge.stop_pairing().await);
    assert_eq!(app.bridge.states().len(), 1);
}

#[tokio::test]
async fn without_a_connection_it_says_so_and_goes_on_by_itself() {
    let test = Test::new().await;
    let app = App::start(vec![], test.options());
    let last = |step: &Step| test.steps.lock().unwrap().last() == Some(step);
    let (paired, ()) = tokio::join!(test.pair(&app), async {
        test.does(Phone::Unreached(1, false));
        let seen = test.runtime("app-1").await;
        // Once is also how the last QR of a connection ends.
        until("two looks", || count(&seen, "status") > 2).await;
        assert!(!test.told(&Step::Offline));
        test.does(Phone::Unreached(2, false));
        until("no connection", || test.told(&Step::Offline)).await;
        test.does(Phone::Nothing);
        until("the QR", || test.told(&qr())).await;
        // The code that was asked for went with the connection.
        test.does(Phone::Unreached(3, false));
        until("the end of the code", || test.told(&Step::CodeOver)).await;
        // The phone read it, and WhatsApp cannot be reached as the account.
        test.does(Phone::Read);
        until("the phone", || last(&Step::Linking)).await;
        test.does(Phone::Unreached(2, true));
        until("no connection again", || last(&Step::Offline)).await;
        test.does(Phone::Confirmed(NEW));
    });
    assert_eq!(paired, Ok(()));
    let number = NEW.to_owned();
    assert!(test.told(&Step::Linked { number }));
}

#[tokio::test]
async fn hidden_for_long_it_asks_for_no_more_qrs_but_ends_what_the_phone_began() {
    let test = Test::new().await;
    let options = Options {
        pairing_hidden: Duration::from_millis(1500),
        ..test.options()
    };
    let app = App::start(vec![], options);
    let (paired, seen) = tokio::join!(test.pair(&app), async {
        let seen = test.runtime("app-1").await;
        until("the QR", || test.told(&qr())).await;
        app.bridge.set_visible(false);
        seen
    });
    assert_eq!(paired, Ok(()));
    assert!(test.told(&Step::Paused));
    assert_eq!(count(&seen, "stop"), 1);
    // Nothing was linked, and the person can ask again.
    assert!(app.bridge.stop_pairing().await);
    test.does(Phone::Read);
    let (paired, ()) = tokio::join!(test.pair(&app), async {
        until("the phone", || test.told(&Step::Linking)).await;
        tokio::time::sleep(Duration::from_secs(3)).await;
        test.does(Phone::Confirmed(NEW));
    });
    assert_eq!(paired, Ok(()));
    let number = NEW.to_owned();
    assert!(test.told(&Step::Linked { number }));
}
