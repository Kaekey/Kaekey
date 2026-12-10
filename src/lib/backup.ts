// Full keyboard configuration backup / export / import (JSON).
// Works across drivers (Epomaker, AULA, Demo) by checking driver.capabilities.
// Framework-free and Node-compatible.

import type { Driver } from "./drivers/base.ts";
import type {
  AdvancedKey,
  DeviceSettings,
  KeyMap,
  KeySettings,
  LightingSettings,
  MacroSlot,
  Rgb,
  SideLightingSettings,
} from "./types.ts";

export const BACKUP_FORMAT = "kaekey-backup" as const;
/** Format tag of backups exported before the rename to Kaekey; still accepted on import. */
const LEGACY_BACKUP_FORMAT = "viber-backup";
export const BACKUP_VERSION = 1;

export interface KaekeyBackup {
  format: typeof BACKUP_FORMAT;
  version: number;
  exportedAt: string;
  keyboardId: string;
  keyboardName: string;
  driver: string;
  profile?: number;
  keys?: KeyMap<KeySettings>;
  lighting?: Partial<LightingSettings>;
  keyColors?: KeyMap<Rgb>;
  keyColorSlots?: KeyMap<Rgb>[];
  sideLighting?: SideLightingSettings;
  keymaps?: Record<number, KeyMap<number>>;
  advancedKeys?: AdvancedKey[];
  macros?: MacroSlot[];
  device?: DeviceSettings;
}

export interface ImportResult {
  warnings: string[];
  reconnects: boolean;
}

export interface ExportOptions {
  includeMacros?: boolean;
  includeDevice?: boolean;
  perProfileOnly?: boolean;
}

export async function exportBackup(
  driver: Driver,
  onProgress?: (step: string) => void,
  options: ExportOptions = {},
): Promise<KaekeyBackup> {
  const { includeMacros = true, includeDevice = true, perProfileOnly = false } = options;
  const backup: KaekeyBackup = {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    keyboardId: driver.definition.id,
    keyboardName: driver.definition.name,
    driver: driver.definition.driver,
  };

  if (driver.has("profiles")) {
    onProgress?.("Reading active profile…");
    backup.profile = (await driver.getProfiles()).active;
  }

  if (driver.has("actuation") || driver.has("rapid_trigger") || driver.has("deadzones")) {
    onProgress?.("Reading actuation & rapid trigger…");
    const rawKeys = await driver.getKeySettings();
    if (perProfileOnly && driver.switchesGlobal) {
      backup.keys = Object.fromEntries(
        Object.entries(rawKeys).map(([id, s]) => {
          const { switchType: _omitSw, ...rest } = s;
          return [id, rest];
        }),
      );
    } else {
      backup.keys = rawKeys;
    }
  }

  if (driver.has("rgb_effects")) {
    onProgress?.("Reading lighting & per-key colours…");
    const lightInfo = await driver.getLighting();
    if (includeDevice) {
      backup.lighting = lightInfo.settings;
    } else {
      // Sleep timer is global on keyboards like Epomaker; omit it when skipping global device settings.
      const { sleepMinutes: _omitSleep, ...profileLight } = lightInfo.settings;
      backup.lighting = profileLight;
    }
    const slotCount = Math.max(1, lightInfo.customSlots ?? 1);
    backup.keyColors = await driver.getKeyColors(0);
    if (slotCount > 1) {
      const slots: KeyMap<Rgb>[] = [backup.keyColors];
      for (let s = 1; s < slotCount; s++) slots.push(await driver.getKeyColors(s));
      backup.keyColorSlots = slots;
    }
  }

  if (driver.has("rgb_side")) {
    onProgress?.("Reading light bar settings…");
    backup.sideLighting = (await driver.getSideLighting()).settings;
  }

  if (driver.has("remap")) {
    onProgress?.("Reading keymaps…");
    const layerCount = perProfileOnly ? (driver.profileLayers ?? driver.layers) : driver.layers;
    const keymaps: Record<number, KeyMap<number>> = {};
    for (let layer = 0; layer < layerCount; layer++) {
      keymaps[layer] = await driver.getKeymap(layer);
    }
    backup.keymaps = keymaps;
  }

  if (driver.has("advanced_keys")) {
    onProgress?.("Reading advanced keys…");
    backup.advancedKeys = await driver.getAdvancedKeys();
  }

  if (includeMacros && driver.has("macros")) {
    onProgress?.("Reading onboard macros…");
    backup.macros = (await driver.getMacros()).slots;
  }

  if (includeDevice && (driver.has("polling_rate") || driver.has("os_mode"))) {
    onProgress?.("Reading device settings…");
    const dev = await driver.getDeviceSettings();
    const { pollingRates: _omit, ...rest } = dev;
    backup.device = rest;
  }

  return backup;
}

/** Duplicate all per-profile settings (actuation, RT, deadzones, keymaps, advanced keys, lighting,
 *  and per-profile switches on boards where switches aren't board-global) from `sourceProfile` into
 *  `targetProfile` without rewriting global switch tables, macros, Fn layers, sleep timers, or
 *  polling rate. */
export async function cloneProfile(
  driver: Driver,
  sourceProfile: number,
  targetProfile: number,
  onProgress?: (step: string) => void,
): Promise<ImportResult> {
  if (!driver.has("profiles")) throw new Error("This keyboard does not support multiple profiles");
  if (sourceProfile === targetProfile) throw new Error("Choose two different profiles to clone");
  const cur = (await driver.getProfiles()).active;
  if (cur !== sourceProfile) {
    onProgress?.(`Switching to Profile ${sourceProfile + 1}…`);
    await driver.setActiveProfile(sourceProfile);
  }
  const snapshot = await exportBackup(driver, onProgress, {
    includeMacros: false,
    includeDevice: false,
    perProfileOnly: true,
  });
  onProgress?.(`Switching to Profile ${targetProfile + 1}…`);
  await driver.setActiveProfile(targetProfile);
  return importBackup(driver, snapshot, onProgress);
}

export function validateBackup(raw: unknown): KaekeyBackup {
  if (!raw || typeof raw !== "object") throw new Error("Backup file is not a JSON object");
  const obj = raw as Record<string, unknown>;
  if (obj.format !== BACKUP_FORMAT && obj.format !== LEGACY_BACKUP_FORMAT) {
    throw new Error(`Unsupported backup format (expected "${BACKUP_FORMAT}")`);
  }
  if (typeof obj.version !== "number" || obj.version > BACKUP_VERSION) {
    throw new Error(`Unsupported backup version: ${String(obj.version)}`);
  }
  if (typeof obj.keyboardId !== "string" || !obj.keyboardId) {
    throw new Error("Backup file is missing keyboardId");
  }
  return { ...obj, format: BACKUP_FORMAT } as unknown as KaekeyBackup;
}

export async function importBackup(
  driver: Driver,
  backup: KaekeyBackup,
  onProgress?: (step: string) => void,
): Promise<ImportResult> {
  const warnings: string[] = [];
  let reconnects = false;
  const validKeys = new Set(driver.keyIds);

  if (backup.keyboardId !== driver.definition.id) {
    warnings.push(
      `Backup was exported from "${backup.keyboardName || backup.keyboardId}", current keyboard is "${driver.definition.name}". Only matching keys were restored.`,
    );
  }
  // Keymaps, advanced keys, macros, lighting effects and switch presets are stored as each driver's
  // own codes; from another driver they would mean different keys and effects. Travel settings (mm),
  // key colours, polling rate and OS mode carry over.
  const sameDriver = !backup.driver || backup.driver === driver.definition.driver;
  if (!sameDriver) {
    warnings.push(
      `Backup was made with the "${backup.driver}" driver; this keyboard uses "${driver.definition.driver}". `
      + "Restored travel settings, key colours, polling rate and OS mode only (keymaps, advanced keys, macros, lighting effects and switch types were skipped).",
    );
  }

  // 1. Key actuation, deadzones & rapid trigger (grouped by value to minimise USB writes)
  if (backup.keys && (driver.has("actuation") || driver.has("rapid_trigger") || driver.has("deadzones"))) {
    const entries = Object.entries(backup.keys).filter(([id]) => validKeys.has(id));

    if (driver.has("actuation")) {
      onProgress?.("Restoring actuation points…");
      const byAct = new Map<number, string[]>();
      for (const [id, s] of entries) {
        if (typeof s.actuation !== "number") continue;
        const list = byAct.get(s.actuation) ?? [];
        list.push(id);
        byAct.set(s.actuation, list);
      }
      for (const [mm, ids] of byAct) await driver.setActuation(ids, mm);
    }

    if (driver.has("deadzones")) {
      onProgress?.("Restoring deadzones & release travel…");
      const byDz = new Map<string, { ids: string[]; top?: number; bottom?: number; release?: number }>();
      for (const [id, s] of entries) {
        const top = typeof s.topDeadzone === "number" ? s.topDeadzone : undefined;
        const bottom = typeof s.bottomDeadzone === "number" ? s.bottomDeadzone : undefined;
        // Always restore release when present so an old custom release point on the target is overwritten.
        const release = typeof s.release === "number" ? s.release : undefined;
        if (top == null && bottom == null && release == null) continue;
        const k = `${top ?? ""}|${bottom ?? ""}|${release ?? ""}`;
        const g = byDz.get(k) ?? { ids: [], top, bottom, release };
        g.ids.push(id);
        byDz.set(k, g);
      }
      for (const g of byDz.values()) {
        await driver.setDeadzones(g.ids, { top: g.top, bottom: g.bottom, release: g.release });
      }
    }

    if (sameDriver && driver.switchTypes.length > 0) {
      const bySw = new Map<number, string[]>();
      for (const [id, s] of entries) {
        if (typeof s.switchType !== "number") continue;
        const list = bySw.get(s.switchType) ?? [];
        list.push(id);
        bySw.set(s.switchType, list);
      }
      if (bySw.size > 0) {
        onProgress?.("Restoring per-key switch profiles…");
        for (const [swId, ids] of bySw) await driver.setSwitchType(ids, swId);
      }
    }

    if (driver.has("rapid_trigger")) {
      onProgress?.("Restoring rapid trigger…");
      const byRt = new Map<string, { ids: string[]; enabled: boolean; press: number; release: number }>();
      for (const [id, s] of entries) {
        const enabled = !!s.rt;
        const press = typeof s.rtPress === "number" ? s.rtPress : 0.2;
        const release = typeof s.rtRelease === "number" ? s.rtRelease : 0.2;
        const k = `${enabled ? 1 : 0}|${press}|${release}`;
        const g = byRt.get(k) ?? { ids: [], enabled, press, release };
        g.ids.push(id);
        byRt.set(k, g);
      }
      for (const g of byRt.values()) {
        await driver.setRapidTrigger(g.ids, { enabled: g.enabled, press: g.press, release: g.release });
      }
    }
  }

  // 2. Onboard macros (restore before keymaps so macro bindings point at populated slots)
  if (sameDriver && backup.macros && driver.has("macros")) {
    onProgress?.("Restoring onboard macros…");
    const existing = await driver.getMacros();
    const bySlot = new Map(backup.macros.map((m) => [m.slot, m]));
    for (let s = 0; s < existing.count; s++) {
      const m = bySlot.get(s);
      if (m && m.events.length > 0) {
        await driver.setMacro(s, m.events, m.repeat);
      } else if ((existing.slots[s]?.events.length ?? 0) > 0) {
        await driver.clearMacro(s);
      }
    }
  }

  // 3. Clear the current advanced keys first: on some keyboards (Epomaker) clearing one resets the
  //    key's base-layer action, which would otherwise undo the keymap restored next.
  const restoreAdvanced = sameDriver && !!backup.advancedKeys && driver.has("advanced_keys");
  if (restoreAdvanced) {
    onProgress?.("Clearing advanced keys…");
    const existing = await driver.getAdvancedKeys();
    for (const item of existing) await driver.clearAdvancedKey(item.key);
  }

  // 4. Keymaps
  if (sameDriver && backup.keymaps && driver.has("remap")) {
    onProgress?.("Restoring keymaps…");
    for (let layer = 0; layer < driver.layers; layer++) {
      const map = backup.keymaps[layer];
      if (!map) continue;
      const filtered: KeyMap<number> = {};
      for (const [id, code] of Object.entries(map)) {
        if (validKeys.has(id) && typeof code === "number") filtered[id] = code;
      }
      if (Object.keys(filtered).length) await driver.setKeymap(layer, filtered);
    }
  }

  // 5. Advanced keys (after keymaps: they write the layers they need)
  if (restoreAdvanced) {
    onProgress?.("Restoring advanced keys…");
    for (const item of backup.advancedKeys!) {
      if (item.type === "unknown" || item.type === "macro") continue;
      if (!validKeys.has(item.key)) continue;
      if ("other" in item && !validKeys.has(item.other)) continue;
      if (driver.advancedKeyTypes && !driver.advancedKeyTypes.has(item.type)) {
        warnings.push(`Skipped unsupported advanced key type "${item.type}" on ${item.key}.`);
        continue;
      }
      await driver.setAdvancedKey(item);
    }
  }

  // 6. Lighting & per-key colours
  if (driver.has("rgb_effects")) {
    const filterRgbMap = (src: KeyMap<Rgb>) => {
      const filtered: KeyMap<Rgb> = {};
      for (const [id, rgb] of Object.entries(src)) {
        if (validKeys.has(id) && Array.isArray(rgb) && rgb.length === 3) {
          filtered[id] = [rgb[0], rgb[1], rgb[2]];
        }
      }
      return filtered;
    };
    if (Array.isArray(backup.keyColorSlots) && backup.keyColorSlots.length > 0) {
      onProgress?.("Restoring per-key colour slots…");
      const maxSlots = Math.max(1, (await driver.getLighting()).customSlots ?? 1);
      const count = Math.min(maxSlots, backup.keyColorSlots.length);
      for (let s = 0; s < count; s++) {
        const filtered = filterRgbMap(backup.keyColorSlots[s] ?? {});
        if (Object.keys(filtered).length) await driver.setKeyColors(filtered, s);
      }
    } else if (backup.keyColors) {
      onProgress?.("Restoring per-key colours…");
      const filtered = filterRgbMap(backup.keyColors);
      if (Object.keys(filtered).length) await driver.setKeyColors(filtered, 0);
    }
    if (sameDriver && backup.lighting) {
      onProgress?.("Restoring lighting…");
      await driver.setLighting(backup.lighting);
    }
  }

  if (sameDriver && backup.sideLighting && driver.has("rgb_side")) {
    onProgress?.("Restoring light bar settings…");
    await driver.setSideLighting(backup.sideLighting);
  }

  // 7. Device settings (polling rate last since changing it may trigger USB reconnect)
  if (backup.device && (driver.has("polling_rate") || driver.has("os_mode"))) {
    onProgress?.("Restoring device settings…");
    const hasPerKeySwitches = driver.switchTypes.length > 0
      && !!backup.keys
      && Object.values(backup.keys).some((s) => typeof s.switchType === "number");
    const { pollingRate, pollingRates: _omit, switchType, ...rest } = backup.device;
    const immediate: DeviceSettings = !sameDriver
      ? { osMode: rest.osMode }
      : hasPerKeySwitches ? rest : { ...rest, ...(switchType !== undefined ? { switchType } : {}) };
    if (Object.values(immediate).some((v) => v !== undefined)) {
      const r = await driver.setDeviceSettings(immediate);
      if (r?.reconnects) reconnects = true;
    }
    if (pollingRate != null && driver.has("polling_rate")) {
      const current = await driver.getDeviceSettings();
      if (current.pollingRate !== pollingRate) {
        const r = await driver.setDeviceSettings({ pollingRate });
        if (r?.reconnects) reconnects = true;
      }
    }
  }

  return { warnings, reconnects };
}
