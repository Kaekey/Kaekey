// Pure per-key metadata formatting & keyboard switch-view resolution helpers.
// Shared between Keyboard overlays (pages/index.ts), KeyHoverCard, SwitchGlyph/SwitchIcon,
// and App so switch geometry, advanced-key labels, RT/deadzone formatting, and view rules
// have a single source of truth.

import type { CatalogSwitch } from "./switch-catalog-core.ts";
import type { AdvancedKey, KeyMap, KeySettings, Rgb } from "./types.ts";
import { fmt } from "./util.ts";

/** Visual fields needed to draw a top-down switch graphic. */
export type SwitchVisual = Pick<
  CatalogSwitch,
  "color" | "housingColor" | "translucent" | "boxStem" | "stemShape" | "housingShape"
>;

/** Shared prop contract for SwitchGlyph and SwitchIcon (DRY single source of truth). */
export interface SwitchGlyphProps {
  /** Pass a catalog switch directly, or supply individual visual fields below. */
  sw?: SwitchVisual;
  /** Stem colour (center MX + cross and dustproof box walls). */
  stem?: string;
  /** Outer top-housing colour (falls back to a neutral housing tint if omitted). */
  housing?: string;
  /** Clear / frosted polycarbonate housing sheen. */
  translucent?: boolean;
  /** Dustproof box-wall collar around the MX cross stem. */
  boxStem?: boolean;
  /** Slider collar shape override ("circle" for cylindrical walls, "delta" for rounded-triangle Jade Delta stems). */
  stemShape?: "cross" | "box" | "circle" | "delta";
  /** Outer top-housing silhouette ("ufo" for GravaStar's 360° circular skeletal saucer). */
  housingShape?: "square" | "ufo";
  /** Optional live RGB colour illuminated through the north-facing LED diffuser lens. */
  led?: Rgb | null;
}

/** User preference for how switch graphics appear on the on-screen keyboard. */
export type SwitchViewMode = "off" | "badge" | "caps-off" | "always";

/** Concrete per-page rendering mode passed into Keyboard.svelte. */
export type SwitchDisplayMode = "none" | "badge" | "caps-off";

/** Exact SVG viewBox (0 0 40 40) geometry for each housing's north-facing LED diffuser lens. */
export const DIFFUSER_RECT = {
  square: { x: 13, y: 6.7, width: 14, height: 3.6, rx: 1.5 },
  ufo: { x: 14.8, y: 4.8, width: 10.4, height: 3.2, rx: 1.5 },
} as const;

export type DiffuserRect = (typeof DIFFUSER_RECT)[keyof typeof DIFFUSER_RECT];

/** Return the LED diffuser geometry matching a switch housing silhouette. */
export function diffuserRectFor(housingShape?: "square" | "ufo"): DiffuserRect {
  return housingShape === "ufo" ? DIFFUSER_RECT.ufo : DIFFUSER_RECT.square;
}

/** True when an RGB triplet is bright enough to illuminate a switch diffuser lens. */
export function isRgbLit(rgb?: Rgb | null): rgb is Rgb {
  return !!rgb && rgb[0] + rgb[1] + rgb[2] > 18;
}

/** Format an RGB tuple as a CSS `rgb(...)` string, or null when absent. */
export function rgbCss(rgb?: Rgb | null): string | null {
  return rgb ? `rgb(${rgb[0]},${rgb[1]},${rgb[2]})` : null;
}

export const SWITCH_VIEW_OPTIONS: { id: SwitchViewMode; label: string; title: string }[] = [
  { id: "off", label: "Off", title: "Classic keycaps without switch graphics" },
  { id: "badge", label: "Badges", title: "Keycaps on with a mini switch icon in the corner" },
  { id: "caps-off", label: "Caps off", title: "Exposed switches on the Switches tab only" },
  { id: "always", label: "All tabs", title: "Exposed switches on all tabs, including RGB through switch diffusers on Lighting" },
];

const VALID_SWITCH_VIEWS = new Set<string>(SWITCH_VIEW_OPTIONS.map((o) => o.id));

export function normalizeSwitchView(raw: string | null | undefined): SwitchViewMode {
  return raw && VALID_SWITCH_VIEWS.has(raw) ? (raw as SwitchViewMode) : "caps-off";
}

export function resolveSwitchDisplay(
  view: SwitchViewMode,
  hasSwitchView: boolean,
  pageId: string,
): SwitchDisplayMode {
  if (!hasSwitchView || view === "off") return "none";
  if (view === "badge") return "badge";
  if (view === "always") return "caps-off";
  return pageId === "switches" ? "caps-off" : "none";
}

export const ADVANCED_KEY_META: Record<string, { short: string; label: string }> = {
  mod_tap: { short: "MT", label: "Mod-Tap" },
  toggle: { short: "TGL", label: "Toggle" },
  release: { short: "REL", label: "Release" },
  dks: { short: "DKS", label: "DKS" },
  multi_point: { short: "MPT", label: "Multi-point" },
  socd: { short: "SOCD", label: "SOCD" },
  depth_duel: { short: "DUEL", label: "Depth Duel" },
  combo_burst: { short: "CMB", label: "Combo Burst" },
  macro: { short: "MAC", label: "Macro" },
};

/** Find the first advanced key binding attached to `keyId` (as primary or paired key). */
export function advancedForKey(advanced: readonly AdvancedKey[], keyId: string): AdvancedKey | null {
  return advanced.find((a) => a.key === keyId || ("other" in a && a.other === keyId)) ?? null;
}

/** Short keycap badge for an advanced binding (e.g. "MT", "SOCD"). */
export function advancedShortBadge(adv: AdvancedKey | null): string | undefined {
  return adv ? (ADVANCED_KEY_META[adv.type]?.short ?? "ADV") : undefined;
}

/** Human-readable label for an advanced binding, including its partner key for paired bindings. */
export function formatAdvancedKey(
  adv: AdvancedKey | null,
  keyId: string,
  keyName: (id: string) => string,
): string | null {
  if (!adv) return null;
  const base = ADVANCED_KEY_META[adv.type]?.label ?? adv.type;
  if ("other" in adv && adv.other) {
    const partner = adv.key === keyId ? adv.other : adv.key;
    return `${base} (${keyName(partner)})`;
  }
  return base;
}

/** Format Rapid Trigger press/release depth (compact for keycaps or spaced with unit for cards). */
export function formatRapidTrigger(
  settings: Pick<KeySettings, "rt" | "rtPress" | "rtRelease">,
  opts: { spaced?: boolean; unit?: boolean } = {},
): string {
  if (!settings.rt) return "";
  const sep = opts.spaced ? " / " : "/";
  const val = settings.rtPress === settings.rtRelease
    ? fmt(settings.rtPress)
    : `${fmt(settings.rtPress)}${sep}${fmt(settings.rtRelease)}`;
  return opts.unit ? `${val} mm` : val;
}

/** Format non-zero top/bottom deadzones, or null if both are 0. */
export function formatDeadzone(settings: Pick<KeySettings, "topDeadzone" | "bottomDeadzone">): string | null {
  const top = settings.topDeadzone ?? 0;
  const bot = settings.bottomDeadzone ?? 0;
  if (top <= 0.001 && bot <= 0.001) return null;
  return `${fmt(top)} / ${fmt(bot)} mm`;
}

/** Return the active remap keycode if it differs from the default keycode on the current layer. */
export function remapCodeForKey(
  remap: { layer: number; map: KeyMap<number> | null },
  keyId: string,
  defaultKeycode: (id: string, layer: number) => number | null,
): number | null {
  const code = remap.map?.[keyId];
  if (code == null || code === defaultKeycode(keyId, remap.layer)) return null;
  return code;
}
