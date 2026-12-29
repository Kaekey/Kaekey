// Stage 2: read-only target validation & ordered mutation planning for backup imports.
// Uses only read-only Driver queries and pure descriptors; performs zero device writes.

import { validateAdvancedKey } from "../drivers/advanced-key.ts";
import type { Driver } from "../drivers/base.ts";
import type {
  AdvancedKey,
  DeviceSettings,
  KeyMap,
  LightingInfo,
  MacroEvent,
  MacroSlot,
  Rgb,
} from "../types.ts";
import {
  failValidation,
  validateBackup,
  type KaekeyBackup,
  type PreparedBackupImport,
  type PreparedBackupStep,
} from "./schema.ts";

function checkRangeUm(mm: number, min: number, max: number, path: string, what: string): void {
  const v = Math.round(mm * 1000);
  if (v < Math.round(min * 1000) || v > Math.round(max * 1000)) {
    failValidation(path, `${what} ${mm} mm is out of range (${min}–${max} mm)`);
  }
}

/**
 * Validates `rawBackup` structurally and against the connected target `driver` using read-only
 * queries only, producing an ordered list of mutations and warnings before any write occurs.
 */
export async function prepareBackupImport(
  driver: Driver,
  rawBackup: KaekeyBackup,
): Promise<PreparedBackupImport> {
  const backup = validateBackup(rawBackup);
  const warnings: string[] = [];
  const steps: PreparedBackupStep[] = [];
  const validKeys = new Set(driver.keyIds);
  const strictRange = driver.travelRangePolicy === "reject";
  const { min, max, rtMin, rtMax } = driver.definition.travel;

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

  // 1. Key actuation, deadzones, switch types & rapid trigger (grouped by value to minimise USB writes)
  if (backup.keys && (driver.has("actuation") || driver.has("rapid_trigger") || driver.has("deadzones"))) {
    const entries = Object.entries(backup.keys).filter(([id]) => validKeys.has(id));

    if (driver.has("actuation")) {
      const byAct = new Map<number, string[]>();
      for (const [id, s] of entries) {
        if (typeof s.actuation !== "number") continue;
        if (strictRange) checkRangeUm(s.actuation, min, max, `keys.${id}.actuation`, "actuation");
        const list = byAct.get(s.actuation) ?? [];
        list.push(id);
        byAct.set(s.actuation, list);
      }
      if (byAct.size > 0) {
        steps.push({
          name: "Restoring actuation points",
          progress: "Restoring actuation points…",
          run: async (d) => {
            for (const [mm, ids] of byAct) await d.setActuation(ids, mm);
          },
        });
      }
    }

    if (driver.has("deadzones")) {
      const byDz = new Map<string, { ids: string[]; top?: number; bottom?: number; release?: number }>();
      let ignoredRelease = false;
      for (const [id, s] of entries) {
        const top = typeof s.topDeadzone === "number" ? s.topDeadzone : undefined;
        const bottom = typeof s.bottomDeadzone === "number" ? s.bottomDeadzone : undefined;
        // Always restore release when supported so an old custom release point on the target is overwritten;
        // ignore legacy release values with a warning on boards without independent release travel.
        let release = typeof s.release === "number" ? s.release : undefined;
        if (release != null && !driver.releasePoint) {
          ignoredRelease = true;
          release = undefined;
        }
        if (top == null && bottom == null && release == null) continue;
        if (strictRange) {
          if (top != null) checkRangeUm(top, 0, 1, `keys.${id}.topDeadzone`, "top dead zone");
          if (bottom != null) checkRangeUm(bottom, 0, 1, `keys.${id}.bottomDeadzone`, "bottom dead zone");
          if (release != null) checkRangeUm(release, min, max, `keys.${id}.release`, "release point");
        }
        const k = `${top ?? ""}|${bottom ?? ""}|${release ?? ""}`;
        const g = byDz.get(k) ?? { ids: [], top, bottom, release };
        g.ids.push(id);
        byDz.set(k, g);
      }
      if (ignoredRelease) {
        warnings.push(
          "Ignored independent release-point values from the backup because this keyboard does not support independent release travel.",
        );
      }
      if (byDz.size > 0) {
        steps.push({
          name: "Restoring deadzones & release travel",
          progress: "Restoring deadzones & release travel…",
          run: async (d) => {
            for (const g of byDz.values()) {
              await d.setDeadzones(g.ids, { top: g.top, bottom: g.bottom, release: g.release });
            }
          },
        });
      }
    }

    if (sameDriver && driver.switchTypes.length > 0) {
      const validSwitchIds = new Set(driver.switchTypes.map((sw) => sw.id));
      const bySw = new Map<number, string[]>();
      for (const [id, s] of entries) {
        if (typeof s.switchType !== "number") continue;
        if (strictRange && !validSwitchIds.has(s.switchType)) {
          failValidation(`keys.${id}.switchType`, `switch ${s.switchType} is not supported by this keyboard`);
        }
        const list = bySw.get(s.switchType) ?? [];
        list.push(id);
        bySw.set(s.switchType, list);
      }
      if (bySw.size > 0) {
        steps.push({
          name: "Restoring per-key switch profiles",
          progress: "Restoring per-key switch profiles…",
          run: async (d) => {
            for (const [swId, ids] of bySw) await d.setSwitchType(ids, swId);
          },
        });
      }
    }

    if (driver.has("rapid_trigger")) {
      const byRt = new Map<string, { ids: string[]; enabled: boolean; press?: number; release?: number }>();
      for (const [id, s] of entries) {
        if (s.rt === undefined && s.rtPress === undefined && s.rtRelease === undefined) continue;
        // Partial entries with distances but no mode retain the legacy disabled default.
        // Only an explicitly disabled key can report zero as an unset firmware field.
        const enabled = s.rt ?? false;
        const unsetZero = s.rt === false && rtMin > 0;
        const press = unsetZero && s.rtPress === 0 ? undefined : s.rtPress;
        const release = unsetZero && s.rtRelease === 0 ? undefined : s.rtRelease;
        if (strictRange) {
          if (press != null) checkRangeUm(press, rtMin, rtMax, `keys.${id}.rtPress`, "rapid trigger press");
          if (release != null) checkRangeUm(release, rtMin, rtMax, `keys.${id}.rtRelease`, "rapid trigger release");
        }
        const k = `${enabled ? 1 : 0}|${press ?? ""}|${release ?? ""}`;
        const g = byRt.get(k) ?? { ids: [], enabled, press, release };
        g.ids.push(id);
        byRt.set(k, g);
      }
      if (byRt.size > 0) {
        steps.push({
          name: "Restoring rapid trigger",
          progress: "Restoring rapid trigger…",
          run: async (d) => {
            for (const g of byRt.values()) {
              await d.setRapidTrigger(g.ids, { enabled: g.enabled, press: g.press, release: g.release });
            }
          },
        });
      }
    }
  }

  // 2. Onboard macros (restore before keymaps so macro bindings point at populated slots)
  if (sameDriver && backup.macros !== undefined && driver.has("macros")) {
    const existing = await driver.getMacros();
    const codec = driver.macroCodec;
    const bySlot = new Map<number, MacroSlot>();
    for (let i = 0; i < backup.macros.length; i++) {
      const m = backup.macros[i];
      if (m.slot >= existing.count) {
        failValidation(`macros[${i}].slot`, `macro slot ${m.slot} exceeds target limit (${existing.count})`);
      }
      if (codec) {
        if (codec.isValidEventCode) {
          for (let j = 0; j < m.events.length; j++) {
            if (!codec.isValidEventCode(m.events[j].code)) {
              failValidation(`macros[${i}].events[${j}].code`, `macro event code ${m.events[j].code} is not valid for this keyboard`);
            }
          }
        }
        const bytes = codec.measureBytes(m.events);
        if (bytes > existing.maxBytes) {
          failValidation(`macros[${i}].events`, `macro exceeds ${existing.maxBytes}-byte limit (${bytes} bytes)`);
        }
      }
      bySlot.set(m.slot, m);
    }

    const macroOps: Array<{ kind: "set"; slot: number; events: MacroEvent[]; repeat: number } | { kind: "clear"; slot: number }> = [];
    for (let s = 0; s < existing.count; s++) {
      const m = bySlot.get(s);
      if (m && m.events.length > 0) {
        macroOps.push({ kind: "set", slot: s, events: m.events, repeat: m.repeat });
      } else if ((existing.slots[s]?.events.length ?? 0) > 0) {
        macroOps.push({ kind: "clear", slot: s });
      }
    }
    if (macroOps.length > 0) {
      steps.push({
        name: "Restoring onboard macros",
        progress: "Restoring onboard macros…",
        run: async (d) => {
          for (const op of macroOps) {
            if (op.kind === "set") await d.setMacro(op.slot, op.events, op.repeat);
            else await d.clearMacro(op.slot);
          }
        },
      });
    }
  }

  // 3. Plan advanced keys (clearing runs BEFORE keymaps; setting runs AFTER keymaps)
  let advancedToClear: string[] = [];
  let advancedToSet: AdvancedKey[] = [];
  if (sameDriver && backup.advancedKeys !== undefined && driver.has("advanced_keys")) {
    const isExplicitEmpty = backup.advancedKeys.length === 0;
    const filtered: AdvancedKey[] = [];

    for (let i = 0; i < backup.advancedKeys.length; i++) {
      const item = backup.advancedKeys[i];
      if (item.type === "unknown" || item.type === "macro") continue;
      if (!validKeys.has(item.key)) continue;
      if ("other" in item && !validKeys.has(item.other)) continue;
      if (driver.advancedKeyTypes && !driver.advancedKeyTypes.has(item.type)) {
        warnings.push(`Skipped unsupported advanced key type "${item.type}" on ${item.key}.`);
        continue;
      }
      validateAdvancedKey(driver, item, (field, message) => failValidation(`advancedKeys[${i}].${field}`, message));
      filtered.push(item);
    }

    // An explicit empty list clears existing advanced keys; a populated list whose entries were
    // all skipped (unsupported types / missing keys) must NOT accidentally wipe existing keys.
    if (isExplicitEmpty || filtered.length > 0) {
      const existing = await driver.getAdvancedKeys();
      advancedToClear = existing.map((item) => item.key);
      advancedToSet = filtered;
    } else {
      warnings.push("No advanced keys from this backup applied to the current keyboard; existing advanced keys were kept.");
    }

    if (advancedToClear.length > 0) {
      const keysToClear = advancedToClear;
      steps.push({
        name: "Clearing advanced keys",
        progress: "Clearing advanced keys…",
        run: async (d) => {
          for (const key of keysToClear) await d.clearAdvancedKey(key);
        },
      });
    }
  }

  // 4. Keymaps
  if (sameDriver && backup.keymaps !== undefined && driver.has("remap")) {
    const layerWrites: Array<{ layer: number; map: KeyMap<number> }> = [];
    for (const [layerKey, map] of Object.entries(backup.keymaps)) {
      const layer = Number(layerKey);
      if (layer >= driver.layers) {
        failValidation(`keymaps.${layerKey}`, `layer ${layer} exceeds target layer count (${driver.layers})`);
      }
      const filtered: KeyMap<number> = {};
      for (const [id, code] of Object.entries(map)) {
        if (validKeys.has(id)) filtered[id] = code;
      }
      if (Object.keys(filtered).length) layerWrites.push({ layer, map: filtered });
    }
    layerWrites.sort((a, b) => a.layer - b.layer);
    if (layerWrites.length > 0) {
      steps.push({
        name: "Restoring keymaps",
        progress: "Restoring keymaps…",
        run: async (d) => {
          for (const w of layerWrites) await d.setKeymap(w.layer, w.map);
        },
      });
    }
  }

  // 5. Advanced keys (after keymaps: they write the layers they need)
  if (advancedToSet.length > 0) {
    const itemsToSet = advancedToSet;
    steps.push({
      name: "Restoring advanced keys",
      progress: "Restoring advanced keys…",
      run: async (d) => {
        for (const item of itemsToSet) await d.setAdvancedKey(item);
      },
    });
  }

  // 6. Lighting & per-key colours
  if (driver.has("rgb_effects")) {
    const filterRgbMap = (src: KeyMap<Rgb>) => {
      const filtered: KeyMap<Rgb> = {};
      for (const [id, rgb] of Object.entries(src)) {
        if (validKeys.has(id)) filtered[id] = [rgb[0], rgb[1], rgb[2]];
      }
      return filtered;
    };

    const needsLightInfo = (Array.isArray(backup.keyColorSlots) && backup.keyColorSlots.length > 0)
      || (sameDriver && backup.lighting !== undefined);
    if (sameDriver && backup.lighting) {
      driver.validateLightingChange?.(backup.lighting, (field, message) => failValidation(`lighting.${field}`, message));
    }
    let lightInfo: LightingInfo | null = null;
    if (needsLightInfo) lightInfo = await driver.getLighting();

    if (Array.isArray(backup.keyColorSlots) && backup.keyColorSlots.length > 0) {
      const maxSlots = Math.max(1, lightInfo?.customSlots ?? 1);
      const count = Math.min(maxSlots, backup.keyColorSlots.length);
      const slotWrites: Array<{ slot: number; colors: KeyMap<Rgb> }> = [];
      for (let s = 0; s < count; s++) {
        const filtered = filterRgbMap(backup.keyColorSlots[s] ?? {});
        if (Object.keys(filtered).length) slotWrites.push({ slot: s, colors: filtered });
      }
      if (slotWrites.length > 0) {
        steps.push({
          name: "Restoring per-key colour slots",
          progress: "Restoring per-key colour slots…",
          run: async (d) => {
            for (const w of slotWrites) await d.setKeyColors(w.colors, w.slot);
          },
        });
      }
    } else if (backup.keyColors) {
      const filtered = filterRgbMap(backup.keyColors);
      if (Object.keys(filtered).length) {
        steps.push({
          name: "Restoring per-key colours",
          progress: "Restoring per-key colours…",
          run: async (d) => {
            await d.setKeyColors(filtered, 0);
          },
        });
      }
    }

    if (sameDriver && backup.lighting !== undefined) {
      const l = backup.lighting;
      if (lightInfo) {
        if (l.colors && l.colors.length > lightInfo.settings.colors.length) {
          failValidation("lighting.colors", `target supports at most ${lightInfo.settings.colors.length} palette colors`);
        }
        if (l.effect !== undefined && l.effect >= lightInfo.effects.length) {
          failValidation("lighting.effect", `effect ${l.effect} exceeds target effect count (${lightInfo.effects.length})`);
        }
        if (l.brightness !== undefined && l.brightness > lightInfo.maxBrightness) {
          failValidation("lighting.brightness", `brightness ${l.brightness} exceeds target max (${lightInfo.maxBrightness})`);
        }
        if (l.speed !== undefined && l.speed > lightInfo.maxSpeed) {
          failValidation("lighting.speed", `speed ${l.speed} exceeds target max (${lightInfo.maxSpeed})`);
        }
      }
      if (Object.keys(l).length > 0) {
        steps.push({
          name: "Restoring lighting",
          progress: "Restoring lighting…",
          run: async (d) => {
            await d.setLighting(l);
          },
        });
      }
    }
  }

  if (sameDriver && backup.sideLighting !== undefined && driver.has("rgb_side")) {
    const sideInfo = await driver.getSideLighting();
    const sl = backup.sideLighting;
    if (sl.effect >= sideInfo.effects.length) {
      failValidation("sideLighting.effect", `side effect ${sl.effect} exceeds target effect count (${sideInfo.effects.length})`);
    }
    if (sl.brightness > sideInfo.maxBrightness) {
      failValidation("sideLighting.brightness", `side brightness ${sl.brightness} exceeds target max (${sideInfo.maxBrightness})`);
    }
    if (sl.speed > sideInfo.maxSpeed) {
      failValidation("sideLighting.speed", `side speed ${sl.speed} exceeds target max (${sideInfo.maxSpeed})`);
    }
    steps.push({
      name: "Restoring light bar settings",
      progress: "Restoring light bar settings…",
      run: async (d) => {
        await d.setSideLighting(sl);
      },
    });
  }

  // 7. Device settings (polling rate LAST since changing it may trigger USB reconnect)
  if (backup.device && (driver.has("polling_rate") || driver.has("os_mode"))) {
    const hasPerKeySwitches = driver.switchTypes.length > 0
      && !!backup.keys
      && Object.values(backup.keys).some((s) => typeof s.switchType === "number");
    const { pollingRate, pollingRates: _omit, switchType, ...rest } = backup.device;
    if (sameDriver && !hasPerKeySwitches && switchType !== undefined && driver.switchTypes.length > 0 && strictRange) {
      const validSwitchIds = new Set(driver.switchTypes.map((sw) => sw.id));
      if (!validSwitchIds.has(switchType)) {
        failValidation("device.switchType", `switch ${switchType} is not supported by this keyboard`);
      }
    }
    const immediate: DeviceSettings = !sameDriver
      ? { osMode: rest.osMode }
      : hasPerKeySwitches ? rest : { ...rest, ...(switchType !== undefined ? { switchType } : {}) };

    let nextPollingRate: number | null = null;
    if (pollingRate != null && driver.has("polling_rate")) {
      const current = await driver.getDeviceSettings();
      if (current.pollingRates?.length && !current.pollingRates.includes(pollingRate)) {
        failValidation("device.pollingRate", `polling rate ${pollingRate} Hz is not supported by this keyboard`);
      }
      if (current.pollingRate !== pollingRate) {
        nextPollingRate = pollingRate;
      }
    }

    if (Object.values(immediate).some((v) => v !== undefined)) {
      steps.push({
        name: "Restoring device settings",
        progress: "Restoring device settings…",
        run: (d) => d.setDeviceSettings(immediate),
      });
    }
    if (nextPollingRate != null) {
      const rate = nextPollingRate;
      steps.push({
        name: "Restoring polling rate",
        progress: "Restoring device settings…",
        run: (d) => d.setDeviceSettings({ pollingRate: rate }),
      });
    }
  }

  return { backup, warnings, steps };
}
