//! System tray: an icon with the connected keyboard, Show / Hide and Quit, and (opt-in, from
//! Settings) keeping the app running in the tray when its window is closed, so live lighting
//! (wave, screen sync, audio visualizer) can keep going in the background.
//!
//! Close-to-tray is off by default: on desktops without a tray host (e.g. GNOME without the
//! AppIndicator extension) a hidden window would otherwise be unreachable.
//!
//! Quitting (closing the window, or Quit in the tray) first asks the page to hand the keyboard's
//! lighting back: a live effect (visualizer, screen sync, wave, painting) left running would keep
//! the keys frozen on its last frame, Caps Lock indicator included. The page answers with
//! `app_quit_ready`; if it doesn't within QUIT_GRACE the app exits anyway.

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use tauri::Emitter;

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{App, AppHandle, Manager, Runtime, Window, WindowEvent};

/// How long the page gets to restore the keyboard's lighting before the app exits regardless.
const QUIT_GRACE: Duration = Duration::from_secs(2);
const QUIT_EVENT: &str = "kaekey://quit-requested";

static QUITTING: AtomicBool = AtomicBool::new(false);

/// Ask the page to clean up, then exit (see the module docs). A second request exits at once.
pub fn request_quit<R: Runtime>(app: &AppHandle<R>) {
    if QUITTING.swap(true, Ordering::SeqCst) || app.emit_to("main", QUIT_EVENT, ()).is_err() {
        app.exit(0);
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(QUIT_GRACE);
        app.exit(0);
    });
}

/// The page finished its quit cleanup.
#[tauri::command]
pub fn app_quit_ready(app: AppHandle) {
    app.exit(0);
}

pub struct TrayState<R: Runtime> {
    close_to_tray: AtomicBool,
    status: MenuItem<R>,
    toggle: MenuItem<R>,
}

fn main_window<R: Runtime>(app: &AppHandle<R>) -> Option<tauri::WebviewWindow<R>> {
    app.get_webview_window("main")
}

pub fn show_window<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = main_window(app) {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
    refresh_toggle(app);
}

fn toggle_window<R: Runtime>(app: &AppHandle<R>) {
    match main_window(app) {
        Some(window) if window.is_visible().unwrap_or(false) => {
            let _ = window.hide();
            refresh_toggle(app);
        }
        _ => show_window(app),
    }
}

/// Keep the menu's Show / Hide label in step with the window.
fn refresh_toggle<R: Runtime>(app: &AppHandle<R>) {
    let visible = main_window(app).and_then(|w| w.is_visible().ok()).unwrap_or(true);
    if let Some(state) = app.try_state::<TrayState<R>>() {
        let _ = state.toggle.set_text(if visible { "Hide Kaekey" } else { "Show Kaekey" });
    }
}

pub fn setup<R: Runtime>(app: &App<R>) -> tauri::Result<()> {
    let status = MenuItem::with_id(app, "status", "No keyboard connected", false, None::<&str>)?;
    let toggle = MenuItem::with_id(app, "toggle", "Hide Kaekey", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit Kaekey", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&status, &PredefinedMenuItem::separator(app)?, &toggle, &quit])?;

    let mut tray = TrayIconBuilder::with_id("main")
        .tooltip("Kaekey")
        .menu(&menu)
        // Left click shows the window (Windows / macOS); Linux trays always open the menu.
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "toggle" => toggle_window(app),
            "quit" => request_quit(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                show_window(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;

    app.manage(TrayState { close_to_tray: AtomicBool::new(false), status, toggle });
    Ok(())
}

/// Window events: closing hides to the tray when that's enabled; showing/hiding updates the menu.
pub fn on_window_event<R: Runtime>(window: &Window<R>, event: &WindowEvent) {
    let app = window.app_handle();
    match event {
        WindowEvent::CloseRequested { api, .. } if window.label() == "main" => {
            api.prevent_close();
            let keep = app.try_state::<TrayState<R>>().is_some_and(|s| s.close_to_tray.load(Ordering::SeqCst));
            if keep && !QUITTING.load(Ordering::SeqCst) {
                let _ = window.hide();
                refresh_toggle(app);
            } else {
                request_quit(app);
            }
        }
        WindowEvent::Focused(_) => refresh_toggle(app),
        _ => {}
    }
}

/// Settings: keep running in the tray when the window is closed.
#[tauri::command]
pub fn tray_set_close_to_tray(app: AppHandle, enabled: bool) {
    if let Some(state) = app.try_state::<TrayState<tauri::Wry>>() {
        state.close_to_tray.store(enabled, Ordering::SeqCst);
    }
}

/// First line of the tray menu, e.g. the connected keyboard.
#[tauri::command]
pub fn tray_set_status(app: AppHandle, text: String) -> Result<(), String> {
    if let Some(state) = app.try_state::<TrayState<tauri::Wry>>() {
        state.status.set_text(&text).map_err(|e| e.to_string())?;
    }
    if let Some(tray) = app.tray_by_id("main") {
        let tooltip = if text.is_empty() { "Kaekey".to_string() } else { format!("Kaekey · {text}") };
        let _ = tray.set_tooltip(Some(tooltip));
    }
    Ok(())
}
