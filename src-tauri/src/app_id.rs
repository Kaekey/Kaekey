//! Moves data saved under the app's old identifier to the current one, once, before any window opens.
//!
//! The identifier names the folders where the webview keeps localStorage (theme, accent, Epomaker
//! Combo Burst bookkeeping, ...) and where the Linux screen-share token lives. v0.1.0 and v0.1.1
//! used `io.github.viber-kb.kaekey`; without this, updating would start everyone from scratch.

use std::path::PathBuf;

const OLD_IDENTIFIERS: &[&str] = &["io.github.viber-kb.kaekey"];

/// Folders that hold one subfolder per app identifier (deduplicated: some are the same folder).
fn bases() -> Vec<PathBuf> {
    // WKWebView keeps website data in ~/Library/WebKit/<bundle identifier>.
    #[cfg(target_os = "macos")]
    let webkit = dirs::home_dir().map(|home| home.join("Library/WebKit"));
    #[cfg(not(target_os = "macos"))]
    let webkit = None;
    let bases = [dirs::data_local_dir(), dirs::data_dir(), dirs::config_dir(), webkit];
    let mut out: Vec<PathBuf> = Vec::new();
    for base in bases.into_iter().flatten() {
        if !out.contains(&base) {
            out.push(base);
        }
    }
    out
}

/// In each base, renames `<old>` to `<new>` when only the old one exists. Never merges or
/// overwrites: if the new folder exists, the app has already run under the new identifier.
fn migrate_in(bases: &[PathBuf], old: &str, new: &str) {
    for base in bases {
        let (from, to) = (base.join(old), base.join(new));
        if from.is_dir() && !to.exists() {
            if let Err(e) = std::fs::rename(&from, &to) {
                eprintln!("Kaekey: couldn't move {} to {}: {e}", from.display(), to.display());
            }
        }
    }
}

pub fn migrate(identifier: &str) {
    let bases = bases();
    for old in OLD_IDENTIFIERS.iter().filter(|old| **old != identifier) {
        migrate_in(&bases, old, identifier);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    fn temp_base(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("kaekey-app-id-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn write(path: &Path, text: &str) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    #[test]
    fn moves_old_folder_when_new_is_missing() {
        let base = temp_base("move");
        write(&base.join("old.id/localstorage/a"), "saved");
        migrate_in(std::slice::from_ref(&base), "old.id", "new.id");
        assert!(!base.join("old.id").exists());
        assert_eq!(std::fs::read_to_string(base.join("new.id/localstorage/a")).unwrap(), "saved");
        std::fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn leaves_both_alone_when_new_exists() {
        let base = temp_base("keep");
        write(&base.join("old.id/a"), "old");
        write(&base.join("new.id/a"), "new");
        migrate_in(std::slice::from_ref(&base), "old.id", "new.id");
        assert_eq!(std::fs::read_to_string(base.join("old.id/a")).unwrap(), "old");
        assert_eq!(std::fs::read_to_string(base.join("new.id/a")).unwrap(), "new");
        std::fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn nothing_to_do_without_old_folder() {
        let base = temp_base("none");
        migrate_in(std::slice::from_ref(&base), "old.id", "new.id");
        assert!(!base.join("new.id").exists());
        std::fs::remove_dir_all(base).unwrap();
    }
}
