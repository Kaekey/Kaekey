// Global app state (Svelte 5 runes) and the actions that change it.

import { SvelteSet } from "svelte/reactivity";
import {
  DEFAULT_APPEARANCE,
  normalizeAccentMode,
  normalizeCornerStyle,
  normalizeGradientAngle,
  normalizeGradientId,
  normalizeHex,
  type AppearancePrefs,
} from "./appearance";
import { type Driver, FeatureNotImplemented } from "./drivers/base";
import type { Connection, DriverEntry, PairedDevice } from "./drivers/registry";
import { formatEpomakerKeycode } from "./epomaker-macro";
import { normalizeSwitchView, type SwitchViewMode } from "./key-meta";
import {
  STANDARD_PCB_MM,
  buildSwitchCatalog,
  clampPcbThickness,
  matchFirmwarePreset,
  type CatalogSwitch,
} from "./switch-catalog";
import { toast } from "./toasts.svelte";
import type { AdvancedKey, Keycode, KeyboardDefinition, KeyMap, KeySettings, ProfileInfo, Rgb } from "./types";
import { plural } from "./util";

/** One undoable change. Both directions run against the current driver. */
interface HistoryEntry {
  label: string;
  undo: (d: Driver) => Promise<unknown>;
  redo: (d: Driver) => Promise<unknown>;
  /** Only touches browser storage, so undo/redo isn't a keyboard write either. */
  local?: boolean;
}

interface ApplyOptions {
  reload?: boolean;
  /** Makes the change undoable: how to put things back. */
  undo?: (d: Driver) => Promise<unknown>;
  /** Shortcut for per-key performance changes: undo restores these keys' current settings. */
  keys?: string[];
  /** The change only touches browser storage: don't show it in the "saved to keyboard" indicator. */
  local?: boolean;
}

const HISTORY_LIMIT = 50;
const RECONNECT_MS = 10_000;

export type Theme = "system" | "dark" | "light";
export type { SwitchViewMode };

/** Outcome of the latest keyboard write, shown in the header. */
export interface SaveStatus {
  state: "idle" | "writing" | "saved" | "error";
  label: string | null;
  at: number;
  error?: string;
  retry?: () => Promise<unknown>;
}

const store = {
  get: (k: string) => {
    try {
      const v = localStorage.getItem(`kaekey.${k}`);
      if (v != null) return v;
      // Settings saved before the rename to Kaekey: move them over on first read.
      const legacy = localStorage.getItem(`viber.${k}`);
      if (legacy != null) { localStorage.setItem(`kaekey.${k}`, legacy); localStorage.removeItem(`viber.${k}`); }
      return legacy;
    } catch { return null; }
  },
  set: (k: string, v: string | null) => {
    try {
      if (v == null) localStorage.removeItem(`kaekey.${k}`); else localStorage.setItem(`kaekey.${k}`, v);
      localStorage.removeItem(`viber.${k}`);
    } catch { /* storage blocked */ }
  },
};

class AppState {
  defs = $state<KeyboardDefinition[]>([]);
  defsError = $state<string | null>(null);
  def = $state.raw<KeyboardDefinition | null>(null);
  /** Driver instances are classes with private state; keep them out of deep proxies. */
  driver = $state.raw<Driver | null>(null);
  driverEntry = $state.raw<DriverEntry | null>(null);
  settings = $state<KeyMap<KeySettings> | null>(null);
  telemetry = $state.raw<KeyMap<number>>({});
  /** Optional key for single-page high-rate telemetry polling (used by KeyTester). */
  telemetryFocus = $state.raw<{ keyId: string; locked: boolean; active: boolean } | null>(null);
  liveColors = $state<KeyMap<Rgb>>({});
  /** Passive real-time preview of the board's active saved lighting effect (never triggers painter save). */
  previewColors = $state.raw<KeyMap<Rgb>>({});
  peaks = $state<KeyMap<number>>({});
  selection = new SvelteSet<string>();
  /** Per-session UI choices that should survive page switches. */
  ui = $state({ split: false, color: "#3b82f6" });
  theme = $state<Theme>((store.get("theme") as Theme) ?? "system");
  effectiveTheme = $state<"dark" | "light">("dark");
  appearance = $state<AppearancePrefs>(AppState.readAppearance());
  switchView = $state<SwitchViewMode>(AppState.readSwitchView());
  navCollapsed = $state(store.get("navCollapsed") === "1");
  deviceDialogOpen = $state(false);
  connecting = $state(false);
  profiles = $state<ProfileInfo | null>(null);
  keycodes = $state.raw<Keycode[]>([]);
  /** Keycode meaning "use the base layer" in Fn layers, if the catalogue has one. */
  transparentCode = $state<number | null>(null);
  /** Remap page: shown layer and its keymap (also drawn on the keyboard). */
  remap = $state<{ layer: number; map: KeyMap<number> | null }>({ layer: 0, map: null });
  advanced = $state.raw<AdvancedKey[]>([]);
  copiedKey = $state<{ sourceLabel: string; settings: KeySettings; switchLabelId?: string } | null>(null);
  deviceInfo = $state<Record<string, string>>({});
  customSwitches = $state<CatalogSwitch[]>(AppState.readCustomSwitches());
  keySwitchLabels = $state<Record<string, string>>({});
  /** Effective PCB / sensor depth in mm for the connected keyboard (adjusts magnetic flux matching). */
  pcbThicknessMm = $state(STANDARD_PCB_MM);
  past = $state.raw<HistoryEntry[]>([]);
  future = $state.raw<HistoryEntry[]>([]);
  /** Bumped whenever keyboard state may have changed (undo, profile switch...); pages reload on it. */
  revision = $state(0);
  private stopWatching: (() => void) | null = null;
  private reconnectUntil = 0;
  private autoConnectBusy = false;
  private readonly telemetryListeners = new Set<(frame: KeyMap<number>, t: number, partial: boolean) => void>();
  /** Connect to an already-granted keyboard on load / plug-in without opening the picker. */
  autoConnect = $state(store.get("autoConnect") !== "0");
  /** Stops the running live lighting effect (registered by the Lighting page while it's open). */
  liveStop: (() => Promise<void>) | null = null;
  /** Desktop app: closing the window keeps it running in the system tray. Off by default. */
  closeToTray = $state(store.get("closeToTray") === "1");
  save = $state.raw<SaveStatus>({ state: "idle", label: null, at: 0 });
  /** Keyboard writes still running (the page warns before closing while > 0). */
  writesInFlight = $state(0);

  /** Subscribe synchronously to every incoming HID telemetry frame (never coalesced by animation frames). */
  onTelemetry(listener: (frame: KeyMap<number>, t: number, partial: boolean) => void): () => void {
    this.telemetryListeners.add(listener);
    return () => { this.telemetryListeners.delete(listener); };
  }

  /** Deliver a newly received telemetry frame to synchronous listeners. */
  emitTelemetry(frame: KeyMap<number>, t: number, partial: boolean) {
    for (const listener of this.telemetryListeners) listener(frame, t, partial);
  }

  private static readAppearance(): AppearancePrefs {
    try {
      const raw = store.get("appearance");
      const parsed = raw ? JSON.parse(raw) : null;
      if (!parsed || typeof parsed !== "object") return { ...DEFAULT_APPEARANCE };
      const legacyGrad = parsed.accentMode === undefined && parsed.gradients === true;
      return {
        accentMode: legacyGrad ? "gradient" : normalizeAccentMode(parsed.accentMode),
        accentId: parsed.accentId ?? DEFAULT_APPEARANCE.accentId,
        customAccent: normalizeHex(parsed.customAccent, DEFAULT_APPEARANCE.customAccent),
        gradientId: normalizeGradientId(parsed.gradientId),
        customGradientFrom: normalizeHex(parsed.customGradientFrom, DEFAULT_APPEARANCE.customGradientFrom),
        customGradientTo: normalizeHex(parsed.customGradientTo, DEFAULT_APPEARANCE.customGradientTo),
        customGradientAngle: normalizeGradientAngle(parsed.customGradientAngle),
        surfaceId: parsed.surfaceId ?? DEFAULT_APPEARANCE.surfaceId,
        customBg: normalizeHex(parsed.customBg, DEFAULT_APPEARANCE.customBg),
        corners: normalizeCornerStyle(parsed.corners),
      };
    } catch {
      return { ...DEFAULT_APPEARANCE };
    }
  }

  private static readSwitchView(): SwitchViewMode {
    return normalizeSwitchView(store.get("switchView"));
  }

  private static readCustomSwitches(): CatalogSwitch[] {
    try {
      const raw = store.get("customSwitches");
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  private readonly catalogState = $derived.by(() =>
    buildSwitchCatalog(this.driver?.switchTypes ?? [], this.customSwitches),
  );

  /** Native firmware switch calibration presets for the connected keyboard (auto-resolved from `driver.switchTypes`). */
  get nativeSwitchPresets(): CatalogSwitch[] {
    return this.catalogState.nativePresets;
  }

  /** Switch catalogue for the connected keyboard: dynamic native firmware presets + 3rd-party & custom switches. */
  get allSwitches(): CatalogSwitch[] {
    const d = this.driver;
    if (d && !d.switchCatalog) return this.catalogState.nativePresets;
    return this.catalogState.allSwitches;
  }

  get connected() { return this.driver !== null; }
  get keyCount() { return this.def?.layout.flat().length ?? 0; }
  /** Settings of the first selected key; controls show these values. */
  get firstSelected(): KeySettings | null {
    const [id] = this.selection;
    return id ? this.settings?.[id] ?? null : null;
  }

  private readonly hasLiveColors = $derived(Object.keys(this.liveColors).length > 0);

  /** Active RGB colour to render for a key on Lighting (live takeover wins over passive board preview). */
  displayedKeyColor(id: string): Rgb | undefined {
    return this.hasLiveColors ? this.liveColors[id] : this.previewColors[id];
  }

  refreshInfo() {
    this.deviceInfo = this.driver ? { ...this.driver.info() } : {};
  }

  async loadDefinitions() {
    try {
      const base = import.meta.env.BASE_URL;
      const files: string[] = await (await fetch(`${base}keyboards/index.json`)).json();
      this.defs = await Promise.all(files.map(async (f) => (await fetch(`${base}keyboards/${f}`)).json()));
    } catch (e) {
      this.defsError = e instanceof Error ? e.message : String(e);
    }
  }

  /** Reconnect the last device: demo devices always, hardware only if already granted. */
  async restoreLastDevice(entries: DriverEntry[]): Promise<boolean> {
    const [driverId, defId] = (store.get("device") ?? "").split(":");
    const entry = entries.find((d) => d.id === driverId);
    const def = this.defs.find((d) => d.id === defId);
    if (!entry || !def || !entry.supported()) return false;
    if (entry.demo) { await this.connectDemo(entry, def, { quiet: true }); return this.driver !== null; }
    if (!this.autoConnect) return false;
    const paired = (await entry.paired?.(this.defs))?.find((p) => p.def.id === def.id);
    // The user may have connected by hand while the device list was being enumerated;
    // adopt() disconnects first, so connecting now would drop their session.
    if (!paired || this.driver || this.connecting) return false;
    await this.connectPaired(entry, paired, { quiet: true });
    return this.driver !== null;
  }

  setAutoConnect(on: boolean) {
    this.autoConnect = on;
    store.set("autoConnect", on ? null : "0");
  }

  setCloseToTray(on: boolean) {
    this.closeToTray = on;
    store.set("closeToTray", on ? "1" : null);
  }

  /**
   * Connect without a click when it's unambiguous: first the last-used device, otherwise the
   * only already-granted WebHID keyboard. `boot` runs on page load and honours a manual
   * Disconnect; `plug` runs when a granted keyboard is plugged in (plugging in is intent enough).
   */
  async autoConnectPaired(entries: DriverEntry[], { reason = "boot" }: { reason?: "boot" | "plug" } = {}) {
    if (this.driver || this.connecting || this.autoConnectBusy) return;
    if (Date.now() < this.reconnectUntil) return; // lost() is already waiting for this re-enumeration
    this.autoConnectBusy = true;
    try {
      const restored = await this.restoreLastDevice(entries).catch(() => false);
      if (this.driver || this.connecting) {
        if (restored && reason === "plug") toast(`Keyboard reconnected: ${this.def?.name}`, "ok");
        return;
      }
      if (!this.autoConnect || (reason === "boot" && store.get("manualDisconnect") === "1")) return;
      const found = new Map<string, { entry: DriverEntry; device: PairedDevice }>();
      for (const entry of entries) {
        // The local server is probed over the network; only reuse it when it was the last device.
        if (entry.demo || !entry.paired || entry.id === "local-server" || !entry.supported()) continue;
        const list = await entry.paired(this.defs).catch(() => [] as PairedDevice[]);
        for (const device of list) {
          const key = `${entry.id}:${device.def.id}`;
          if (!found.has(key)) found.set(key, { entry, device });
        }
      }
      if (found.size !== 1 || this.driver || this.connecting) return;
      const [{ entry, device }] = found.values();
      await this.connectPaired(entry, device, { quiet: true });
      if (this.driver) toast(`Connected automatically: ${device.label}`, "ok");
    } finally {
      this.autoConnectBusy = false;
    }
  }

  connectDemo(entry: DriverEntry, def: KeyboardDefinition, { quiet = false } = {}) {
    const cls = entry.demo;
    if (!cls) return Promise.resolve();
    return this.adopt(entry, async () => {
      const driver = new cls(def);
      await driver.open();
      return { driver, def };
    }, quiet);
  }

  /** Open the browser's device picker. Must run from a click. */
  connectRequest(entry: DriverEntry) {
    if (!entry.request) return toast(`${entry.label} isn't implemented yet`);
    return this.adopt(entry, () => entry.request!(this.defs));
  }

  connectPaired(entry: DriverEntry, device: PairedDevice, { quiet = false } = {}) {
    return this.adopt(entry, device.connect, quiet);
  }

  private async adopt(entry: DriverEntry, make: () => Promise<Connection | null>, quiet = false) {
    await this.disconnect({ quiet: true });
    this.connecting = true;
    try {
      const c = await make();
      if (!c) return; // picker cancelled
      this.selection.clear();
      this.telemetry = {};
      this.liveColors = {};
      this.previewColors = {};
      this.peaks = {};
      this.def = c.def;
      this.driver = c.driver;
      this.driverEntry = entry;
      this.stopWatching = c.watchLost?.(() => this.lost(entry, c.def)) ?? null;
      this.past = [];
      this.future = [];
      this.refreshInfo();
      await this.loadSettings();
      await Promise.all([this.loadProfiles(), this.loadKeycodes(), this.loadAdvanced()]);
      this.loadSwitchLabels();
      this.loadPcbThickness();
      this.refreshInfo();
      store.set("device", `${entry.id}:${c.def.id}`);
      store.set("manualDisconnect", null);
      if (!quiet) toast(`Connected: ${c.def.name} (${entry.label})`, "ok");
    } catch (e) {
      // NotFoundError: the user closed the device picker without choosing.
      if ((e as Error).name !== "NotFoundError") toast(`Couldn't connect: ${(e as Error).message}`, "error");
    } finally {
      this.connecting = false;
    }
  }

  private async lost(entry: DriverEntry, def: KeyboardDefinition) {
    const expected = Date.now() < this.reconnectUntil;
    toast(expected ? "Keyboard is restarting its USB connection…" : "Keyboard disconnected", expected ? "info" : "error");
    await this.disconnect({ quiet: true, forget: false });
    // After a polling-rate change the keyboard re-enumerates: wait for it to come back.
    while (expected && Date.now() < this.reconnectUntil && !this.driver) {
      await new Promise((r) => setTimeout(r, 500));
      const device = (await entry.paired?.(this.defs).catch(() => []))?.find((p) => p.def.id === def.id);
      if (device) {
        await this.connectPaired(entry, device, { quiet: true });
        if (this.driver) toast("Keyboard reconnected", "ok");
      }
    }
    this.reconnectUntil = 0;
  }

  /** Call before a change that makes the keyboard re-enumerate (e.g. polling rate). */
  expectReconnect() { this.reconnectUntil = Date.now() + RECONNECT_MS; }

  private readLocalProfileNames(): Record<number, string> {
    if (!this.def) return {};
    try {
      const raw = store.get(`profileNames.${this.def.id}`);
      const parsed = raw ? JSON.parse(raw) : {};
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }

  setLocalProfileName(index: number, name: string) {
    if (!this.def || !this.profiles) return;
    const trimmed = name.trim();
    const map = this.readLocalProfileNames();
    if (trimmed) map[index] = trimmed;
    else delete map[index];
    store.set(`profileNames.${this.def.id}`, Object.keys(map).length ? JSON.stringify(map) : null);
    this.profiles.names[index] = trimmed;
  }

  async loadProfiles() {
    this.profiles = null;
    if (!this.driver?.has("profiles")) return;
    try {
      const p = await this.driver.getProfiles();
      if (!this.driver.canRenameProfiles) {
        const local = this.readLocalProfileNames();
        p.names = p.names.map((n, i) => n || local[i] || "");
      }
      this.profiles = p;
    } catch (e) {
      toast(`Couldn't read profiles: ${(e as Error).message}`, "error");
    }
  }

  async loadKeycodes() {
    const set = this.driver?.keycodeSet;
    if (!set) { this.keycodes = []; return; }
    try {
      const cat = await (await fetch(`${import.meta.env.BASE_URL}keycodes/${set}.json`)).json();
      this.keycodes = cat.keycodes;
      this.transparentCode = cat.transparent ?? null;
    } catch (e) {
      toast(`Couldn't load key names: ${(e as Error).message}`, "error");
    }
  }

  keycodeName(code: number) {
    const exact = this.keycodes.find((k) => k.code === code)?.name;
    if (exact) return exact;
    if (this.driver?.keycodeSet === "epomaker") {
      const formatted = formatEpomakerKeycode(code, (hid) =>
        this.keycodes.find((k) => k.code === hid)?.name ?? `0x${hid.toString(16).toUpperCase().padStart(2, "0")}`,
      );
      if (formatted) return formatted;
    }
    return `0x${code.toString(16).toUpperCase().padStart(4, "0")}`;
  }

  async switchProfile(index: number) {
    if (!this.driver || this.profiles?.active === index) return;
    const label = `Switched to ${this.profileName(index)}`;
    this.beginWrite(label);
    let ended = false;
    try {
      await this.driver.setActiveProfile(index);
      ended = true;
      this.endWrite(label);
      this.liveColors = {};
      this.previewColors = {};
      this.past = [];
      this.future = [];
      await this.loadSettings();
      await Promise.all([this.loadProfiles(), this.loadAdvanced()]);
      this.loadSwitchLabels();
      this.refreshInfo();
      this.revision++;
      toast(label, "ok", 1600);
    } catch (e) {
      if (!ended) this.endWrite(label, { error: e, retry: () => this.switchProfile(index) });
      toast(`Couldn't switch profile: ${(e as Error).message}`, "error");
    }
  }

  /** What a key sends by default on a layer (base: its own code; Fn layers: transparent). */
  defaultKeycode(id: string, layer: number): number | null {
    if (layer > 0) return this.transparentCode;
    const code = this.def?.layout.flat().find((k) => k.id === id)?.code;
    return typeof code === "number" ? code : null;
  }

  profileName(i: number) { return this.profiles?.names[i] || `Profile ${i + 1}`; }

  async disconnect({ quiet = false, forget = true } = {}) {
    this.stopWatching?.();
    this.stopWatching = null;
    if (!this.driver) return;
    try { await this.driver.close(); } catch (e) { console.warn(e); }
    this.driver = null;
    this.driverEntry = null;
    this.def = null;
    this.settings = null;
    this.telemetry = {};
    this.telemetryFocus = null;
    this.liveColors = {};
    this.previewColors = {};
    this.peaks = {};
    this.profiles = null;
    this.remap.map = null;
    this.advanced = [];
    this.deviceInfo = {};
    this.keySwitchLabels = {};
    this.pcbThicknessMm = STANDARD_PCB_MM;
    this.past = [];
    this.future = [];
    this.selection.clear();
    this.save = { state: "idle", label: null, at: Date.now() };
    if (forget) store.set("device", null);
    if (forget && !quiet) store.set("manualDisconnect", "1");
    if (!quiet) toast("Disconnected");
  }

  private loadPcbThickness() {
    if (!this.def) { this.pcbThicknessMm = STANDARD_PCB_MM; return; }
    const raw = store.get(`pcbDepth.${this.def.id}`);
    const parsed = raw != null ? parseFloat(raw) : NaN;
    this.pcbThicknessMm = Number.isFinite(parsed) ? clampPcbThickness(parsed) : STANDARD_PCB_MM;
  }

  setPcbThicknessMm(mm: number) {
    const next = clampPcbThickness(mm);
    this.pcbThicknessMm = next;
    if (!this.def) return;
    store.set(`pcbDepth.${this.def.id}`, Math.abs(next - STANDARD_PCB_MM) < 1e-6 ? null : next.toFixed(2));
  }

  private switchLabelsKey(profile = this.profiles?.active ?? 0): string | null {
    if (!this.def) return null;
    return this.driver?.switchesGlobal ? `switchLabels.${this.def.id}` : `switchLabels.${this.def.id}.p${profile}`;
  }

  private readSwitchLabelsFor(profile: number): Record<string, string> {
    if (!this.def) return {};
    try {
      const globalKey = `switchLabels.${this.def.id}`;
      const profileKey = `switchLabels.${this.def.id}.p${profile}`;
      const raw = this.driver?.switchesGlobal
        ? (store.get(globalKey) ?? store.get(profileKey) ?? store.get(`switchLabels.${this.def.id}.p0`))
        : (store.get(profileKey) ?? store.get(globalKey));
      const parsed = raw ? JSON.parse(raw) : {};
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }

  loadSwitchLabels() {
    if (!this.def) { this.keySwitchLabels = {}; return; }
    this.keySwitchLabels = this.readSwitchLabelsFor(this.profiles?.active ?? 0);
  }

  private saveSwitchLabels(next: Record<string, string>, profile = this.profiles?.active ?? 0) {
    if (this.driver?.switchesGlobal || profile === (this.profiles?.active ?? 0)) this.keySwitchLabels = next;
    const key = this.switchLabelsKey(profile);
    if (!key) return;
    store.set(key, JSON.stringify(next));
  }

  /** Copy remembered 3rd-party/custom switch names when cloning one onboard profile onto another. */
  cloneLocalSwitchLabels(srcProfile: number, dstProfile: number) {
    if (!this.def || this.driver?.switchesGlobal || srcProfile === dstProfile) return;
    const srcLabels = this.readSwitchLabelsFor(srcProfile);
    this.saveSwitchLabels({ ...srcLabels }, dstProfile);
  }

  addCustomSwitch(sw: Omit<CatalogSwitch, "id" | "origin">): CatalogSwitch {
    const entry: CatalogSwitch = {
      ...sw,
      id: `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      origin: "custom",
    };
    this.customSwitches = [...this.customSwitches, entry];
    store.set("customSwitches", JSON.stringify(this.customSwitches));
    return entry;
  }

  deleteCustomSwitch(id: string) {
    this.customSwitches = this.customSwitches.filter((s) => s.id !== id);
    store.set("customSwitches", this.customSwitches.length ? JSON.stringify(this.customSwitches) : null);
    const cleaned = Object.fromEntries(Object.entries(this.keySwitchLabels).filter(([, v]) => v !== id));
    if (Object.keys(cleaned).length !== Object.keys(this.keySwitchLabels).length) this.saveSwitchLabels(cleaned);
    if (this.def) {
      const count = Math.max(this.profiles?.names.length ?? 0, 8);
      for (let i = 0; i < count; i++) {
        const key = `switchLabels.${this.def.id}.p${i}`;
        const raw = store.get(key);
        if (!raw) continue;
        try {
          const parsed = JSON.parse(raw) as Record<string, string>;
          const next = Object.fromEntries(Object.entries(parsed).filter(([, v]) => v !== id));
          if (Object.keys(next).length !== Object.keys(parsed).length) store.set(key, JSON.stringify(next));
        } catch { /* ignore corrupt entry */ }
      }
      const legacyKey = `switchLabels.${this.def.id}`;
      const legacyRaw = store.get(legacyKey);
      if (legacyRaw) {
        try {
          const parsed = JSON.parse(legacyRaw) as Record<string, string>;
          const next = Object.fromEntries(Object.entries(parsed).filter(([, v]) => v !== id));
          if (Object.keys(next).length !== Object.keys(parsed).length) {
            store.set(legacyKey, Object.keys(next).length ? JSON.stringify(next) : null);
          }
        } catch { /* ignore */ }
      }
    }
  }

  /** Resolve the display switch for a key: remembers friendly 3rd-party/custom name only if it matches the key's real firmware preset ID. */
  switchForKey(keyId: string): CatalogSwitch | null {
    const presetId = this.settings?.[keyId]?.switchType;
    if (presetId == null) return null;
    const natives = this.nativeSwitchPresets;
    const labelId = this.driver?.switchCatalog ? this.keySwitchLabels[keyId] : undefined;
    if (labelId) {
      const found = this.allSwitches.find((s) => s.id === labelId);
      if (found) {
        const effPid = matchFirmwarePreset(found, found.nativePresetId, this.pcbThicknessMm, natives).presetId;
        const nomPid = matchFirmwarePreset(found, found.nativePresetId, STANDARD_PCB_MM, natives).presetId;
        if (effPid === presetId || nomPid === presetId) return found;
      }
    }
    return this.allSwitches.find((s) => s.nativePresetId === presetId) ?? null;
  }

  async assignCatalogSwitch(keyIds: string[], sw: CatalogSwitch) {
    if (!keyIds.length) return false;
    const match = matchFirmwarePreset(sw, sw.nativePresetId, this.pcbThicknessMm, this.nativeSwitchPresets);
    const prevLabels = { ...this.keySwitchLabels };
    const nextLabels = { ...this.keySwitchLabels };
    for (const id of keyIds) {
      if (sw.nativePresetId != null) delete nextLabels[id];
      else nextLabels[id] = sw.id;
    }
    // Capture the pre-change hardware settings before apply() overwrites them.
    const restore = this.restoreKeys(keyIds);
    const label = sw.nativePresetId != null
      ? `${sw.name} on ${plural(keyIds.length, "key")}`
      : `${sw.name} → Preset #${match.presetId} on ${plural(keyIds.length, "key")}`;
    // The friendly labels are part of the change, so redo puts them back too.
    return this.apply(
      label,
      async (d) => {
        await d.setSwitchType(keyIds, match.presetId);
        this.saveSwitchLabels(nextLabels);
      },
      {
        keys: keyIds,
        undo: async (d) => {
          await restore(d);
          this.saveSwitchLabels(prevLabels);
        },
      },
    );
  }

  async loadSettings({ keepOnError = false } = {}) {
    if (!this.driver) return;
    const drv = this.driver;
    try {
      this.settings = await drv.getKeySettings();
    } catch (firstErr) {
      if (firstErr instanceof FeatureNotImplemented) { this.settings = null; return; }
      // Retry once after a brief pause in case the keyboard was still finishing a flash commit.
      if (this.driver === drv) {
        await new Promise((r) => setTimeout(r, 150));
        if (this.driver === drv) {
          try {
            this.settings = await drv.getKeySettings();
            return;
          } catch (retryErr) {
            firstErr = retryErr;
          }
        }
      }
      toast(`Couldn't read settings: ${(firstErr as Error).message}`, "error");
      if (!keepOnError) this.settings = null;
    }
  }

  async loadAdvanced() {
    if (!this.driver?.has("advanced_keys")) { this.advanced = []; return; }
    try {
      this.advanced = await this.driver.getAdvancedKeys();
    } catch {
      this.advanced = [];
    }
  }

  copySelectedKey() {
    const [id] = this.selection;
    if (!id) return;
    const s = this.settings?.[id];
    if (!s) return;
    const label = this.keyName(id);
    const sw = this.switchForKey(id);
    const switchLabelId = sw && sw.nativePresetId == null ? sw.id : undefined;
    this.copiedKey = { sourceLabel: label, settings: { ...s }, switchLabelId };
    toast(`Copied settings from ${label}`, "ok", 1600);
  }

  async pasteToSelectedKeys() {
    if (!this.copiedKey || !this.driver) return;
    const keys = [...this.selection];
    if (!keys.length) return;
    const s = { ...this.copiedKey.settings };
    const src = this.copiedKey.sourceLabel;
    const copiedSwitchLabel = this.copiedKey.switchLabelId;
    const prevLabels = { ...this.keySwitchLabels };
    const nextLabels = { ...this.keySwitchLabels };
    const hasSwitchCopy = this.driver.switchTypes.length > 0 && s.switchType != null;
    if (hasSwitchCopy) {
      for (const id of keys) {
        if (copiedSwitchLabel) nextLabels[id] = copiedSwitchLabel;
        else delete nextLabels[id];
      }
    }
    const restore = this.restoreKeys(keys);
    await this.apply(
      `Pasted ${src} settings to ${plural(keys.length, "key")}`,
      async (d) => {
        if (d.has("actuation")) await d.setActuation(keys, s.actuation);
        if (d.has("deadzones") && (s.topDeadzone != null || s.bottomDeadzone != null || s.release != null)) {
          await d.setDeadzones(keys, { top: s.topDeadzone, bottom: s.bottomDeadzone, release: s.release });
        }
        if (d.switchTypes.length > 0 && s.switchType != null) {
          await d.setSwitchType(keys, s.switchType);
          this.saveSwitchLabels(nextLabels);
        }
        if (d.has("rapid_trigger")) {
          await d.setRapidTrigger(keys, s.rt ? { enabled: true, press: s.rtPress, release: s.rtRelease } : { enabled: false });
        }
      },
      {
        keys,
        undo: async (d) => {
          await restore(d);
          if (hasSwitchCopy) this.saveSwitchLabels(prevLabels);
        },
      },
    );
  }

  /** Run a driver change, then refresh settings. Shows a toast either way. Returns success. */
  async apply(label: string | null, fn: (driver: Driver) => Promise<unknown>, opts: ApplyOptions = {}): Promise<boolean> {
    const { reload = true, undo, keys, local = false } = opts;
    if (!this.driver) return false;
    const inverse = undo ?? (keys ? this.restoreKeys(keys) : undefined);
    if (!local) this.beginWrite(label);
    let ended = local;
    try {
      await fn(this.driver);
      if (!ended) { ended = true; this.endWrite(label); }
      if (reload) await this.loadSettings({ keepOnError: true });
      this.refreshInfo();
      if (inverse) {
        this.past = [...this.past.slice(-HISTORY_LIMIT + 1), { label: label ?? "change", undo: inverse, redo: fn, local }];
        this.future = [];
      }
      if (label) toast(label, "ok", 1600);
      return true;
    } catch (e) {
      const ni = e instanceof FeatureNotImplemented;
      if (!ended) {
        if (ni) this.endWrite(label, { skipped: true });
        else this.endWrite(label, { error: e, retry: () => this.apply(label, fn, opts) });
      }
      toast(ni ? (e as Error).message : `Failed: ${(e as Error).message}`, ni ? "info" : "error");
      return false;
    }
  }

  private beginWrite(label: string | null) {
    this.writesInFlight += 1;
    this.save = { state: "writing", label, at: Date.now() };
  }

  /** Finish one tracked write. Failures always show; success shows once nothing else is still writing. */
  private endWrite(label: string | null, outcome: { error?: unknown; retry?: () => Promise<unknown>; skipped?: boolean } = {}) {
    this.writesInFlight = Math.max(0, this.writesInFlight - 1);
    const { error, retry, skipped } = outcome;
    if (error !== undefined) {
      this.save = { state: "error", label, at: Date.now(), error: error instanceof Error ? error.message : String(error), retry };
    } else if (this.writesInFlight === 0 && this.save.state === "writing") {
      this.save = skipped ? { state: "idle", label: null, at: Date.now() } : { state: "saved", label, at: Date.now() };
    }
  }

  dismissSaveError() {
    if (this.save.state === "error") this.save = { state: "idle", label: null, at: Date.now() };
  }

  /** Track a direct multi-step write (e.g. profile clone or backup import) in the header save indicator. */
  async trackWrite<T>(label: string, fn: () => Promise<T>, retry?: () => Promise<unknown>): Promise<T> {
    this.beginWrite(label);
    try {
      const res = await fn();
      this.endWrite(label);
      return res;
    } catch (e) {
      this.endWrite(label, { error: e, retry });
      throw e;
    }
  }

  /** An undo step that puts `keys` back to their current actuation / deadzone / rapid-trigger settings. */
  private restoreKeys(keys: string[]) {
    const saved = Object.fromEntries(keys.flatMap((id) => this.settings?.[id] ? [[id, { ...this.settings[id] }]] : []));
    return async (d: Driver) => {
      const groups = new Map<string, string[]>();
      for (const [id, s] of Object.entries(saved)) {
        const k = JSON.stringify(s);
        groups.set(k, [...(groups.get(k) ?? []), id]);
      }
      for (const [k, ids] of groups) {
        const s = JSON.parse(k) as KeySettings;
        if (d.has("actuation")) await d.setActuation(ids, s.actuation);
        if (d.has("deadzones") && (s.topDeadzone != null || s.bottomDeadzone != null || s.release != null)) {
          await d.setDeadzones(ids, { top: s.topDeadzone, bottom: s.bottomDeadzone, release: s.release });
        }
        if (d.switchTypes.length > 0 && s.switchType != null) {
          await d.setSwitchType(ids, s.switchType);
        }
        if (d.has("rapid_trigger")) {
          await d.setRapidTrigger(ids, s.rt ? { enabled: true, press: s.rtPress, release: s.rtRelease } : { enabled: false });
        }
      }
    };
  }

  async undo() { await this.step("undo"); }
  async redo() { await this.step("redo"); }

  private async step(dir: "undo" | "redo") {
    const from = dir === "undo" ? this.past : this.future;
    const entry = from.at(-1);
    if (!this.driver || !entry) return;
    const label = `${dir === "undo" ? "Undid" : "Redid"}: ${entry.label}`;
    if (!entry.local) this.beginWrite(label);
    let ended = !!entry.local;
    try {
      await entry[dir](this.driver);
      if (!ended) { ended = true; this.endWrite(label); }
      if (dir === "undo") { this.past = this.past.slice(0, -1); this.future = [...this.future, entry]; }
      else { this.future = this.future.slice(0, -1); this.past = [...this.past, entry]; }
      await Promise.all([this.loadSettings(), this.loadAdvanced()]);
      this.refreshInfo();
      this.revision++;
      toast(label, "ok", 1600);
    } catch (e) {
      if (!ended) this.endWrite(label, { error: e, retry: () => this.step(dir) });
      toast(`Couldn't ${dir}: ${(e as Error).message}`, "error");
    }
  }

  selectAll() { for (const k of this.def?.layout.flat() ?? []) this.selection.add(k.id); }

  keyName(id: string) {
    const k = this.def?.layout.flat().find((k) => k.id === id);
    return k?.name ?? k?.label ?? id;
  }

  setTheme(t: Theme) {
    this.theme = t;
    store.set("theme", t === "system" ? null : t);
  }

  setAppearance(patch: Partial<AppearancePrefs>) {
    const next: AppearancePrefs = {
      ...this.appearance,
      ...patch,
      accentMode: normalizeAccentMode(patch.accentMode ?? this.appearance.accentMode),
      customAccent: normalizeHex(patch.customAccent ?? this.appearance.customAccent, DEFAULT_APPEARANCE.customAccent),
      gradientId: normalizeGradientId(patch.gradientId ?? this.appearance.gradientId),
      customGradientFrom: normalizeHex(patch.customGradientFrom ?? this.appearance.customGradientFrom, DEFAULT_APPEARANCE.customGradientFrom),
      customGradientTo: normalizeHex(patch.customGradientTo ?? this.appearance.customGradientTo, DEFAULT_APPEARANCE.customGradientTo),
      customGradientAngle: normalizeGradientAngle(patch.customGradientAngle ?? this.appearance.customGradientAngle),
      customBg: normalizeHex(patch.customBg ?? this.appearance.customBg, DEFAULT_APPEARANCE.customBg),
      corners: normalizeCornerStyle(patch.corners ?? this.appearance.corners),
    };
    this.appearance = next;
    store.set("appearance", JSON.stringify(next));
  }

  resetAppearance() {
    this.appearance = { ...DEFAULT_APPEARANCE };
    store.set("appearance", null);
  }

  setSwitchView(mode: SwitchViewMode) {
    this.switchView = mode;
    store.set("switchView", mode === "caps-off" ? null : mode);
  }

  toggleNav() {
    this.navCollapsed = !this.navCollapsed;
    store.set("navCollapsed", this.navCollapsed ? "1" : null);
  }
}

export const app = new AppState();
