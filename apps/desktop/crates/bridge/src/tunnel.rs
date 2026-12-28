//! The system's `ssh`, forwarding one account's control socket (as the terminal interface does, #119).
//!
//! Each `ssh` leads its own session, on a terminal whose other end only this process holds.
//! However the app ends, even killed, the kernel closes that end and hangs `ssh` up, as when
//! a terminal window closes. No helper process is needed.

use std::fs::File;
use std::io;
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::ptr;
use std::sync::{Mutex, PoisonError};
use std::time::Duration;

use tokio::io::{AsyncRead, AsyncReadExt};
use tokio::process::{Child, ChildStderr, Command};
use tokio::time::{sleep, timeout};

use crate::private::{TemporaryDirectory, socket_path};
use crate::settings::{RemoteDirectory, forwardable};

/// Shared by both uses of `ssh`: no prompt, agent or X11 forwarding, and never a shared
/// connection, which could keep the forwarded socket open after this process.
const OPTIONS: [&str; 14] = [
    "-T",
    "-a",
    "-x",
    "-o",
    "BatchMode=yes",
    "-o",
    "ConnectTimeout=10",
    "-o",
    "ControlMaster=no",
    "-o",
    "ControlPath=none",
    "-o",
    "ForkAfterAuthentication=no",
    "--",
];
const FORWARD: [&str; 11] = [
    "-N",
    "-o",
    "ServerAliveInterval=10",
    "-o",
    "ServerAliveCountMax=3",
    "-o",
    "ExitOnForwardFailure=yes",
    "-o",
    "StreamLocalBindUnlink=yes",
    "-o",
    "StreamLocalBindMask=0177",
];
/// What the CLI runs to find the state directory of an account there.
const STATE_DIRECTORY: &str = r#"printf %s "${XDG_STATE_HOME:-$HOME/.local/state}""#;

pub struct Tunnel {
    // Dropped in this order: hang up, make sure it ended, then remove the socket.
    ssh: Ssh,
    _directory: TemporaryDirectory,
    socket: PathBuf,
}

struct Ssh {
    _terminal: OwnedFd,
    child: Child,
    stderr: Option<ChildStderr>,
    /// The end of what ssh wrote, to say why it closed.
    last: Vec<u8>,
}

impl Tunnel {
    /// Opens the forwarding and waits until its socket exists.
    pub async fn open(
        ssh: &Path,
        host: &str,
        remote: &str,
        limit: Duration,
    ) -> Result<Self, String> {
        let directory = TemporaryDirectory::new()
            .map_err(|_| "Não foi possível criar uma pasta temporária privada.")?;
        let socket = socket_path(directory.path())
            .map_err(|error| format!("Pasta temporária deste computador: {error}"))?;
        let local = socket.to_str().unwrap_or_default();
        forwardable(directory.path().to_str().unwrap_or_default())
            .map_err(|_| "O caminho da pasta temporária tem um caractere que o SSH não aceita.")?;
        let forward = format!("{local}:{remote}/control.sock");
        let mut arguments = FORWARD.to_vec();
        arguments.extend(["-L", &forward]);
        arguments.extend(OPTIONS);
        arguments.push(host);
        let mut tunnel = Self {
            ssh: Ssh::start(ssh, &arguments, Stdio::null())?,
            socket: socket.clone(),
            _directory: directory,
        };
        let ready = async {
            while !socket.exists() {
                sleep(Duration::from_millis(50)).await;
            }
        };
        tokio::select! {
            () = ready => {}
            reason = tunnel.ssh.ended() => return Err(failure(host, &reason)),
            () = sleep(limit) => {
                return Err(format!("O SSH até {host} não abriu a tempo."));
            }
        }
        Ok(tunnel)
    }

    pub fn socket(&self) -> &Path {
        &self.socket
    }

    /// Resolves when the connection drops, with the reason.
    pub async fn ended(&mut self, host: &str) -> String {
        failure(host, &self.ssh.ended().await)
    }
}

fn failure(host: &str, reason: &str) -> String {
    if reason.is_empty() {
        format!("A conexão SSH com {host} caiu.")
    } else {
        format!("O SSH até {host} fechou: {reason}")
    }
}

/// The remote directory of an account, as the CLI there resolves it.
pub async fn remote_directory(
    ssh: &Path,
    host: &str,
    directory: &RemoteDirectory,
    limit: Duration,
) -> Result<String, String> {
    let account = match directory {
        RemoteDirectory::Path(path) => return Ok(path.clone()),
        RemoteDirectory::Account(account) => account,
    };
    let mut arguments = OPTIONS.to_vec();
    arguments.extend([host, STATE_DIRECTORY]);
    let mut run = Ssh::start(ssh, &arguments, Stdio::piped())?;
    let stdout = run.child.stdout.take();
    let work = async {
        let (state, reason) = tokio::join!(read_all(stdout), run.ended());
        (state, reason, run.child.wait().await)
    };
    let (state, reason, status) = timeout(limit, work)
        .await
        .map_err(|_| format!("O SSH até {host} não respondeu a tempo."))?;
    if !status.is_ok_and(|status| status.success()) {
        return Err(failure(host, &reason));
    }
    let state = String::from_utf8(state).unwrap_or_default();
    let path = format!(
        "{}/whatscli-next/accounts/{account}",
        state.trim_end_matches('/')
    );
    if !path.starts_with('/') {
        return Err(format!("{host} não informou a pasta das contas."));
    }
    forwardable(&path).map_err(|error| format!("Em {host}, {error}"))?;
    Ok(path)
}

/// Bounded: a path needs far less.
async fn read_all(stream: Option<impl AsyncRead + Unpin>) -> Vec<u8> {
    let mut bytes = Vec::new();
    if let Some(stream) = stream {
        let _ = stream.take(4096).read_to_end(&mut bytes).await;
    }
    bytes
}

impl Ssh {
    fn start(program: &Path, arguments: &[&str], stdout: Stdio) -> Result<Self, String> {
        // Another ssh started between opening a terminal and marking it close-on-exec would
        // inherit this one's end and keep it alive.
        static STARTING: Mutex<()> = Mutex::new(());
        let _starting = STARTING.lock().unwrap_or_else(PoisonError::into_inner);
        let error = |_| "Não foi possível executar o ssh deste computador.".to_owned();
        let (terminal, session) = open_terminal().map_err(error)?;
        let mut command = Command::new(program);
        command
            .args(arguments)
            .stdin(session)
            .stdout(stdout)
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        // SAFETY: the closure only makes async-signal-safe system calls.
        unsafe { command.pre_exec(lead_session) };
        let mut child = command.spawn().map_err(error)?;
        Ok(Self {
            stderr: child.stderr.take(),
            _terminal: terminal,
            child,
            last: Vec::new(),
        })
    }

    /// Waits for the end while reading what ssh writes, so it never blocks on a full pipe.
    async fn ended(&mut self) -> String {
        let mut chunk = [0; 1024];
        loop {
            tokio::select! {
                biased;
                more = read_some(&mut self.stderr, &mut chunk) => self.keep(&chunk[..more]),
                _ = self.child.wait() => break,
            }
        }
        // Not until the end of the stream: a child of ssh can still hold it.
        while let Ok(more @ 1..) = timeout(
            Duration::from_millis(100),
            read_some(&mut self.stderr, &mut chunk),
        )
        .await
        {
            self.keep(&chunk[..more]);
        }
        last_line(&self.last)
    }

    fn keep(&mut self, chunk: &[u8]) {
        self.last.extend_from_slice(chunk);
        let extra = self.last.len().saturating_sub(2048);
        self.last.drain(..extra);
    }
}

/// Never resolves once the stream is over.
async fn read_some(stream: &mut Option<ChildStderr>, chunk: &mut [u8]) -> usize {
    if let Some(open) = stream
        && let Ok(count @ 1..) = open.read(chunk).await
    {
        return count;
    }
    *stream = None;
    std::future::pending().await
}

/// The last line ssh wrote, as plain text of a bounded size.
fn last_line(bytes: &[u8]) -> String {
    let text = String::from_utf8_lossy(bytes);
    text.lines()
        .map(str::trim)
        .rfind(|line| !line.is_empty())
        .unwrap_or_default()
        .chars()
        .filter(|letter| !letter.is_control())
        .take(200)
        .collect()
}

/// A new terminal: the end this process keeps, and the end ssh gets as its input.
fn open_terminal() -> io::Result<(OwnedFd, File)> {
    let (mut terminal, mut session) = (-1, -1);
    // SAFETY: both pointers are valid for writing one descriptor; the others may be null.
    let opened = unsafe {
        libc::openpty(
            &mut terminal,
            &mut session,
            ptr::null_mut(),
            ptr::null_mut(),
            ptr::null_mut(),
        )
    };
    if opened != 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: openpty succeeded, so both are open and owned by nobody else.
    let (terminal, session) =
        unsafe { (OwnedFd::from_raw_fd(terminal), File::from_raw_fd(session)) };
    for descriptor in [terminal.as_raw_fd(), session.as_raw_fd()] {
        // SAFETY: the descriptor is open.
        if unsafe { libc::fcntl(descriptor, libc::F_SETFD, libc::FD_CLOEXEC) } != 0 {
            return Err(io::Error::last_os_error());
        }
    }
    Ok((terminal, session))
}

/// Runs in the new process, after its input was set: takes that terminal as its own.
fn lead_session() -> io::Result<()> {
    // SAFETY: plain system calls without memory arguments, all async-signal-safe.
    unsafe {
        if libc::setsid() < 0 || libc::ioctl(0, libc::TIOCSCTTY as _, 0) < 0 {
            return Err(io::Error::last_os_error());
        }
        // An app started with nohup would pass "ignore" on, and ssh would survive it.
        libc::signal(libc::SIGHUP, libc::SIG_DFL);
    }
    Ok(())
}
