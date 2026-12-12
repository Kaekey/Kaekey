//! Kaekey desktop app: the shared web UI (../src) in a native window, plus the few native pieces
//! the browser version gets from the browser (raw HID, file/confirm dialogs), screen/audio capture
//! for the live lighting effects, and a system tray, which only the desktop app offers.

mod app_id;
mod capture;
#[cfg(target_os = "linux")]
mod desktop_entry;
mod dialogs;
mod hid;
mod tray;
#[cfg(target_os = "linux")]
mod webview_linux;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Before the window maps, so the compositor can find the icon (unpackaged Linux runs only).
    #[cfg(target_os = "linux")]
    desktop_entry::ensure();

    let context = tauri::generate_context!();
    // Before the webview starts, so it finds its saved data under the current identifier.
    app_id::migrate(&context.config().identifier);

    tauri::Builder::default()
        // First, so a second launch just shows this window: two instances would fight over the keyboard.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| tray::show_window(app)))
        .plugin(tauri_plugin_dialog::init())
        .manage(hid::HidState::default())
        .manage(capture::CaptureState::default())
        .setup(|app| {
            // No tray host (e.g. GNOME without the AppIndicator extension) isn't fatal.
            if let Err(e) = tray::setup(app) {
                eprintln!("Kaekey: no system tray: {e}");
            }
            // Live lighting must keep its pace while the window is hidden in the tray.
            #[cfg(target_os = "linux")]
            if let Some(window) = tauri::Manager::get_webview_window(app, "main") {
                webview_linux::keep_timers_running_when_hidden(&window);
            }
            Ok(())
        })
        .on_window_event(tray::on_window_event)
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
            tray::tray_set_close_to_tray,
            tray::tray_set_status,
            tray::app_quit_ready,
        ])
        .run(context)
        .expect("error while running Kaekey");
}
