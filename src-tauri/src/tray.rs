//! System tray: an icon with the connected keyboard, Show / Hide and Quit, and (opt-in, from
//! Settings) keeping the app running in the tray when its window is closed, so live lighting
//! (wave, screen sync, audio visualizer) can keep going in the background.
//!
//! Close-to-tray is off by default: on desktops without a tray host (e.g. GNOME without the
//! AppIndicator extension) a hidden window would otherwise be unreachable.

use std::sync::atomic::{AtomicBool, Ordering};

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{App, AppHandle, Manager, Runtime, State, Window, WindowEvent};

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
            "quit" => app.exit(0),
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
            let keep = app.try_state::<TrayState<R>>().is_some_and(|s| s.close_to_tray.load(Ordering::SeqCst));
            if keep {
                api.prevent_close();
                let _ = window.hide();
                refresh_toggle(app);
            }
        }
        WindowEvent::Focused(_) => refresh_toggle(app),
        _ => {}
    }
}

/// Settings: keep running in the tray when the window is closed.
#[tauri::command]
pub fn tray_set_close_to_tray(state: State<'_, TrayState<tauri::Wry>>, enabled: bool) {
    state.close_to_tray.store(enabled, Ordering::SeqCst);
}

/// First line of the tray menu, e.g. the connected keyboard.
#[tauri::command]
pub fn tray_set_status(app: AppHandle, state: State<'_, TrayState<tauri::Wry>>, text: String) -> Result<(), String> {
    state.status.set_text(&text).map_err(|e| e.to_string())?;
    if let Some(tray) = app.tray_by_id("main") {
        let tooltip = if text.is_empty() { "Kaekey".to_string() } else { format!("Kaekey · {text}") };
        let _ = tray.set_tooltip(Some(tooltip));
    }
    Ok(())
}
