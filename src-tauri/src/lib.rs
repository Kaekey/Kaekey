//! Kaekey desktop app: the shared web UI (../src) in a native window, plus the few native pieces
//! the browser version gets from the browser (raw HID, file/confirm dialogs), and screen/audio
//! capture for the live lighting effects, which only the desktop app offers.

mod capture;
mod dialogs;
mod hid;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // First, so a second launch just focuses this window: two instances would fight over the keyboard.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .manage(hid::HidState::default())
        .manage(capture::CaptureState::default())
        .invoke_handler(tauri::generate_handler![
            hid::hid_list,
            hid::hid_open,
            hid::hid_open_reports,
            hid::hid_write,
            hid::hid_send_feature,
            hid::hid_get_feature,
            hid::hid_close,
            hid::hid_close_all,
            dialogs::save_file,
            dialogs::confirm_dialog,
            capture::capture_support,
            capture::capture_audio_start,
            capture::capture_screen_start,
            capture::capture_read,
            capture::capture_stop,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Kaekey");
}
