// Pure live RGB frame generators for Screen Color Sync (Ambilight) and Audio / Music
// Visualizer streaming over `rgb_live` (Epomaker 0x0F SYNC_COLOR, AULA 0x17, Demo).
// Framework-free with explicit .ts imports so Node tests can exercise them directly.

import type { KeyMap, Rgb } from "./types.ts";
import type { KeyPoint } from "./wave.ts";

export interface ScreenSyncOptions {
  /** Output brightness scale in [0, 1]. */
  brightness: number;
  /** Saturation boost factor (e.g. 1.0 = natural, 1.4 = vivid). */
  saturation: number;
}

export type AudioVisMode = "bars" | "separate" | "intersect" | "pulse" | "wave";

export interface AudioVisOptions {
  mode: AudioVisMode;
  /** Output brightness scale in [0, 1]. */
  brightness: number;
  rainbow: boolean;
  color: Rgb;
  /** Gain / sensitivity multiplier (e.g. 0.5..2.5). */
  sensitivity: number;
  /** Slowly advancing phase in [0, 1) for rainbow cycling / wave motion. */
  phase: number;
}

function clampByte(v: number): number {
  return Math.max(0, Math.min(255, Math.round(v)));
}

function hslToRgbLocal(hue: number, s: number, l: number): Rgb {
  const h = ((hue % 360) + 360) % 360;
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [Math.round(f(0) * 255), Math.round(f(8) * 255), Math.round(f(4) * 255)];
}

function layoutBounds(pts: KeyPoint[]) {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, maxX, spanX: maxX - minX || 1, minY, maxY, spanY: maxY - minY || 1 };
}

/**
 * Sample a downscaled RGBA video/screen frame onto keyboard key coordinates.
 * Each key averages a small 3x3 pixel neighbourhood around its normalized (x, y) position
 * and applies saturation boost + brightness scaling.
 */
export function sampleScreenToKeys(
  pts: KeyPoint[],
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  opts: ScreenSyncOptions,
): KeyMap<Rgb> {
  const out: KeyMap<Rgb> = {};
  if (!pts.length || width <= 0 || height <= 0 || rgba.length < width * height * 4) return out;

  const { minX, spanX, minY, spanY } = layoutBounds(pts);
  const bright = Math.max(0, Math.min(1, opts.brightness));
  const sat = Math.max(0, Math.min(3, opts.saturation));

  for (const p of pts) {
    const nx = (p.x - minX) / spanX;
    const ny = (p.y - minY) / spanY;
    const cx = Math.min(width - 1, Math.max(0, Math.round(nx * (width - 1))));
    const cy = Math.min(height - 1, Math.max(0, Math.round(ny * (height - 1))));

    let rs = 0, gs = 0, bs = 0, count = 0;
    for (let dy = -1; dy <= 1; dy++) {
      const py = cy + dy;
      if (py < 0 || py >= height) continue;
      for (let dx = -1; dx <= 1; dx++) {
        const px = cx + dx;
        if (px < 0 || px >= width) continue;
        const off = (py * width + px) * 4;
        rs += rgba[off];
        gs += rgba[off + 1];
        bs += rgba[off + 2];
        count++;
      }
    }
    if (!count) {
      out[p.id] = [0, 0, 0];
      continue;
    }
    let r = rs / count;
    let g = gs / count;
    let b = bs / count;
    if (sat !== 1) {
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      r = lum + (r - lum) * sat;
      g = lum + (g - lum) * sat;
      b = lum + (b - lum) * sat;
    }
    out[p.id] = [clampByte(r * bright), clampByte(g * bright), clampByte(b * bright)];
  }
  return out;
}

/**
 * Render one frame of an audio-reactive per-key RGB visualizer from FFT magnitude bins (0..255).
 * - `bars`: classic bottom-up spectrum analyzer across keyboard columns (Music Follow: Upright).
 * - `separate`: mirrored split spectrum growing outward from the vertical midpoint (Music Follow: Separate).
 * - `intersect`: interleaved left-to-right and right-to-left crossing bars (Music Follow: Intersect).
 * - `pulse`: global energy pulse modulated by per-column frequency colour.
 * - `wave`: centre-outward energy ripple driven by bass/mid/treble bands.
 */
export function renderAudioVisualizer(
  pts: KeyPoint[],
  bins: Uint8Array,
  opts: AudioVisOptions,
): KeyMap<Rgb> {
  const out: KeyMap<Rgb> = {};
  if (!pts.length) return out;

  const { minX, spanX, minY, spanY } = layoutBounds(pts);
  const bright = Math.max(0, Math.min(1, opts.brightness));
  const sens = Math.max(0.1, Math.min(4, opts.sensitivity));
  const phase = ((opts.phase % 1) + 1) % 1;
  const nBins = bins.length;

  // Use the lower 65% of FFT bins (where musical energy lives) with a mild log curve.
  const usableBins = Math.max(1, Math.floor(nBins * 0.65));
  const bandEnergy = (nx: number): number => {
    if (nBins === 0) return 0;
    const t = Math.max(0, Math.min(1, nx));
    const idx = Math.min(usableBins - 1, Math.floor(Math.pow(t, 1.5) * usableBins));
    const lo = Math.max(0, idx - 1);
    const hi = Math.min(usableBins - 1, idx + 1);
    let sum = 0;
    for (let i = lo; i <= hi; i++) sum += bins[i];
    return Math.min(1, (sum / ((hi - lo + 1) * 255)) * sens);
  };

  let overall = 0;
  let bass = 0;
  if (nBins > 0) {
    let total = 0;
    for (let i = 0; i < usableBins; i++) total += bins[i];
    overall = Math.min(1, (total / (usableBins * 255)) * sens * 1.4);
    const bassEnd = Math.max(1, Math.min(usableBins, Math.ceil(nBins * 0.08)));
    let bSum = 0;
    for (let i = 0; i < bassEnd; i++) bSum += bins[i];
    bass = Math.min(1, (bSum / (bassEnd * 255)) * sens);
  }

  const barLevel = (pos: number, level: number): number => {
    if (level <= 0.02) return 0;
    if (pos <= level) return 0.25 + 0.75 * Math.min(1, (level - pos) * 3 + 0.35);
    const overhang = pos - level;
    return overhang < 0.16 ? (1 - overhang / 0.16) * 0.25 : 0;
  };

  for (const p of pts) {
    const nx = (p.x - minX) / spanX; // 0 left .. 1 right
    const ny = (p.y - minY) / spanY; // 0 top .. 1 bottom
    const fromBottom = 1 - ny; // 0 bottom .. 1 top

    const baseRgb: Rgb = opts.rainbow
      ? hslToRgbLocal((nx * 300 + phase * 360) % 360, 1, 0.5)
      : opts.color;

    let intensity = 0;
    if (opts.mode === "bars") {
      intensity = barLevel(fromBottom, bandEnergy(nx));
    } else if (opts.mode === "separate") {
      const fromMid = Math.abs(ny - 0.5) * 2; // 0 at vertical centre .. 1 at top/bottom edge
      intensity = barLevel(fromMid, bandEnergy(Math.abs(nx - 0.5) * 2));
    } else if (opts.mode === "intersect") {
      const leftToRight = barLevel(fromBottom, bandEnergy(nx));
      const rightToLeft = barLevel(ny, bandEnergy(1 - nx));
      intensity = Math.max(leftToRight, rightToLeft);
    } else if (opts.mode === "pulse") {
      const local = bandEnergy(nx);
      intensity = Math.min(1, overall * 0.65 + local * 0.5);
    } else {
      // "wave": concentric energy ring expanding from keyboard centre
      const dist = Math.hypot((nx - 0.5) * 2, (ny - 0.5) * 2) / Math.SQRT2;
      const band = bandEnergy(dist);
      const ripple = 0.5 + 0.5 * Math.cos(2 * Math.PI * (dist * 1.5 - phase * 2));
      intensity = Math.min(1, (0.3 + 0.7 * ripple) * Math.max(bass * 0.85, band));
    }

    const scale = intensity * bright;
    out[p.id] = [
      clampByte(baseRgb[0] * scale),
      clampByte(baseRgb[1] * scale),
      clampByte(baseRgb[2] * scale),
    ];
  }
  return out;
}
