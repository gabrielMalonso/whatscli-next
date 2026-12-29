//! The checker of the system, which underlines the words that it does not know. It is on for the
//! whole app, and each box of the page says whether it is for it, with its `spellcheck`. Only the
//! system's own dictionaries are used, and nothing is downloaded.

/// `WebKit` on macOS underlines nothing in an app until its person turns that on in a menu.
#[cfg(target_os = "macos")]
pub fn turn_on() {
    use objc2_foundation::{NSUserDefaults, ns_string};
    // Of this app alone. It is read once, before the first page.
    NSUserDefaults::standardUserDefaults()
        .setBool_forKey(true, ns_string!("WebContinuousSpellCheckingEnabled"));
}

/// `WebKitGTK` starts with it off. A language without a dictionary is left out, and with none of
/// them nothing is underlined.
#[cfg(target_os = "linux")]
pub fn turn_on(window: &tauri::WebviewWindow) {
    use webkit2gtk::{WebContextExt, WebViewExt};
    let _ = window.with_webview(|webview| {
        if let Some(context) = webview.inner().context() {
            let names = webkit2gtk::glib::language_names();
            let languages = languages(names.iter().map(|name| name.as_str()));
            context.set_spell_checking_languages(&languages);
            context.set_spell_checking_enabled(true);
        }
    });
}

/// Those of the person in the system, such as `pt_BR`, and the one of the interface: with an empty
/// list, or with only that of a system in English, `WebKitGTK` would underline all of what is
/// written in Portuguese.
#[cfg(any(target_os = "linux", test))]
fn languages<'a>(names: impl Iterator<Item = &'a str>) -> Vec<&'a str> {
    let mut languages: Vec<_> = names
        .filter(|name| *name != "C" && !name.contains(['.', '@']))
        .collect();
    if !languages.contains(&"pt_BR") {
        languages.push("pt_BR");
    }
    languages
}

#[cfg(test)]
mod tests {
    use super::languages;

    #[test]
    fn the_languages_are_those_of_the_system_and_always_portuguese() {
        let of = |names: &[&'static str]| languages(names.iter().copied());
        assert_eq!(of(&["pt_BR.UTF-8", "pt_BR", "pt", "C"]), ["pt_BR", "pt"]);
        assert_eq!(
            of(&["en_US.UTF-8", "en_US", "en", "C"]),
            ["en_US", "en", "pt_BR"]
        );
        assert_eq!(of(&["C"]), ["pt_BR"]);
    }
}
