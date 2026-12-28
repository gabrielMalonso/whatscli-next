//! Why an account is not connected, in plain words, and a command the person can run about
//! it. The app only shows the command. Cases that look the same from here are said together.

use std::io::ErrorKind;
use std::path::Path;

use crate::protocol::Fault;
use crate::settings::{AccountSettings, Place};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Help {
    pub reason: String,
    pub command: Option<String>,
}

/// ssh itself failed, so nothing is known about the account.
pub fn ssh(host: &str, reason: String) -> Help {
    Help {
        reason: format!("{reason}\nPara testar o SSH:"),
        command: Some(format!("ssh {host}")),
    }
}

/// `directory` is the account's own, on its machine.
pub fn runtime(settings: &AccountSettings, directory: &str, fault: &Fault) -> Help {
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
    };
    match (fault, host) {
        (Fault::NotRunning | Fault::Closed, Some(host)) => Help {
            reason: format!(
                "O SSH funcionou, mas nenhum runtime respondeu em {host}. Daqui não dá para saber se a conta não existe lá ou se o runtime está parado. Este comando mostra: se a pasta não existir, falta criar a conta pelo CLI; se existir, falta iniciar o runtime. Se ele já estiver rodando, o SSH de lá pode não permitir encaminhar sockets."
            ),
            // The path was checked: it has nothing that ends these quotes.
            command: Some(format!("ssh {host} \"ls '{directory}'\"")),
        },
        (Fault::NotRunning, None) if is_missing(Path::new(directory)) => cli(
            "Não há conta do CLI nesse caminho. Confira o arquivo de contas ou, se a conta ainda não existe, inicie e pareie pelo CLI.",
            "start",
        ),
        (Fault::NotRunning, None) => cli(
            "A pasta da conta existe, mas o runtime está parado. Inicie com as mesmas opções de antes.",
            "start",
        ),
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
