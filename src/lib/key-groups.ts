// Layout-agnostic key grouping and per-key RGB zone templates.
// Framework-free and Node-compatible (works on Epomaker JIS, AULA ANSI, and any future layout).

import type { KeyboardDefinition, KeyMap, KeySettings, Rgb } from "./types.ts";
import { hslToRgb } from "./util.ts";

export interface KeyGroup {
  id: string;
  label: string;
  keys: string[];
}

export type MatchScope = "all" | "switch" | "rt" | "actuation";

export type ZoneTemplateId = "wasd" | "gaming" | "modifiers" | "two-tone" | "heatmap" | "clear";

const WASD_IDS = new Set(["w", "a", "s", "d"]);
const GAMING_IDS = new Set([
  "w", "a", "s", "d",
  "1", "2", "3", "4", "5",
  "q", "e", "r", "f", "c", "v",
  "tab", "lshift", "lctrl", "space",
]);
const ARROW_IDS = new Set(["up", "down", "left", "right"]);
const MODIFIER_IDS = new Set([
  "esc", "tab", "caps", "lshift", "rshift", "lctrl", "rctrl", "lalt", "ralt",
  "lgui", "rgui", "lwin", "rwin", "fn", "menu", "space", "enter", "bksp",
  "muhenkan", "henkan", "kana", "hankaku", "del", "ins", "home", "end",
  "pgup", "pgdn", "prtsc", "pause",
]);

/** Build non-empty logical key groups for any keyboard definition. */
export function keyGroupsFor(def: KeyboardDefinition): KeyGroup[] {
  const all = def.layout.flat().map((k) => k.id);
  const pick = (pred: (id: string) => boolean) => all.filter(pred);

  const candidates: KeyGroup[] = [
    { id: "wasd", label: "WASD", keys: pick((id) => WASD_IDS.has(id)) },
    { id: "gaming", label: "Gaming", keys: pick((id) => GAMING_IDS.has(id)) },
    { id: "arrows", label: "Arrows", keys: pick((id) => ARROW_IDS.has(id)) },
    { id: "modifiers", label: "Modifiers", keys: pick((id) => MODIFIER_IDS.has(id)) },
    { id: "alphas", label: "Alphas", keys: pick((id) => /^[a-z]$/.test(id)) },
    { id: "numbers", label: "Numbers", keys: pick((id) => /^[0-9]$/.test(id)) },
    { id: "frow", label: "F-row", keys: pick((id) => /^f([1-9]|1[0-2])$/.test(id)) },
  ];
  return candidates.filter((g) => g.keys.length > 0);
}

/** Return all key IDs whose settings match `refKeyId` under the given page scope. */
export function matchingSettingKeys(
  settings: KeyMap<KeySettings>,
  refKeyId: string,
  scope: MatchScope = "all",
): string[] {
  const ref = settings[refKeyId];
  if (!ref) return [];
  return Object.entries(settings)
    .filter(([, s]) => {
      if (scope === "switch") return s.switchType === ref.switchType;
      if (scope === "rt") return s.rt === ref.rt && (!ref.rt || (s.rtPress === ref.rtPress && s.rtRelease === ref.rtRelease));
      if (scope === "actuation") {
        return s.actuation === ref.actuation
          && s.release === ref.release
          && s.topDeadzone === ref.topDeadzone
          && s.bottomDeadzone === ref.bottomDeadzone;
      }
      return s.actuation === ref.actuation
        && s.rt === ref.rt
        && s.switchType === ref.switchType;
    })
    .map(([id]) => id);
}

function rgbToHsl([r, g, b]: Rgb): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) * 60;
  else if (max === gn) h = ((bn - rn) / d + 2) * 60;
  else h = ((rn - gn) / d + 4) * 60;
  return [h, s, l];
}

function lerpRgb(a: Rgb, b: Rgb, t: number): Rgb {
  const u = Math.max(0, Math.min(1, t));
  return [
    Math.round(a[0] + (b[0] - a[0]) * u),
    Math.round(a[1] + (b[1] - a[1]) * u),
    Math.round(a[2] + (b[2] - a[2]) * u),
  ];
}

/** Generate a per-key RGB colour map for one of the built-in zone templates. */
export function buildZoneTemplate(
  def: KeyboardDefinition,
  template: ZoneTemplateId,
  accent: Rgb,
  settings?: KeyMap<KeySettings> | null,
): KeyMap<Rgb> {
  const out: KeyMap<Rgb> = {};
  const [h, s] = rgbToHsl(accent);
  const sat = s < 0.15 ? 0.75 : Math.max(0.65, s);
  const secondary = hslToRgb((h + 150) % 360, sat, 0.5);
  const softBase = hslToRgb((h + 200) % 360, Math.min(0.6, sat), 0.16);
  const dimBase = hslToRgb((h + 210) % 360, Math.min(0.45, sat), 0.08);

  if (template === "clear") {
    for (const k of def.layout.flat()) out[k.id] = [0, 0, 0];
    return out;
  }

  if (template === "two-tone") {
    const rightColor = hslToRgb((h + 140) % 360, sat, 0.52);
    const width = Math.max(
      1,
      ...def.layout.map((row) => row.reduce((sum, k) => sum + (k.x ?? 0) + (k.w ?? 1), 0)),
    );
    for (const row of def.layout) {
      let x = 0;
      for (const k of row) {
        x += k.x ?? 0;
        const w = k.w ?? 1;
        const center = (x + w / 2) / width;
        out[k.id] = lerpRgb(accent, rightColor, center);
        x += w;
      }
    }
    return out;
  }

  if (template === "heatmap") {
    const minT = def.travel.min;
    const span = Math.max(0.1, def.travel.max - minT);
    for (const k of def.layout.flat()) {
      const act = settings?.[k.id]?.actuation;
      if (act == null) {
        out[k.id] = softBase;
      } else {
        // Shallow (fast) = warm red/orange (0°), mid = emerald (130°), deep = cool blue (220°).
        const norm = Math.max(0, Math.min(1, (act - minT) / span));
        out[k.id] = hslToRgb(norm * 220, 0.9, 0.5);
      }
    }
    return out;
  }

  for (const k of def.layout.flat()) {
    const id = k.id;
    if (template === "wasd") {
      out[id] = WASD_IDS.has(id) ? [...accent] : [...softBase];
    } else if (template === "gaming") {
      if (WASD_IDS.has(id)) out[id] = [...accent];
      else if (GAMING_IDS.has(id) || ARROW_IDS.has(id)) out[id] = [...secondary];
      else out[id] = [...dimBase];
    } else if (template === "modifiers") {
      const isMod = MODIFIER_IDS.has(id) || ARROW_IDS.has(id) || /^f([1-9]|1[0-2])$/.test(id);
      out[id] = isMod ? [...accent] : [...softBase];
    }
  }
  return out;
}
