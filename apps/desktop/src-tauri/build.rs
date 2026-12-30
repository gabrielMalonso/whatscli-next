fn main() {
    // Without this list, every command would be allowed to every window.
    let commands = tauri_build::AppManifest::new().commands(&[
        "subscribe",
        "call",
        "act",
        "manage_account",
        "arrange_accounts",
        "choose_cli",
        "pair",
        "pairing_code",
        "stop_pairing",
        "finish_pairing",
        "send_media",
        "media",
        "cancel_media",
        "save_media",
        "downloads_folder",
        "choose_downloads",
        "show_downloads",
        "place_for_several",
        "open_document",
        "open_link",
        "transcribe",
        "set_groq_key",
        "has_groq_key",
        "set_muted",
        "drafts",
        "keep_drafts",
        "preferences",
        "set_preferences",
        "set_snoozed",
        "set_visible",
        "set_waiting",
        "set_open_chat",
    ]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(commands))
        .expect("the app's configuration is valid");
}
