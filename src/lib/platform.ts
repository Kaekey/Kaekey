// The few things that differ between the web app and the desktop (Tauri) app, behind one API.
// Pages and drivers call these instead of browser-only APIs (downloads, confirm(), WebHID), so
// one codebase serves both. `npm run check:platform` keeps it that way.

import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { nativeHidBackend } from "./transport/native-hid.ts";
import { webHidBackend } from "./transport/webhid.ts";

/** Running inside the desktop app. */
export const desktop = isTauri();

/** Where the web app sends people to get the desktop app. */
export const RELEASES_URL = "https://github.com/Kaekey/Kaekey/releases";

/** HID devices: the Rust side in the desktop app, WebHID in the browser. */
export const hid = desktop ? nativeHidBackend : webHidBackend;

/** "in this browser" / "in this app", for user-facing text. */
export const here = desktop ? "in this app" : "in this browser";

/** Save a text file: a save dialog on desktop, a download in the browser. False if cancelled. */
export async function saveFile(name: string, text: string, type = "application/json"): Promise<boolean> {
  if (desktop) return invoke<boolean>("save_file", { name, contents: text });
  const url = URL.createObjectURL(new Blob([text], { type }));
  try {
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
  } finally {
    URL.revokeObjectURL(url);
  }
  return true;
}

/** Desktop: keep running in the system tray when the window is closed. No-op on the web. */
export function setCloseToTray(enabled: boolean) {
  if (desktop) void invoke("tray_set_close_to_tray", { enabled }).catch(() => {});
}

/** Desktop: the first line of the tray menu (e.g. the connected keyboard). No-op on the web. */
export function setTrayStatus(text: string) {
  if (desktop) void invoke("tray_set_status", { text }).catch(() => {});
}

const QUIT_CLEANUP_MS = 1500;

/** Desktop: run `cleanup` when the app is about to quit (window closed, or Quit in the tray), then
 *  let it exit. The app exits anyway after a short grace period. Returns an unsubscribe. */
export function onQuitRequested(cleanup: () => Promise<void>): () => void {
  if (!desktop) return () => {};
  const unlisten = listen("kaekey://quit-requested", async () => {
    try {
      await Promise.race([cleanup(), new Promise((r) => setTimeout(r, QUIT_CLEANUP_MS))]);
    } catch { /* quit regardless */ }
    await invoke("app_quit_ready").catch(() => {});
  });
  return () => { void unlisten.then((off) => off()); };
}

/** Ask OK / Cancel. A native dialog on desktop (webviews differ on window.confirm). */
export async function confirmDialog(message: string): Promise<boolean> {
  if (desktop) return invoke<boolean>("confirm_dialog", { message });
  return window.confirm(message);
}
