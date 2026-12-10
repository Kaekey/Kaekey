// Shared types. Framework-free: drivers and definitions never import Svelte.

/** One key in a keyboard definition (public/keyboards/*.json). */
export interface KeyDef {
  /** Unique id within the keyboard; how the UI and drivers address the key. */
  id: string;
  /** Short text printed on the key. */
  label: string;
  /** Optional long, unambiguous name ("Left Shift") for lists and tooltips. */
  name?: string;
  /** Width in key units (default 1). */
  w?: number;
  /** Height in key units (default 1, e.g. 2 for JIS/ISO Enter). */
  h?: number;
  /** Gap before the key, in key units (default 0). */
  x?: number;
  /** Driver-specific fields (e.g. AULA matrix keycode or Epomaker matrix slot). The UI ignores them. */
  [driverField: string]: unknown;
}

export interface TravelLimits {
  min: number;    // actuation range, mm
  max: number;
  step: number;
  rtMin: number;  // rapid-trigger sensitivity range, mm
  rtMax: number;
}

export interface UsbId {
  vid: number;
  pid: number;
  usagePage?: number;
  usage?: number;
  /** Wireless 2.4 GHz receiver mode: "spi" (direct forward + 0xF7/0xFC cache read, e.g. 0x3151:0x5038)
   *  or true / "relay" (0xF7 + 0xF6 select + payload + 0xFC relay, e.g. 0x39AB:0x9019). */
  dongle?: boolean | "spi" | "relay";
}

export interface KeyboardDefinition {
  id: string;
  name: string;
  vendor?: string;
  /** Hardware driver id for real devices (see drivers/registry.ts). */
  driver: string;
  usb?: UsbId[];
  travel: TravelLimits;
  /** Rows of keys, top to bottom. */
  layout: KeyDef[][];
  /** Driver-specific switches (e.g. AULA: {"superResponse": true} where the keyboard has it). */
  driverOptions?: Record<string, unknown>;
  /** Optional static firmware switch calibration presets when not queried dynamically from firmware. */
  switchTypes?: SwitchOption[];
}

export interface SwitchOption {
  id: number;
  name: string;
  /** Published total travel range (informational). */
  travel?: string;
  /** Published initial -> bottom-out magnetic flux (informational). */
  flux?: string;
  /** Accent colour for the keyboard overlay (or stem colour fallback). */
  color?: string;
  /** Canonical switch catalog ID this firmware preset corresponds to (e.g. "native-2", "leobog-wing-chun"). */
  catalogId?: string;
  /** Optional physical specs when not linked to a known catalog entry. */
  brand?: string;
  travelMm?: number;
  initFluxGs?: number;
  bottomFluxGs?: number;
  housingColor?: string;
  translucent?: boolean;
  boxStem?: boolean;
  stemShape?: "cross" | "box" | "circle" | "delta";
  housingShape?: "square" | "ufo";
  forceRange?: string;
  sound?: "thocky" | "creamy" | "clacky" | "muted" | "silent";
  polarity?: "N-down" | "S-down";
  notes?: string;
}

export interface KeySettings {
  actuation: number;       // mm
  release?: number;        // mm (independent release point, if supported)
  rt: boolean;
  rtPress: number;         // mm
  rtRelease: number;       // mm
  topDeadzone?: number;    // mm (0.00..1.00)
  bottomDeadzone?: number; // mm (0.00..1.00)
  switchType?: number;     // per-key firmware magnetic switch LUT index
}

export interface DeadzoneChange {
  top?: number;     // mm
  bottom?: number;  // mm
  release?: number; // mm
}

export type Rgb = [number, number, number];
export type KeyMap<T> = Record<string, T>;

/** Hardware-supported direction or variant control for a saved effect. */
export type EffectDirectionControl =
  | { kind: "angle"; angles: { value: number; angle: number; label: string }[] }
  | { kind: "variant"; options: { value: number; label: string }[] };

/** Saved lighting (rgb_effects). */
export interface LightingSettings {
  on: boolean;
  /** Index into LightingInfo.effects. */
  effect: number;
  brightness: number;    // 0..LightingInfo.maxBrightness
  speed: number;         // 0..LightingInfo.maxSpeed
  direction: boolean;    // reversed animation direction (legacy 2-way flag)
  /** Hardware direction/variant value when the effect supports one (e.g. 0..3 on Epomaker Wave). */
  option?: number;
  sleepMinutes: number;  // 0 = never
  /** Static effect: colour slot 0-6, or 7 = multicolour. */
  staticColor: number;
  /** Animated effects: 0 = rainbow, 1-7 = colour slot. */
  effectColor: number;
  colors: Rgb[];         // colour slots
  superResponse: boolean;
}

export interface LightingInfo {
  settings: LightingSettings;
  effects: string[];
  /** Effect index that shows the saved per-key colours, if any. */
  customEffect?: number;
  /** Number of onboard per-key custom colour slots (default 1 when omitted). */
  customSlots?: number;
  staticEffect?: number;
  maxBrightness: number;
  maxSpeed: number;
  sleepOptions: number[];
  /** Per-effect direction/variant controls keyed by index into `effects`. */
  effectDirections?: Record<number, EffectDirectionControl>;
}

/** Saved light bar / side-strip lighting (rgb_side). */
export interface SideLightingSettings {
  on: boolean;
  /** Index into SideLightingInfo.effects. */
  effect: number;
  brightness: number;
  speed: number;
  rainbow: boolean;
  color: Rgb;
}

export interface SideLightingInfo {
  settings: SideLightingSettings;
  effects: string[];
  staticEffect?: number;
  /** Effect indices that are always rainbow/multicolour (colour picker hidden). */
  alwaysRainbow?: number[];
  minBrightness?: number;
  maxBrightness: number;
  maxSpeed: number;
}

export interface ProfileInfo {
  active: number;
  /** One per onboard profile; "" = unnamed. */
  names: string[];
}

export interface SleepTimers {
  /** Bluetooth backlight-off timeout in minutes (0 = never). */
  btSleepMin: number;
  /** 2.4 GHz backlight-off timeout in minutes (0 = never). */
  rf24SleepMin: number;
  /** Bluetooth deep-sleep timeout in minutes (0 = never). */
  btDeepSleepMin: number;
  /** 2.4 GHz deep-sleep timeout in minutes (0 = never). */
  rf24DeepSleepMin: number;
}

export interface DeviceSettings {
  pollingRate?: number;     // Hz
  pollingRates?: number[];
  osMode?: "win" | "mac";
  autoOs?: boolean;
  /** Active Fn layer index triggered when holding Fn (0 = Fn1, 1 = Fn2, 2 = Fn3). */
  fnIndex?: number;
  winLock?: boolean;
  debounce?: number;        // 1..10
  antiGhosting?: boolean;
  rtStability?: number;     // 0..3
  wasdSwap?: boolean;
  switchType?: number;      // 0..5
  sleepTimers?: SleepTimers;
}

/** One entry of a driver's action-keycode catalogue (public/keycodes/<driver>.json). */
export interface Keycode {
  code: number;
  name: string;
  group: string;
  /** Shown before assigning (e.g. factory reset). */
  warn?: string;
}

/** Single keyboard press/release event inside an onboard macro. */
export interface MacroEvent {
  /** USB HID Usage ID (4..239). */
  code: number;
  /** True = key down, false = key up. */
  down: boolean;
  /** Delay after this event in milliseconds (0..65535). */
  delayMs: number;
}

/** Decoded onboard macro slot. */
export interface MacroSlot {
  slot: number;
  repeat: number;
  events: MacroEvent[];
  bytesUsed?: number;
}

export interface MacroInfo {
  count: number;
  maxBytes: number;
  slots: MacroSlot[];
}

/** Advanced keys. `key` / `other` are key ids; actions are keycodes; depths in mm. */
export type AdvancedKey =
  | { type: "mod_tap"; key: string; tap: number; hold: number; holdMs: number }
  | { type: "toggle"; key: string; code: number; holdMs: number }
  | { type: "release"; key: string; code: number }
  | { type: "dks"; key: string; codes: number[]; masks: number[]; depth: number }
  | { type: "multi_point"; key: string; codes: number[]; depths: number[] }
  | { type: "socd"; key: string; other: string; mode: number }
  | { type: "depth_duel"; key: string; other: string }
  | { type: "combo_burst"; key: string; codes: number[] }
  | { type: "macro"; key: string; slot?: number; mode?: number }
  | { type: "unknown"; key: string };

export type AdvancedKeyType = AdvancedKey["type"];
