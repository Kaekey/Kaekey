// Stage 3: ordered backup execution, export, and profile cloning.

import type { Driver } from "../drivers/base.ts";
import type { KeyMap, KeySettings, Rgb } from "../types.ts";
import { prepareBackupImport } from "./prepare.ts";
import {
  BACKUP_FORMAT,
  BACKUP_VERSION,
  BackupExecutionError,
  type ExportOptions,
  type ImportResult,
  type KaekeyBackup,
  type PreparedBackupImport,
} from "./schema.ts";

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
    const stripSwitch = perProfileOnly && driver.switchesGlobal;
    const stripRelease = !driver.releasePoint;
    if (stripSwitch || stripRelease) {
      backup.keys = Object.fromEntries(
        Object.entries(rawKeys).map(([id, s]) => {
          const copy: KeySettings = { ...s };
          if (stripSwitch) delete copy.switchType;
          if (stripRelease) delete copy.release;
          return [id, copy];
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

export async function executePreparedImport(
  driver: Driver,
  plan: PreparedBackupImport,
  onProgress?: (step: string) => void,
): Promise<ImportResult> {
  let reconnects = false;
  let lastProgress: string | undefined;
  const completedSteps: string[] = [];

  for (const step of plan.steps) {
    if (step.progress && step.progress !== lastProgress) {
      onProgress?.(step.progress);
      lastProgress = step.progress;
    }
    try {
      const res = await step.run(driver);
      if (res?.reconnects) reconnects = true;
      completedSteps.push(step.name);
    } catch (err) {
      throw new BackupExecutionError(step.name, completedSteps, err);
    }
  }

  return { warnings: [...plan.warnings], reconnects };
}

export async function importBackup(
  driver: Driver,
  backup: KaekeyBackup,
  onProgress?: (step: string) => void,
): Promise<ImportResult> {
  const plan = await prepareBackupImport(driver, backup);
  return executePreparedImport(driver, plan, onProgress);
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
