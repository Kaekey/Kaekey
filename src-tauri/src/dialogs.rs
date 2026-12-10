//! Native dialogs behind `saveFile` and `confirmDialog` in src/lib/platform.ts.
//!
//! Saving is one command (dialog + write), so the page never gets a general "write any path"
//! command.

use std::path::Path;

use tauri::AppHandle;
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

/// Ask where to save `contents` (suggesting `name`) and write it. False if cancelled.
#[tauri::command]
pub async fn save_file(app: AppHandle, name: String, contents: String) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut dialog = app.dialog().file().set_file_name(&name);
        if let Some(ext) = Path::new(&name).extension().and_then(|e| e.to_str()) {
            dialog = dialog.add_filter(ext.to_uppercase(), &[ext]);
        }
        let Some(picked) = dialog.blocking_save_file() else {
            return Ok(false);
        };
        let path = picked.into_path().map_err(|e| e.to_string())?;
        std::fs::write(&path, contents).map_err(|e| format!("couldn't write {}: {e}", path.display()))?;
        Ok(true)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// OK / Cancel question. True for OK.
#[tauri::command]
pub async fn confirm_dialog(app: AppHandle, message: String) -> bool {
    tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .message(message)
            .title("Kaekey")
            .kind(MessageDialogKind::Warning)
            .buttons(MessageDialogButtons::OkCancel)
            .blocking_show()
    })
    .await
    .unwrap_or(false)
}
