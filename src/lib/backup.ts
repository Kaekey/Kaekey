// Full keyboard configuration backup / export / import (JSON).
// Works across drivers (Epomaker, AULA, SayoDevice, Demo, LocalServer) by checking driver.capabilities.
// Separated into three stages: structural validation (`validateBackup`), read-only target preparation
// (`prepareBackupImport`), and ordered execution (`executePreparedImport`).
// Framework-free and Node-compatible.

import type { Driver } from "./drivers/base.ts";
import type {
  AdvancedKey,
  DeviceSettings,
  KeyMap,
  KeySettings,
  LightingInfo,
  LightingSettings,
  MacroEvent,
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

/** Thrown when a backup file is structurally malformed or violates the target driver's limits.
 *  Always thrown before any device mutation (including clears). */
export class BackupValidationError extends Error {
  readonly path: string | undefined;

  constructor(message: string, path?: string) {
    super(message);
    this.name = "BackupValidationError";
    this.path = path;
  }
}

/** Thrown when a transport/firmware I/O error interrupts backup execution.
 *  Exposes the failed step and whether earlier writes already ran (`partial`). */
export class BackupExecutionError extends Error {
  readonly step: string;
  readonly completedSteps: readonly string[];
  readonly partial: boolean;
  override readonly cause: unknown;

  constructor(step: string, completedSteps: readonly string[], cause: unknown) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    const partialNote = completedSteps.length > 0
      ? ` (${completedSteps.length} earlier step${completedSteps.length === 1 ? "" : "s"} already wrote to the keyboard; settings may be partially applied)`
      : "";
    super(`${step} failed: ${reason}${partialNote}`);
    this.name = "BackupExecutionError";
    this.step = step;
    this.completedSteps = [...completedSteps];
    this.partial = completedSteps.length > 0;
    this.cause = cause;
  }
}

export interface PreparedBackupStep {
  readonly name: string;
  readonly progress?: string;
  readonly run: (driver: Driver) => Promise<{ reconnects?: boolean } | void>;
}

export interface PreparedBackupImport {
  readonly backup: KaekeyBackup;
  readonly warnings: readonly string[];
  readonly steps: readonly PreparedBackupStep[];
}

// ---- export & profile cloning -----------------------------------------------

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

// ---- stage 1: structural parsing & validation -------------------------------

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function fail(path: string, message: string): never {
  throw new BackupValidationError(`${path}: ${message}`, path);
}

function requirePlainObject(v: unknown, path: string): Record<string, unknown> {
  if (!isPlainObject(v)) fail(path, "expected an object");
  return v;
}

function requireFiniteNumber(v: unknown, path: string): number {
  if (typeof v !== "number" || !Number.isFinite(v)) fail(path, "expected a finite number");
  return v;
}

function requireInt(v: unknown, path: string, min = 0, max = Number.MAX_SAFE_INTEGER): number {
  const n = requireFiniteNumber(v, path);
  if (!Number.isInteger(n) || n < min || n > max) {
    fail(path, `expected an integer in ${min}..${max}`);
  }
  return n;
}

function requireBool(v: unknown, path: string): boolean {
  if (typeof v !== "boolean") fail(path, "expected a boolean");
  return v;
}

function requireNonEmptyString(v: unknown, path: string): string {
  if (typeof v !== "string" || !v) fail(path, "expected a non-empty string");
  return v;
}

function validateRgb(v: unknown, path: string): Rgb {
  if (!Array.isArray(v) || v.length !== 3) fail(path, "expected an [r, g, b] array of 3 numbers");
  const r = requireInt(v[0], `${path}[0]`, 0, 255);
  const g = requireInt(v[1], `${path}[1]`, 0, 255);
  const b = requireInt(v[2], `${path}[2]`, 0, 255);
  return [r, g, b];
}

function validateRgbMap(v: unknown, path: string): KeyMap<Rgb> {
  const obj = requirePlainObject(v, path);
  const out: KeyMap<Rgb> = {};
  for (const [id, rgb] of Object.entries(obj)) {
    out[id] = validateRgb(rgb, `${path}.${id}`);
  }
  return out;
}

function validateIntArray(v: unknown, path: string, min = 0, max = Number.MAX_SAFE_INTEGER): number[] {
  if (!Array.isArray(v)) fail(path, "expected an array");
  return v.map((el, i) => requireInt(el, `${path}[${i}]`, min, max));
}

function validateKeysSection(v: unknown): KeyMap<KeySettings> {
  const obj = requirePlainObject(v, "keys");
  const out: KeyMap<KeySettings> = {};
  for (const [id, rawEntry] of Object.entries(obj)) {
    const p = `keys.${id}`;
    const e = requirePlainObject(rawEntry, p);
    const entry: Record<string, unknown> = {};
    if (e.actuation !== undefined) entry.actuation = requireFiniteNumber(e.actuation, `${p}.actuation`);
    if (e.release !== undefined) entry.release = requireFiniteNumber(e.release, `${p}.release`);
    if (e.rt !== undefined) entry.rt = requireBool(e.rt, `${p}.rt`);
    if (e.rtPress !== undefined) entry.rtPress = requireFiniteNumber(e.rtPress, `${p}.rtPress`);
    if (e.rtRelease !== undefined) entry.rtRelease = requireFiniteNumber(e.rtRelease, `${p}.rtRelease`);
    if (e.topDeadzone !== undefined) entry.topDeadzone = requireFiniteNumber(e.topDeadzone, `${p}.topDeadzone`);
    if (e.bottomDeadzone !== undefined) entry.bottomDeadzone = requireFiniteNumber(e.bottomDeadzone, `${p}.bottomDeadzone`);
    if (e.switchType !== undefined) entry.switchType = requireInt(e.switchType, `${p}.switchType`, 0);
    out[id] = entry as unknown as KeySettings;
  }
  return out;
}

function validateLightingSection(v: unknown): Partial<LightingSettings> {
  const obj = requirePlainObject(v, "lighting");
  const out: Partial<LightingSettings> = {};
  if (obj.on !== undefined) out.on = requireBool(obj.on, "lighting.on");
  if (obj.effect !== undefined) out.effect = requireInt(obj.effect, "lighting.effect", 0);
  if (obj.brightness !== undefined) out.brightness = requireInt(obj.brightness, "lighting.brightness", 0);
  if (obj.speed !== undefined) out.speed = requireInt(obj.speed, "lighting.speed", 0);
  if (obj.direction !== undefined) out.direction = requireBool(obj.direction, "lighting.direction");
  if (obj.option !== undefined) out.option = requireInt(obj.option, "lighting.option", 0);
  if (obj.sleepMinutes !== undefined) out.sleepMinutes = requireInt(obj.sleepMinutes, "lighting.sleepMinutes", 0);
  if (obj.staticColor !== undefined) out.staticColor = requireInt(obj.staticColor, "lighting.staticColor", 0);
  if (obj.effectColor !== undefined) out.effectColor = requireInt(obj.effectColor, "lighting.effectColor", 0);
  if (obj.superResponse !== undefined) out.superResponse = requireBool(obj.superResponse, "lighting.superResponse");
  if (obj.colors !== undefined) {
    if (!Array.isArray(obj.colors)) fail("lighting.colors", "expected an array of [r, g, b] colours");
    out.colors = obj.colors.map((c, i) => validateRgb(c, `lighting.colors[${i}]`));
  }
  return out;
}

function validateSideLightingSection(v: unknown): SideLightingSettings {
  const obj = requirePlainObject(v, "sideLighting");
  return {
    on: requireBool(obj.on, "sideLighting.on"),
    effect: requireInt(obj.effect, "sideLighting.effect", 0),
    brightness: requireInt(obj.brightness, "sideLighting.brightness", 0),
    speed: requireInt(obj.speed, "sideLighting.speed", 0),
    rainbow: requireBool(obj.rainbow, "sideLighting.rainbow"),
    color: validateRgb(obj.color, "sideLighting.color"),
  };
}

function validateKeymapsSection(v: unknown): Record<number, KeyMap<number>> {
  const obj = requirePlainObject(v, "keymaps");
  const out: Record<number, KeyMap<number>> = {};
  for (const [layerKey, rawLayer] of Object.entries(obj)) {
    if (!/^(0|[1-9]\d*)$/.test(layerKey)) {
      fail(`keymaps.${layerKey}`, "layer key must be a non-negative integer");
    }
    const layer = Number(layerKey);
    const mapObj = requirePlainObject(rawLayer, `keymaps.${layerKey}`);
    const layerOut: KeyMap<number> = {};
    for (const [id, code] of Object.entries(mapObj)) {
      layerOut[id] = requireInt(code, `keymaps.${layerKey}.${id}`, 0);
    }
    out[layer] = layerOut;
  }
  return out;
}

function validateAdvancedKeyItem(v: unknown, path: string): AdvancedKey {
  const obj = requirePlainObject(v, path);
  const type = requireNonEmptyString(obj.type, `${path}.type`);
  const key = requireNonEmptyString(obj.key, `${path}.key`);

  switch (type) {
    case "mod_tap":
      return {
        type,
        key,
        tap: requireInt(obj.tap, `${path}.tap`, 0),
        hold: requireInt(obj.hold, `${path}.hold`, 0),
        holdMs: requireFiniteNumber(obj.holdMs, `${path}.holdMs`),
      };
    case "toggle":
      return {
        type,
        key,
        code: requireInt(obj.code, `${path}.code`, 0),
        holdMs: requireFiniteNumber(obj.holdMs, `${path}.holdMs`),
      };
    case "release":
      return {
        type,
        key,
        code: requireInt(obj.code, `${path}.code`, 0),
      };
    case "dks": {
      const codes = validateIntArray(obj.codes, `${path}.codes`, 0);
      const masks = validateIntArray(obj.masks, `${path}.masks`, 0);
      if (codes.length !== masks.length) {
        fail(path, "codes and masks must have the same length");
      }
      return {
        type,
        key,
        codes,
        masks,
        depth: requireFiniteNumber(obj.depth, `${path}.depth`),
      };
    }
    case "multi_point": {
      const codes = validateIntArray(obj.codes, `${path}.codes`, 0);
      if (!Array.isArray(obj.depths)) fail(`${path}.depths`, "expected an array");
      const depths = obj.depths.map((d, i) => requireFiniteNumber(d, `${path}.depths[${i}]`));
      if (codes.length !== depths.length) {
        fail(path, "codes and depths must have the same length");
      }
      return { type, key, codes, depths };
    }
    case "socd":
      return {
        type,
        key,
        other: requireNonEmptyString(obj.other, `${path}.other`),
        mode: requireInt(obj.mode, `${path}.mode`, 0),
      };
    case "depth_duel":
      return {
        type,
        key,
        other: requireNonEmptyString(obj.other, `${path}.other`),
      };
    case "combo_burst":
      return {
        type,
        key,
        codes: validateIntArray(obj.codes, `${path}.codes`, 0),
      };
    case "macro":
      return {
        type,
        key,
        ...(obj.slot !== undefined ? { slot: requireInt(obj.slot, `${path}.slot`, 0) } : {}),
        ...(obj.mode !== undefined ? { mode: requireInt(obj.mode, `${path}.mode`, 0) } : {}),
      };
    case "unknown":
      return { type, key };
    default:
      fail(`${path}.type`, `unknown advanced key type "${type}"`);
  }
}

function validateAdvancedKeysSection(v: unknown): AdvancedKey[] {
  if (!Array.isArray(v)) fail("advancedKeys", "expected an array");
  return v.map((item, i) => validateAdvancedKeyItem(item, `advancedKeys[${i}]`));
}

function validateMacrosSection(v: unknown): MacroSlot[] {
  if (!Array.isArray(v)) fail("macros", "expected an array");
  return v.map((rawSlot, i) => {
    const p = `macros[${i}]`;
    const obj = requirePlainObject(rawSlot, p);
    const slot = requireInt(obj.slot, `${p}.slot`, 0);
    const repeat = requireInt(obj.repeat, `${p}.repeat`, 0);
    if (!Array.isArray(obj.events)) fail(`${p}.events`, "expected an array");
    const events: MacroEvent[] = obj.events.map((rawEv, j) => {
      const ep = `${p}.events[${j}]`;
      const ev = requirePlainObject(rawEv, ep);
      return {
        code: requireInt(ev.code, `${ep}.code`, 0),
        down: requireBool(ev.down, `${ep}.down`),
        delayMs: requireInt(ev.delayMs, `${ep}.delayMs`, 0, 65535),
      };
    });
    const out: MacroSlot = { slot, repeat, events };
    if (obj.bytesUsed !== undefined) out.bytesUsed = requireInt(obj.bytesUsed, `${p}.bytesUsed`, 0);
    return out;
  });
}

function validateDeviceSection(v: unknown): DeviceSettings {
  const obj = requirePlainObject(v, "device");
  const out: DeviceSettings = {};
  if (obj.pollingRate !== undefined) out.pollingRate = requireInt(obj.pollingRate, "device.pollingRate", 1);
  if (obj.pollingRates !== undefined) out.pollingRates = validateIntArray(obj.pollingRates, "device.pollingRates", 1);
  if (obj.osMode !== undefined) {
    if (obj.osMode !== "win" && obj.osMode !== "mac") fail("device.osMode", 'expected "win" or "mac"');
    out.osMode = obj.osMode;
  }
  if (obj.autoOs !== undefined) out.autoOs = requireBool(obj.autoOs, "device.autoOs");
  if (obj.fnIndex !== undefined) out.fnIndex = requireInt(obj.fnIndex, "device.fnIndex", 0);
  if (obj.winLock !== undefined) out.winLock = requireBool(obj.winLock, "device.winLock");
  if (obj.debounce !== undefined) out.debounce = requireInt(obj.debounce, "device.debounce", 0);
  if (obj.antiGhosting !== undefined) out.antiGhosting = requireBool(obj.antiGhosting, "device.antiGhosting");
  if (obj.rtStability !== undefined) out.rtStability = requireInt(obj.rtStability, "device.rtStability", 0);
  if (obj.wasdSwap !== undefined) out.wasdSwap = requireBool(obj.wasdSwap, "device.wasdSwap");
  if (obj.switchType !== undefined) out.switchType = requireInt(obj.switchType, "device.switchType", 0);
  if (obj.sleepTimers !== undefined) {
    const st = requirePlainObject(obj.sleepTimers, "device.sleepTimers");
    out.sleepTimers = {
      btSleepMin: requireInt(st.btSleepMin, "device.sleepTimers.btSleepMin", 0),
      rf24SleepMin: requireInt(st.rf24SleepMin, "device.sleepTimers.rf24SleepMin", 0),
      btDeepSleepMin: requireInt(st.btDeepSleepMin, "device.sleepTimers.btDeepSleepMin", 0),
      rf24DeepSleepMin: requireInt(st.rf24DeepSleepMin, "device.sleepTimers.rf24DeepSleepMin", 0),
    };
  }
  return out;
}

export function validateBackup(raw: unknown): KaekeyBackup {
  if (!isPlainObject(raw)) {
    throw new BackupValidationError("Backup file is not a JSON object");
  }
  const obj = raw;
  if (obj.format !== BACKUP_FORMAT && obj.format !== LEGACY_BACKUP_FORMAT) {
    throw new BackupValidationError(`Unsupported backup format (expected "${BACKUP_FORMAT}")`, "format");
  }
  if (typeof obj.version !== "number" || !Number.isInteger(obj.version) || obj.version < 1 || obj.version > BACKUP_VERSION) {
    throw new BackupValidationError(`Unsupported backup version: ${String(obj.version)}`, "version");
  }
  if (typeof obj.keyboardId !== "string" || !obj.keyboardId) {
    throw new BackupValidationError("Backup file is missing keyboardId", "keyboardId");
  }
  if (obj.exportedAt !== undefined && typeof obj.exportedAt !== "string") {
    fail("exportedAt", "expected a string");
  }
  if (obj.keyboardName !== undefined && typeof obj.keyboardName !== "string") {
    fail("keyboardName", "expected a string");
  }
  if (obj.driver !== undefined && typeof obj.driver !== "string") {
    fail("driver", "expected a string");
  }
  if (obj.profile !== undefined) {
    requireInt(obj.profile, "profile", 0);
  }

  const normalized: KaekeyBackup = {
    format: BACKUP_FORMAT,
    version: obj.version,
    exportedAt: (obj.exportedAt as string | undefined) ?? "",
    keyboardId: obj.keyboardId,
    keyboardName: (obj.keyboardName as string | undefined) ?? "",
    driver: (obj.driver as string | undefined) ?? "",
  };

  if (obj.profile !== undefined) normalized.profile = obj.profile as number;
  if (obj.keys !== undefined) normalized.keys = validateKeysSection(obj.keys);
  if (obj.lighting !== undefined) normalized.lighting = validateLightingSection(obj.lighting);
  if (obj.keyColors !== undefined) normalized.keyColors = validateRgbMap(obj.keyColors, "keyColors");
  if (obj.keyColorSlots !== undefined) {
    if (!Array.isArray(obj.keyColorSlots)) fail("keyColorSlots", "expected an array");
    normalized.keyColorSlots = obj.keyColorSlots.map((slot, i) => validateRgbMap(slot, `keyColorSlots[${i}]`));
  }
  if (obj.sideLighting !== undefined) normalized.sideLighting = validateSideLightingSection(obj.sideLighting);
  if (obj.keymaps !== undefined) normalized.keymaps = validateKeymapsSection(obj.keymaps);
  if (obj.advancedKeys !== undefined) normalized.advancedKeys = validateAdvancedKeysSection(obj.advancedKeys);
  if (obj.macros !== undefined) normalized.macros = validateMacrosSection(obj.macros);
  if (obj.device !== undefined) normalized.device = validateDeviceSection(obj.device);

  return normalized;
}

// ---- stage 2: read-only target preparation ----------------------------------

function checkRangeUm(mm: number, min: number, max: number, path: string, what: string): void {
  const v = Math.round(mm * 1000);
  if (v < Math.round(min * 1000) || v > Math.round(max * 1000)) {
    fail(path, `${what} ${mm} mm is out of range (${min}–${max} mm)`);
  }
}

function validateAdvancedKeyAgainstDriver(driver: Driver, item: AdvancedKey, path: string): void {
  const constraints = driver.advancedKeyConstraints;
  const checkCode = driver.advancedKeyCode;
  const verifyCode = (code: number, codePath: string, allowZero = false) => {
    if (allowZero && code === 0) return;
    if (checkCode && !checkCode(code)) {
      fail(codePath, `keycode 0x${code.toString(16)} is not supported by this keyboard's advanced keys`);
    }
  };

  switch (item.type) {
    case "mod_tap":
      verifyCode(item.tap, `${path}.tap`);
      verifyCode(item.hold, `${path}.hold`);
      if (item.holdMs < 0) fail(`${path}.holdMs`, "must be non-negative");
      break;
    case "toggle":
      verifyCode(item.code, `${path}.code`);
      if (item.holdMs < 0) fail(`${path}.holdMs`, "must be non-negative");
      break;
    case "release":
      verifyCode(item.code, `${path}.code`);
      break;
    case "dks":
      item.codes.forEach((c, i) => verifyCode(c, `${path}.codes[${i}]`, true));
      if (driver.travelRangePolicy === "reject") {
        const [dksMin, dksMax] = constraints.dksDepthRange ?? [driver.definition.travel.min, driver.definition.travel.max];
        checkRangeUm(item.depth, dksMin, dksMax, `${path}.depth`, "DKS depth");
      }
      break;
    case "multi_point":
      item.codes.forEach((c, i) => verifyCode(c, `${path}.codes[${i}]`, true));
      if (driver.travelRangePolicy === "reject") {
        const { min, max } = driver.definition.travel;
        item.depths.forEach((d, i) => checkRangeUm(d, min, max, `${path}.depths[${i}]`, "multi-point depth"));
      }
      break;
    case "socd": {
      if (constraints.socdModes.length > 0 && !constraints.socdModes.includes(item.mode)) {
        fail(`${path}.mode`, `unsupported SOCD mode ${item.mode}`);
      }
      break;
    }
    case "combo_burst":
      item.codes.forEach((c, i) => verifyCode(c, `${path}.codes[${i}]`, true));
      break;
    case "depth_duel":
    case "macro":
    case "unknown":
      break;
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
          fail(`keys.${id}.switchType`, `switch ${s.switchType} is not supported by this keyboard`);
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
        fail(`macros[${i}].slot`, `macro slot ${m.slot} exceeds target limit (${existing.count})`);
      }
      if (codec) {
        if (codec.isValidEventCode) {
          for (let j = 0; j < m.events.length; j++) {
            if (!codec.isValidEventCode(m.events[j].code)) {
              fail(`macros[${i}].events[${j}].code`, `macro event code ${m.events[j].code} is not valid for this keyboard`);
            }
          }
        }
        const bytes = codec.measureBytes(m.events);
        if (bytes > existing.maxBytes) {
          fail(`macros[${i}].events`, `macro exceeds ${existing.maxBytes}-byte limit (${bytes} bytes)`);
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
      validateAdvancedKeyAgainstDriver(driver, item, `advancedKeys[${i}]`);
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
        fail(`keymaps.${layerKey}`, `layer ${layer} exceeds target layer count (${driver.layers})`);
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
        if (l.effect !== undefined && l.effect >= lightInfo.effects.length) {
          fail("lighting.effect", `effect ${l.effect} exceeds target effect count (${lightInfo.effects.length})`);
        }
        if (l.brightness !== undefined && l.brightness > lightInfo.maxBrightness) {
          fail("lighting.brightness", `brightness ${l.brightness} exceeds target max (${lightInfo.maxBrightness})`);
        }
        if (l.speed !== undefined && l.speed > lightInfo.maxSpeed) {
          fail("lighting.speed", `speed ${l.speed} exceeds target max (${lightInfo.maxSpeed})`);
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
      fail("sideLighting.effect", `side effect ${sl.effect} exceeds target effect count (${sideInfo.effects.length})`);
    }
    if (sl.brightness > sideInfo.maxBrightness) {
      fail("sideLighting.brightness", `side brightness ${sl.brightness} exceeds target max (${sideInfo.maxBrightness})`);
    }
    if (sl.speed > sideInfo.maxSpeed) {
      fail("sideLighting.speed", `side speed ${sl.speed} exceeds target max (${sideInfo.maxSpeed})`);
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
        fail("device.switchType", `switch ${switchType} is not supported by this keyboard`);
      }
    }
    const immediate: DeviceSettings = !sameDriver
      ? { osMode: rest.osMode }
      : hasPerKeySwitches ? rest : { ...rest, ...(switchType !== undefined ? { switchType } : {}) };

    let nextPollingRate: number | null = null;
    if (pollingRate != null && driver.has("polling_rate")) {
      const current = await driver.getDeviceSettings();
      if (current.pollingRates?.length && !current.pollingRates.includes(pollingRate)) {
        fail("device.pollingRate", `polling rate ${pollingRate} Hz is not supported by this keyboard`);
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

// ---- stage 3: ordered execution ---------------------------------------------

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
