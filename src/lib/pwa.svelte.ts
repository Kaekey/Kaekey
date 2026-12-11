// Service worker registration, so the web app opens without internet. Web only: the desktop
// (Tauri) app bundles its files, so none of this runs there.

import { desktop } from "./platform";

class PwaState {
  offlineReady = $state(false);
  supported = typeof navigator !== "undefined" && "serviceWorker" in navigator;

  init() {
    if (typeof window === "undefined" || desktop) return;

    // Register service worker in production builds so Vite dev HMR is never cached.
    if (import.meta.env.PROD && this.supported) {
      const swUrl = `${import.meta.env.BASE_URL}sw.js`;
      navigator.serviceWorker.register(swUrl).then((reg) => {
        if (navigator.serviceWorker.controller || reg.active) {
          this.offlineReady = true;
        }
        reg.addEventListener("updatefound", () => {
          const worker = reg.installing;
          if (!worker) return;
          worker.addEventListener("statechange", () => {
            if (worker.state === "activated") this.offlineReady = true;
          });
        });
      }).catch(() => {
        // Silent: e.g. insecure origin or restricted browser context.
      });
    }
  }
}

export const pwa = new PwaState();
