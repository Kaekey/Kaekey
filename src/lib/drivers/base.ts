// Driver interface. Framework-free on purpose: drivers can be unit-tested in Node,
// reused in a desktop wrapper, and survive UI rewrites.
//
// A driver talks to one keyboard (real over WebHID, through a backend, or simulated).
// The UI only calls these methods and only enables a feature when the connected
// driver lists it in `capabilities`. Everything else renders a placeholder.
//
// Keys are addressed by the `id` strings from the keyboard definition; each driver
// maps them to whatever its device uses.
//
// To add a driver: extend Driver, implement the methods for the features you support,
// list those features in `capabilities`, and register it in registry.ts.
//
// Files under lib/ use explicit .ts import paths and plain TypeScript (no parameter
// properties or enums) so Node can run them directly for tests.

import type {
  AdvancedKey, DeadzoneChange, DeviceSettings, KeyboardDefinition, KeyMap, KeySettings, LightingInfo, LightingSettings,
  MacroEvent, MacroInfo, ProfileInfo, Rgb, SideLightingInfo, SideLightingSettings, SwitchOption,
} from "../types.ts";

// Every feature the UI knows about. `todo: true` = no driver implements it yet (grep
// for TODO(<id>) to find every place that needs work for it). Features a driver
// implements but a keyboard lacks just stay out of that driver's `capabilities`.
export const FEATURES = {
  actuation:     { label: "Actuation point", todo: false },
  rapid_trigger: { label: "Rapid trigger", todo: false },
  deadzones:     { label: "Deadzones & release travel", todo: false },
  telemetry:     { label: "Live key travel", todo: false },
  rgb_live:      { label: "Live per-key lighting", todo: false },
  rgb_effects:   { label: "Saved lighting", todo: false },
  rgb_side:      { label: "Light bar & side lighting", todo: false },
  profiles:      { label: "Onboard profiles", todo: false },
  remap:         { label: "Key remapping", todo: false },
  macros:        { label: "Onboard macros", todo: false },
  advanced_keys: { label: "Advanced keys", todo: false },
  polling_rate:  { label: "Polling rate", todo: false },
  os_mode:       { label: "Win / Mac mode", todo: false },
  continuous_rt: { label: "Continuous rapid trigger", todo: false },
  low_latency:   { label: "Low-latency mode", todo: false },
} as const;

export type Feature = keyof typeof FEATURES;

/** Minimal host-provided key/value persistence adapter (e.g. wrapping localStorage). */
export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export class FeatureNotImplemented extends Error {
  readonly feature: Feature;
  constructor(feature: Feature) {
    super(`${FEATURES[feature].label} is not implemented for this keyboard yet`);
    this.feature = feature;
  }
}

export function makeAbortError(): Error {
  const err = new Error("Aborted");
  err.name = "AbortError";
  return err;
}

export function isAbortError(err: unknown): boolean {
  return !!err && typeof err === "object" && (err as { name?: string }).name === "AbortError";
}

/** Live read-only view over a Set: external callers cannot mutate it, while owners can update the backing Set. */
export function readonlySet<T>(set: Set<T>): ReadonlySet<T> {
  const view: ReadonlySet<T> = Object.freeze({
    get size() { return set.size; },
    has: (value: T) => set.has(value),
    forEach: (cb: (value: T, value2: T, set: ReadonlySet<T>) => void, thisArg?: unknown) => {
      set.forEach((v) => cb.call(thisArg, v, v, view));
    },
    entries: () => set.entries(),
    keys: () => set.keys(),
    values: () => set.values(),
    [Symbol.iterator]: () => set[Symbol.iterator](),
  });
  return view;
}

export interface RapidTriggerChange {
  enabled: boolean;
  press?: number;    // mm
  release?: number;  // mm
}

export interface KeycodeModifier {
  readonly mask: number;
  readonly label: string;
  readonly full: string;
}

export interface MacroBinding {
  readonly slot: number;
  readonly mode: number;
}

/** Driver-provided keycode encoding/formatting rules (modifiers, macro bindings, Fn key relocation). */
export interface KeycodeCodec {
  /** Format an encoded keycode (modifier combo, macro bind, prefixed code); returns null for plain catalogue lookups. */
  formatKeycode(code: number, lookupBase: (baseCode: number) => string): string | null;
  /** Modifier bits that can be combined with normal keys on remap layers (empty when unsupported). */
  readonly modifiers: readonly KeycodeModifier[];
  /** Extract modifier bitmask from an encoded keycode (0 if none or non-modifiable). */
  getModifierMask(code: number): number;
  /** Extract the underlying pickable keycode for KeyPicker (null when the code represents a macro binding). */
  getBaseCode(code: number): number | null;
  /** True when `code` is prefixed/special and cannot be combined with modifier bits. */
  isPrefixed(code: number): boolean;
  /** Combine a picked keycode with an active modifier bitmask (non-modifiable codes pass through unchanged). */
  combineWithModifiers(baseCode: number, modMask: number): number;
  /** Toggle one modifier bit on `code`; returns null if `code` cannot take modifiers. */
  toggleModifier(code: number, mask: number): number | null;
  /** Keymap code for a relocatable physical Fn key on layer 0 (null when unsupported). */
  readonly fnKeyCode: number | null;
  /** Encode/decode onboard macro bindings on remap layers (optional when unsupported). */
  encodeMacroBind?(slot: number, mode: number): number;
  decodeMacroBind?(code: number): MacroBinding | null;
}

export interface MacroModeOption {
  readonly value: number;
  readonly label: string;
  readonly hint: string;
}

export interface MacroMouseButton {
  readonly code: number;
  readonly label: string;
  readonly short: string;
  /** Browser MouseEvent.button index (0=left, 1=middle, 2=right, 3=back, 4=forward). */
  readonly domButton: number;
}

/** Driver-provided onboard macro encoding, byte accounting, mouse actions, and import/export codec. */
export interface MacroCodec {
  readonly maxSlots: number;
  readonly maxBytes: number;
  readonly modes: readonly MacroModeOption[];
  readonly mouseButtons: readonly MacroMouseButton[];
  /** True if `code` can be stored inside a macro event (used to filter KeyPicker). */
  isValidEventCode(code: number): boolean;
  /** Measure encoded byte count for `events` in this keyboard's onboard macro format. */
  measureBytes(events: readonly MacroEvent[]): number;
  /** Human label for a playback mode value. */
  modeLabel(mode: number): string;
  /** Convert a browser KeyboardEvent.code into a macro event code (null if unsupported). */
  domCodeToEventCode(domCode: string): number | null;
  /** Convert printable text into macro keystroke events. */
  textToEvents(text: string, delayMs: number): MacroEvent[];
  /** Export a single macro slot as a standalone JSON-serializable object. */
  exportMacro(events: readonly MacroEvent[], repeat: number, name?: string): unknown;
  /** Validate and normalize an imported standalone macro JSON object against this codec's limits. */
  validateImport(raw: unknown): { repeat: number; events: MacroEvent[]; name?: string };
}

/** Driver-provided constraints for advanced-key editing UI. */
export interface AdvancedKeyConstraints {
  /** Fixed DKS actuation depth range [min, max] in mm, or null to use `definition.travel`. */
  readonly dksDepthRange: readonly [number, number] | null;
  /** "ms" = continuous hold-time slider; "tap_or_long" = binary tap vs long-press toggle. */
  readonly toggleMode: "ms" | "tap_or_long";
  /** Supported SOCD mode indices (0 = last pressed, 1 = first key, 2 = second key, 3 = neutral). */
  readonly socdModes: readonly number[];
}

export const DEFAULT_ADVANCED_KEY_CONSTRAINTS: AdvancedKeyConstraints = Object.freeze({
  dksDepthRange: null,
  toggleMode: "ms",
  socdModes: Object.freeze([0, 1, 2, 3]),
});

export abstract class Driver {
  /** Unique driver id (registry.ts). */
  static readonly id: string = "base";
  /** Shown in the device picker. */
  static readonly label: string = "Base";

  protected readonly _capabilities = new Set<Feature>();
  /** Features supported by this driver instance. Read-only to callers; populated during construction and open(). */
  readonly capabilities: ReadonlySet<Feature> = readonlySet(this._capabilities);
  readonly definition: KeyboardDefinition;
  readonly keyIds: string[];
  /** Firmware-supported magnetic switch calibration presets (empty if unsupported). */
  switchTypes: readonly SwitchOption[] = [];
  /** True when the full Switch Selector catalogue & auto-matcher is available for this keyboard.
   *  Enabled by default for every keyboard driver that exposes firmware switch presets (`switchTypes`). */
  get switchCatalog(): boolean { return this.switchTypes.length > 0; }
  /** True when switch calibration is stored in one global table shared across all onboard profiles
   *  (e.g. RY5088 flash), rather than per profile. */
  readonly switchesGlobal: boolean = false;
  /** False when "deadzones" covers only the top/bottom dead zones, without an independent release point. */
  readonly releasePoint: boolean = true;
  /** Documented finite out-of-range travel policy: "reject" throws before I/O; "clamp" clamps to hardware bounds. */
  readonly travelRangePolicy: "reject" | "clamp" = "reject";

  constructor(definition: KeyboardDefinition) {
    this.definition = definition;
    this.keyIds = definition.layout.flat().map((k) => k.id);
    if (definition.switchTypes?.length) this.switchTypes = definition.switchTypes;
  }

  get label(): string { return (this.constructor as typeof Driver).label; }
  has(feature: Feature): boolean { return this._capabilities.has(feature); }

  protected setCapabilities(features: Iterable<Feature>): void {
    this._capabilities.clear();
    for (const f of features) this._capabilities.add(f);
  }

  /** True when connected over a wireless link (e.g. 2.4 GHz dongle) with higher latency / battery. */
  get wireless(): boolean { return false; }

  // ---- lifecycle -----------------------------------------------------------
  async open(): Promise<void> {}
  /** Must undo temporary state (e.g. a live-lighting takeover). */
  async close(): Promise<void> {}
  /** Free-form facts shown in the UI. */
  info(): Record<string, string> { return {}; }
  /** Lightweight status refresh (e.g. dongle-local battery poll) without waking the keyboard. */
  async refreshStatus(_signal?: AbortSignal): Promise<void> {}

  // ---- performance ---------------------------------------------------------
  async getKeySettings(_signal?: AbortSignal): Promise<KeyMap<KeySettings>> { throw new FeatureNotImplemented("actuation"); }
  async setActuation(_keyIds: string[], _mm: number): Promise<void> { throw new FeatureNotImplemented("actuation"); }
  async setRapidTrigger(_keyIds: string[], _change: RapidTriggerChange): Promise<void> {
    throw new FeatureNotImplemented("rapid_trigger");
  }
  async setDeadzones(_keyIds: string[], _change: DeadzoneChange): Promise<void> {
    throw new FeatureNotImplemented("deadzones");
  }
  async setSwitchType(_keyIds: string[], _switchId: number): Promise<void> {
    throw new FeatureNotImplemented("deadzones");
  }

  // ---- live data -----------------------------------------------------------
  /** Key id -> current travel in mm. When `focusKeyId` is set, drivers may poll only that key's
   *  hardware page (returning a partial map containing at least `focusKeyId`) for higher sample rate. */
  async telemetry(_signal?: AbortSignal, _focusKeyId?: string): Promise<KeyMap<number>> {
    throw new FeatureNotImplemented("telemetry");
  }

  // ---- lighting ------------------------------------------------------------
  /** Show colours now; not saved on the keyboard. */
  async rgbLiveSet(_colors: KeyMap<Rgb>): Promise<void> { throw new FeatureNotImplemented("rgb_live"); }
  async rgbLiveRelease(): Promise<void> { throw new FeatureNotImplemented("rgb_live"); }

  // ---- saved lighting (rgb_effects) -------------------------------------------
  /** Target-specific checks shared with backup preparation. Must not perform I/O. */
  validateLightingChange?(change: Partial<LightingSettings>, fail: (field: keyof LightingSettings, message: string) => never): void;
  async getLighting(_signal?: AbortSignal): Promise<LightingInfo> { throw new FeatureNotImplemented("rgb_effects"); }
  /** Saved on the keyboard. superResponse needs low_latency. */
  async setLighting(_change: Partial<LightingSettings>): Promise<void> { throw new FeatureNotImplemented("rgb_effects"); }
  /** Saved per-key colours (the custom effect; optional slot 0..N-1 for multi-slot boards). */
  async getKeyColors(_slot = 0, _signal?: AbortSignal): Promise<KeyMap<Rgb>> { throw new FeatureNotImplemented("rgb_effects"); }
  async setKeyColors(_colors: KeyMap<Rgb>, _slot = 0): Promise<void> { throw new FeatureNotImplemented("rgb_effects"); }

  // ---- light bar / side lighting (rgb_side) -----------------------------------
  async getSideLighting(_signal?: AbortSignal): Promise<SideLightingInfo> { throw new FeatureNotImplemented("rgb_side"); }
  async setSideLighting(_change: Partial<SideLightingSettings>): Promise<void> { throw new FeatureNotImplemented("rgb_side"); }

  // ---- profiles -------------------------------------------------------------
  /** False when the keyboard stores numbered profiles without text names. */
  readonly canRenameProfiles: boolean = true;
  async getProfiles(_signal?: AbortSignal): Promise<ProfileInfo> { throw new FeatureNotImplemented("profiles"); }
  /** Every setting changes with the profile; callers reload what they show. */
  async setActiveProfile(_index: number): Promise<void> { throw new FeatureNotImplemented("profiles"); }
  async renameProfile(_index: number, _name: string): Promise<void> { throw new FeatureNotImplemented("profiles"); }

  // ---- remapping ------------------------------------------------------------
  /** Keymap layers (0 = base). */
  readonly layers: number = 0;
  /** Number of keymap layers stored per onboard profile (null = all `layers` are per-profile). */
  readonly profileLayers: number | null = null;
  /** Name of the action-keycode catalogue: public/keycodes/<name>.json. */
  readonly keycodeSet: string | null = null;
  /** Optional keycode codec for modifier combos, macro bindings, and Fn relocation. */
  readonly keycodeCodec: KeycodeCodec | null = null;
  /** Which action keycodes advanced keys accept (null = every code in the catalogue). */
  readonly advancedKeyCode: ((code: number) => boolean) | null = null;
  /** Key id -> action keycode. */
  async getKeymap(_layer: number, _signal?: AbortSignal): Promise<KeyMap<number>> { throw new FeatureNotImplemented("remap"); }
  async setKeymap(_layer: number, _changes: KeyMap<number>): Promise<void> { throw new FeatureNotImplemented("remap"); }

  // ---- onboard macros (macros) ----------------------------------------------
  /** Codec describing onboard macro limits, byte accounting, playback modes, and mouse actions. */
  readonly macroCodec: MacroCodec | null = null;
  async getMacros(_signal?: AbortSignal): Promise<MacroInfo> { throw new FeatureNotImplemented("macros"); }
  async setMacro(_slot: number, _events: MacroEvent[], _repeat = 1): Promise<void> { throw new FeatureNotImplemented("macros"); }
  async clearMacro(_slot: number): Promise<void> { throw new FeatureNotImplemented("macros"); }

  // ---- advanced keys --------------------------------------------------------
  /** Hardware drivers can map multiple logical IDs to one physical key. */
  samePhysicalKey(a: string, b: string): boolean { return a === b; }
  /** Subset of editable advanced-key types supported by this driver (null = all). */
  readonly advancedKeyTypes: ReadonlySet<import("../types.ts").AdvancedKeyType> | null = null;
  /** Driver-specific bounds and mode options for editing advanced keys. */
  readonly advancedKeyConstraints: AdvancedKeyConstraints = DEFAULT_ADVANCED_KEY_CONSTRAINTS;
  async getAdvancedKeys(_signal?: AbortSignal): Promise<AdvancedKey[]> { throw new FeatureNotImplemented("advanced_keys"); }
  /** Replaces whatever the key (and `other`, for pairs) had. */
  async setAdvancedKey(_item: AdvancedKey): Promise<void> { throw new FeatureNotImplemented("advanced_keys"); }
  /** Back to a normal key (a pair's partner too). */
  async clearAdvancedKey(_keyId: string): Promise<void> { throw new FeatureNotImplemented("advanced_keys"); }

  // ---- device settings (polling_rate, os_mode) ------------------------------
  async getDeviceSettings(_signal?: AbortSignal): Promise<DeviceSettings> { throw new FeatureNotImplemented("polling_rate"); }
  /** A polling-rate change makes the keyboard re-enumerate on USB (WebHID: it disconnects
   *  and comes back); `reconnects` tells the UI to expect that. */
  async setDeviceSettings(_change: DeviceSettings): Promise<{ reconnects?: boolean } | void> {
    throw new FeatureNotImplemented("polling_rate");
  }
}

export type DriverClass = (new (definition: KeyboardDefinition) => Driver) & { id: string; label: string };
