//! What the window tells its page, and how it stands behind it, before the page draws anything.

use tauri::webview::Color;
use tauri::{Webview, WebviewWindow};
use whatscli_bridge::{Background, Preferences, Theme, Zoom};

/// Says to the style sheets whether the buttons of macOS are over the page, which they are but in
/// full screen. Linux never runs it: there the system draws its own title bar.
#[cfg(target_os = "macos")]
pub fn say_buttons(over: bool) -> String {
    format!("document.documentElement.classList.toggle('window-buttons', {over})")
}

/// Tells the style sheets how large the page is, because the system draws the buttons of the window
/// over it always in the same size.
#[cfg(target_os = "macos")]
pub fn say_zoom(zoom: Zoom) -> String {
    let factor = zoom.factor();
    format!("document.documentElement.style.setProperty('--zoom', {factor})")
}

/// Says to the style sheets the theme and what is behind everything. The page says it too, but only
/// as it starts to draw, and another color would show before.
pub fn say_colors(
    Preferences {
        theme, background, ..
    }: &Preferences,
) -> String {
    let [theme, background] = [
        serde_json::to_string(&theme).unwrap_or_default(),
        serde_json::to_string(&background).unwrap_or_default(),
    ];
    format!(
        "Object.assign(document.documentElement.dataset, {{ theme: {theme}, background: {background} }})"
    )
}

/// The theme of the window, with its menus and dialogs, and what the page takes for that of the
/// system. None is that of the system, which macOS follows by itself.
pub fn window_theme(theme: Theme) -> Option<tauri::Theme> {
    match theme {
        Theme::Dark => Some(tauri::Theme::Dark),
        Theme::Light => Some(tauri::Theme::Light),
        Theme::Auto if cfg!(target_os = "macos") => None,
        Theme::Auto => Some(system::theme()),
    }
}

/// The color of the window, which shows before its page, and around it while it grows.
pub fn window_color(chosen: &Preferences) -> Color {
    let theme = window_theme(chosen.theme).unwrap_or_else(system::theme);
    color_in(theme, chosen.background)
}

pub fn color_in(theme: tauri::Theme, background: Background) -> Color {
    let [red, green, blue] = background.color(theme == tauri::Theme::Light);
    Color(red, green, blue, 255)
}

/// Puts a window in this theme, and in its color.
pub fn dress(window: &WebviewWindow, chosen: &Preferences) {
    let _ = window.set_theme(window_theme(chosen.theme));
    let _ = window.set_background_color(Some(window_color(chosen)));
}

/// What macOS asks for, also before there is a window.
#[cfg(target_os = "macos")]
pub mod system {
    use objc2_foundation::{NSString, NSUserDefaults};

    pub fn theme() -> tauri::Theme {
        let key = NSString::from_str("AppleInterfaceStyle");
        // It is there only while the system is dark.
        match NSUserDefaults::standardUserDefaults().stringForKey(&key) {
            Some(_) => tauri::Theme::Dark,
            None => tauri::Theme::Light,
        }
    }
}

/// What the desktop of Linux asks for. GTK 3 and WebKitGTK do not read it by themselves.
#[cfg(target_os = "linux")]
pub mod system {
    use gtk::gio::prelude::SettingsExt;
    use gtk::gio::{Settings, SettingsSchemaSource};
    use gtk::prelude::GtkSettingsExt;

    const KEY: &str = "color-scheme";

    /// None on a desktop without it: asking then would end the app.
    fn settings() -> Option<Settings> {
        let name = "org.gnome.desktop.interface";
        let schema = SettingsSchemaSource::default()?.lookup(name, true)?;
        schema.has_key(KEY).then(|| Settings::new(name))
    }

    pub fn theme() -> tauri::Theme {
        let asked = settings().is_some_and(|settings| settings.string(KEY) == "prefer-dark");
        // By its name alone, WebKitGTK takes such a theme for dark.
        let named = || {
            let name = gtk::Settings::default().and_then(|settings| settings.gtk_theme_name());
            name.is_some_and(|name| name.ends_with("-dark") || name.ends_with("-Dark"))
        };
        if asked || named() {
            tauri::Theme::Dark
        } else {
            tauri::Theme::Light
        }
    }

    /// Runs each time that it changes, on the main thread, until the app ends.
    pub fn on_change(changed: impl Fn() + Clone + 'static) {
        // Ubuntu changes the name of its theme only after the key.
        if let Some(settings) = gtk::Settings::default() {
            let changed = changed.clone();
            settings.connect_gtk_theme_name_notify(move |_| changed());
        }
        if let Some(settings) = settings() {
            // It tells only of a key that was read.
            let _ = settings.string(KEY);
            settings.connect_changed(Some(KEY), move |_, _| changed());
            std::mem::forget(settings);
        }
    }
}

/// Draws the page larger or smaller, as a browser does: its letters and photos stay sharp, and what
/// it measures stays in its own pixels.
pub fn draw_at(webview: &Webview, zoom: Zoom) {
    let _ = webview.set_zoom(zoom.factor());
    #[cfg(target_os = "macos")]
    let _ = webview.eval(say_zoom(zoom));
}
