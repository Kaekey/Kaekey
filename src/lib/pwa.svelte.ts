// Progressive Web App registration & install prompt state. Web only: the desktop (Tauri) app is
// already installed and bundles its files, so none of this runs there.

import { desktop } from "./platform";

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

class PwaState {
  private deferredPrompt: BeforeInstallPromptEvent | null = null;
  canInstall = $state(false);
  installed = $state(
    typeof window !== "undefined"
      && (window.matchMedia?.("(display-mode: standalone)").matches
        || (navigator as Navigator & { standalone?: boolean }).standalone === true),
  );
  offlineReady = $state(false);
  supported = typeof navigator !== "undefined" && "serviceWorker" in navigator;

  init() {
    if (typeof window === "undefined" || desktop) return;

    window.addEventListener("beforeinstallprompt", (e) => {
      e.preventDefault();
      this.deferredPrompt = e as BeforeInstallPromptEvent;
      this.canInstall = true;
    });

    window.addEventListener("appinstalled", () => {
      this.deferredPrompt = null;
      this.canInstall = false;
      this.installed = true;
    });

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

  async install(): Promise<boolean> {
    if (!this.deferredPrompt) return false;
    const ev = this.deferredPrompt;
    this.deferredPrompt = null;
    this.canInstall = false;
    await ev.prompt();
    const { outcome } = await ev.userChoice;
    if (outcome === "accepted") this.installed = true;
    return outcome === "accepted";
  }
}

export const pwa = new PwaState();
