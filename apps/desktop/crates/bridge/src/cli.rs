//! Where whatscli-next is, in the app or on this computer, and the one thing the app runs of it:
//! `start`.

use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use serde::Deserialize;
use tokio::process::Command;
use tokio::time::timeout;

/// `start` itself gives the runtime 10 s to listen.
const START: Duration = Duration::from_secs(20);
const VERSION: Duration = Duration::from_secs(5);
/// What a build of the CLI has, from its folder.
const SCRIPT: &str = "dist/src/cli.js";
/// What the app runs of the folder that came inside it (`scripts/app-bundle.ts`). `cli.js` itself
/// loads or starts the last two.
const INSIDE: [&str; 4] = ["node", "cli.js", "daemon.js", "diagnostics.js"];

/// Why a runtime could not be turned on.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Trouble {
    /// whatscli-next is not in the usual places, nor where the person said.
    NoCli,
    /// It needs Node.js 24.
    NoNode,
    /// No account was ever made in that directory, and the app makes none there.
    NoAccount,
    Failed,
}

pub struct Cli {
    node: PathBuf,
    script: PathBuf,
}

/// Nobody but the person, or who installs programs here, may choose what the app runs.
fn is_guarded(path: &Path) -> bool {
    path.metadata().is_ok_and(|stat| stat.mode() & 0o002 == 0)
}

/// The CLI in this folder, which must be a build of it that no other user can change.
pub fn script_in(folder: &Path) -> Option<PathBuf> {
    #[derive(Deserialize)]
    struct Package {
        name: String,
    }
    let folder = folder.canonicalize().ok()?;
    let package = std::fs::read(folder.join("package.json")).ok()?;
    let Package { name } = serde_json::from_slice(&package).ok()?;
    let script = folder.join(SCRIPT);
    (name == "whatscli-next" && script.is_file() && is_guarded(&script)).then_some(script)
}

/// The usual places of programs. An app opened from the Dock gets almost none in `PATH`.
pub fn usual_places() -> Vec<PathBuf> {
    let home = std::env::home_dir().filter(|home| home.is_absolute());
    let path = std::env::var_os("PATH");
    let mut places: Vec<PathBuf> = path.iter().flat_map(std::env::split_paths).collect();
    places.extend(["/opt/homebrew/bin", "/usr/local/bin"].map(PathBuf::from));
    if let Some(home) = home {
        places.extend(
            [
                ".local/bin",
                "Library/pnpm",
                ".local/share/pnpm",
                ".volta/bin",
                ".local/share/mise/shims",
            ]
            .map(|place| home.join(place)),
        );
        // Each version of Node.js in a folder of its own.
        for (versions, bin) in [
            (".nvm/versions/node", "bin"),
            (".local/share/mise/installs/node", "bin"),
            (".local/share/fnm/node-versions", "installation/bin"),
            (
                "Library/Application Support/fnm/node-versions",
                "installation/bin",
            ),
        ] {
            let found = std::fs::read_dir(home.join(versions));
            places.extend(
                found
                    .into_iter()
                    .flatten()
                    .flatten()
                    .map(|version| version.path().join(bin)),
            );
        }
    }
    places.extend(
        [
            "/opt/homebrew/opt/node@24/bin",
            "/usr/local/opt/node@24/bin",
        ]
        .map(Into::into),
    );
    places.retain(|place| place.is_absolute());
    places
}

/// What the CLI asks for in its `package.json`: 24.18 or a later 24.
fn is_supported(version: &str) -> bool {
    let mut parts = version.trim().trim_start_matches('v').split('.');
    let mut next = || parts.next().and_then(|part| part.parse::<u32>().ok());
    next() == Some(24) && next().is_some_and(|minor| minor >= 18)
}

/// Without what would choose another account than the one it is told.
fn command(program: &Path) -> Command {
    let mut command = Command::new(program);
    command.stdin(Stdio::null()).stderr(Stdio::null());
    for name in [
        "WHATSCLI_ACCOUNT",
        "WHATSCLI_DATA_DIR",
        "WHATSCLI_EXPECT_ACCOUNT",
        "NODE_OPTIONS",
    ] {
        command.env_remove(name);
    }
    command
}

async fn runs(node: &Path) -> bool {
    let version = command(node).arg("--version").kill_on_drop(true).output();
    timeout(VERSION, version).await.is_ok_and(|output| {
        output.is_ok_and(|output| is_supported(&String::from_utf8_lossy(&output.stdout)))
    })
}

/// Whether this folder has all of the runtime and the Node.js that come inside the app.
pub fn brings_runtime(folder: &Path) -> bool {
    Cli::inside(folder).is_some()
}

impl Cli {
    /// The runtime and the Node.js that came inside the app, always both.
    fn inside(folder: &Path) -> Option<Self> {
        let folder = folder.canonicalize().ok()?;
        let is_whole = is_guarded(&folder)
            && INSIDE
                .map(|name| folder.join(name))
                .iter()
                .all(|file| file.is_file() && is_guarded(file));
        is_whole.then(|| Self {
            node: folder.join("node"),
            script: folder.join("cli.js"),
        })
    }

    /// Where the person said, or else inside the app, or else, in an app that brings none, in
    /// these places of programs.
    pub async fn find(
        chosen: Option<&Path>,
        embedded: Option<&Path>,
        places: &[PathBuf],
    ) -> Result<Self, Trouble> {
        if let (None, Some(folder)) = (chosen, embedded) {
            // Another one in its place could be of any version, and hide that the app is broken.
            return Self::inside(folder).ok_or(Trouble::Failed);
        }
        let installed = |place: &PathBuf| {
            let script = place.join("whatscli").canonicalize().ok()?;
            script_in(script.ancestors().nth(3)?).filter(|found| *found == script)
        };
        let script = match chosen {
            Some(folder) => script_in(folder),
            None => places.iter().find_map(installed),
        }
        .ok_or(Trouble::NoCli)?;
        for place in places {
            let node = place.join("node");
            if node.is_file() && runs(&node).await {
                return Ok(Self { node, script });
            }
        }
        Err(Trouble::NoNode)
    }

    /// Turns on the runtime of a directory, which goes on without the app. Its process, or `None`
    /// when someone else turned it on.
    pub async fn start(&self, directory: &Path) -> Result<Option<u64>, Trouble> {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Started {
            ok: bool,
            #[serde(default)]
            already_running: bool,
            pid: Option<u64>,
        }
        let start = command(&self.node)
            .arg(&self.script)
            .arg("--data-dir")
            .arg(directory)
            .arg("start")
            .output();
        let output = timeout(START, start).await;
        let output = output.ok().and_then(Result::ok).ok_or(Trouble::Failed)?;
        match serde_json::from_slice(&output.stdout) {
            Ok(Started {
                ok: true,
                already_running,
                pid,
            }) => Ok(pid.filter(|_| !already_running)),
            _ => Err(Trouble::Failed),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::private::TemporaryDirectory;

    #[test]
    fn only_a_build_of_the_cli_is_taken_from_a_folder() {
        use std::os::unix::fs::PermissionsExt;
        let directory = TemporaryDirectory::new().unwrap();
        let folder = directory.path();
        let package = |text: &str| std::fs::write(folder.join("package.json"), text).unwrap();
        assert_eq!(script_in(folder), None);
        package(r#"{ "name": "whatscli-next" }"#);
        assert_eq!(script_in(folder), None, "not built yet");
        std::fs::create_dir_all(folder.join("dist/src")).unwrap();
        let script = folder.join(SCRIPT);
        std::fs::write(&script, "").unwrap();
        assert_eq!(script_in(folder), Some(script.clone()));
        std::fs::set_permissions(&script, PermissionsExt::from_mode(0o646)).unwrap();
        assert_eq!(script_in(folder), None, "others can change it");
        std::fs::set_permissions(&script, PermissionsExt::from_mode(0o644)).unwrap();
        package(r#"{ "name": "other" }"#);
        assert_eq!(script_in(folder), None);
    }

    #[test]
    fn what_came_inside_the_app_is_taken_whole_or_not_at_all() {
        use std::os::unix::fs::PermissionsExt;
        let directory = TemporaryDirectory::new().unwrap();
        let folder = directory.path();
        let is_taken = || Cli::inside(folder).is_some();
        let set = |path: &Path, mode| {
            std::fs::set_permissions(path, PermissionsExt::from_mode(mode)).unwrap();
        };
        for name in INSIDE {
            assert!(!is_taken(), "without {name}");
            std::fs::write(folder.join(name), "").unwrap();
        }
        assert!(is_taken());
        for path in INSIDE
            .map(|name| folder.join(name))
            .iter()
            .chain([&folder.to_owned()])
        {
            set(path, 0o757);
            assert!(!is_taken(), "others can change {}", path.display());
            set(path, 0o755);
        }
        assert!(is_taken());
    }

    #[test]
    fn only_the_node_that_the_cli_asks_for() {
        for version in ["v24.18.0\n", "v24.20.1"] {
            assert!(is_supported(version), "{version}");
        }
        for version in ["v24.17.9", "v22.20.0", "v25.0.0", "", "node"] {
            assert!(!is_supported(version), "{version}");
        }
    }
}
