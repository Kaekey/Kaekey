import type { Rgb } from "./types";

export const fmt = (v: number | null | undefined) => (v == null || Number.isNaN(v) ? "–" : v.toFixed(2));
export const plural = (n: number, w: string, pl = `${w}s`) => `${n} ${n === 1 ? w : pl}`;

export function hexToRgb(hex: string): Rgb {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;
}

export function rgbToHex([r, g, b]: Rgb): string {
  return "#" + [r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("");
}

export function hslToRgb(hue: number, s: number, l: number): Rgb {
  const h = ((hue % 360) + 360) % 360;
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [f(0), f(8), f(4)].map((v) => Math.round(v * 255)) as Rgb;
}

/** Black or white text, whichever reads better on the given colour. */
export function inkFor([r, g, b]: Rgb): string {
  const lin = (v: number) => (v / 255) ** 2.2;
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b) > 0.18 ? "#111" : "#fff";
}
