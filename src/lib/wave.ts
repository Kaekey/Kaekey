// Pure 2D angled-wave colour generator for live per-key RGB streaming (works on any keyboard
// with `rgb_live`, e.g. Epomaker 0x0F SYNC_COLOR and AULA 0x17 CMD_RGB_LIVE_SET).
// Framework-free with explicit .ts imports so Node tests can exercise it directly.

import type { KeyDef, KeyMap, Rgb } from "./types.ts";

export interface KeyPoint {
  id: string;
  x: number;
  y: number;
}

export interface WaveOptions {
  /** Wave travel direction in degrees: 0 = L->R, 90 = T->B, 180 = R->L, 270 = B->T. */
  angleDeg: number;
  /** Advancing phase in [0, 1); increasing phase moves the wave along `angleDeg`. */
  phase: number;
  /** Rainbow spectrum when true; single-colour travelling crest when false. */
  rainbow: boolean;
  /** Base RGB colour when `rainbow` is false. */
  color: Rgb;
  /** Output brightness scale in [0, 1] (default 1). */
  brightness?: number;
}

function hslToRgbLocal(hue: number, s: number, l: number): Rgb {
  const h = ((hue % 360) + 360) % 360;
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [Math.round(f(0) * 255), Math.round(f(8) * 255), Math.round(f(4) * 255)];
}

/** Extract each key's 2D centre coordinates (in keycap units) from a keyboard layout. */
export function keyCenters(layout: KeyDef[][]): KeyPoint[] {
  const pts: KeyPoint[] = [];
  for (let rowIdx = 0; rowIdx < layout.length; rowIdx++) {
    let x = 0;
    for (const k of layout[rowIdx]) {
      x += k.x ?? 0;
      const w = k.w ?? 1;
      const h = k.h ?? 1;
      pts.push({ id: k.id, x: x + w / 2, y: rowIdx + h / 2 });
      x += w;
    }
  }
  return pts;
}

/** Normalize an angle to an integer in 0..359. */
export function normalizeAngle(deg: number): number {
  return ((Math.round(deg) % 360) + 360) % 360;
}

/** Shortest angular distance between two angles in degrees (0..180). */
export function angularDistance(a: number, b: number): number {
  const d = Math.abs(normalizeAngle(a) - normalizeAngle(b));
  return d > 180 ? 360 - d : d;
}

const COMPASS_LABELS = [
  "Left → Right",
  "Top-Left → Bottom-Right",
  "Top → Bottom",
  "Top-Right → Bottom-Left",
  "Right → Left",
  "Bottom-Right → Top-Left",
  "Bottom → Top",
  "Bottom-Left → Top-Right",
] as const;

export function angleLabel(deg: number): string {
  const idx = Math.round(normalizeAngle(deg) / 45) % 8;
  return COMPASS_LABELS[idx];
}

/** Render one frame of a travelling wave along `angleDeg` across `points`. */
export function renderAngledWave(points: KeyPoint[], opts: WaveOptions): KeyMap<Rgb> {
  const out: KeyMap<Rgb> = {};
  if (!points.length) return out;

  const rad = (opts.angleDeg * Math.PI) / 180;
  const dx = Math.cos(rad);
  const dy = Math.sin(rad);
  const bright = Math.max(0, Math.min(1, opts.brightness ?? 1));

  let minP = Infinity;
  let maxP = -Infinity;
  const projs = new Float64Array(points.length);
  for (let i = 0; i < points.length; i++) {
    const p = points[i].x * dx + points[i].y * dy;
    projs[i] = p;
    if (p < minP) minP = p;
    if (p > maxP) maxP = p;
  }
  const span = maxP - minP || 1;
  const phase = ((opts.phase % 1) + 1) % 1;

  for (let i = 0; i < points.length; i++) {
    const norm = (projs[i] - minP) / span; // 0 at tail, 1 at head along direction vector
    if (opts.rainbow) {
      const hue = (norm - phase) * 360;
      const [r, g, b] = hslToRgbLocal(hue, 1, 0.5);
      out[points[i].id] = [Math.round(r * bright), Math.round(g * bright), Math.round(b * bright)];
    } else {
      const wave = 0.5 + 0.5 * Math.cos(2 * Math.PI * (norm - phase));
      const level = (0.1 + 0.9 * wave * wave) * bright;
      out[points[i].id] = [
        Math.round(opts.color[0] * level),
        Math.round(opts.color[1] * level),
        Math.round(opts.color[2] * level),
      ];
    }
  }
  return out;
}
