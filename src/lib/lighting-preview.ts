// Driver-agnostic real-time lighting preview renderer.
// Turns any keyboard's reported LightingInfo (effect, palette, brightness, speed, direction)
// and saved per-key custom colours into a live KeyMap<Rgb> frame for the on-screen board.
// Framework-free with explicit .ts imports so Node unit tests can verify it directly.

import type { KeyMap, LightingInfo, LightingSettings, Rgb } from "./types.ts";
import { hslToRgb } from "./util.ts";
import { type KeyPoint, renderAngledWave } from "./wave.ts";

export type PreviewEffectKind =
  | "off"
  | "static"
  | "custom"
  | "breathing"
  | "neon"
  | "ripple"
  | "circle"
  | "rain"
  | "wave";

const DEFAULT_RGB: Rgb = [59, 130, 246];

function scaleRgb([r, g, b]: Rgb, k: number): Rgb {
  const s = Math.max(0, Math.min(1, k));
  return [Math.round(r * s), Math.round(g * s), Math.round(b * s)];
}

function boardBounds(points: KeyPoint[]) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const maxDist = Math.hypot((maxX - minX) / 2, (maxY - minY) / 2) || 1;
  return { minX, maxX, minY, maxY, cx, cy, maxDist };
}

/** Map a driver's LightingInfo + effect label to a preview renderer kind. */
export function classifyLightingEffect(info: LightingInfo): PreviewEffectKind {
  const { settings } = info;
  if (!settings.on || settings.brightness <= 0) return "off";
  if (info.staticEffect != null && settings.effect === info.staticEffect) return "static";
  if (info.customEffect != null && settings.effect === info.customEffect) return "custom";

  const name = (info.effects[settings.effect] ?? "").toLowerCase();
  if (name.includes("static") || name.includes("always on")) return "static";
  if (name.includes("custom")) return "custom";
  if (name.includes("breath") || name.includes("pulse") || name.includes("radiant")) return "breathing";
  if (name.includes("neon") || name.includes("dazzling")) return "neon";
  if (name.includes("circle") || name.includes("spinning") || name.includes("storm")) return "circle";
  if (name.includes("ripple") || name.includes("converge") || name.includes("kaleidoscope")
    || name.includes("bloom") || name.includes("firework")) return "ripple";
  if (name.includes("rain") || name.includes("snow") || name.includes("meteor")) return "rain";
  return "wave";
}

/** True when the active lighting mode animates over time (needs a frame loop). */
export function isAnimatedLightingPreview(info: LightingInfo): boolean {
  const kind = classifyLightingEffect(info);
  return kind !== "off" && kind !== "static" && kind !== "custom";
}

/** Convert hardware speed step (0..maxSpeed) to preview animation cycles per second. */
export function previewSpeedHz(settings: Pick<LightingSettings, "speed">, maxSpeed: number): number {
  const denom = Math.max(1, maxSpeed);
  const norm = Math.max(0, Math.min(1, settings.speed / denom));
  return 0.22 + norm * 0.68;
}

function resolveEffectAngle(info: LightingInfo): number {
  const { settings } = info;
  const ctrl = info.effectDirections?.[settings.effect];
  if (ctrl?.kind === "angle" && ctrl.angles.length) {
    const opt = settings.option ?? (settings.direction ? 1 : 0);
    return ctrl.angles.find((a) => a.value === opt)?.angle ?? ctrl.angles[0].angle;
  }
  return settings.direction ? 180 : 0;
}

function resolveBaseColor(settings: LightingSettings, slot: number): Rgb {
  return settings.colors[slot] ?? settings.colors[0] ?? DEFAULT_RGB;
}

/** Render one RGB preview frame for `points` matching the keyboard's active LightingInfo. */
export function renderLightingPreview(
  points: KeyPoint[],
  info: LightingInfo,
  phase = 0,
  customColors?: KeyMap<Rgb>,
): KeyMap<Rgb> {
  const out: KeyMap<Rgb> = {};
  if (!points.length) return out;

  const { settings } = info;
  const kind = classifyLightingEffect(info);
  if (kind === "off") {
    for (const p of points) out[p.id] = [0, 0, 0];
    return out;
  }

  const bright = Math.max(0.18, Math.min(1, settings.brightness / Math.max(1, info.maxBrightness)));
  const ph = ((phase % 1) + 1) % 1;

  if (kind === "custom") {
    for (const p of points) {
      const c = customColors?.[p.id];
      out[p.id] = c ? scaleRgb(c, bright) : [0, 0, 0];
    }
    return out;
  }

  if (kind === "static") {
    if (settings.staticColor === 7) {
      return renderAngledWave(points, {
        angleDeg: 0,
        phase: 0,
        rainbow: true,
        color: DEFAULT_RGB,
        brightness: bright,
      });
    }
    const rgb = scaleRgb(resolveBaseColor(settings, settings.staticColor), bright);
    for (const p of points) out[p.id] = rgb;
    return out;
  }

  const rainbow = settings.effectColor === 0;
  const baseColor = resolveBaseColor(settings, Math.max(0, settings.effectColor - 1));

  if (kind === "wave") {
    return renderAngledWave(points, {
      angleDeg: resolveEffectAngle(info),
      phase: ph,
      rainbow,
      color: baseColor,
      brightness: bright,
    });
  }

  if (kind === "breathing") {
    const breath = 0.14 + 0.86 * (0.5 - 0.5 * Math.cos(2 * Math.PI * ph));
    const rgb = rainbow ? hslToRgb(ph * 360, 1, 0.5) : baseColor;
    const scaled = scaleRgb(rgb, breath * bright);
    for (const p of points) out[p.id] = scaled;
    return out;
  }

  if (kind === "neon") {
    const rgb = scaleRgb(rainbow ? hslToRgb(ph * 360, 1, 0.5) : baseColor, bright);
    for (const p of points) out[p.id] = rgb;
    return out;
  }

  const { minY, maxY, cx, cy, maxDist } = boardBounds(points);
  const reverse = (settings.option ?? (settings.direction ? 1 : 0)) === 1;

  if (kind === "ripple") {
    for (const p of points) {
      const dist = Math.hypot(p.x - cx, p.y - cy) / maxDist;
      const t = reverse ? dist + ph : dist - ph;
      if (rainbow) {
        out[p.id] = scaleRgb(hslToRgb(t * 360, 1, 0.5), bright);
      } else {
        const ring = 0.5 + 0.5 * Math.cos(2 * Math.PI * t);
        out[p.id] = scaleRgb(baseColor, (0.12 + 0.88 * ring * ring) * bright);
      }
    }
    return out;
  }

  if (kind === "circle") {
    for (const p of points) {
      const ang = (Math.atan2(p.y - cy, p.x - cx) / (2 * Math.PI) + 1) % 1;
      const t = reverse ? ang - ph : ang + ph;
      if (rainbow) {
        out[p.id] = scaleRgb(hslToRgb(t * 360, 1, 0.5), bright);
      } else {
        const sweep = 0.5 + 0.5 * Math.cos(2 * Math.PI * t);
        out[p.id] = scaleRgb(baseColor, (0.12 + 0.88 * sweep * sweep) * bright);
      }
    }
    return out;
  }

  // "rain": deterministic per-column falling droplets
  const spanY = maxY - minY || 1;
  for (const p of points) {
    const colSeed = ((Math.round(p.x * 2) * 37) % 100) / 100;
    const ny = (p.y - minY) / spanY;
    const drop = ((ny - ph * 1.6 - colSeed) % 1 + 1) % 1;
    const trail = drop < 0.42 ? (1 - drop / 0.42) ** 2 : 0;
    const level = (0.08 + 0.92 * trail) * bright;
    const rgb = rainbow ? hslToRgb((colSeed + ph) * 360, 1, 0.5) : baseColor;
    out[p.id] = scaleRgb(rgb, level);
  }
  return out;
}
