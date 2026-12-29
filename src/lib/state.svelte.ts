// Global app state (Svelte 5 runes) coordinating connection, feature caches, telemetry,
// undo/redo history, and switch catalog preferences.

import { SvelteSet } from "svelte/reactivity";
import { DEFAULT_APPEARANCE, type AppearancePrefs } from "./appearance";
import { type Driver, FeatureNotImplemented } from "./drivers/base";
import type { Connection, DriverEntry, PairedDevice } from "./drivers/registry";
import type { SwitchViewMode } from "./key-meta";
import {
  ReconnectWindow,
  findUniquePairedHardware,
} from "./state/connection";
import {
  HistoryController,
  applyKeySettings,
  createRestoreKeys,
  type ApplyOptions,
  type HistoryEntry,
  type SaveStatus,
} from "./state/history";
import { KeycodeCatalogLoader } from "./state/keycodes";
import {
  mergeAppearancePrefs,
  prefsStore,
  readAppearancePrefs,
  readLocalProfileNames,
  readSwitchView,
  writeLocalProfileName,
  writeSwitchView,
} from "./state/prefs-store";
import { SwitchCatalogState } from "./state/switch-catalog.svelte";
import { TelemetryHub, type TelemetryFocus, type TelemetryListener } from "./state/telemetry";
import { matchFirmwarePreset, type CatalogSwitch } from "./switch-catalog-core";
import { toast } from "./toasts.svelte";
import type { AdvancedKey, Keycode, KeyboardDefinition, KeyMap, KeySettings, ProfileInfo, Rgb } from "./types";
import { plural } from "./util";

export type { ApplyOptions, HistoryEntry, SaveStatus } from "./state/history";
export type { TelemetryFocus, TelemetryListener } from "./state/telemetry";

export type Theme = "system" | "dark" | "light";
export type { SwitchViewMode };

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
  telemetryFocus = $state.raw<TelemetryFocus | null>(null);
  liveColors = $state<KeyMap<Rgb>>({});
  /** Passive real-time preview of the board's active saved lighting effect (never triggers painter save). */
  previewColors = $state.raw<KeyMap<Rgb>>({});
  peaks = $state<KeyMap<number>>({});
  selection = new SvelteSet<string>();
  /** Per-session UI choices that should survive page switches. */
  ui = $state({ split: false, color: "#3b82f6" });
  theme = $state<Theme>((prefsStore.get("theme") as Theme) ?? "system");
  effectiveTheme = $state<"dark" | "light">("dark");
  appearance = $state<AppearancePrefs>(readAppearancePrefs(prefsStore));
  switchView = $state<SwitchViewMode>(readSwitchView(prefsStore));
  navCollapsed = $state(prefsStore.get("navCollapsed") === "1");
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
  past = $state.raw<HistoryEntry[]>([]);
  future = $state.raw<HistoryEntry[]>([]);
  /** Bumped whenever keyboard state may have changed (undo, profile switch...); pages reload on it. */
  revision = $state(0);
  /** Connect to an already-granted keyboard on load / plug-in without opening the picker. */
  autoConnect = $state(prefsStore.get("autoConnect") !== "0");
  /** Stops the running live lighting effect (registered by the Lighting page while it's open). */
  liveStop: (() => Promise<void>) | null = null;
  /** Desktop app: closing the window keeps it running in the system tray. Off by default. */
  closeToTray = $state(prefsStore.get("closeToTray") === "1");
  save = $state.raw<SaveStatus>({ state: "idle", label: null, at: 0 });
  /** Keyboard writes still running (the page warns before closing while > 0). */
  writesInFlight = $state(0);

  readonly switchCatalog = new SwitchCatalogState(prefsStore);
  private readonly telemetryHub = new TelemetryHub();
  private readonly reconnect = new ReconnectWindow();
  private readonly history = new HistoryController({
    onChange: (snap) => {
      this.past = snap.past;
      this.future = snap.future;
      this.save = snap.save;
      this.writesInFlight = snap.writesInFlight;
    },
  });
  private readonly keycodeLoader = new KeycodeCatalogLoader((state) => {
    this.keycodes = state.keycodes;
    this.transparentCode = state.transparentCode;
  });

  private stopWatching: (() => void) | null = null;
  private autoConnectBusy = false;

  // ---- telemetry fan-out ------------------------------------------------------

  /** Subscribe synchronously to every incoming HID telemetry frame (never coalesced by animation frames). */
  onTelemetry(listener: TelemetryListener): () => void {
    return this.telemetryHub.subscribe(listener);
  }

  /** Deliver a newly received telemetry frame to synchronous listeners. */
  emitTelemetry(frame: KeyMap<number>, t: number, partial: boolean) {
    this.telemetryHub.emit(frame, t, partial);
  }

  // ---- switch catalog & PCB depth delegates -----------------------------------

  private readonly catalogView = $derived.by(() => this.switchCatalog.buildForDriver(this.driver));

  get customSwitches() { return this.switchCatalog.customSwitches; }
  get thirdPartySwitches() { return this.switchCatalog.thirdPartySwitches; }
  get catalogStatus() { return this.switchCatalog.catalogStatus; }
  get catalogError() { return this.switchCatalog.catalogError; }
  get keySwitchLabels() { return this.switchCatalog.keySwitchLabels; }
  get pcbThicknessMm() { return this.switchCatalog.pcbThicknessMm; }

  /** Load the full 3rd-party switch database chunk on demand (cached after first load; retries after error). */
  ensureSwitchCatalog(): Promise<readonly CatalogSwitch[]> {
    return this.switchCatalog.ensureCatalog();
  }

  /** Native firmware switch calibration presets for the connected keyboard (auto-resolved from `driver.switchTypes`). */
  get nativeSwitchPresets(): CatalogSwitch[] {
    return this.catalogView.nativePresets;
  }

  /** Switch catalogue for the connected keyboard: dynamic native firmware presets + 3rd-party & custom switches. */
  get allSwitches(): CatalogSwitch[] {
    const d = this.driver;
    if (d && !d.switchCatalog) return this.catalogView.nativePresets;
    return this.catalogView.allSwitches;
  }

  setPcbThicknessMm(mm: number) {
    this.switchCatalog.setPcbThicknessMm(this.def, mm);
  }

  loadSwitchLabels() {
    this.switchCatalog.loadSwitchLabels(this.def, this.driver, this.profiles?.active ?? 0);
  }

  /** Copy remembered 3rd-party/custom switch names when cloning one onboard profile onto another. */
  cloneLocalSwitchLabels(srcProfile: number, dstProfile: number) {
    this.switchCatalog.cloneLocalSwitchLabels(this.def, this.driver, srcProfile, dstProfile, this.profiles?.active ?? 0);
  }

  addCustomSwitch(sw: Omit<CatalogSwitch, "id" | "origin">): CatalogSwitch {
    return this.switchCatalog.addCustomSwitch(sw);
  }

  deleteCustomSwitch(id: string) {
    this.switchCatalog.deleteCustomSwitch(
      id,
      this.def,
      this.driver,
      this.profiles?.active ?? 0,
      this.profiles?.names.length ?? 0,
    );
  }

  /** Resolve the display switch for a key: remembers friendly 3rd-party/custom name only if it matches the key's real firmware preset ID. */
  switchForKey(keyId: string): CatalogSwitch | null {
    return this.switchCatalog.switchForKey(keyId, this.settings, this.driver, this.nativeSwitchPresets, this.allSwitches);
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
    const restore = createRestoreKeys(this.settings, keyIds);
    const label = sw.nativePresetId != null
      ? `${sw.name} on ${plural(keyIds.length, "key")}`
      : `${sw.name} → Preset #${match.presetId} on ${plural(keyIds.length, "key")}`;
    return this.apply(
      label,
      async (d) => {
        await d.setSwitchType(keyIds, match.presetId);
        this.switchCatalog.saveSwitchLabels(this.def, this.driver, nextLabels, this.profiles?.active ?? 0);
      },
      {
        keys: keyIds,
        undo: async (d) => {
          await restore(d);
          this.switchCatalog.saveSwitchLabels(this.def, this.driver, prevLabels, this.profiles?.active ?? 0);
        },
      },
    );
  }

  // ---- connection & device lifecycle ------------------------------------------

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
    const [driverId, defId] = (prefsStore.get("device") ?? "").split(":");
    const entry = entries.find((d) => d.id === driverId);
    const def = this.defs.find((d) => d.id === defId);
    if (!entry || !def || !entry.supported()) return false;
    if (entry.demo) { await this.connectDemo(entry, def, { quiet: true }); return this.driver !== null; }
    if (!this.autoConnect) return false;
    const paired = (await entry.paired?.(this.defs))?.find((p) => p.def.id === def.id);
    if (!paired || this.driver || this.connecting) return false;
    await this.connectPaired(entry, paired, { quiet: true });
    return this.driver !== null;
  }

  setAutoConnect(on: boolean) {
    this.autoConnect = on;
    prefsStore.set("autoConnect", on ? null : "0");
  }

  setCloseToTray(on: boolean) {
    this.closeToTray = on;
    prefsStore.set("closeToTray", on ? "1" : null);
  }

  /**
   * Connect without a click when it's unambiguous: first the last-used device, otherwise the
   * only already-granted WebHID keyboard. `boot` runs on page load and honours a manual
   * Disconnect; `plug` runs when a granted keyboard is plugged in (plugging in is intent enough).
   */
  async autoConnectPaired(entries: DriverEntry[], { reason = "boot" }: { reason?: "boot" | "plug" } = {}) {
    if (this.driver || this.connecting || this.autoConnectBusy) return;
    if (this.reconnect.isActive()) return; // lost() is already waiting for this re-enumeration
    this.autoConnectBusy = true;
    try {
      const restored = await this.restoreLastDevice(entries).catch(() => false);
      if (this.driver || this.connecting) {
        if (restored && reason === "plug") toast(`Keyboard reconnected: ${this.def?.name}`, "ok");
        return;
      }
      if (!this.autoConnect || (reason === "boot" && prefsStore.get("manualDisconnect") === "1")) return;
      const candidate = await findUniquePairedHardware(entries, this.defs);
      if (!candidate || this.driver || this.connecting) return;
      await this.connectPaired(candidate.entry, candidate.device, { quiet: true });
      if (this.driver) toast(`Connected automatically: ${candidate.device.label}`, "ok");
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
      this.history.clearHistory();
      this.refreshInfo();
      await this.loadSettings();
      await Promise.all([this.loadProfiles(), this.loadKeycodes(), this.loadAdvanced()]);
      this.loadSwitchLabels();
      this.switchCatalog.loadPcbThickness(this.def);
      this.refreshInfo();
      prefsStore.set("device", `${entry.id}:${c.def.id}`);
      prefsStore.set("manualDisconnect", null);
      if (!quiet) toast(`Connected: ${c.def.name} (${entry.label})`, "ok");
    } catch (e) {
      // NotFoundError: the user closed the device picker without choosing.
      if ((e as Error).name !== "NotFoundError") toast(`Couldn't connect: ${(e as Error).message}`, "error");
    } finally {
      this.connecting = false;
    }
  }

  private async lost(entry: DriverEntry, def: KeyboardDefinition) {
    const expected = this.reconnect.isActive();
    toast(expected ? "Keyboard is restarting its USB connection…" : "Keyboard disconnected", expected ? "info" : "error");
    await this.disconnect({ quiet: true, forget: false });
    // After a polling-rate change the keyboard re-enumerates: wait for it to come back.
    while (expected && this.reconnect.isActive() && !this.driver) {
      await new Promise((r) => setTimeout(r, 500));
      const device = (await entry.paired?.(this.defs).catch(() => []))?.find((p) => p.def.id === def.id);
      if (device) {
        await this.connectPaired(entry, device, { quiet: true });
        if (this.driver) toast("Keyboard reconnected", "ok");
      }
    }
    this.reconnect.clear();
  }

  /** Call before a change that makes the keyboard re-enumerate (e.g. polling rate). */
  expectReconnect() { this.reconnect.expect(); }

  async disconnect({ quiet = false, forget = true } = {}) {
    this.copiedKey = null;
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
    this.keycodeLoader.clear();
    this.switchCatalog.resetForDisconnect();
    this.history.resetForDisconnect();
    this.selection.clear();
    if (forget) prefsStore.set("device", null);
    if (forget && !quiet) prefsStore.set("manualDisconnect", "1");
    if (!quiet) toast("Disconnected");
  }

  // ---- feature caches: profiles, keycodes, settings, advanced -----------------

  setLocalProfileName(index: number, name: string) {
    if (!this.def || !this.profiles) return;
    this.profiles.names[index] = writeLocalProfileName(prefsStore, this.def.id, index, name);
  }

  async loadProfiles() {
    this.profiles = null;
    if (!this.driver?.has("profiles")) return;
    try {
      const p = await this.driver.getProfiles();
      if (!this.driver.canRenameProfiles) {
        const local = readLocalProfileNames(prefsStore, this.def?.id);
        p.names = p.names.map((n, i) => n || local[i] || "");
      }
      this.profiles = p;
    } catch (e) {
      toast(`Couldn't read profiles: ${(e as Error).message}`, "error");
    }
  }

  async loadKeycodes() {
    const res = await this.keycodeLoader.load(this.driver?.keycodeSet, { baseUrl: import.meta.env.BASE_URL });
    if (!res.stale && res.error) {
      toast(`Couldn't load key names: ${res.error.message}`, "error");
    }
  }

  keycodeName(code: number) {
    const exact = this.keycodes.find((k) => k.code === code)?.name;
    if (exact) return exact;
    const formatted = this.driver?.keycodeCodec?.formatKeycode(code, (base) =>
      this.keycodes.find((k) => k.code === base)?.name ?? `0x${base.toString(16).toUpperCase().padStart(2, "0")}`,
    );
    if (formatted) return formatted;
    return `0x${code.toString(16).toUpperCase().padStart(4, "0")}`;
  }

  async switchProfile(index: number) {
    if (!this.driver || this.profiles?.active === index) return;
    const label = `Switched to ${this.profileName(index)}`;
    this.history.beginWrite(label);
    let ended = false;
    try {
      await this.driver.setActiveProfile(index);
      ended = true;
      this.history.endWrite(label);
      this.liveColors = {};
      this.previewColors = {};
      this.history.clearHistory();
      await this.loadSettings();
      await Promise.all([this.loadProfiles(), this.loadAdvanced()]);
      this.loadSwitchLabels();
      this.refreshInfo();
      this.revision++;
      toast(label, "ok", 1600);
    } catch (e) {
      if (!ended) this.history.endWrite(label, { error: e, retry: () => this.switchProfile(index) });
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
    const restore = createRestoreKeys(this.settings, keys);
    await this.apply(
      `Pasted ${src} settings to ${plural(keys.length, "key")}`,
      async (d) => {
        await applyKeySettings(d, keys, s);
        if (hasSwitchCopy) {
          this.switchCatalog.saveSwitchLabels(this.def, this.driver, nextLabels, this.profiles?.active ?? 0);
        }
      },
      {
        keys,
        undo: async (d) => {
          await restore(d);
          if (hasSwitchCopy) {
            this.switchCatalog.saveSwitchLabels(this.def, this.driver, prevLabels, this.profiles?.active ?? 0);
          }
        },
      },
    );
  }

  // ---- tracked writes & undo/redo ---------------------------------------------

  /** Run a driver change, then refresh settings. Shows a toast either way. Returns success. */
  async apply(label: string | null, fn: (driver: Driver) => Promise<unknown>, opts: ApplyOptions = {}): Promise<boolean> {
    const { reload = true, undo, keys, local = false } = opts;
    if (!this.driver) return false;
    const inverse = undo ?? (keys ? createRestoreKeys(this.settings, keys) : undefined);
    if (!local) this.history.beginWrite(label);
    let ended = local;
    try {
      await fn(this.driver);
      if (!ended) { ended = true; this.history.endWrite(label); }
      if (reload) await this.loadSettings({ keepOnError: true });
      this.refreshInfo();
      if (inverse) this.history.record({ label: label ?? "change", undo: inverse, redo: fn, local });
      if (label) toast(label, "ok", 1600);
      return true;
    } catch (e) {
      const ni = e instanceof FeatureNotImplemented;
      if (!ended) {
        if (ni) this.history.endWrite(label, { skipped: true });
        else this.history.endWrite(label, { error: e, retry: () => this.apply(label, fn, opts) });
      }
      toast(ni ? (e as Error).message : `Failed: ${(e as Error).message}`, ni ? "info" : "error");
      return false;
    }
  }

  dismissSaveError() { this.history.dismissSaveError(); }

  /** Track a direct multi-step write (e.g. profile clone or backup import) in the header save indicator. */
  trackWrite<T>(label: string, fn: () => Promise<T>, retry?: () => Promise<unknown>): Promise<T> {
    return this.history.trackWrite(label, fn, retry);
  }

  async undo() { await this.step("undo"); }
  async redo() { await this.step("redo"); }

  private async step(dir: "undo" | "redo") {
    const entry = this.history.peek(dir);
    if (!this.driver || !entry) return;
    const label = `${dir === "undo" ? "Undid" : "Redid"}: ${entry.label}`;
    if (!entry.local) this.history.beginWrite(label);
    let ended = !!entry.local;
    try {
      await entry[dir](this.driver);
      if (!ended) { ended = true; this.history.endWrite(label); }
      this.history.commitStep(dir);
      await Promise.all([this.loadSettings(), this.loadAdvanced()]);
      this.refreshInfo();
      this.revision++;
      toast(label, "ok", 1600);
    } catch (e) {
      if (!ended) this.history.endWrite(label, { error: e, retry: () => this.step(dir) });
      toast(`Couldn't ${dir}: ${(e as Error).message}`, "error");
    }
  }

  // ---- selection & UI preferences ---------------------------------------------

  selectAll() { for (const k of this.def?.layout.flat() ?? []) this.selection.add(k.id); }

  keyName(id: string) {
    const k = this.def?.layout.flat().find((k) => k.id === id);
    return k?.name ?? k?.label ?? id;
  }

  setTheme(t: Theme) {
    this.theme = t;
    prefsStore.set("theme", t === "system" ? null : t);
  }

  setAppearance(patch: Partial<AppearancePrefs>) {
    const next = mergeAppearancePrefs(this.appearance, patch);
    this.appearance = next;
    prefsStore.set("appearance", JSON.stringify(next));
  }

  resetAppearance() {
    this.appearance = { ...DEFAULT_APPEARANCE };
    prefsStore.set("appearance", null);
  }

  setSwitchView(mode: SwitchViewMode) {
    this.switchView = mode;
    writeSwitchView(prefsStore, mode);
  }

  toggleNav() {
    this.navCollapsed = !this.navCollapsed;
    prefsStore.set("navCollapsed", this.navCollapsed ? "1" : null);
  }
}

export const app = new AppState();
