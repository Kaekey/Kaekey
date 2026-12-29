// AULA HE protocol metadata tables, limits, timing, and pure helpers.

import type { EffectDirectionControl } from "../../types.ts";

/** Per-key records (CMD 0x23) and colours (0x17 / 0x2A) per report. */
export const BATCH = 14;
export const REPLY_TIMEOUT_MS = 1000;
/** Writes are acknowledged; tolerate a missing ack. */
export const ACK_TIMEOUT_MS = 300;
/** Bounded wait to drain a late reply after an in-flight request is aborted. */
export const DRAIN_TIMEOUT_MS = ACK_TIMEOUT_MS;
/** Pause before re-checking a lighting write the keyboard dropped. */
export const LIGHTING_RETRY_MS = 200;
/** The keyboard reloads every setting after a profile switch. */
export const PROFILE_SWITCH_MS = 400;

/** The official app's dead-zone sliders go 0-1 mm. */
export const MAX_DEADZONE_UM = 1000;
/** Value the keyboard reports for a per-key field it doesn't keep (e.g. field 24, release point). */
export const UNSET = 0xffff;

export const AULA_EFFECTS = [
  "Static", "Rippling Water", "Tide Flux", "Soft Ripples", "Spinning Storm", "Lucky Rainbow", "Glowing Rainbow",
  "Radiant Glow", "Shifting Panes", "Wave Shift", "Shape Shift", "Sine Wave", "Smooth Flow", "Blooming Flowers",
  "Colorful Pattern", "Heavy Rain", "Eternal Pulse", "Traceless Steps", "Snow Blossoms", "Laser Beam", "Water Ripples",
  "Custom (per-key)",
];
export const AULA_SLEEP_OPTIONS = [0, 1, 2, 3, 5, 10, 15, 20, 25, 30, 45, 60, 120];
export const MAX_BRIGHTNESS = 4;
export const MAX_SPEED = 4;

const AULA_ANGLE_2WAY: EffectDirectionControl = {
  kind: "angle",
  angles: [
    { value: 0, angle: 0, label: "Left → Right" },
    { value: 1, angle: 180, label: "Right → Left" },
  ],
};
/** Effects 1-20 take a left/right direction bit (static and custom don't). */
export const AULA_EFFECT_DIRECTIONS: Record<number, EffectDirectionControl> = Object.fromEntries(
  Array.from({ length: 20 }, (_, i) => [i + 1, AULA_ANGLE_2WAY]),
);

export const chunks = <T>(xs: T[], n: number) =>
  Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));
export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
/** mm -> µm, the unit of every travel field. */
export const um = (mm: number) => Math.round(mm * 1000);

export function requireFinite(v: number, what: string): void {
  if (!Number.isFinite(v)) throw new Error(`${what} must be a finite number`);
}

/** Validate a millimetre value against [min, max] (rejecting non-finite and out-of-range values) and convert to µm. */
export function checkedUm(mm: number, min: number, max: number, what: string): number {
  requireFinite(mm, what);
  const minUm = um(min);
  const maxUm = um(max);
  const v = um(mm);
  if (v < minUm || v > maxUm) {
    throw new Error(`${what} ${mm} mm is out of range (${min}–${max} mm)`);
  }
  return v;
}
