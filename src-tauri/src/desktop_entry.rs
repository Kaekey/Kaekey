//! Linux: give an unpackaged build (dev runs, a copied binary, an AppImage, distrobox) its icon.
//!
//! Wayland compositors don't take a window icon from the app; they look up the `.desktop` entry
//! whose name or StartupWMClass matches the window's app_id ("kaekey"). The .deb/.rpm install one.
//! When none is installed, this writes a hidden one (NoDisplay, so it adds no launcher) plus the
//! icon under ~/.local/share. Files it wrote carry a marker and are the only ones it updates.

use std::path::{Path, PathBuf};

const APP_ID: &str = "kaekey";
const MARKER: &str = "X-Kaekey-Generated=true";
const ICON: &[u8] = include_bytes!("../icons/128x128@2x.png");

fn data_home() -> Option<PathBuf> {
    std::env::var_os("XDG_DATA_HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .or_else(|| std::env::var_os("HOME").map(|h| Path::new(&h).join(".local/share")))
}

fn data_dirs() -> Vec<PathBuf> {
    let dirs = std::env::var("XDG_DATA_DIRS").unwrap_or_else(|_| "/usr/local/share:/usr/share".into());
    // An AppImage adds its own mount to XDG_DATA_DIRS, but only for itself: the desktop can't see it.
    let appdir = std::env::var_os("APPDIR").map(PathBuf::from);
    dirs.split(':')
        .filter(|d| !d.is_empty())
        .map(PathBuf::from)
        .filter(|d| !appdir.as_ref().is_some_and(|a| d.starts_with(a)))
        .collect()
}

/// An installed (not generated) desktop entry for this app exists somewhere.
fn installed_entry(home: &Path) -> bool {
    let names = [format!("{APP_ID}.desktop"), "Kaekey.desktop".to_string()];
    std::iter::once(home.to_path_buf()).chain(data_dirs()).any(|dir| {
        names.iter().any(|name| {
            std::fs::read_to_string(dir.join("applications").join(name)).is_ok_and(|text| !text.contains(MARKER))
        })
    })
}

fn write_if_changed(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    if std::fs::read(path).is_ok_and(|old| old == bytes) {
        return Ok(());
    }
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    std::fs::write(path, bytes)
}

pub fn ensure() {
    let Some(home) = data_home() else { return };
    if installed_entry(&home) {
        return;
    }
    let entry_path = home.join("applications").join(format!("{APP_ID}.desktop"));
    // Never touch an entry someone else wrote under our name.
    if std::fs::read_to_string(&entry_path).is_ok_and(|text| !text.contains(MARKER)) {
        return;
    }
    // In an AppImage the executable lives in a temporary mount; point at the AppImage file instead.
    let exec = std::env::var_os("APPIMAGE")
        .map(PathBuf::from)
        .or_else(|| std::env::current_exe().ok())
        .map(|p| p.display().to_string())
        .unwrap_or_else(|| APP_ID.into());
    let entry = format!(
        "[Desktop Entry]\n\
         # Written by Kaekey when run without an installed package, so the desktop shows its icon.\n\
         Type=Application\n\
         Name=Kaekey\n\
         Comment=Configurator for analog (Hall-effect) keyboards\n\
         Exec=\"{exec}\"\n\
         Icon={APP_ID}\n\
         StartupWMClass={APP_ID}\n\
         Categories=Utility;\n\
         NoDisplay=true\n\
         {MARKER}\n"
    );
    let icon_path = home.join("icons/hicolor/256x256/apps").join(format!("{APP_ID}.png"));
    let _ = write_if_changed(&icon_path, ICON).and_then(|_| write_if_changed(&entry_path, entry.as_bytes()));
}
