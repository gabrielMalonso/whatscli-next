//! What the window tells its page, and how it stands behind it, before the page draws anything.

use tauri::Webview;
use tauri::webview::Color;
use whatscli_bridge::{Background, Zoom};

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

/// Says to the style sheets what is behind everything. The page says it too, but only as it starts
/// to draw, and another color would show before.
pub fn say_background(background: Background) -> String {
    let name = serde_json::to_string(&background).unwrap_or_default();
    format!("document.documentElement.dataset.background = {name}")
}

/// That of the window, which shows around the page while it grows.
pub fn window_color(background: Background) -> Color {
    let [red, green, blue] = background.color();
    Color(red, green, blue, 255)
}

/// Draws the page larger or smaller, as a browser does: its letters and photos stay sharp, and what
/// it measures stays in its own pixels.
pub fn draw_at(webview: &Webview, zoom: Zoom) {
    let _ = webview.set_zoom(zoom.factor());
    #[cfg(target_os = "macos")]
    let _ = webview.eval(say_zoom(zoom));
}
