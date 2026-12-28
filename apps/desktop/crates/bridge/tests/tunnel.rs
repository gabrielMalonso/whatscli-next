//! Remote accounts, with a fake `ssh`: it links the forwarded socket instead of connecting.
//! No test here runs the real one or reaches a network.

mod support;

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::time::{Duration, Instant};

use support::{App, Directory, answer, options, remote, runtime};
use whatscli_bridge::settings::{Place, RemoteDirectory};
use whatscli_bridge::{Options, Status};

const ONE: &str = "12025550100";

/// Writes down its arguments and process, then holds the "tunnel" open like ssh does.
/// A hard link to the runtime of these tests stands for the forwarding.
const FORWARD: &str = r#"
root=$(dirname "$0")
printf '%s\n' "$@" > "$root/arguments"
while [ "$1" != "-L" ]; do shift; done
echo $$ >> "$root/pids"
ln "$root/a/control.sock" "${2%%:*}"
exec sleep 300
"#;

fn alive(process: i32) -> bool {
    // SAFETY: signal 0 only asks whether the process exists.
    unsafe { libc::kill(process, 0) == 0 }
}

fn processes(root: &Path) -> Vec<i32> {
    fs::read_to_string(root.join("pids"))
        .unwrap_or_default()
        .lines()
        .map(|line| line.parse().unwrap())
        .collect()
}

fn wait_until(what: &str, done: impl Fn() -> bool) {
    let started = Instant::now();
    while !done() {
        assert!(started.elapsed() < Duration::from_secs(10), "{what}");
        std::thread::sleep(Duration::from_millis(20));
    }
}

fn with_ssh(ssh: PathBuf) -> Options {
    Options { ssh, ..options() }
}

/// The two sides of `-L`: the socket here, and the one on the host.
fn forwarding(root: &Path) -> (PathBuf, String) {
    let arguments = fs::read_to_string(root.join("arguments")).unwrap();
    let forward = arguments.lines().skip_while(|line| *line != "-L").nth(1);
    let (local, remote) = forward.unwrap().split_once(':').unwrap();
    (local.into(), remote.to_owned())
}

#[tokio::test]
async fn forwards_only_the_socket_and_confirms_again_after_a_drop() {
    let root = Directory::new();
    let directory = root.account("a");
    let seen = runtime(&directory, Arc::new(|request| answer(request, ONE, 1)));
    let ssh = root.fake_ssh(FORWARD);
    let mut app = App::start(vec![remote(ONE, &directory)], with_ssh(ssh));
    app.until_status(ONE, Status::Connected).await;

    let arguments = fs::read_to_string(root.0.join("arguments")).unwrap();
    let arguments: Vec<_> = arguments.lines().collect();
    for option in [
        "BatchMode=yes",
        "ExitOnForwardFailure=yes",
        "StreamLocalBindMask=0177",
        "ControlMaster=no",
        "ControlPath=none",
        "ServerAliveInterval=10",
        "-N",
        "-T",
        "-a",
        "-x",
    ] {
        assert!(arguments.contains(&option), "{option}");
    }
    assert_eq!(
        arguments
            .iter()
            .filter(|argument| **argument == "-L")
            .count(),
        1
    );
    assert_eq!(arguments[arguments.len() - 2..], ["--", "ficticio.invalid"]);
    let (socket, there) = forwarding(&root.0);
    assert_eq!(there, directory.join("control.sock").to_str().unwrap());
    assert!(socket.as_os_str().len() <= 100);
    use std::os::unix::fs::MetadataExt;
    let mode = fs::metadata(socket.parent().unwrap()).unwrap().mode();
    assert_eq!(mode & 0o777, 0o700);

    seen.lock().unwrap().clear();
    // SAFETY: a process this test started.
    unsafe { libc::kill(processes(&root.0)[0], libc::SIGKILL) };
    let reason = app.until_status(ONE, Status::Offline).await;
    assert!(reason.contains("ficticio.invalid"), "{reason}");
    assert_eq!(app.chats(ONE).await, Err("NOT_CONNECTED"));
    app.until_status(ONE, Status::Connected).await;
    assert!(app.chats(ONE).await.is_ok());
    let seen = seen.lock().unwrap();
    let confirmed = seen.iter().position(|command| command == "status");
    let asked = seen.iter().position(|command| command == "chats");
    assert!(confirmed.is_some() && confirmed < asked, "{seen:?}");
    assert!(!socket.exists(), "the first directory is gone");
}

#[tokio::test]
async fn finds_the_state_directory_of_an_account_on_its_host() {
    let root = Directory::new();
    let directory = root.account("a");
    runtime(&directory, Arc::new(|request| answer(request, ONE, 1)));
    // As a login shell there would run it, with that host's own environment.
    let ssh = root.fake_ssh(&format!(
        r#"case "${{@: -1}}" in
  printf*) XDG_STATE_HOME=/srv/ficticio exec sh -c "${{@: -1}}" ;;
esac{FORWARD}"#
    ));
    let mut account = remote(ONE, &directory);
    account.account = Some("teste".into());
    account.place = Place::Remote {
        host: "ficticio.invalid".into(),
        directory: RemoteDirectory::Account("teste".into()),
    };
    let mut app = App::start(vec![account], with_ssh(ssh));
    app.until_status(ONE, Status::Connected).await;
    assert_eq!(
        forwarding(&root.0).1,
        "/srv/ficticio/whatscli-next/accounts/teste/control.sock"
    );
}

#[tokio::test]
async fn says_why_ssh_could_not_connect() {
    let root = Directory::new();
    let directory = root.account("a");
    let ssh =
        root.fake_ssh("printf 'aviso\\nuser@host: \\033[31mPermission denied\\n' >&2; exit 255");
    let mut app = App::start(vec![remote(ONE, &directory)], with_ssh(ssh));
    let reason = app.until_status(ONE, Status::Offline).await;
    assert!(
        reason.contains("user@host: [31mPermission denied\n"),
        "{reason}"
    );
    let command = app.bridge.states()[0].command.clone();
    assert_eq!(command.unwrap(), "ssh ficticio.invalid");
    let mut app = App::start(vec![remote(ONE, &directory)], options());
    let reason = app.until_status(ONE, Status::Offline).await;
    assert!(reason.contains("executar o ssh"), "{reason}");
}

/// ssh reports the same for a missing account and a stopped runtime.
#[tokio::test]
async fn says_that_two_cases_on_a_host_look_the_same() {
    let root = Directory::new();
    let directory = root.account("a");
    // Accepts and closes at once, as ssh does when nothing listens on the host.
    runtime(&directory, Arc::new(|_| Some(Vec::new())));
    let ssh = root.fake_ssh(FORWARD);
    let mut app = App::start(vec![remote(ONE, &directory)], with_ssh(ssh));
    let reason = app.until_status(ONE, Status::Offline).await;
    assert!(reason.contains("não dá para saber"), "{reason}");
    let command = app.bridge.states()[0].command.clone();
    let expected = format!("ssh ficticio.invalid \"ls '{}'\"", directory.display());
    assert_eq!(command.unwrap(), expected);
}

/// Not a test by itself: an app with one remote account, which ends as it is told to.
#[tokio::test]
#[ignore = "started by the tests below"]
async fn app_process() {
    let Ok(root) = std::env::var("FICTIONAL_APP") else {
        return;
    };
    let root = PathBuf::from(root);
    let account = remote(ONE, &root.join("a"));
    let mut app = App::start(vec![account], with_ssh(root.join("ssh")));
    app.until_status(ONE, Status::Connected).await;
    fs::write(root.join("ready"), "").unwrap();
    while !root.join("end").exists() {
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    match fs::read_to_string(root.join("end")).unwrap().as_str() {
        "quit" => app.bridge.shutdown(Duration::ZERO).await,
        _ => std::process::abort(),
    }
}

/// Runs that app until its tunnel is open, ends it, and checks what is left.
async fn ends_with_the_app(end: impl FnOnce(&Path, &mut std::process::Child), leftovers: bool) {
    let root = Directory::new();
    let directory = root.account("a");
    runtime(&directory, Arc::new(|request| answer(request, ONE, 1)));
    root.fake_ssh(FORWARD);
    let path = root.0.clone();
    let mut app = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "app_process", "--ignored"])
        .env("FICTIONAL_APP", &path)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let ready = path.join("ready");
    while !ready.exists() {
        assert!(app.try_wait().unwrap().is_none(), "the app is running");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let ssh = processes(&path)[0];
    assert!(alive(ssh));
    end(&path, &mut app);
    app.wait().unwrap();
    wait_until("ssh ends with the app", || !alive(ssh));
    let left = forwarding(&path).0.parent().unwrap().to_owned();
    if leftovers {
        // The next start removes what a killed app could not. Another test may have already.
        let _next = App::start(vec![remote(ONE, &directory)], options());
    }
    assert!(!left.exists());
}

/// Moves into place, so the app never reads half of it.
fn tell(root: &Path, what: &str) {
    fs::write(root.join("next"), what).unwrap();
    fs::rename(root.join("next"), root.join("end")).unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn the_tunnel_ends_with_a_normal_quit() {
    ends_with_the_app(|root, _| tell(root, "quit"), false).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn the_tunnel_ends_with_a_crash() {
    ends_with_the_app(|root, _| tell(root, "crash"), true).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn the_tunnel_ends_with_a_kill() {
    ends_with_the_app(|_, app| app.kill().unwrap(), true).await;
}
