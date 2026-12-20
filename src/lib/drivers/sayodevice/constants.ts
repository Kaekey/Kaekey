// Constants, bounds validation, and unit helpers for SayoDevice v2 drivers.
// See docs/protocols/sayodevice.md for wire units and observed vendor limits.

import type { TravelLimits } from "../../types.ts";

export const REPLY_TIMEOUT_MS = 1500;

export function requireFinite(v: number, what: string): void {
  if (!Number.isFinite(v)) throw new Error(`${what} must be a finite number`);
}

/** Validate a millimetre value against [min, max] (no silent truncation) and convert to µm. */
export function checkedUm(mm: number, min: number, max: number, what: string): number {
  requireFinite(mm, what);
  // Allow tiny IEEE-754 rounding slack at boundaries (e.g. 0.01 * 1000) without accepting out-of-range values.
  const minUm = Math.round(min * 1000);
  const maxUm = Math.round(max * 1000);
  const um = Math.round(mm * 1000);
  if (um < minUm || um > maxUm) {
    throw new Error(`${what} ${mm} mm is out of range (${min}–${max} mm)`);
  }
  return um;
}

export function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}

export function actuationRange(travel: TravelLimits): [number, number] {
  return [travel.min, travel.max];
}

export function rtRange(travel: TravelLimits): [number, number] {
  return [travel.rtMin, travel.rtMax];
}
