// Global app state (Svelte 5 runes) and the actions that change it.

import { SvelteSet } from "svelte/reactivity";
import { type Driver, FeatureNotImplemented } from "./drivers/base";
import type { Connection, DriverEntry, PairedDevice } from "./drivers/registry";
import { formatEpomakerKeycode } from "./epomaker-macro";
import { BUILTIN_SWITCH_CATALOG, matchFirmwarePreset, type CatalogSwitch } from "./switch-catalog";
import { toast } from "./toasts.svelte";
import type { AdvancedKey, Keycode, KeyboardDefinition, KeyMap, KeySettings, ProfileInfo, Rgb } from "./types";
import { plural } from "./util";

/** One undoable change. Both directions run against the current driver. */
interface HistoryEntry {
  label: string;
  undo: (d: Driver) => Promise<unknown>;
  redo: (d: Driver) => Promise<unknown>;
}

interface ApplyOptions {
  reload?: boolean;
  /** Makes the change undoable: how to put things back. */
  undo?: (d: Driver) => Promise<unknown>;
  /** Shortcut for per-key performance changes: undo restores these keys' current settings. */
  keys?: string[];
}

const HISTORY_LIMIT = 50;
const RECONNECT_MS = 10_000;

export type Theme = "system" | "dark" | "light";

const store = {
  get: (k: string) => { try { return localStorage.getItem(`viber.${k}`); } catch { return null; } },
  set: (k: string, v: string | null) => {
    try { v == null ? localStorage.removeItem(`viber.${k}`) : localStorage.setItem(`viber.${k}`, v); } catch { /* storage blocked */ }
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
  liveColors = $state<KeyMap<Rgb>>({});
  peaks = $state<KeyMap<number>>({});
  selection = new SvelteSet<string>();
  /** Per-session UI choices that should survive page switches. */
  ui = $state({ split: false, color: "#7c5cff" });
  theme = $state<Theme>((store.get("theme") as Theme) ?? "system");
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
  copiedKey = $state<{ sourceLabel: string; settings: KeySettings } | null>(null);
  deviceInfo = $state<Record<string, string>>({});
  customSwitches = $state<CatalogSwitch[]>(AppState.readCustomSwitches());
  keySwitchLabels = $state<Record<string, string>>({});
  past = $state.raw<HistoryEntry[]>([]);
  future = $state.raw<HistoryEntry[]>([]);
  /** Bumped whenever keyboard state may have changed (undo, profile switch...); pages reload on it. */
  revision = $state(0);
  private stopWatching: (() => void) | null = null;
  private reconnectUntil = 0;

  private static readCustomSwitches(): CatalogSwitch[] {
    try {
      const raw = store.get("customSwitches");
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  /** Switch catalogue for the connected keyboard: the RY5088 catalogue (with custom switches), or the
   *  keyboard's own switch list for drivers without one. */
  get allSwitches(): CatalogSwitch[] {
    const d = this.driver;
    if (d && !d.switchCatalog) {
      return d.switchTypes.map((s) => ({
        id: `${d.keycodeSet ?? "kb"}-switch-${s.id}`, name: s.name, brand: "", origin: "native" as const,
        nativePresetId: s.id, color: s.color ?? "#9aa1b2", travelMm: parseFloat(s.travel ?? "") || 0,
        initFluxGs: 0, bottomFluxGs: 0, sound: "thocky" as const, polarity: "N-down" as const,
      }));
    }
    return [...BUILTIN_SWITCH_CATALOG, ...this.customSwitches];
  }

  get connected() { return this.driver !== null; }
  get keyCount() { return this.def?.layout.flat().length ?? 0; }
  /** Settings of the first selected key; controls show these values. */
  get firstSelected(): KeySettings | null {
    const [id] = this.selection;
    return id ? this.settings?.[id] ?? null : null;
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
  async restoreLastDevice(entries: DriverEntry[]) {
    const [driverId, defId] = (store.get("device") ?? "").split(":");
    const entry = entries.find((d) => d.id === driverId);
    const def = this.defs.find((d) => d.id === defId);
    if (!entry || !def || !entry.supported()) return;
    if (entry.demo) return this.connectDemo(entry, def, { quiet: true });
    const paired = (await entry.paired?.(this.defs))?.find((p) => p.def.id === def.id);
    if (paired) await this.connectPaired(entry, paired, { quiet: true });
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
      this.peaks = {};
      this.def = c.def;
      this.driver = c.driver;
      this.driverEntry = entry;
      this.stopWatching = c.watchLost?.(() => this.lost(entry, c.def)) ?? null;
      this.past = [];
      this.future = [];
      this.refreshInfo();
      this.loadSwitchLabels();
      await this.loadSettings();
      await Promise.all([this.loadProfiles(), this.loadKeycodes(), this.loadAdvanced()]);
      this.refreshInfo();
      store.set("device", `${entry.id}:${c.def.id}`);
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
    try {
      await this.driver.setActiveProfile(index);
      this.liveColors = {};
      this.past = [];
      this.future = [];
      await this.loadSettings();
      await Promise.all([this.loadProfiles(), this.loadAdvanced()]);
      this.refreshInfo();
      this.revision++;
      toast(`Switched to ${this.profileName(index)}`, "ok", 1600);
    } catch (e) {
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
    this.profiles = null;
    this.remap.map = null;
    this.advanced = [];
    this.deviceInfo = {};
    this.keySwitchLabels = {};
    this.past = [];
    this.future = [];
    this.selection.clear();
    if (forget) store.set("device", null);
    if (!quiet) toast("Disconnected");
  }

  private loadSwitchLabels() {
    if (!this.def) { this.keySwitchLabels = {}; return; }
    try {
      const raw = store.get(`switchLabels.${this.def.id}`);
      const parsed = raw ? JSON.parse(raw) : {};
      this.keySwitchLabels = parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      this.keySwitchLabels = {};
    }
  }

  private saveSwitchLabels(next: Record<string, string>) {
    this.keySwitchLabels = next;
    if (!this.def) return;
    store.set(`switchLabels.${this.def.id}`, Object.keys(next).length ? JSON.stringify(next) : null);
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
  }

  /** Resolve the display switch for a key: remembers friendly 3rd-party/custom name only if it matches the key's real firmware preset ID. */
  switchForKey(keyId: string): CatalogSwitch | null {
    const presetId = this.settings?.[keyId]?.switchType;
    if (presetId == null) return null;
    const labelId = this.driver?.switchCatalog ? this.keySwitchLabels[keyId] : undefined;
    if (labelId) {
      const found = this.allSwitches.find((s) => s.id === labelId);
      if (found && matchFirmwarePreset(found, found.nativePresetId).presetId === presetId) return found;
    }
    return this.allSwitches.find((s) => s.nativePresetId === presetId) ?? null;
  }

  async assignCatalogSwitch(keyIds: string[], sw: CatalogSwitch) {
    if (!keyIds.length) return false;
    const match = matchFirmwarePreset(sw, sw.nativePresetId);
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
    this.copiedKey = { sourceLabel: label, settings: { ...s } };
    toast(`Copied settings from ${label}`, "ok", 1600);
  }

  async pasteToSelectedKeys() {
    if (!this.copiedKey || !this.driver) return;
    const keys = [...this.selection];
    if (!keys.length) return;
    const s = { ...this.copiedKey.settings };
    const src = this.copiedKey.sourceLabel;
    await this.apply(
      `Pasted ${src} settings to ${plural(keys.length, "key")}`,
      async (d) => {
        if (d.has("actuation")) await d.setActuation(keys, s.actuation);
        if (d.has("deadzones") && (s.topDeadzone != null || s.bottomDeadzone != null || s.release != null)) {
          await d.setDeadzones(keys, { top: s.topDeadzone, bottom: s.bottomDeadzone, release: s.release });
        }
        if (d.switchTypes.length > 0 && s.switchType != null) {
          await d.setSwitchType(keys, s.switchType);
        }
        if (d.has("rapid_trigger")) {
          await d.setRapidTrigger(keys, s.rt ? { enabled: true, press: s.rtPress, release: s.rtRelease } : { enabled: false });
        }
      },
      { keys },
    );
  }

  /** Run a driver change, then refresh settings. Shows a toast either way. Returns success. */
  async apply(label: string | null, fn: (driver: Driver) => Promise<unknown>, { reload = true, undo, keys }: ApplyOptions = {}) {
    if (!this.driver) return false;
    const inverse = undo ?? (keys ? this.restoreKeys(keys) : undefined);
    try {
      await fn(this.driver);
      if (reload) await this.loadSettings({ keepOnError: true });
      this.refreshInfo();
      if (inverse) {
        this.past = [...this.past.slice(-HISTORY_LIMIT + 1), { label: label ?? "change", undo: inverse, redo: fn }];
        this.future = [];
      }
      if (label) toast(label, "ok", 1600);
      return true;
    } catch (e) {
      const ni = e instanceof FeatureNotImplemented;
      toast(ni ? (e as Error).message : `Failed: ${(e as Error).message}`, ni ? "info" : "error");
      return false;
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
    try {
      await entry[dir](this.driver);
      if (dir === "undo") { this.past = this.past.slice(0, -1); this.future = [...this.future, entry]; }
      else { this.future = this.future.slice(0, -1); this.past = [...this.past, entry]; }
      await Promise.all([this.loadSettings(), this.loadAdvanced()]);
      this.refreshInfo();
      this.revision++;
      toast(`${dir === "undo" ? "Undid" : "Redid"}: ${entry.label}`, "ok", 1600);
    } catch (e) {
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

  toggleNav() {
    this.navCollapsed = !this.navCollapsed;
    store.set("navCollapsed", this.navCollapsed ? "1" : null);
  }
}

export const app = new AppState();
