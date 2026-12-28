fn main() {
    // Without this list, every command would be allowed to every window.
    let commands = tauri_build::AppManifest::new().commands(&[
        "subscribe",
        "call",
        "act",
        "media",
        "cancel_media",
        "set_visible",
    ]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(commands))
        .expect("the app's configuration is valid");
}
