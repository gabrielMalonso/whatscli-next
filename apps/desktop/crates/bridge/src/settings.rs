//! The private settings file: which accounts exist and where their runtimes are.

use std::path::{Component, Path, PathBuf};

use serde_json::{Map, Value};

use crate::private::{self, Unread, socket_path};

pub(crate) const MAX_BYTES: u64 = 64 * 1024;
const MAX_NAME: usize = 60;

/// One account, already validated.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AccountSettings {
    pub name: String,
    /// The account's phone number, digits only. It also identifies the account in the app.
    pub number: String,
    /// The CLI's name of the account, unless the settings give a directory.
    pub account: Option<String>,
    pub place: Place,
    pub notifications: Detail,
    /// One that is not stays in the bar, off: nothing is asked of its runtime.
    pub active: bool,
    /// Its runtime goes on when the app ends.
    pub keep_running: bool,
    /// The app itself made it, so nothing else counts on it.
    pub added_here: bool,
}

/// What a notification of the account says.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Detail {
    /// Who wrote, and what, as WhatsApp does. The system keeps notifications in a database of
    /// its own.
    #[default]
    Text,
    /// Who wrote.
    Name,
    /// No notifications.
    Off,
}

impl Detail {
    fn parse(value: Option<&Value>) -> Self {
        let Some(value) = value else {
            return Self::default();
        };
        match value.as_str() {
            Some("text") => Self::Text,
            Some("off") => Self::Off,
            // A value this version does not know must neither close the account nor show more
            // than was meant.
            _ => Self::Name,
        }
    }
}

/// Where the account's runtime listens.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Place {
    /// The data directory on this machine.
    Local(PathBuf),
    Remote {
        host: String,
        directory: RemoteDirectory,
    },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum RemoteDirectory {
    /// Resolved on the host, under its own state directory.
    Account(String),
    Path(String),
}

/// Reads and validates the file, which there is once an account is added. Errors are for the
/// person, in Portuguese.
pub fn load(path: &Path) -> Result<Vec<AccountSettings>, String> {
    let read = private::read(path, MAX_BYTES);
    if read == Err(Unread::Missing) {
        return Ok(Vec::new());
    }
    let text = read.map_err(|why| match why {
        Unread::Missing | Unread::Unopened => {
            "Não foi possível abrir o arquivo de contas. Ele deve ser um arquivo comum, seu."
        }
        Unread::NotOwn => "O arquivo de contas deve ser um arquivo comum, seu.",
        Unread::Shared => "Outros usuários podem abrir o arquivo de contas. Rode chmod 600 nele.",
        Unread::Unreadable => "Não foi possível ler o arquivo de contas.",
        Unread::TooLarge => "O arquivo de contas passa de 64 KiB.",
    })?;
    parse(&text)
}

pub fn parse(text: &str) -> Result<Vec<AccountSettings>, String> {
    let value: Value = serde_json::from_str(text).map_err(|error| {
        format!(
            "O arquivo de contas não é um JSON válido (linha {}, coluna {}).",
            error.line(),
            error.column()
        )
    })?;
    let root = value
        .as_object()
        .ok_or("O arquivo de contas deve ser um objeto com a lista \"accounts\".")?;
    known_fields(root, &["accounts"], "O arquivo de contas")?;
    let rows = root
        .get("accounts")
        .and_then(Value::as_array)
        .ok_or("O arquivo de contas precisa de uma lista \"accounts\".")?;
    let mut accounts: Vec<AccountSettings> = Vec::new();
    for (index, row) in rows.iter().enumerate() {
        let account = account(row).map_err(|error| format!("Conta {}: {error}", index + 1))?;
        if accounts.iter().any(|other| other.number == account.number) {
            return Err(format!(
                "Conta {}: o número de \"expectAccount\" já está em outra conta.",
                index + 1
            ));
        }
        accounts.push(account);
    }
    Ok(accounts)
}

fn known_fields(object: &Map<String, Value>, known: &[&str], owner: &str) -> Result<(), String> {
    match object.keys().find(|key| !known.contains(&key.as_str())) {
        // The name could be anything, even a pasted secret: say only what is accepted.
        Some(_) => Err(format!(
            "{owner} tem um campo desconhecido. Campos aceitos: {}.",
            known.join(", ")
        )),
        None => Ok(()),
    }
}

pub(crate) fn account(value: &Value) -> Result<AccountSettings, String> {
    let object = value.as_object().ok_or("deve ser um objeto.")?;
    known_fields(
        object,
        &[
            "name",
            "ssh",
            "account",
            "dataDir",
            "expectAccount",
            "notifications",
            "active",
            "keepRunning",
            "addedHere",
        ],
        "a conta",
    )?;
    let text = |field: &str| match object.get(field) {
        None => Ok(None),
        Some(Value::String(text)) => Ok(Some(text.as_str())),
        Some(_) => Err(format!("\"{field}\" deve ser um texto.")),
    };
    let choice = |field: &str, missing: bool| match object.get(field) {
        None => Ok(missing),
        Some(Value::Bool(value)) => Ok(*value),
        Some(_) => Err(format!("\"{field}\" deve ser true ou false.")),
    };
    let name = account_label(text("name")?.unwrap_or_default())
        .ok_or("\"name\" deve ter de 1 a 60 caracteres, em uma linha.")?;
    let number = text("expectAccount")?.and_then(phone_digits).ok_or(
        "\"expectAccount\" deve ser o número da conta com código do país, como \"+12025550100\".",
    )?;
    let place = match (text("ssh")?, text("account")?, text("dataDir")?) {
        (_, Some(_), Some(_)) | (_, None, None) => {
            return Err("use \"account\" ou \"dataDir\", e só um dos dois.".to_owned());
        }
        (None, account, directory) => local(account, directory)?,
        (Some(host), account, directory) => remote(host, account, directory)?,
    };
    Ok(AccountSettings {
        name: name.to_owned(),
        number: number.to_owned(),
        account: text("account")?.map(str::to_ascii_lowercase),
        place,
        notifications: Detail::parse(object.get("notifications")),
        active: choice("active", true)?,
        keep_running: choice("keepRunning", false)?,
        added_here: choice("addedHere", false)?,
    })
}

/// What the app shows as the name of an account.
pub(crate) fn account_label(name: &str) -> Option<&str> {
    let name = name.trim();
    let fits =
        (1..=MAX_NAME).contains(&name.chars().count()) && !name.chars().any(char::is_control);
    fits.then_some(name)
}

pub(crate) fn phone_digits(value: &str) -> Option<&str> {
    let digits = value.strip_prefix('+').unwrap_or(value);
    ((8..=15).contains(&digits.len())
        && digits.bytes().all(|byte| byte.is_ascii_digit())
        && !digits.starts_with('0'))
    .then_some(digits)
}

/// The CLI's rule for `--account`, lowercased as the CLI stores it.
fn account_name(name: &str) -> Result<String, String> {
    let valid = name.len() <= 32
        && name.starts_with(|first: char| first.is_ascii_alphanumeric())
        && name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_');
    valid.then(|| name.to_ascii_lowercase()).ok_or_else(|| {
        "\"account\" deve ter de 1 a 32 letras sem acento, números, hífens ou sublinhados, começando com letra ou número."
            .to_owned()
    })
}

fn absolute(directory: &str) -> Result<PathBuf, String> {
    let path = Path::new(directory);
    if !path.is_absolute() || path.components().any(|part| part == Component::ParentDir) {
        return Err("\"dataDir\" deve ser um caminho absoluto, sem \"..\".".to_owned());
    }
    // Drops repeated and trailing slashes, as the CLI does.
    Ok(path.components().collect())
}

/// The CLI's own path rules (`src/paths.ts`).
fn local(account: Option<&str>, directory: Option<&str>) -> Result<Place, String> {
    let directory = match (account, directory) {
        (Some(account), _) => directory_of(account)?,
        (None, directory) => absolute(directory.unwrap_or_default())?,
    };
    socket_path(&directory)?;
    Ok(Place::Local(directory))
}

/// Where the CLI keeps the account with this name.
pub(crate) fn directory_of(account: &str) -> Result<PathBuf, String> {
    let accounts = state_directory()?.join("whatscli-next").join("accounts");
    Ok(accounts.join(account_name(account)?))
}

/// A place with a shorter path, for when the one of the CLI has no room for a socket.
pub(crate) fn short_directory_of(account: &str) -> Result<PathBuf, String> {
    Ok(home()?.join(".whatscli").join(account_name(account)?))
}

/// The directory of an account that is being added: by its name for the CLI, or by its path.
pub(crate) fn directory_in(place: &str) -> Result<PathBuf, String> {
    let directory = if is_path(place) {
        absolute(place)?
    } else {
        directory_of(place)?
    };
    socket_path(&directory)?;
    Ok(directory)
}

/// No name of an account has a slash.
pub(crate) fn is_path(place: &str) -> bool {
    place.starts_with('/')
}

fn home() -> Result<PathBuf, String> {
    std::env::home_dir()
        .filter(|home| home.is_absolute())
        .ok_or_else(|| "não foi possível descobrir a sua pasta pessoal.".to_owned())
}

fn state_directory() -> Result<PathBuf, String> {
    if !cfg!(target_os = "macos")
        && let Some(state) = std::env::var_os("XDG_STATE_HOME").filter(|state| !state.is_empty())
    {
        return Ok(state.into());
    }
    Ok(home()?.join(if cfg!(target_os = "macos") {
        "Library/Application Support"
    } else {
        ".local/state"
    }))
}

fn remote(host: &str, account: Option<&str>, directory: Option<&str>) -> Result<Place, String> {
    let valid = (1..=255).contains(&host.len())
        && !host.starts_with('-')
        && host
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"._-@:".contains(&byte));
    if !valid {
        return Err("\"ssh\" deve ser um host da sua configuração do SSH, sem opções.".to_owned());
    }
    let directory = match (account, directory) {
        (Some(account), _) => RemoteDirectory::Account(account_name(account)?),
        (None, directory) => {
            let path = absolute(directory.unwrap_or_default())?;
            let path = path.to_str().unwrap_or_default().to_owned();
            forwardable(&path)?;
            RemoteDirectory::Path(path)
        }
    };
    Ok(Place::Remote {
        host: host.to_owned(),
        directory,
    })
}

/// `ssh -L` splits its value at colons and expands `%`, `$` and escapes. Quotes and the rest
/// would change the command that `help` shows.
pub(crate) fn forwardable(directory: &str) -> Result<(), String> {
    socket_path(Path::new(directory))?;
    if directory
        .chars()
        .any(|letter| letter.is_control() || ":\\[]%$\"'`!".contains(letter))
    {
        return Err("a pasta da conta tem um caractere que o SSH não aceita.".to_owned());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn one(account: &str) -> Result<AccountSettings, String> {
        parse(&format!(r#"{{"accounts":[{account}]}}"#)).map(|mut rows| rows.remove(0))
    }

    #[test]
    fn accepts_the_documented_example() {
        let text = include_str!("../../../docs/accounts.example.json");
        let accounts = parse(text).unwrap();
        assert_eq!(accounts.len(), 3);
        assert_eq!(
            accounts[0].place,
            Place::Remote {
                host: "linux-host".into(),
                directory: RemoteDirectory::Account("livraria".into())
            }
        );
        assert_eq!(accounts[0].number, "12025550100");
        assert!(matches!(&accounts[2].place, Place::Local(path) if path.is_absolute()));
    }

    #[test]
    fn a_local_account_uses_the_directory_of_the_cli() {
        let account = one(r#"{"name":"A","account":"Teste","expectAccount":"12025550100"}"#);
        let Place::Local(path) = account.unwrap().place else {
            panic!("expected a local account");
        };
        assert!(path.ends_with("whatscli-next/accounts/teste"));
    }

    #[test]
    fn refuses_what_it_cannot_use_with_a_reason() {
        for (account, reason) in [
            (r#""x""#, "objeto"),
            (r#"{"account":"a","expectAccount":"12025550100"}"#, "name"),
            (r#"{"name":"A","account":"a"}"#, "expectAccount"),
            (
                r#"{"name":"A","account":"a","expectAccount":"123@lid"}"#,
                "expectAccount",
            ),
            (
                r#"{"name":"A","expectAccount":"12025550100"}"#,
                "só um dos dois",
            ),
            (
                r#"{"name":"A","account":"a","dataDir":"/a","expectAccount":"12025550100"}"#,
                "só um dos dois",
            ),
            (
                r#"{"name":"A","account":"../a","expectAccount":"12025550100"}"#,
                "account",
            ),
            (
                r#"{"name":"A","dataDir":"a","expectAccount":"12025550100"}"#,
                "absoluto",
            ),
            (
                r#"{"name":"A","dataDir":"/a/../b","expectAccount":"12025550100"}"#,
                "absoluto",
            ),
            (
                r#"{"name":"A","ssh":"-oProxyCommand=x","account":"a","expectAccount":"12025550100"}"#,
                "ssh",
            ),
            (
                r#"{"name":"A","ssh":"a b","account":"a","expectAccount":"12025550100"}"#,
                "ssh",
            ),
            (
                r#"{"name":"A","ssh":"host","dataDir":"/a:b","expectAccount":"12025550100"}"#,
                "SSH não aceita",
            ),
            (
                r#"{"name":"A","ssh":"host","dataDir":"/${HOME}","expectAccount":"12025550100"}"#,
                "SSH não aceita",
            ),
        ] {
            let error = one(account).unwrap_err();
            assert!(error.contains(reason), "{account}: {error}");
            assert!(error.starts_with("Conta 1: "), "{error}");
        }
        let long = format!(
            r#"{{"name":"A","dataDir":"/{}","expectAccount":"12025550100"}}"#,
            "a".repeat(100)
        );
        assert!(one(&long).unwrap_err().contains("100 bytes"));
        assert!(parse("{").unwrap_err().contains("JSON"));
        assert!(parse("{}").unwrap_err().contains("accounts"));
        assert_eq!(parse(r#"{"accounts":[]}"#), Ok(Vec::new()));
    }

    #[test]
    fn an_account_is_active_and_ends_with_the_app_unless_the_file_says_otherwise() {
        let choices = |field: &str| {
            let account =
                format!(r#"{{"name":"A","account":"a","expectAccount":"12025550100"{field}}}"#);
            one(&account).map(|account| (account.active, account.keep_running))
        };
        assert_eq!(choices(""), Ok((true, false)));
        assert_eq!(
            choices(r#","active":false,"keepRunning":true"#),
            Ok((false, true))
        );
        assert!(choices(r#","active":"no""#).unwrap_err().contains("active"));
    }

    #[test]
    fn what_a_notification_says_never_closes_an_account() {
        let detail = |field: &str| {
            let account =
                format!(r#"{{"name":"A","account":"a","expectAccount":"12025550100"{field}}}"#);
            one(&account).unwrap().notifications
        };
        assert_eq!(detail(""), Detail::Text);
        assert_eq!(detail(r#","notifications":"text""#), Detail::Text);
        assert_eq!(detail(r#","notifications":"name""#), Detail::Name);
        assert_eq!(detail(r#","notifications":"off""#), Detail::Off);
        for unknown in [r#""later""#, "false", "null", "{}"] {
            assert_eq!(
                detail(&format!(r#","notifications":{unknown}"#)),
                Detail::Name
            );
        }
    }

    #[test]
    fn never_repeats_an_unknown_field() {
        let error = one(
            r#"{"name":"A","account":"a","expectAccount":"12025550100","password":"FICTIONAL"}"#,
        )
        .unwrap_err();
        assert!(error.contains("campo desconhecido"));
        assert!(!error.contains("password") && !error.contains("FICTIONAL"));
    }

    #[test]
    fn one_number_belongs_to_one_account() {
        let text = r#"{"accounts":[
            {"name":"A","account":"a","expectAccount":"12025550100"},
            {"name":"B","account":"b","expectAccount":"+12025550100"}]}"#;
        assert!(parse(text).unwrap_err().starts_with("Conta 2: "));
    }

    #[test]
    fn the_file_must_be_private() {
        use std::os::unix::fs::PermissionsExt;
        let directory = private::TemporaryDirectory::new().unwrap();
        let path = directory.path().join("accounts.json");
        assert_eq!(load(&path), Ok(Vec::new()));
        std::fs::write(&path, include_str!("../../../docs/accounts.example.json")).unwrap();
        std::fs::set_permissions(&path, PermissionsExt::from_mode(0o644)).unwrap();
        assert!(load(&path).unwrap_err().contains("chmod 600"));
        std::fs::set_permissions(&path, PermissionsExt::from_mode(0o600)).unwrap();
        assert_eq!(load(&path).unwrap().len(), 3);
        let link = directory.path().join("link.json");
        std::os::unix::fs::symlink(&path, &link).unwrap();
        assert!(load(&link).is_err());
    }
}
