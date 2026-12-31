//! Why an account is not connected, in plain words, and a command the person can run about
//! it, which the app only shows, or what it can do itself. Cases that look the same from here
//! are said together.

use std::io::ErrorKind;
use std::path::Path;

use serde::Serialize;

use crate::cli::Trouble;
use crate::protocol::Fault;
use crate::settings::{AccountSettings, Place};

/// What the app itself can do about it, once the person asks.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Next {
    TurnOn,
    /// The person says in which folder whatscli-next is.
    ChooseCli,
    /// The runtime is the app's own, and older than the one that it has now.
    Restart,
    /// The phone took this computer out, and can link it again.
    Relink,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Help {
    pub reason: String,
    pub command: Option<String>,
    pub next: Option<Next>,
}

/// ssh itself failed, so nothing is known about the account.
pub fn ssh(host: &str, reason: String) -> Help {
    Help {
        reason: format!("{reason}\nPara testar o SSH:"),
        command: Some(format!("ssh {host}")),
        next: None,
    }
}

/// WhatsApp said that this computer is out of the account, whose chats stay here.
pub fn out() -> Help {
    Help {
        reason: "O celular desligou este computador.".to_owned(),
        command: None,
        next: Some(Next::Relink),
    }
}

/// `directory` is the account's own, on its machine. `is_own`: the app turned its runtime on.
pub fn runtime(
    settings: &AccountSettings,
    directory: &str,
    fault: &Fault,
    trouble: Option<Trouble>,
    is_own: bool,
) -> Help {
    // Whoever has it only in the app knows no command.
    let is_of_app = is_own || settings.added_here;
    let host = match &settings.place {
        Place::Local(_) => None,
        Place::Remote { host, .. } => Some(host.as_str()),
    };
    let place = host.map_or_else(String::new, |host| format!("em {host}, "));
    let cli = |reason: &str, action: &str| Help {
        reason: format!("{reason} Rode {place}na pasta do whatscli-next:"),
        command: Some(format!(
            "node dist/src/cli.js {} {action}",
            selector(settings, directory)
        )),
        next: None,
    };
    let own = |reason: &str, next: Next| Help {
        reason: reason.to_owned(),
        command: None,
        next: Some(next),
    };
    let again = |reason: &str| Help {
        reason: format!("{reason} Remova a conta e adicione de novo."),
        command: None,
        next: None,
    };
    match (fault, host) {
        (Fault::NotRunning | Fault::Closed, Some(host)) => Help {
            reason: format!(
                "O SSH funcionou, mas nenhum runtime respondeu em {host}. Daqui não dá para saber se a conta não existe lá ou se o runtime está parado. Este comando mostra: se a pasta não existir, falta criar a conta pelo CLI; se existir, falta iniciar o runtime. Se ele já estiver rodando, o SSH de lá pode não permitir encaminhar sockets."
            ),
            // The path was checked: it has nothing that ends these quotes.
            command: Some(format!("ssh {host} \"ls '{directory}'\"")),
            next: None,
        },
        (Fault::NotRunning, None) => match trouble {
            Some(Trouble::NoCli) => own("Falta o whatscli-next neste computador.", Next::ChooseCli),
            Some(Trouble::NoNode) => own("Falta o Node.js 24 neste computador.", Next::TurnOn),
            Some(Trouble::Failed) => own("Não foi possível ligar a conta.", Next::TurnOn),
            _ if is_missing(Path::new(directory)) || trouble == Some(Trouble::NoAccount) => {
                if is_of_app {
                    again("As conversas desta conta não estão mais neste computador.")
                } else {
                    cli(
                        "Não há conta do CLI nesse caminho. Confira o arquivo de contas ou, se a conta ainda não existe, inicie e pareie pelo CLI.",
                        "start",
                    )
                }
            }
            _ => own("A conta está desligada.", Next::TurnOn),
        },
        (Fault::NotPaired, None) if is_of_app => again("Esta conta está sem número."),
        (Fault::Outdated, None) if is_own => {
            own("A conta está ligada com uma versão antiga.", Next::Restart)
        }
        (Fault::NotPaired, _) => cli(
            "O runtime está rodando, mas nenhum número foi pareado nele.",
            "pair qr",
        ),
        (Fault::Outdated, _) => cli(
            "O runtime é antigo demais para este aplicativo. Pare o runtime, atualize o whatscli-next como na documentação dele e inicie de novo.",
            "stop",
        ),
        (fault, _) => Help {
            reason: fault.message().to_owned(),
            command: None,
            next: None,
        },
    }
}

fn is_missing(directory: &Path) -> bool {
    std::fs::symlink_metadata(directory).is_err_and(|error| error.kind() == ErrorKind::NotFound)
}

/// Selects the account as the settings do.
fn selector(settings: &AccountSettings, directory: &str) -> String {
    match &settings.account {
        // Checked when read: nothing in it needs quotes.
        Some(account) => format!("--account {account}"),
        None => format!("--data-dir '{}'", directory.replace('\'', r"'\''")),
    }
}
