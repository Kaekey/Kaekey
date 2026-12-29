// Reactive switch catalog, custom switch library, PCB depth, and per-key switch label state.

import type { Driver } from "../drivers/base";
import {
  STANDARD_PCB_MM,
  buildSwitchCatalog,
  loadThirdPartySwitches,
  matchFirmwarePreset,
  type CatalogLoadStatus,
  type CatalogSwitch,
} from "../switch-catalog-core";
import type { KeyboardDefinition, KeyMap, KeySettings } from "../types";
import {
  prefsStore,
  purgeCustomSwitchLabels,
  readCustomSwitches,
  readPcbThickness,
  readSwitchLabels,
  writeCustomSwitches,
  writePcbThickness,
  writeSwitchLabels,
  type PrefsStore,
} from "./prefs-store";

export class SwitchCatalogState {
  customSwitches = $state<CatalogSwitch[]>([]);
  thirdPartySwitches = $state.raw<readonly CatalogSwitch[]>([]);
  catalogStatus = $state<CatalogLoadStatus>("idle");
  catalogError = $state<string | null>(null);
  keySwitchLabels = $state<Record<string, string>>({});
  /** Effective PCB / sensor depth in mm for the connected keyboard (adjusts magnetic flux matching). */
  pcbThicknessMm = $state(STANDARD_PCB_MM);

  private catalogPromise: Promise<readonly CatalogSwitch[]> | null = null;
  private readonly store: PrefsStore;

  constructor(store: PrefsStore = prefsStore) {
    this.store = store;
    this.customSwitches = readCustomSwitches(store);
  }

  /** Load the full 3rd-party switch database chunk on demand (cached after first load; retries after error). */
  async ensureCatalog(): Promise<readonly CatalogSwitch[]> {
    if (this.catalogStatus === "ready") return this.thirdPartySwitches;
    if (this.catalogPromise) return this.catalogPromise;
    this.catalogStatus = "loading";
    this.catalogError = null;
    this.catalogPromise = loadThirdPartySwitches().then(
      (list) => {
        this.thirdPartySwitches = list;
        this.catalogStatus = "ready";
        this.catalogPromise = null;
        return list;
      },
      (e) => {
        this.catalogError = e instanceof Error ? e.message : String(e);
        this.catalogStatus = "error";
        this.catalogPromise = null;
        throw e;
      },
    );
    return this.catalogPromise;
  }

  buildForDriver(driver: Driver | null) {
    return buildSwitchCatalog(driver?.switchTypes ?? [], this.customSwitches, this.thirdPartySwitches);
  }

  loadPcbThickness(def: KeyboardDefinition | null): void {
    this.pcbThicknessMm = readPcbThickness(this.store, def?.id);
  }

  setPcbThicknessMm(def: KeyboardDefinition | null, mm: number): void {
    this.pcbThicknessMm = writePcbThickness(this.store, def?.id, mm);
  }

  loadSwitchLabels(def: KeyboardDefinition | null, driver: Driver | null, activeProfile: number): void {
    if (!def) {
      this.keySwitchLabels = {};
      return;
    }
    const labels = readSwitchLabels(this.store, def.id, !!driver?.switchesGlobal, activeProfile);
    this.keySwitchLabels = labels;
    // If saved per-key labels reference 3rd-party catalog switches, load the catalog lazily.
    if (this.catalogStatus === "idle" && driver?.switchCatalog) {
      const known = new Set(this.buildForDriver(driver).allSwitches.map((s) => s.id));
      if (Object.values(labels).some((id) => !known.has(id))) {
        void this.ensureCatalog().catch(() => {});
      }
    }
  }

  saveSwitchLabels(
    def: KeyboardDefinition | null,
    driver: Driver | null,
    next: Record<string, string>,
    activeProfile: number,
    targetProfile = activeProfile,
  ): void {
    if (driver?.switchesGlobal || targetProfile === activeProfile) this.keySwitchLabels = next;
    if (!def) return;
    writeSwitchLabels(this.store, def.id, !!driver?.switchesGlobal, next, targetProfile);
  }

  cloneLocalSwitchLabels(
    def: KeyboardDefinition | null,
    driver: Driver | null,
    srcProfile: number,
    dstProfile: number,
    activeProfile: number,
  ): void {
    if (!def || driver?.switchesGlobal || srcProfile === dstProfile) return;
    const srcLabels = readSwitchLabels(this.store, def.id, false, srcProfile);
    this.saveSwitchLabels(def, driver, { ...srcLabels }, activeProfile, dstProfile);
  }

  addCustomSwitch(sw: Omit<CatalogSwitch, "id" | "origin">): CatalogSwitch {
    const entry: CatalogSwitch = {
      ...sw,
      id: `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      origin: "custom",
    };
    this.customSwitches = [...this.customSwitches, entry];
    writeCustomSwitches(this.store, this.customSwitches);
    return entry;
  }

  deleteCustomSwitch(
    id: string,
    def: KeyboardDefinition | null,
    driver: Driver | null,
    activeProfile: number,
    profileCount: number,
  ): void {
    this.customSwitches = this.customSwitches.filter((s) => s.id !== id);
    writeCustomSwitches(this.store, this.customSwitches);
    const cleaned = Object.fromEntries(Object.entries(this.keySwitchLabels).filter(([, v]) => v !== id));
    if (Object.keys(cleaned).length !== Object.keys(this.keySwitchLabels).length) {
      this.saveSwitchLabels(def, driver, cleaned, activeProfile);
    }
    if (def) purgeCustomSwitchLabels(this.store, def.id, id, profileCount);
  }

  switchForKey(
    keyId: string,
    settings: KeyMap<KeySettings> | null,
    driver: Driver | null,
    nativePresets: readonly CatalogSwitch[],
    allSwitches: readonly CatalogSwitch[],
  ): CatalogSwitch | null {
    const presetId = settings?.[keyId]?.switchType;
    if (presetId == null) return null;
    const labelId = driver?.switchCatalog ? this.keySwitchLabels[keyId] : undefined;
    if (labelId) {
      const found = allSwitches.find((s) => s.id === labelId);
      if (found) {
        const effPid = matchFirmwarePreset(found, found.nativePresetId, this.pcbThicknessMm, nativePresets).presetId;
        const nomPid = matchFirmwarePreset(found, found.nativePresetId, STANDARD_PCB_MM, nativePresets).presetId;
        if (effPid === presetId || nomPid === presetId) return found;
      }
    }
    return allSwitches.find((s) => s.nativePresetId === presetId) ?? null;
  }

  resetForDisconnect(): void {
    this.keySwitchLabels = {};
    this.pcbThicknessMm = STANDARD_PCB_MM;
  }
}
