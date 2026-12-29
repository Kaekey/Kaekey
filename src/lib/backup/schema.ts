// Backup format constants, types, errors, and Stage 1 structural validation.
// Framework-free and Node-compatible.

import type { Driver } from "../drivers/base.ts";
import type {
  AdvancedKey,
  DeviceSettings,
  KeyMap,
  KeySettings,
  LightingSettings,
  MacroEvent,
  MacroSlot,
  Rgb,
  SideLightingSettings,
} from "../types.ts";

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

// ---- Stage 1: structural parsing & validation -------------------------------

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

export function failValidation(path: string, message: string): never {
  throw new BackupValidationError(`${path}: ${message}`, path);
}

function requirePlainObject(v: unknown, path: string): Record<string, unknown> {
  if (!isPlainObject(v)) failValidation(path, "expected an object");
  return v;
}

function requireFiniteNumber(v: unknown, path: string): number {
  if (typeof v !== "number" || !Number.isFinite(v)) failValidation(path, "expected a finite number");
  return v;
}

function requireInt(v: unknown, path: string, min = 0, max = Number.MAX_SAFE_INTEGER): number {
  const n = requireFiniteNumber(v, path);
  if (!Number.isInteger(n) || n < min || n > max) {
    failValidation(path, `expected an integer in ${min}..${max}`);
  }
  return n;
}

function requireBool(v: unknown, path: string): boolean {
  if (typeof v !== "boolean") failValidation(path, "expected a boolean");
  return v;
}

function requireNonEmptyString(v: unknown, path: string): string {
  if (typeof v !== "string" || !v) failValidation(path, "expected a non-empty string");
  return v;
}

function validateRgb(v: unknown, path: string): Rgb {
  if (!Array.isArray(v) || v.length !== 3) failValidation(path, "expected an [r, g, b] array of 3 numbers");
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
  if (!Array.isArray(v)) failValidation(path, "expected an array");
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
    if (!Array.isArray(obj.colors)) failValidation("lighting.colors", "expected an array of [r, g, b] colours");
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
      failValidation(`keymaps.${layerKey}`, "layer key must be a non-negative integer");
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
        failValidation(path, "codes and masks must have the same length");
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
      if (!Array.isArray(obj.depths)) failValidation(`${path}.depths`, "expected an array");
      const depths = obj.depths.map((d, i) => requireFiniteNumber(d, `${path}.depths[${i}]`));
      if (codes.length !== depths.length) {
        failValidation(path, "codes and depths must have the same length");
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
      failValidation(`${path}.type`, `unknown advanced key type "${type}"`);
  }
}

function validateAdvancedKeysSection(v: unknown): AdvancedKey[] {
  if (!Array.isArray(v)) failValidation("advancedKeys", "expected an array");
  return v.map((item, i) => validateAdvancedKeyItem(item, `advancedKeys[${i}]`));
}

function validateMacrosSection(v: unknown): MacroSlot[] {
  if (!Array.isArray(v)) failValidation("macros", "expected an array");
  return v.map((rawSlot, i) => {
    const p = `macros[${i}]`;
    const obj = requirePlainObject(rawSlot, p);
    const slot = requireInt(obj.slot, `${p}.slot`, 0);
    const repeat = requireInt(obj.repeat, `${p}.repeat`, 0);
    if (!Array.isArray(obj.events)) failValidation(`${p}.events`, "expected an array");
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
    if (obj.osMode !== "win" && obj.osMode !== "mac") failValidation("device.osMode", 'expected "win" or "mac"');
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
    failValidation("exportedAt", "expected a string");
  }
  if (obj.keyboardName !== undefined && typeof obj.keyboardName !== "string") {
    failValidation("keyboardName", "expected a string");
  }
  if (obj.driver !== undefined && typeof obj.driver !== "string") {
    failValidation("driver", "expected a string");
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
    if (!Array.isArray(obj.keyColorSlots)) failValidation("keyColorSlots", "expected an array");
    normalized.keyColorSlots = obj.keyColorSlots.map((slot, i) => validateRgbMap(slot, `keyColorSlots[${i}]`));
  }
  if (obj.sideLighting !== undefined) normalized.sideLighting = validateSideLightingSection(obj.sideLighting);
  if (obj.keymaps !== undefined) normalized.keymaps = validateKeymapsSection(obj.keymaps);
  if (obj.advancedKeys !== undefined) normalized.advancedKeys = validateAdvancedKeysSection(obj.advancedKeys);
  if (obj.macros !== undefined) normalized.macros = validateMacrosSection(obj.macros);
  if (obj.device !== undefined) normalized.device = validateDeviceSection(obj.device);

  return normalized;
}
