// Static per-family metadata shared across hardware drivers, LocalServerDriver, and DemoDriver.
//
// Only immutable family-level defaults live here. Negotiated capabilities (e.g. protocol-gated
// deadzones or telemetry) and device-reported switch tables stay per driver instance.

import type { AdvancedKeyType, DeviceSettings, SwitchOption } from "../types.ts";
import { AULA_DEMO_SWITCH_IDS, aulaSwitchOptions } from "./aula/switches.ts";
import {
  DEFAULT_ADVANCED_KEY_CONSTRAINTS,
  type AdvancedKeyConstraints,
  type KeycodeCodec,
  type MacroCodec,
} from "./base.ts";
import {
  EPOMAKER_ADVANCED_KEY_CONSTRAINTS,
  EPOMAKER_KEYCODE_CODEC,
  EPOMAKER_MACRO_CODEC,
} from "./epomaker/codecs.ts";
import { EPOMAKER_ADVANCED_KEY_TYPES, EPOMAKER_SWITCH_TYPES } from "./epomaker/constants.ts";

export interface DriverFamilyMeta {
  readonly id: string;
  readonly layers: number;
  /** Number of keymap layers stored per onboard profile (null = all `layers` are per-profile). */
  readonly profileLayers: number | null;
  readonly keycodeSet: string | null;
  readonly keycodeCodec: KeycodeCodec | null;
  readonly macroCodec: MacroCodec | null;
  readonly canRenameProfiles: boolean;
  readonly switchesGlobal: boolean;
  readonly releasePoint: boolean;
  /** Static firmware switch calibration presets when not dynamically queried from firmware. */
  readonly defaultSwitchTypes: readonly SwitchOption[];
  /** Representative switch presets used in Demo mode when the definition provides none. */
  readonly demoSwitchTypes: readonly SwitchOption[];
  /** Subset of editable advanced-key types supported by this family (null = all). */
  readonly advancedKeyTypes: ReadonlySet<AdvancedKeyType> | null;
  /** Predicate for action keycodes accepted inside advanced keys (null = all). */
  readonly advancedKeyCode: ((code: number) => boolean) | null;
  /** Driver-specific constraints for advanced-key UI controls. */
  readonly advancedKeyConstraints: AdvancedKeyConstraints;
  /** Transparent keycode on Fn layers (Demo defaults). */
  readonly transparentKeycode: number;
  /** Number of custom per-key lighting slots advertised in Demo mode. */
  readonly demoCustomSlots: number;
  /** Default device settings template for Demo mode. */
  readonly demoDeviceSettings: DeviceSettings;
  /** Optional resolver for numeric switch IDs reported by firmware / local server (e.g. AULA order 118). */
  readonly resolveSwitchIds?: (ids: number[]) => SwitchOption[];
}

const DEFAULT_POLLING_RATES = [8000, 4000, 2000, 1000, 500, 250, 125];

const AULA_DEMO_SWITCHES: readonly SwitchOption[] = Object.freeze(aulaSwitchOptions([...AULA_DEMO_SWITCH_IDS]));

export const DRIVER_FAMILIES: Readonly<Record<string, DriverFamilyMeta>> = Object.freeze({
  aula: Object.freeze<DriverFamilyMeta>({
    id: "aula",
    layers: 4,
    profileLayers: null,
    keycodeSet: "aula",
    keycodeCodec: null,
    macroCodec: null,
    canRenameProfiles: true,
    switchesGlobal: false,
    releasePoint: false,
    defaultSwitchTypes: [],
    demoSwitchTypes: AULA_DEMO_SWITCHES,
    advancedKeyTypes: new Set<AdvancedKeyType>(["mod_tap", "toggle", "release", "dks", "multi_point", "socd", "depth_duel"]),
    advancedKeyCode: (code) => code >= 0 && code <= 0xffff,
    advancedKeyConstraints: DEFAULT_ADVANCED_KEY_CONSTRAINTS,
    transparentKeycode: 1,
    demoCustomSlots: 1,
    demoDeviceSettings: {
      pollingRate: 1000,
      pollingRates: DEFAULT_POLLING_RATES,
      osMode: "win",
      winLock: false,
    },
    resolveSwitchIds: aulaSwitchOptions,
  }),
  epomaker: Object.freeze<DriverFamilyMeta>({
    id: "epomaker",
    layers: 4,
    profileLayers: 1,
    keycodeSet: "epomaker",
    keycodeCodec: EPOMAKER_KEYCODE_CODEC,
    macroCodec: EPOMAKER_MACRO_CODEC,
    canRenameProfiles: false,
    switchesGlobal: true,
    releasePoint: true,
    defaultSwitchTypes: EPOMAKER_SWITCH_TYPES,
    demoSwitchTypes: EPOMAKER_SWITCH_TYPES,
    advancedKeyTypes: EPOMAKER_ADVANCED_KEY_TYPES,
    advancedKeyCode: (code: number) => code > 0 && code <= 0xff,
    advancedKeyConstraints: EPOMAKER_ADVANCED_KEY_CONSTRAINTS,
    transparentKeycode: 0,
    demoCustomSlots: 5,
    demoDeviceSettings: {
      pollingRate: 1000,
      pollingRates: DEFAULT_POLLING_RATES,
      osMode: "win",
      autoOs: false,
      fnIndex: 0,
      debounce: 3,
      antiGhosting: true,
      rtStability: 1,
      wasdSwap: false,
      switchType: 0,
      sleepTimers: { btSleepMin: 5, rf24SleepMin: 5, btDeepSleepMin: 30, rf24DeepSleepMin: 30 },
    },
  }),
  sayodevice: Object.freeze<DriverFamilyMeta>({
    id: "sayodevice",
    layers: 0,
    profileLayers: null,
    keycodeSet: null,
    keycodeCodec: null,
    macroCodec: null,
    canRenameProfiles: true,
    switchesGlobal: false,
    releasePoint: true,
    defaultSwitchTypes: [],
    demoSwitchTypes: [],
    advancedKeyTypes: null,
    advancedKeyCode: null,
    advancedKeyConstraints: DEFAULT_ADVANCED_KEY_CONSTRAINTS,
    transparentKeycode: 1,
    demoCustomSlots: 1,
    demoDeviceSettings: {
      pollingRate: 1000,
      pollingRates: DEFAULT_POLLING_RATES,
      osMode: "win",
      winLock: false,
    },
  }),
});

/** Look up static family defaults by `definition.driver` (returns null for unknown families). */
export function getFamilyMeta(driverId: string): DriverFamilyMeta | null {
  return DRIVER_FAMILIES[driverId] ?? null;
}

/** Default macro codec used by DemoDriver when simulating macros for families without onboard macros. */
export const DEMO_FALLBACK_MACRO_CODEC: MacroCodec = EPOMAKER_MACRO_CODEC;
