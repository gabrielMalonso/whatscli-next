//! What the person chose in the settings of this app, on this computer. It says how the app looks
//! and notifies, the color of each account, the emoji used of late and those of the person's own row
//! of reactions. It has nothing about a chat, or about where an emoji went, but the random IDs of the
//! few unconfirmed sends of agents that the person went to see.
//!
//! A new one is a field here, its value in `Default`, and the same field in `src/bridge.ts`.

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard, PoisonError};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::private;
use crate::protocol::Fault;
use crate::saved;

/// Also with a skin for every emoji that has them.
const MAX_BYTES: u64 = 64 * 1024;

/// The colors themselves are in `src/theme.css`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Color {
    Green,
    Lime,
    Yellow,
    Orange,
    Coral,
    Red,
    Pink,
    Magenta,
    Violet,
    Blue,
    Sky,
    Cyan,
    Turquoise,
    White,
}

/// What is behind everything. The other colors of each one are in `src/theme.css`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Background {
    Black,
    Coal,
    Plum,
    Ocean,
    Forest,
    Ember,
    Iris,
}

impl Background {
    /// Red, green and blue, for the window, which is there before its page.
    pub fn color(self, light: bool) -> [u8; 3] {
        let [bright, dark] = match self {
            Self::Black => [[0xfd, 0xfd, 0xfd], [0x00, 0x00, 0x00]],
            Self::Coal => [[0xf4, 0xf4, 0xf5], [0x0e, 0x10, 0x0f]],
            Self::Plum => [[0xfb, 0xf3, 0xf5], [0x17, 0x10, 0x18]],
            Self::Ocean => [[0xf1, 0xf6, 0xfb], [0x08, 0x0f, 0x16]],
            Self::Forest => [[0xf0, 0xf8, 0xf3], [0x08, 0x11, 0x0c]],
            Self::Ember => [[0xfa, 0xf7, 0xf0], [0x14, 0x0c, 0x09]],
            Self::Iris => [[0xf6, 0xf3, 0xfb], [0x0f, 0x0c, 0x19]],
        };
        if light { bright } else { dark }
    }
}

/// Whether the app is dark or light. The colors of both are in `src/theme.css`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Theme {
    Dark,
    Light,
    /// As the system, also when it changes.
    Auto,
}

/// How things move in the window. The times are in `src/theme.css`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Pace {
    Calm,
    Natural,
    Loose,
}

/// How large the window draws everything, in hundredths: one of the steps of `src/zoom.ts`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "u8")]
pub struct Zoom(u8);

impl Zoom {
    /// Of the sizes that the style sheets say.
    pub fn factor(self) -> f64 {
        f64::from(self.0) / 100.0
    }
}

impl TryFrom<u8> for Zoom {
    type Error = &'static str;

    fn try_from(zoom: u8) -> Result<Self, Self::Error> {
        if [80, 90, 100, 110, 125, 150].contains(&zoom) {
            Ok(Self(zoom))
        } else {
            Err("not a step")
        }
    }
}

/// An hour of the day, from 0 to 23.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "u8")]
pub struct Hour(u8);

impl TryFrom<u8> for Hour {
    type Error = &'static str;

    fn try_from(hour: u8) -> Result<Self, Self::Error> {
        if hour < 24 {
            Ok(Self(hour))
        } else {
            Err("not an hour")
        }
    }
}

/// How fast a voice message begins to play.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum VoiceRate {
    #[serde(rename = "1")]
    Usual,
    #[serde(rename = "1.5")]
    Faster,
    #[serde(rename = "2")]
    Double,
}

/// How large and how good a photo goes. `src/sending/picture.ts` has the measures.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PhotoQuality {
    Standard,
    High,
}

/// What the system calls a microphone, or nothing for the one that the system uses.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "String")]
pub struct Microphone(String);

impl TryFrom<String> for Microphone {
    type Error = &'static str;

    fn try_from(name: String) -> Result<Self, Self::Error> {
        if name.len() <= 256 && !name.contains(char::is_control) {
            Ok(Self(name))
        } else {
            Err("not a name")
        }
    }
}

/// How much louder a voice message is recorded, in dB.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "u8")]
pub struct Volume(u8);

impl TryFrom<u8> for Volume {
    type Error = &'static str;

    fn try_from(decibels: u8) -> Result<Self, Self::Error> {
        if decibels <= 30 {
            Ok(Self(decibels))
        } else {
            Err("too loud")
        }
    }
}

/// The emoji used of late, the last one first. The page draws only those that it knows.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "Vec<String>")]
pub struct Emoji(Vec<String>);

impl TryFrom<Vec<String>> for Emoji {
    type Error = &'static str;

    fn try_from(emoji: Vec<String>) -> Result<Self, Self::Error> {
        if emoji.len() <= 24 && emoji.iter().all(|one| is_emoji(one)) {
            Ok(Self(emoji))
        } else {
            Err("not a few emoji")
        }
    }
}

/// Only its size: which ones there are is for the page to know.
fn is_emoji(text: &str) -> bool {
    !text.is_empty() && text.len() <= 64 && !text.contains(char::is_control)
}

/// The reactions that the person chose, in their order: a row of the menu, each one once.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "Vec<String>")]
pub struct Own(Vec<String>);

impl Default for Own {
    fn default() -> Self {
        Self(vec!["✅".to_owned(), "❌".to_owned()])
    }
}

impl TryFrom<Vec<String>> for Own {
    type Error = &'static str;

    fn try_from(emoji: Vec<String>) -> Result<Self, Self::Error> {
        let once = |(at, one): (usize, &String)| !emoji[..at].contains(one);
        if emoji.len() <= 6
            && emoji.iter().all(|one| is_emoji(one))
            && emoji.iter().enumerate().all(once)
        {
            Ok(Self(emoji))
        } else {
            Err("not a row of emoji")
        }
    }
}

/// The skins chosen for an emoji: `1` to `5`, one for each person in it.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "BTreeMap<String, String>")]
pub struct Tones(BTreeMap<String, String>);

impl TryFrom<BTreeMap<String, String>> for Tones {
    type Error = &'static str;

    fn try_from(tones: BTreeMap<String, String>) -> Result<Self, Self::Error> {
        let known = |tones: &str| {
            (1..=2).contains(&tones.len())
                && tones.bytes().all(|tone| (b'1'..=b'5').contains(&tone))
        };
        if tones.len() <= 512
            && tones
                .iter()
                .all(|(emoji, tones)| is_emoji(emoji) && known(tones))
        {
            Ok(Self(tones))
        } else {
            Err("not skins")
        }
    }
}

/// The IDs of messages, which are random letters and digits, and when each was sent.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "BTreeMap<String, u64>")]
pub struct Sends(BTreeMap<String, u64>);

impl TryFrom<BTreeMap<String, u64>> for Sends {
    type Error = &'static str;

    fn try_from(sends: BTreeMap<String, u64>) -> Result<Self, Self::Error> {
        let is_id = |id: &String| {
            (1..=64).contains(&id.len())
                && id
                    .bytes()
                    .all(|one| one.is_ascii_alphanumeric() || one == b'-')
        };
        if sends.len() <= 100 && sends.keys().all(is_id) {
            Ok(Self(sends))
        } else {
            Err("not a few sends")
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[expect(clippy::struct_excessive_bools, reason = "each one is a switch")]
pub struct Preferences {
    /// Of the app, and of each account that is not in `colors`.
    pub color: Color,
    /// Of an account, by its number. One that leaves the accounts file keeps its own.
    pub colors: BTreeMap<String, Color>,
    pub theme: Theme,
    /// Of both themes: each has its own color for it.
    pub background: Background,
    /// The drawing behind the messages.
    pub pattern: bool,
    /// Lower rows in the list.
    pub compact: bool,
    pub pace: Pace,
    pub zoom: Zoom,
    pub notify: bool,
    /// What was written, and not only who wrote.
    pub text: bool,
    pub sound: bool,
    pub groups: bool,
    /// A sound when a message written here is accepted.
    pub sound_sent: bool,
    /// Nothing notifies from one hour to the other.
    pub quiet: bool,
    pub quiet_from: Hour,
    pub quiet_to: Hour,
    pub microphone: Microphone,
    pub recording_volume: Volume,
    /// Takes the noise out of what is recorded.
    pub reduce_noise: bool,
    /// The person hears the others from speakers, which the microphone hears too.
    pub speakers: bool,
    pub voice_rate: VoiceRate,
    /// Enter sends what is written. Without it, Enter breaks the line.
    pub enter_sends: bool,
    /// The system underlines the words that it does not know.
    pub spelling: bool,
    /// A `:)` that is typed becomes an emoji.
    pub smileys: bool,
    pub photo_quality: PhotoQuality,
    /// Every file that is saved asks for its place, and not only when the person wants it.
    pub ask_where: bool,
    /// In texts, and in reactions.
    pub emoji_used: Emoji,
    pub emoji_reacted: Emoji,
    /// None is a choice too.
    pub emoji_own: Own,
    pub emoji_tones: Tones,
    /// Those that agents sent, that nobody confirmed, and that the person went to see.
    pub agents_seen: Sends,
    /// The chats that are away show below their heading.
    pub away_open: bool,
    /// The app also takes the versions that are not for everyone yet.
    pub test_versions: bool,
}

/// The app as it was before there was anything to choose, with the options of writing on.
impl Default for Preferences {
    fn default() -> Self {
        Self {
            color: Color::Green,
            colors: BTreeMap::new(),
            theme: Theme::Dark,
            background: Background::Black,
            pattern: true,
            compact: false,
            // WebKitGTK can be without a graphics card, and draws fewer frames then.
            pace: if cfg!(target_os = "macos") {
                Pace::Natural
            } else {
                Pace::Calm
            },
            zoom: Zoom(100),
            notify: true,
            text: true,
            sound: true,
            groups: true,
            sound_sent: false,
            quiet: false,
            quiet_from: Hour(20),
            quiet_to: Hour(7),
            microphone: Microphone::default(),
            // What the microphone of a Mac at its lowest level lacked, in the voice messages measured.
            recording_volume: Volume(20),
            reduce_noise: false,
            speakers: false,
            voice_rate: VoiceRate::Usual,
            enter_sends: true,
            spelling: true,
            smileys: true,
            photo_quality: PhotoQuality::Standard,
            ask_where: false,
            emoji_used: Emoji::default(),
            emoji_reacted: Emoji::default(),
            emoji_own: Own::default(),
            emoji_tones: Tones::default(),
            agents_seen: Sends::default(),
            away_open: false,
            test_versions: false,
        }
    }
}

impl Preferences {
    /// Each value that is missing or not understood is the default one, and the others stay.
    fn parse(text: &str) -> Self {
        let mut read = Self::default();
        let Ok(Value::Object(file)) = serde_json::from_str(text) else {
            return read;
        };
        for (name, mut value) in file {
            if name == "colors"
                && let Value::Object(colors) = &mut value
            {
                colors.retain(|_, color| Color::deserialize(&*color).is_ok());
            }
            let Ok(Value::Object(mut all)) = serde_json::to_value(&read) else {
                break;
            };
            all.insert(name, value);
            if let Ok(with_it) = serde_json::from_value(Value::Object(all)) {
                read = with_it;
            }
        }
        read
    }

    /// Whether this hour is one of silence. It can go past midnight.
    pub(crate) fn is_quiet(&self, hour: u8) -> bool {
        let (from, to) = (self.quiet_from.0, self.quiet_to.0);
        self.quiet
            && if from <= to {
                (from..to).contains(&hour)
            } else {
                hour >= from || hour < to
            }
    }
}

/// The hour on the clock of this computer.
pub(crate) fn hour_now() -> u8 {
    let seconds = crate::kept::now() / 1000;
    // SAFETY: `tm` is plain numbers and a pointer that may be null, so zeros are a valid one.
    let mut told: libc::tm = unsafe { std::mem::zeroed() };
    // SAFETY: both outlive the call, which writes only to `told`.
    unsafe { libc::localtime_r(&raw const seconds, &raw mut told) };
    u8::try_from(told.tm_hour).unwrap_or(0)
}

/// The preferences in use, and the file that keeps them.
pub(crate) struct Kept {
    /// `None` keeps them only while the app runs.
    path: Option<PathBuf>,
    now: Mutex<Preferences>,
}

impl Kept {
    /// No file, or one that cannot be read, is the defaults. It never holds the app.
    pub fn open(path: Option<PathBuf>) -> Self {
        let text = path
            .as_ref()
            .and_then(|path| private::read(path, MAX_BYTES).ok());
        Self {
            path,
            now: Mutex::new(
                text.map_or_else(Preferences::default, |text| Preferences::parse(&text)),
            ),
        }
    }

    fn lock(&self) -> MutexGuard<'_, Preferences> {
        self.now.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn get(&self) -> Preferences {
        self.lock().clone()
    }

    /// Nothing changes when it cannot be kept.
    pub fn set(&self, wanted: &Preferences) -> Result<(), Fault> {
        let mut now = self.lock();
        if let Some(path) = &self.path {
            let text = serde_json::to_vec_pretty(wanted).map_err(|_| Fault::NotKept)?;
            saved::write_private(path, &text).map_err(|_| Fault::NotKept)?;
        }
        now.clone_from(wanted);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::os::unix::fs::PermissionsExt;

    use super::*;
    use crate::private::TemporaryDirectory;

    #[test]
    fn they_are_kept_privately_and_come_back() {
        let directory = TemporaryDirectory::new().unwrap();
        let path = directory.path().join("preferences.json");
        let kept = Kept::open(Some(path.clone()));
        assert_eq!(kept.get(), Preferences::default());
        assert!(!path.exists());
        let wanted = Preferences {
            color: Color::Violet,
            colors: BTreeMap::from([("12025550100".to_owned(), Color::Orange)]),
            theme: Theme::Auto,
            background: Background::Ocean,
            zoom: Zoom(125),
            text: false,
            quiet: true,
            quiet_from: Hour(22),
            microphone: Microphone("Microfone Exemplo".to_owned()),
            recording_volume: Volume(0),
            reduce_noise: true,
            speakers: true,
            voice_rate: VoiceRate::Faster,
            enter_sends: false,
            spelling: false,
            smileys: false,
            photo_quality: PhotoQuality::High,
            ask_where: true,
            sound_sent: true,
            emoji_used: Emoji(vec!["🎉".to_owned(), "👍🏽".to_owned()]),
            emoji_reacted: Emoji(vec!["🔥".to_owned()]),
            emoji_own: Own(vec!["⏳".to_owned()]),
            emoji_tones: Tones(BTreeMap::from([("🤝".to_owned(), "15".to_owned())])),
            agents_seen: Sends(BTreeMap::from([("3EB0FICTICIA".to_owned(), 1)])),
            away_open: true,
            ..Preferences::default()
        };
        kept.set(&wanted).unwrap();
        let mode = fs::metadata(&path).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600);
        assert_eq!(Kept::open(Some(path)).get(), wanted);
        // What cannot be written changes nothing.
        let nowhere = Kept::open(Some(directory.path().join("missing/preferences.json")));
        assert_eq!(nowhere.set(&wanted), Err(Fault::NotKept));
        assert_eq!(nowhere.get(), Preferences::default());
    }

    #[test]
    fn what_is_missing_or_not_understood_is_the_default_and_the_rest_stays() {
        let directory = TemporaryDirectory::new().unwrap();
        let path = directory.path().join("preferences.json");
        let default = Preferences::default();
        let quieter = Preferences {
            text: false,
            ..default.clone()
        };
        let without = Preferences {
            emoji_own: Own(Vec::new()),
            ..default.clone()
        };
        let orange = Preferences {
            colors: BTreeMap::from([("12025550100".to_owned(), Color::Orange)]),
            ..default.clone()
        };
        for (text, expected) in [
            ("", &default),
            ("{ \"text\": fal", &default),
            ("[false]", &default),
            ("{}", &default),
            (r#"{ "colors": ["orange"] }"#, &default),
            (
                // The second one is a color that the app had.
                r#"{ "colors": { "12025550100": "orange", "12025550101": "sand" } }"#,
                &orange,
            ),
            // As a version without the options of writing left it.
            (
                r#"{ "text": false, "voiceRate": "1", "groups": true }"#,
                &quieter,
            ),
            (r#"{ "text": false }"#, &quieter),
            (r#"{ "emojiOwn": [] }"#, &without),
            (
                r#"{ "emojiOwn": ["1", "2", "3", "4", "5", "6", "7"], "text": false }"#,
                &quieter,
            ),
            (
                r#"{ "color": "sand", "theme": "sepia", "background": "plaid", "pace": "wild", "zoom": 105, "quietTo": 24, "sound": "no", "later": 1, "voiceRate": 3, "enterSends": 1, "spelling": null, "smileys": "no", "photoQuality": "best", "soundSent": "yes", "microphone": "a\nb", "recordingVolume": 31, "emojiUsed": [""], "emojiReacted": "🎉", "emojiOwn": ["✅", "🎉", "✅"], "emojiTones": { "👍": "6" }, "agentsSeen": { "oi, tudo bem?": 1 }, "text": false }"#,
                &quieter,
            ),
        ] {
            fs::write(&path, text).unwrap();
            fs::set_permissions(&path, PermissionsExt::from_mode(0o600)).unwrap();
            let kept = Kept::open(Some(path.clone()));
            assert_eq!(&kept.get(), expected, "{text}");
            // A damaged file does not stop the next choice.
            kept.set(&quieter).unwrap();
            assert_eq!(Kept::open(Some(path.clone())).get(), quieter);
        }
        fs::remove_file(&path).unwrap();
        fs::create_dir(&path).unwrap();
        assert_eq!(Kept::open(Some(path)).get(), default);
    }

    #[test]
    fn silence_can_go_past_midnight_and_its_last_hour_is_not_in_it() {
        let silent = |from, to| -> Vec<u8> {
            let preferences = Preferences {
                quiet: true,
                quiet_from: Hour(from),
                quiet_to: Hour(to),
                ..Preferences::default()
            };
            (0..24).filter(|hour| preferences.is_quiet(*hour)).collect()
        };
        assert_eq!(silent(22, 2), [0, 1, 22, 23]);
        assert_eq!(silent(12, 14), [12, 13]);
        assert!(silent(8, 8).is_empty());
        assert!(!Preferences::default().is_quiet(21));
    }
}
