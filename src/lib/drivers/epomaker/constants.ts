// Epomaker RY5088 protocol metadata tables, travel bounds, and pure helpers.

import { KEY_LIGHT_MODE, SIDE_LIGHT_MODE } from "../../core/epomaker-core.ts";
import type { AdvancedKeyType, EffectDirectionControl, SwitchOption } from "../../types.ts";

/** Hardcoded RY5088 firmware switch calibration LUT presets (SUBOP 252, IDs 0..5). */
export const EPOMAKER_SWITCH_TYPES: readonly SwitchOption[] = [
  { id: 0, catalogId: "native-0", name: "Outemu (高特 / Stock)", travel: "3.5–4.0 mm", flux: "~100–150 → 580–800+ Gs" },
  { id: 1, catalogId: "native-1", name: "Gateron Magnetic Jade (磁玉)", travel: "3.5 ± 0.2 mm", flux: "120±15 → 700–800±80 Gs" },
  { id: 2, catalogId: "native-2", name: "Gateron Magnetic Jade Pro (磁玉pro)", travel: "3.5 ± 0.1 mm", flux: "120±8 → 700±30 Gs" },
  { id: 3, catalogId: "native-3", name: "Gateron Magnetic Jade Gaming (磁玉gaming)", travel: "3.5 ± 0.1 mm", flux: "120±8 → 700±30 Gs" },
  { id: 4, catalogId: "native-4", name: "TTC Uranus (天王 / Tianwang)", travel: "3.5 ± 0.2 mm", flux: "90±15 → 480±70 Gs" },
  { id: 5, catalogId: "native-5", name: "TTC Magneto / KOM (万磁王 / WanCiWang)", travel: "3.4–3.5 mm", flux: "90–100±15 → 480–640±60 Gs" },
];

export const EPOMAKER_EFFECT_ENTRIES: readonly [number, string][] = [
  [KEY_LIGHT_MODE.alwaysOn, "Static"],
  [KEY_LIGHT_MODE.breath, "Breath"],
  [KEY_LIGHT_MODE.neon, "Neon"],
  [KEY_LIGHT_MODE.wave, "Wave"],
  [KEY_LIGHT_MODE.ripple, "Ripple"],
  [KEY_LIGHT_MODE.raindrop, "Raindrop"],
  [KEY_LIGHT_MODE.snake, "Snake"],
  [KEY_LIGHT_MODE.pressAction, "Press Action"],
  [KEY_LIGHT_MODE.converge, "Converge"],
  [KEY_LIGHT_MODE.sineWave, "Sine Wave"],
  [KEY_LIGHT_MODE.kaleidoscope, "Kaleidoscope"],
  [KEY_LIGHT_MODE.lineWave, "Line Wave"],
  [KEY_LIGHT_MODE.laser, "Laser"],
  [KEY_LIGHT_MODE.circleWave, "Circle Wave"],
  [KEY_LIGHT_MODE.dazzling, "Dazzling"],
  [KEY_LIGHT_MODE.rainDown, "Rain Down"],
  [KEY_LIGHT_MODE.meteor, "Meteor"],
  [KEY_LIGHT_MODE.pressActionOff, "Press Action Off"],
  [KEY_LIGHT_MODE.train, "Train"],
  [KEY_LIGHT_MODE.fireworks, "Fireworks"],
  [KEY_LIGHT_MODE.musicFollow2, "Music Follow (Bars)"],
  [KEY_LIGHT_MODE.musicFollow3, "Music Follow (Reactive)"],
  [KEY_LIGHT_MODE.userPicture, "Custom (per-key)"],
];

export const EPOMAKER_EFFECTS = EPOMAKER_EFFECT_ENTRIES.map(([, label]) => label);
export const EPOMAKER_SLEEP_OPTIONS = [0, 1, 2, 3, 5, 10, 15, 20, 30, 60];

/** Hardware-supported direction/variant options per saved effect index. */
export const EPOMAKER_EFFECT_DIRECTIONS: Record<number, EffectDirectionControl> = {
  // Wave (mode 4): 0=right (0 deg), 1=left (180 deg), 2=down (90 deg), 3=up (270 deg)
  3: {
    kind: "angle",
    angles: [
      { value: 0, angle: 0, label: "Left → Right" },
      { value: 2, angle: 90, label: "Top → Bottom" },
      { value: 1, angle: 180, label: "Right → Left" },
      { value: 3, angle: 270, label: "Bottom → Top" },
    ],
  },
  // Snake (mode 7)
  6: { kind: "variant", options: [{ value: 0, label: "Z-pattern" }, { value: 1, label: "Spiral" }] },
  // Kaleidoscope (mode 11)
  10: { kind: "variant", options: [{ value: 0, label: "Outward" }, { value: 1, label: "Inward" }] },
  // Line Wave (mode 12)
  11: {
    kind: "angle",
    angles: [
      { value: 0, angle: 0, label: "Left → Right" },
      { value: 1, angle: 180, label: "Right → Left" },
    ],
  },
  // Circle Wave (mode 15)
  13: { kind: "variant", options: [{ value: 0, label: "Counter-clockwise" }, { value: 1, label: "Clockwise" }] },
  // Music Follow 2 (mode 22): 0=upright, 1=separate, 2=intersect
  20: {
    kind: "variant",
    options: [
      { value: 0, label: "Upright" },
      { value: 1, label: "Separate" },
      { value: 2, label: "Intersect" },
    ],
  },
};

export const EPOMAKER_SIDE_EFFECT_ENTRIES: readonly [number, string][] = [
  [SIDE_LIGHT_MODE.alwaysOn, "Static"],
  [SIDE_LIGHT_MODE.breath, "Breath"],
  [SIDE_LIGHT_MODE.neon, "Neon"],
  [SIDE_LIGHT_MODE.wave, "Wave"],
  [SIDE_LIGHT_MODE.snake, "Snake"],
];
export const EPOMAKER_SIDE_EFFECTS = EPOMAKER_SIDE_EFFECT_ENTRIES.map(([, label]) => label);
export const SIDE_MODE_TO_IDX = new Map<number, number>(EPOMAKER_SIDE_EFFECT_ENTRIES.map(([m], i) => [m, i]));
export const SIDE_NEON_IDX = 2;

export const EPOMAKER_ADVANCED_KEY_TYPES: ReadonlySet<AdvancedKeyType> = new Set<AdvancedKeyType>([
  "mod_tap",
  "toggle",
  "dks",
  "socd",
  "combo_burst",
]);

export const MODE_TO_EFFECT_IDX = new Map<number, number>(EPOMAKER_EFFECT_ENTRIES.map(([m], i) => [m, i]));
export const CUSTOM_EFFECT_IDX = EPOMAKER_EFFECT_ENTRIES.length - 1;

export const MIN_ACTUATION_MM = 0.1;
export const MAX_ACTUATION_MM = 3.3;
export const MIN_RT_MM = 0.01;
export const MAX_RT_MM = 2.0;
export const MIN_DEADZONE_MM = 0.0;
export const MAX_DEADZONE_MM = 1.0;
export const MIN_DKS_MM = 0.5;
export const MAX_DKS_MM = 2.5;

export const sleep = (ms: number) => (ms > 0 ? new Promise<void>((r) => setTimeout(r, ms)) : Promise.resolve());
export const round2 = (v: number) => Math.round(v * 100) / 100;
export const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
export function requireFinite(v: number, what: string): number {
  if (typeof v !== "number" || !Number.isFinite(v)) throw new Error(`${what} must be a finite number`);
  return v;
}
export const u16le = (buf: Uint8Array, off: number) => (off + 1 < buf.length ? buf[off] | (buf[off + 1] << 8) : 0);

export function validOptionForEffect(effectIdx: number, opt: number): number {
  const ctrl = EPOMAKER_EFFECT_DIRECTIONS[effectIdx];
  if (!ctrl) return 0;
  const vals = ctrl.kind === "angle" ? ctrl.angles.map((a) => a.value) : ctrl.options.map((o) => o.value);
  return vals.includes(opt) ? opt : vals[0];
}
