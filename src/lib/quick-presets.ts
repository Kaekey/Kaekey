// One-click use-case presets for Quick Settings (Competitive FPS, Balanced, Typing, Rhythm).
// Framework-free so it can be unit-tested in Node alongside the drivers.

import type { AdvancedKey, KeyboardDefinition, TravelLimits } from "./types.ts";

export type QuickPresetId = "fps" | "balanced" | "typing" | "rhythm";

export interface QuickPresetDef {
  id: QuickPresetId;
  name: string;
  tagline: string;
  accent: string;
  highlights: string[];
  supportsSocdOption?: boolean;
}

export interface KeyPresetGroup {
  keys: string[];
  actuation: number;
  rt: { enabled: boolean; press?: number; release?: number };
}

export interface QuickPresetPlan {
  preset: QuickPresetDef;
  groups: KeyPresetGroup[];
  /** Optional A/D SOCD pair (only included when explicitly opted in and supported). */
  socd?: Extract<AdvancedKey, { type: "socd" }>;
}

export const QUICK_PRESETS: readonly QuickPresetDef[] = [
  {
    id: "fps",
    name: "Competitive FPS",
    tagline: "Hair-trigger movement on WASD, snappy abilities, calm keys elsewhere.",
    accent: "#ff5d73",
    highlights: ["WASD 0.15 mm + RT 0.10", "Abilities 0.40 mm + RT", "Rest 1.00 mm"],
    supportsSocdOption: true,
  },
  {
    id: "balanced",
    name: "Balanced",
    tagline: "Comfortable everyday typing with responsive WASD gaming.",
    accent: "#8b6cff",
    highlights: ["WASD 0.80 mm + RT 0.25", "Rest 1.20 mm", "No mispresses"],
  },
  {
    id: "typing",
    name: "Typing & Coding",
    tagline: "Deeper mechanical-like travel so resting fingers never trigger keys.",
    accent: "#3ddc97",
    highlights: ["All keys 1.80 mm", "Rapid Trigger off", "Clean tactile feel"],
  },
  {
    id: "rhythm",
    name: "Rhythm Games",
    tagline: "Ultra-fast re-triggering for osu!, Mania, and rapid jacks.",
    accent: "#22d3ee",
    highlights: ["Tap keys 0.25 mm + RT 0.08", "All keys RT on", "Instant reset"],
  },
];

const FPS_MOVE = new Set(["w", "a", "s", "d"]);
const FPS_ACTION = new Set(["q", "e", "r", "f", "c", "v", "lshift", "lctrl", "space", "1", "2", "3", "4"]);
const RHYTHM_CORE = new Set(["z", "x", "d", "f", "j", "k", "up", "down", "left", "right", "space"]);

function clampStep(v: number, min: number, max: number, step: number): number {
  const clamped = Math.max(min, Math.min(max, v));
  if (step <= 0) return Math.round(clamped * 100) / 100;
  const snapped = min + Math.round((clamped - min) / step) * step;
  return Math.round(Math.max(min, Math.min(max, snapped)) * 1000) / 1000;
}

function clampAct(v: number, t: TravelLimits): number {
  return clampStep(v, t.min, t.max, t.step);
}

function clampRt(v: number, t: TravelLimits): number {
  return clampStep(v, t.rtMin, t.rtMax, t.step);
}

/** Build the hardware write plan for a use-case preset, clamped to the connected keyboard's travel limits. */
export function buildQuickPresetPlan(
  def: KeyboardDefinition,
  presetId: QuickPresetId,
  { includeSocd = false }: { includeSocd?: boolean } = {},
): QuickPresetPlan {
  const preset = QUICK_PRESETS.find((p) => p.id === presetId) ?? QUICK_PRESETS[0];
  const allKeys = def.layout.flat().map((k) => k.id);
  const keySet = new Set(allKeys);
  const t = def.travel;
  const groups: KeyPresetGroup[] = [];

  if (presetId === "fps") {
    const move = allKeys.filter((id) => FPS_MOVE.has(id));
    const action = allKeys.filter((id) => !FPS_MOVE.has(id) && FPS_ACTION.has(id));
    const rest = allKeys.filter((id) => !FPS_MOVE.has(id) && !FPS_ACTION.has(id));
    if (move.length) {
      const rt = clampRt(0.10, t);
      groups.push({ keys: move, actuation: clampAct(0.15, t), rt: { enabled: true, press: rt, release: rt } });
    }
    if (action.length) {
      const rt = clampRt(0.15, t);
      groups.push({ keys: action, actuation: clampAct(0.40, t), rt: { enabled: true, press: rt, release: rt } });
    }
    if (rest.length) {
      groups.push({ keys: rest, actuation: clampAct(1.00, t), rt: { enabled: false } });
    }
  } else if (presetId === "balanced") {
    const move = allKeys.filter((id) => FPS_MOVE.has(id));
    const rest = allKeys.filter((id) => !FPS_MOVE.has(id));
    if (move.length) {
      const rt = clampRt(0.25, t);
      groups.push({ keys: move, actuation: clampAct(0.80, t), rt: { enabled: true, press: rt, release: rt } });
    }
    if (rest.length) {
      groups.push({ keys: rest, actuation: clampAct(1.20, t), rt: { enabled: false } });
    }
  } else if (presetId === "typing") {
    if (allKeys.length) {
      groups.push({ keys: allKeys, actuation: clampAct(1.80, t), rt: { enabled: false } });
    }
  } else {
    // rhythm
    const core = allKeys.filter((id) => RHYTHM_CORE.has(id));
    const rest = allKeys.filter((id) => !RHYTHM_CORE.has(id));
    if (core.length) {
      const rt = clampRt(0.08, t);
      groups.push({ keys: core, actuation: clampAct(0.25, t), rt: { enabled: true, press: rt, release: rt } });
    }
    if (rest.length) {
      const rt = clampRt(0.15, t);
      groups.push({ keys: rest, actuation: clampAct(0.60, t), rt: { enabled: true, press: rt, release: rt } });
    }
  }

  const socd = presetId === "fps" && includeSocd && keySet.has("a") && keySet.has("d")
    ? { type: "socd" as const, key: "a", other: "d", mode: 0 }
    : undefined;

  return { preset, groups, socd };
}
