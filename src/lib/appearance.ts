// Appearance customization: preset accent & background surface themes + custom color slots.
// Framework-free so it can be unit-tested in Node alongside the drivers.

import { hexToRgb, inkFor } from "./util.ts";

export type AccentMode = "solid" | "gradient";
export type AccentPresetId = "blue" | "violet" | "cyan" | "emerald" | "crimson" | "amber" | "rose" | "custom";
export type GradientPresetId = "ocean" | "kaekey" | "sunset" | "sakura" | "aurora" | "solar" | "cobalt" | "custom";
export type GradientAngle = 45 | 90 | 135 | 180;
export type SurfacePresetId = "default" | "oled" | "nord" | "warm" | "forest" | "custom";
export type CornerStyle = "sharp" | "crisp" | "rounded";

export interface AccentPreset {
  id: Exclude<AccentPresetId, "custom">;
  name: string;
  accent: string;
  accent2: string;
}

export interface GradientPreset {
  id: Exclude<GradientPresetId, "custom">;
  name: string;
  from: string;
  to: string;
  angle: GradientAngle;
}

export interface SurfacePreset {
  id: Exclude<SurfacePresetId, "custom">;
  name: string;
  darkBg: string;
  lightBg: string;
  /** Secondary elevated tone used in the settings swatch preview so each surface hue is distinct. */
  darkSwatch: string;
  lightSwatch: string;
}

export interface CornerPreset {
  id: CornerStyle;
  name: string;
  radius: string;
  radiusS: string;
  radiusXs: string;
  radiusTag: string;
  radiusFrame: string;
}

export interface AppearancePrefs {
  accentMode: AccentMode;
  accentId: AccentPresetId;
  customAccent: string;
  gradientId: GradientPresetId;
  customGradientFrom: string;
  customGradientTo: string;
  customGradientAngle: GradientAngle;
  surfaceId: SurfacePresetId;
  customBg: string;
  corners: CornerStyle;
}

export const DEFAULT_APPEARANCE: AppearancePrefs = {
  accentMode: "solid",
  accentId: "blue",
  customAccent: "#3b82f6",
  gradientId: "ocean",
  customGradientFrom: "#3b82f6",
  customGradientTo: "#22b8cf",
  customGradientAngle: 135,
  surfaceId: "default",
  customBg: "#141518",
  corners: "crisp",
};

export const ACCENT_PRESETS: readonly AccentPreset[] = [
  { id: "blue", name: "Studio Blue", accent: "#3b82f6", accent2: "#22b8cf" },
  { id: "violet", name: "Kaekey Violet", accent: "#8b6cff", accent2: "#2fd5b5" },
  { id: "cyan", name: "Electric Cyan", accent: "#06b6d4", accent2: "#60a5fa" },
  { id: "emerald", name: "Emerald", accent: "#2ea875", accent2: "#22d3ee" },
  { id: "crimson", name: "Crimson", accent: "#e5485f", accent2: "#fb923c" },
  { id: "amber", name: "Amber", accent: "#d98218", accent2: "#fb7185" },
  { id: "rose", name: "Sakura", accent: "#db4d8e", accent2: "#a78bfa" },
];

export const GRADIENT_PRESETS: readonly GradientPreset[] = [
  { id: "ocean", name: "Ocean", from: "#3b82f6", to: "#22b8cf", angle: 135 },
  { id: "kaekey", name: "Kaekey", from: "#8b6cff", to: "#2fd5b5", angle: 135 },
  { id: "sunset", name: "Sunset", from: "#e5485f", to: "#fb923c", angle: 135 },
  { id: "sakura", name: "Sakura", from: "#db4d8e", to: "#a78bfa", angle: 135 },
  { id: "aurora", name: "Aurora", from: "#2ea875", to: "#22d3ee", angle: 135 },
  { id: "solar", name: "Solar", from: "#f59e0b", to: "#ec4899", angle: 135 },
  { id: "cobalt", name: "Cobalt", from: "#6366f1", to: "#06b6d4", angle: 135 },
];

export const GRADIENT_ANGLES: readonly { value: GradientAngle; icon: string; label: string }[] = [
  { value: 135, icon: "↘", label: "Diagonal down-right (135°)" },
  { value: 90, icon: "→", label: "Horizontal (90°)" },
  { value: 180, icon: "↓", label: "Vertical (180°)" },
  { value: 45, icon: "↗", label: "Diagonal up-right (45°)" },
];

export const SURFACE_PRESETS: readonly SurfacePreset[] = [
  { id: "default", name: "Default Graphite", darkBg: "#141518", lightBg: "#f4f4f6", darkSwatch: "#2d3139", lightSwatch: "#d4d7df" },
  { id: "oled", name: "Midnight OLED", darkBg: "#07080a", lightBg: "#f8f9fb", darkSwatch: "#181a20", lightSwatch: "#e2e5ed" },
  { id: "nord", name: "Cool Nord", darkBg: "#171c26", lightBg: "#edf2f7", darkSwatch: "#3e557c", lightSwatch: "#b7cde6" },
  { id: "warm", name: "Warm Charcoal", darkBg: "#181513", lightBg: "#f6f2ed", darkSwatch: "#524236", lightSwatch: "#dccab6" },
  { id: "forest", name: "Deep Forest", darkBg: "#0f1714", lightBg: "#edf5f1", darkSwatch: "#255742", lightSwatch: "#b3dac7" },
];

export const CORNER_STYLES: readonly CornerPreset[] = [
  { id: "sharp", name: "Sharp", radius: "2px", radiusS: "2px", radiusXs: "1px", radiusTag: "2px", radiusFrame: "3px" },
  { id: "crisp", name: "Crisp", radius: "6px", radiusS: "4px", radiusXs: "3px", radiusTag: "4px", radiusFrame: "8px" },
  { id: "rounded", name: "Rounded", radius: "12px", radiusS: "8px", radiusXs: "6px", radiusTag: "99px", radiusFrame: "14px" },
];

const HEX_RE = /^#[0-9a-f]{6}$/i;
const GRADIENT_IDS = new Set<string>([...GRADIENT_PRESETS.map((g) => g.id), "custom"]);

export function normalizeHex(hex: string | null | undefined, fallback: string): string {
  const s = (hex ?? "").trim();
  return HEX_RE.test(s) ? s.toLowerCase() : fallback;
}

export function normalizeAccentMode(val: unknown): AccentMode {
  return val === "gradient" ? "gradient" : "solid";
}

export function normalizeGradientId(val: unknown): GradientPresetId {
  return typeof val === "string" && GRADIENT_IDS.has(val) ? (val as GradientPresetId) : DEFAULT_APPEARANCE.gradientId;
}

export function normalizeGradientAngle(val: unknown): GradientAngle {
  const n = Number(val);
  return n === 45 || n === 90 || n === 135 || n === 180 ? n : DEFAULT_APPEARANCE.customGradientAngle;
}

export function normalizeCornerStyle(val: unknown): CornerStyle {
  return val === "sharp" || val === "crisp" || val === "rounded" ? val : DEFAULT_APPEARANCE.corners;
}

function rgbToHex(r: number, g: number, b: number): string {
  const c = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
  return `#${c(r)}${c(g)}${c(b)}`;
}

function mixHex(a: string, b: string, weightB: number): string {
  const [ar, ag, ab] = hexToRgb(a);
  const [br, bg, bb] = hexToRgb(b);
  const t = Math.max(0, Math.min(1, weightB));
  return rgbToHex(ar + (br - ar) * t, ag + (bg - ag) * t, ab + (bb - ab) * t);
}

/** Relative sRGB luminance (0 = black, 1 = white). */
export function hexLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((v) => (v / 255) ** 2.2);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Shift a hex colour's hue subtly to build a harmonious secondary stop for two-curve diagrams. */
function shiftCompanion(hex: string): string {
  const [r, g, b] = hexToRgb(hex).map((v) => v / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (d > 1e-4) {
    s = d / (1 - Math.abs(2 * l - 1));
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
    else if (max === g) h = ((b - r) / d + 2) * 60;
    else h = ((r - g) / d + 4) * 60;
  }
  const h2 = (h + 42) % 360;
  const s2 = Math.max(0.45, Math.min(0.88, s || 0.65));
  const l2 = Math.max(0.45, Math.min(0.68, l));
  const c = (1 - Math.abs(2 * l2 - 1)) * s2;
  const x = c * (1 - Math.abs(((h2 / 60) % 2) - 1));
  const m = l2 - c / 2;
  let rp = 0, gp = 0, bp = 0;
  if (h2 < 60) [rp, gp, bp] = [c, x, 0];
  else if (h2 < 120) [rp, gp, bp] = [x, c, 0];
  else if (h2 < 180) [rp, gp, bp] = [0, c, x];
  else if (h2 < 240) [rp, gp, bp] = [0, x, c];
  else if (h2 < 300) [rp, gp, bp] = [x, 0, c];
  else [rp, gp, bp] = [c, 0, x];
  return rgbToHex((rp + m) * 255, (gp + m) * 255, (bp + m) * 255);
}

/** All CSS custom properties that appearance overrides may set. */
export const APPEARANCE_CSS_KEYS = [
  "--accent", "--accent-2", "--accent-ink", "--accent-soft", "--accent-gradient", "--accent-angle",
  "--bg", "--bg-elev", "--panel", "--panel-2", "--line",
  "--text", "--muted", "--faint",
  "--key", "--key-top", "--key-text", "--case",
  "--radius", "--radius-s", "--radius-xs", "--radius-tag", "--radius-frame",
] as const;

export interface ResolvedAppearance {
  vars: Partial<Record<(typeof APPEARANCE_CSS_KEYS)[number], string>>;
  themeColor: string;
  /** Effective color-scheme implied by a custom background (null when using default/preset). */
  forcedScheme: "dark" | "light" | null;
  /** Whether an accent gradient is active. */
  gradients: boolean;
}

/**
 * Compute CSS variable overrides for the active accent (solid or gradient), surface, and corner preferences.
 * Automatically preserves readable text contrast even when custom colours are chosen.
 */
export function computeAppearance(
  prefs: AppearancePrefs,
  effectiveMode: "dark" | "light",
): ResolvedAppearance {
  const vars: ResolvedAppearance["vars"] = {};
  const isGradient = normalizeAccentMode(prefs.accentMode) === "gradient";

  // ---- Accent (Solid or Gradient) ----
  if (isGradient) {
    let from: string;
    let to: string;
    let angle: GradientAngle;
    if (prefs.gradientId === "custom") {
      from = normalizeHex(prefs.customGradientFrom, DEFAULT_APPEARANCE.customGradientFrom);
      to = normalizeHex(prefs.customGradientTo, DEFAULT_APPEARANCE.customGradientTo);
      angle = normalizeGradientAngle(prefs.customGradientAngle);
    } else {
      const preset = GRADIENT_PRESETS.find((g) => g.id === prefs.gradientId) ?? GRADIENT_PRESETS[0];
      from = preset.from;
      to = preset.to;
      angle = preset.angle;
    }
    const mid = mixHex(from, to, 0.5);
    vars["--accent"] = from;
    vars["--accent-2"] = to;
    vars["--accent-angle"] = `${angle}deg`;
    vars["--accent-gradient"] = `linear-gradient(${angle}deg, ${from}, ${to})`;
    vars["--accent-ink"] = inkFor(hexToRgb(mid));
    vars["--accent-soft"] = `color-mix(in oklab, ${from} 16%, transparent)`;
  } else if (prefs.accentId === "custom") {
    const accent = normalizeHex(prefs.customAccent, DEFAULT_APPEARANCE.customAccent);
    vars["--accent"] = accent;
    vars["--accent-2"] = shiftCompanion(accent);
    vars["--accent-ink"] = inkFor(hexToRgb(accent));
    vars["--accent-soft"] = `color-mix(in oklab, ${accent} 16%, transparent)`;
  } else if (prefs.accentId !== DEFAULT_APPEARANCE.accentId) {
    const preset = ACCENT_PRESETS.find((p) => p.id === prefs.accentId) ?? ACCENT_PRESETS[0];
    vars["--accent"] = preset.accent;
    vars["--accent-2"] = preset.accent2;
    vars["--accent-ink"] = inkFor(hexToRgb(preset.accent));
    vars["--accent-soft"] = `color-mix(in oklab, ${preset.accent} 16%, transparent)`;
  }

  // ---- Background surface ----
  let themeColor = effectiveMode === "light" ? "#f4f4f6" : "#141518";
  let forcedScheme: "dark" | "light" | null = null;

  if (prefs.surfaceId !== "default") {
    let baseBg: string;
    if (prefs.surfaceId === "custom") {
      baseBg = normalizeHex(prefs.customBg, effectiveMode === "light" ? "#f4f4f6" : "#141518");
    } else {
      const preset = SURFACE_PRESETS.find((p) => p.id === prefs.surfaceId) ?? SURFACE_PRESETS[0];
      baseBg = effectiveMode === "light" ? preset.lightBg : preset.darkBg;
    }

    const isLightBg = hexLuminance(baseBg) > 0.32;
    if (prefs.surfaceId === "custom") forcedScheme = isLightBg ? "light" : "dark";
    themeColor = baseBg;

    if (isLightBg) {
      vars["--bg"] = baseBg;
      vars["--bg-elev"] = mixHex(baseBg, "#ffffff", 0.72);
      vars["--panel"] = mixHex(baseBg, "#ffffff", 0.72);
      vars["--panel-2"] = mixHex(baseBg, "#000000", 0.045);
      vars["--line"] = mixHex(baseBg, "#000000", 0.12);
      vars["--text"] = "#1b1e27";
      vars["--muted"] = "#565d6e";
      vars["--faint"] = "#848b9c";
      vars["--key"] = mixHex(baseBg, "#000000", 0.08);
      vars["--key-top"] = mixHex(baseBg, "#ffffff", 0.65);
      vars["--key-text"] = "#262a36";
      vars["--case"] = mixHex(baseBg, "#000000", 0.14);
    } else {
      vars["--bg"] = baseBg;
      vars["--bg-elev"] = mixHex(baseBg, "#ffffff", 0.05);
      vars["--panel"] = mixHex(baseBg, "#ffffff", 0.08);
      vars["--panel-2"] = mixHex(baseBg, "#ffffff", 0.13);
      vars["--line"] = mixHex(baseBg, "#ffffff", 0.18);
      vars["--text"] = "#eceef4";
      vars["--muted"] = "#9aa1b2";
      vars["--faint"] = "#6b7183";
      vars["--key"] = mixHex(baseBg, "#ffffff", 0.13);
      vars["--key-top"] = mixHex(baseBg, "#ffffff", 0.19);
      vars["--key-text"] = "#d9dce6";
      vars["--case"] = mixHex(baseBg, "#000000", 0.22);
    }
  }

  // ---- Corner geometry ----
  const corners = normalizeCornerStyle(prefs.corners);
  if (corners !== DEFAULT_APPEARANCE.corners) {
    const preset = CORNER_STYLES.find((c) => c.id === corners) ?? CORNER_STYLES[1];
    vars["--radius"] = preset.radius;
    vars["--radius-s"] = preset.radiusS;
    vars["--radius-xs"] = preset.radiusXs;
    vars["--radius-tag"] = preset.radiusTag;
    vars["--radius-frame"] = preset.radiusFrame;
  }

  return { vars, themeColor, forcedScheme, gradients: isGradient };
}

export function isDefaultAppearance(prefs: AppearancePrefs): boolean {
  return normalizeAccentMode(prefs.accentMode) === DEFAULT_APPEARANCE.accentMode
    && prefs.accentId === DEFAULT_APPEARANCE.accentId
    && prefs.surfaceId === DEFAULT_APPEARANCE.surfaceId
    && normalizeCornerStyle(prefs.corners) === DEFAULT_APPEARANCE.corners;
}
