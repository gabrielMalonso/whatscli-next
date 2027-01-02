//! One command per connection: a JSON line out, a JSON line back (the CLI's `src/rpc.ts`).

use std::io;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;
use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::UnixStream;
use tokio::time::timeout;

use crate::action::{ActionCommand, Failed};
use crate::private::check_socket;

const MAX_REQUEST: usize = 128 * 1024;
const MAX_RESPONSE: usize = 8 * 1024 * 1024;

/// Everything the app may read from a runtime. Only these, the ones of [`ActionCommand`] and of
/// `PowerCommand`, and a file that comes (`download`) or goes (`send-media`) can be written to a
/// socket.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(
    tag = "command",
    rename_all = "lowercase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum ReadCommand {
    Status {},
    Chats {
        limit: u32,
        offset: u64,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        include: Vec<Include>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        unread: Option<StateFilter>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        archived: Option<StateFilter>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        with_messages: Option<bool>,
        /// Only the pinned ones, the last one pinned first.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        pinned: Option<bool>,
    },
    Chat {
        jid: String,
    },
    Contact {
        jid: String,
    },
    /// The runtime asks WhatsApp, so it needs its connection.
    Group {
        jid: String,
        /// Also who is in it. An older runtime ignores it.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        members: Option<bool>,
    },
    Messages {
        jid: String,
        limit: u32,
        offset: u64,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        include: Vec<MessageInclude>,
        /// Only messages with one. An older runtime ignores this and the next.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        has: Option<Carried>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        before_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        after_id: Option<String>,
    },
    /// From a day or an instant on, the oldest first. An older runtime refuses it as wrong.
    #[serde(rename = "messages-since")]
    MessagesSince {
        jid: String,
        since: String,
        time_zone: String,
        limit: u32,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        include: Vec<MessageInclude>,
    },
    /// The days of a month that have a message. An older runtime refuses it as wrong.
    #[serde(rename = "message-days")]
    MessageDays {
        jid: String,
        month: String,
        time_zone: String,
    },
    Events {
        after: u64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tail: Option<u32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        kind: Option<String>,
        /// Answers only when there is something, or after this long. Refused from the interface,
        /// whose calls take turns. An older runtime ignores it.
        #[serde(skip_deserializing, skip_serializing_if = "Option::is_none")]
        wait_ms: Option<u64>,
    },
    Search {
        query: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        jid: Option<String>,
        limit: u32,
        offset: u64,
    },
    /// Those of a person or a group, the last one first. An older runtime refuses it as wrong.
    Calls {
        jid: String,
        limit: u32,
        offset: u64,
    },
    /// Those pinned in a chat for everyone in it, the newest message first.
    #[serde(rename = "pinned-messages")]
    PinnedMessages {
        jid: String,
    },
    /// The messages with a star, newest first.
    Starred {
        limit: u32,
        offset: u64,
    },
    /// The stickers that the account can send. An older runtime refuses it as wrong.
    Stickers {
        list: StickerList,
        limit: u32,
    },
    /// The small pictures of people and groups. An older runtime refuses it as wrong.
    #[serde(rename = "profile-pictures")]
    ProfilePictures {
        jids: Vec<String>,
    },
    /// Whether WhatsApp confirms a number, for a chat that the person asked to start. It tells
    /// nobody, but the runtime keeps the answer, and takes a first message only after it.
    Resolve {
        phone: String,
    },
    /// A person in the contacts of the account, by the number, as WhatsApp has them now. An older
    /// runtime refuses it as wrong.
    #[serde(rename = "saved-contact")]
    SavedContact {
        jid: String,
    },
    Request {
        key: String,
    },
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Include {
    Contact,
    LastMessage,
    /// With the start of its text. An older runtime refuses it as wrong.
    LastMessageText,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum MessageInclude {
    MediaPreview,
    /// Who received an own message in a group. An older runtime refuses it as wrong.
    ReceiptPeople,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Carried {
    Media,
    Documents,
    Links,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum StickerList {
    Favorites,
    Recent,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(untagged)]
pub enum StateFilter {
    Is(bool),
    Other(OtherState),
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum OtherState {
    NotTrue,
}

/// Why there is no answer. Messages never carry what the runtime or a socket said.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Fault {
    /// Not in the list of read commands, or with arguments it does not have.
    NotAllowed,
    UnknownAccount,
    /// The account is not confirmed right now, so nothing was asked.
    NotConnected,
    NotRunning,
    /// The link was closed without an answer.
    Closed,
    Timeout,
    /// The socket exists but is not private, or could not be used.
    Unusable,
    /// The answer is malformed, too large, or for another request.
    Protocol,
    /// Another runtime process answered: the account must be confirmed again.
    Restarted,
    WrongAccount,
    /// The runtime holds no account yet.
    NotPaired,
    /// The runtime lacks something the app reads.
    Outdated,
    /// The runtime is from before files could be streamed. The rest of the app works.
    MediaOutdated,
    /// The runtime streams as many files as it can: this one can come in a moment.
    MediaBusy,
    /// WhatsApp no longer has the file; the phone can be asked.
    MediaExpired,
    /// Nor does the phone.
    MediaGone,
    /// The phone was asked and did not answer in time.
    MediaLate,
    /// Not a type the interface shows.
    MediaType,
    ViewOnce,
    /// The runtime is from before files could be sent.
    SendOutdated,
    /// The runtime sends files, but is from before voice messages.
    VoiceOutdated,
    /// The runtime is from before messages could be forwarded.
    ForwardOutdated,
    /// The runtime is from before stickers could be sent.
    StickersOutdated,
    /// The runtime is from before a message could mention someone.
    MentionsOutdated,
    /// Empty, or more than the runtime takes.
    SendSize,
    /// Not what it was sent as.
    SendType,
    /// WhatsApp did not get the file, so the message did not leave.
    NotUploaded,
    /// The connection to WhatsApp was lost before the message was written to it.
    NotWritten,
    /// The person gave it up in time.
    Cancelled,
    /// The app could not write what the person chose.
    NotKept,
    /// Something of the account is still being sent.
    Busy,
    /// The folder has no whatscli-next that can run.
    NotTheCli,
    /// WhatsApp did not say that the account was taken out of the phone.
    NotUnlinked,
    /// The app has no whatscli-next to run.
    NoCli,
    /// Nor the Node.js that it needs.
    NoNode,
    /// The whatscli-next of this computer is from before the app could add accounts.
    CliOutdated,
    /// The runtime of the new account did not turn on.
    NotStarted,
    /// No place in the home directory leaves room for the path of a socket.
    HomeTooLong,
    NotAPhone,
    /// WhatsApp gave no code for that number.
    NoCode,
    /// Too many requests wait for an event there: this one must not wait.
    TooManyWaits,
    /// The runtime cannot tell how a contact is, or it cannot be changed from here, or it does not
    /// know the time zone of this computer: its reason.
    Because(&'static str),
    /// The runtime refused; a code of the CLI, or `UNKNOWN`.
    Refused(&'static str),
}

impl Fault {
    pub fn code(&self) -> &'static str {
        match self {
            Self::NotAllowed => "NOT_ALLOWED",
            Self::UnknownAccount => "UNKNOWN_ACCOUNT",
            Self::NotConnected | Self::Restarted | Self::NotPaired | Self::Outdated => {
                "NOT_CONNECTED"
            }
            Self::NotRunning | Self::Closed => "NOT_RUNNING",
            Self::Timeout => "TIMEOUT",
            Self::Unusable | Self::TooManyWaits => "PRECONDITION_FAILED",
            Self::Protocol => "PROTOCOL",
            Self::WrongAccount => "ACCOUNT_MISMATCH",
            Self::MediaOutdated => "MEDIA_OUTDATED",
            Self::MediaBusy => "MEDIA_BUSY",
            Self::MediaExpired => "MEDIA_EXPIRED",
            Self::MediaGone => "MEDIA_GONE",
            Self::MediaLate => "MEDIA_LATE",
            Self::MediaType => "MEDIA_TYPE",
            Self::ViewOnce => "VIEW_ONCE",
            Self::SendOutdated => "SEND_OUTDATED",
            Self::VoiceOutdated => "SEND_VOICE_OUTDATED",
            Self::ForwardOutdated => "FORWARD_OUTDATED",
            Self::StickersOutdated => "STICKERS_OUTDATED",
            Self::MentionsOutdated => "SEND_MENTIONS_OUTDATED",
            Self::SendSize => "SEND_SIZE",
            Self::SendType => "SEND_TYPE",
            Self::NotUploaded => "SEND_NOT_UPLOADED",
            Self::NotWritten => "SEND_NOT_WRITTEN",
            Self::Cancelled => "CANCELLED",
            Self::NotKept => "NOT_KEPT",
            Self::Busy => "BUSY",
            Self::NotTheCli => "NOT_THE_CLI",
            Self::NotUnlinked => "NOT_UNLINKED",
            Self::NoCli => "NO_CLI",
            Self::NoNode => "NO_NODE",
            Self::CliOutdated => "CLI_OUTDATED",
            Self::NotStarted => "NOT_STARTED",
            Self::HomeTooLong => "HOME_TOO_LONG",
            Self::NotAPhone => "NOT_A_PHONE",
            Self::NoCode => "NO_CODE",
            Self::Refused(code) | Self::Because(code) => code,
        }
    }

    pub fn message(&self) -> &'static str {
        match self {
            Self::NotAllowed => "O aplicativo não pode fazer este pedido.",
            Self::UnknownAccount => "Esta conta não está no arquivo de contas.",
            Self::NotConnected => "Esta conta não está conectada.",
            Self::NotRunning => "A conta está desligada.",
            Self::Closed => "A conta não respondeu. Veja se ela está ligada.",
            Self::Timeout => "A conta demorou demais para responder.",
            Self::Unusable => {
                "O socket da conta não pôde ser usado. Ele e a pasta dele devem ser seus e privados."
            }
            Self::Protocol => {
                "A conta respondeu algo que o aplicativo não entende. Pode ser outra versão do CLI, mas daqui não dá para saber."
            }
            Self::Restarted => "A conta reiniciou. Confirmando o número de novo.",
            Self::WrongAccount => "O número conectado nesta conta não é o esperado.",
            Self::NotPaired => "Esta conta está sem número.",
            Self::Outdated => {
                "A conta está ligada com uma versão antiga demais para este aplicativo."
            }
            Self::MediaOutdated => "Para ver aqui, esta conta precisa ser atualizada.",
            Self::MediaBusy => "A conta está baixando outros arquivos.",
            Self::MediaExpired => "Não está mais no servidor.",
            Self::MediaGone => "Não está mais disponível.",
            Self::MediaLate => "O celular não respondeu a tempo. O arquivo ainda pode chegar.",
            Self::MediaType => "Este formato não abre aqui.",
            Self::ViewOnce => "Abra no celular para ver.",
            Self::SendOutdated => "Esta conta precisa ser atualizada para enviar arquivos.",
            Self::VoiceOutdated => {
                "Esta conta precisa ser atualizada para enviar mensagens de voz."
            }
            Self::ForwardOutdated => "Esta conta precisa ser atualizada para encaminhar.",
            Self::StickersOutdated => "Esta conta precisa ser atualizada para enviar figurinhas.",
            Self::MentionsOutdated => "Esta conta precisa ser atualizada para enviar esta menção.",
            Self::SendSize => "O arquivo está vazio ou passa de 64 MB.",
            Self::SendType => "O arquivo não é do tipo que parece. Envie como documento.",
            Self::NotUploaded => "O arquivo não subiu para o WhatsApp.",
            Self::NotWritten => "A conexão com o WhatsApp caiu.",
            Self::Cancelled => "Envio cancelado.",
            Self::NotKept => "Não foi possível gravar isso neste computador.",
            Self::Busy => "Ainda há algo sendo enviado.",
            Self::NotTheCli => "Esta pasta não tem o whatscli-next pronto.",
            Self::NotUnlinked => "O WhatsApp não confirmou a saída do celular.",
            Self::NoCli => "Falta o whatscli-next neste computador.",
            Self::NoNode => "Falta o Node.js 24 neste computador.",
            Self::CliOutdated => "Atualize o whatscli-next deste computador.",
            Self::NotStarted => "Não foi possível ligar a conta nova.",
            Self::HomeTooLong => "O caminho da sua pasta pessoal é longo demais.",
            Self::NotAPhone => "Use o número com o código do país.",
            Self::NoCode => "O WhatsApp não deu um código para esse número.",
            Self::TooManyWaits | Self::Refused(_) | Self::Because(_) => "A conta recusou o pedido.",
        }
    }
}

/// Codes of the CLI's `src/errors.ts`. Anything else is unknown.
pub fn known_code(code: Option<&str>) -> &'static str {
    [
        "INVALID_ARGUMENT",
        "PRECONDITION_FAILED",
        "LOCAL_STATE",
        "TIMEOUT",
        "PROTOCOL",
    ]
    .into_iter()
    .find(|known| Some(*known) == code)
    .unwrap_or("UNKNOWN")
}

/// Why `saved-contact` does not say how a contact is, and `message-days` which days there are.
const REASONS: [&str; 5] = [
    "contacts-not-read",
    "unknown-contact-fields",
    "saved-without-number",
    "mapping-conflict",
    "unknown-time-zone",
];

#[derive(Debug)]
pub struct Answer {
    /// The process that answered.
    pub pid: Option<u64>,
    /// Whether the runtime itself is connected to WhatsApp.
    pub online: bool,
    /// Whether its last connection ended because the device is out of the account.
    pub out: bool,
    /// Whether it understood `waitMs`.
    pub waited: bool,
    pub data: Box<RawValue>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Request<'a, Command> {
    #[serde(flatten)]
    command: &'a Command,
    #[serde(skip_serializing_if = "Option::is_none")]
    expect_account: Option<&'a str>,
    id: &'a str,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Response {
    id: Option<String>,
    pub ok: bool,
    /// The runtime waits for the bytes of a file.
    #[serde(default)]
    pub ready: bool,
    /// And knows that the file is a voice message.
    #[serde(default)]
    pub voice: bool,
    data: Option<Box<RawValue>>,
    pub code: Option<String>,
    details: Option<Details>,
    connection: Option<String>,
    recovery: Option<Recovery>,
    waited_ms: Option<u64>,
    pub pid: Option<u64>,
}

#[derive(Deserialize)]
struct Recovery {
    reason: Option<String>,
}

#[derive(Deserialize)]
struct Details {
    reason: Option<String>,
}

impl Response {
    pub fn parse(line: &[u8], id: &str) -> Result<Self, Fault> {
        let response: Self = serde_json::from_slice(line).map_err(|_| Fault::Protocol)?;
        if response.id.as_deref() != Some(id) {
            return Err(Fault::Protocol);
        }
        Ok(response)
    }

    pub fn reason(&self) -> Option<&str> {
        self.details.as_ref()?.reason.as_deref()
    }

    /// Why a read was refused.
    pub fn fault(&self) -> Fault {
        match (self.code.as_deref(), self.reason()) {
            (Some("ACCOUNT_MISMATCH"), _) => Fault::WrongAccount,
            (_, Some("too-many-event-waits")) => Fault::TooManyWaits,
            (_, Some("runtime-stopping")) => Fault::NotRunning,
            (code, reason) => REASONS
                .into_iter()
                .find(|known| Some(*known) == reason)
                .map_or_else(|| Fault::Refused(known_code(code)), Fault::Because),
        }
    }
}

/// A request that can still be given up: nothing was written yet.
pub struct Ready {
    stream: UnixStream,
    id: String,
    line: Vec<u8>,
}

/// Connects for one request. With `expect`, the runtime itself refuses if it holds another
/// account.
pub async fn prepare(
    socket: &Path,
    command: &impl Serialize,
    expect: Option<&str>,
) -> Result<Ready, Fault> {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let id = format!(
        "desktop-{}-{}",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    );
    let mut line = serde_json::to_vec(&Request {
        command,
        expect_account: expect,
        id: &id,
    })
    .map_err(|_| Fault::NotAllowed)?;
    line.push(b'\n');
    if line.len() > MAX_REQUEST {
        return Err(Fault::NotAllowed);
    }
    let refused = |error: io::Error| match error.kind() {
        io::ErrorKind::NotFound | io::ErrorKind::ConnectionRefused => Fault::NotRunning,
        _ => Fault::Unusable,
    };
    check_socket(socket).map_err(refused)?;
    let stream = UnixStream::connect(socket).await.map_err(refused)?;
    Ok(Ready { stream, id, line })
}

/// Writes the request. Returns its ID and where the answer comes.
pub async fn send(ready: Ready) -> Result<(String, BufReader<UnixStream>), Fault> {
    let Ready {
        mut stream,
        id,
        line,
    } = ready;
    stream.write_all(&line).await.map_err(|_| Fault::Closed)?;
    Ok((id, BufReader::new(stream)))
}

/// Asks once and reads the answer, which can be a refusal.
async fn ask(ready: Ready) -> Result<Response, Fault> {
    let (id, mut stream) = send(ready).await?;
    read_line(&mut stream, &id).await
}

/// Work that does not take longer than `limit`.
pub async fn within<T>(
    limit: Duration,
    work: impl Future<Output = Result<T, Fault>>,
) -> Result<T, Fault> {
    timeout(limit, work).await.unwrap_or(Err(Fault::Timeout))
}

/// One JSON line of the answer to the request `id`.
pub async fn read_line(
    stream: &mut (impl AsyncBufRead + Unpin),
    id: &str,
) -> Result<Response, Fault> {
    Response::parse(&read_bytes(stream).await?, id)
}

/// One line, without its end.
pub async fn read_bytes(stream: &mut (impl AsyncBufRead + Unpin)) -> Result<Vec<u8>, Fault> {
    let mut answer = Vec::new();
    stream
        .take(MAX_RESPONSE as u64 + 1)
        .read_until(b'\n', &mut answer)
        .await
        .map_err(|_| Fault::Closed)?;
    if answer.pop_if(|last| *last == b'\n').is_none() {
        return Err(if answer.len() > MAX_RESPONSE {
            Fault::Protocol
        } else {
            Fault::Closed
        });
    }
    Ok(answer)
}

impl From<Response> for Answer {
    fn from(response: Response) -> Self {
        Self {
            pid: response.pid,
            online: response.connection.as_deref() == Some("open"),
            out: response
                .recovery
                .is_some_and(|recovery| recovery.reason.as_deref() == Some("logged-out")),
            waited: response.waited_ms.is_some(),
            data: response.data.unwrap_or_else(|| RawValue::NULL.to_owned()),
        }
    }
}

/// Reads once. The caller sets the time limit.
pub async fn exchange(
    socket: &Path,
    command: &ReadCommand,
    expect: Option<&str>,
) -> Result<Answer, Fault> {
    let response = ask(prepare(socket, command, expect).await?).await?;
    if !response.ok {
        return Err(response.fault());
    }
    Ok(response.into())
}

/// The first half of an action, which still proves that nothing was done when it fails. The
/// account is always named, so the runtime itself refuses an action meant for another one.
pub async fn prepare_action(
    socket: &Path,
    command: &ActionCommand,
    account: &str,
) -> Result<Ready, Fault> {
    prepare(socket, command, Some(account)).await
}

/// The second half. From here on, only the runtime can say that nothing was done.
pub async fn act(ready: Ready) -> Result<Answer, Failed> {
    let response = ask(ready).await.map_err(Failed::unknown)?;
    if response.ok {
        return Ok(response.into());
    }
    Err(Failed::refused(response.code.as_deref(), response.reason()))
}
