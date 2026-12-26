// Pure per-key metadata formatting & keyboard switch-view resolution helpers.
// Shared between Keyboard overlays (pages/index.ts), KeyHoverCard, and App so
// advanced-key labels, RT/deadzone formatting, and switch-view rules have one source of truth.

import type { CatalogSwitch } from "./switch-catalog";
import type { AdvancedKey, KeyMap, KeySettings } from "./types";
import { fmt } from "./util";

/** Visual fields needed to draw a top-down switch graphic. */
export type SwitchVisual = Pick<
  CatalogSwitch,
  "color" | "housingColor" | "translucent" | "boxStem" | "stemShape" | "housingShape"
>;

/** User preference for how switch graphics appear on the on-screen keyboard. */
export type SwitchViewMode = "off" | "badge" | "caps-off" | "always";

/** Concrete per-page rendering mode passed into Keyboard.svelte. */
export type SwitchDisplayMode = "none" | "badge" | "caps-off";

export const SWITCH_VIEW_OPTIONS: { id: SwitchViewMode; label: string; title: string }[] = [
  { id: "off", label: "Off", title: "Classic keycaps without switch graphics" },
  { id: "badge", label: "Badges", title: "Keycaps on with a mini switch icon in the corner" },
  { id: "caps-off", label: "Caps off", title: "Exposed switches on the Switches tab only" },
  { id: "always", label: "All tabs", title: "Exposed switches on all tabs (except Lighting)" },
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
