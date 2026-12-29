// Curated Hall-effect switch catalogue & firmware LUT preset recommendation engine.
// Framework-free so it can be unit-tested in Node alongside the drivers.

import type { SwitchOption } from "./types.ts";

export type SwitchOrigin = "native" | "third-party" | "custom";
export type SoundProfile = "thocky" | "creamy" | "clacky" | "muted" | "silent";
export type FluxTier = "low" | "medium" | "high";
export type TravelTier = "short" | "standard" | "long";
export type ForceTier = "light" | "medium" | "heavy" | "unknown";
export type MagnetPolarity = "N-down" | "S-down";
export type SwitchGroupBy = "origin" | "preset" | "sound" | "flux" | "travel" | "force" | "brand" | "none";
export type SwitchSortBy = "recommended" | "name" | "flux-desc" | "flux-asc" | "travel-asc" | "force-asc";

export interface SwitchFilterCriteria {
  origin?: SwitchOrigin | "all";
  search?: string;
  brands?: Iterable<string>;
  sounds?: Iterable<SoundProfile>;
  fluxTiers?: Iterable<FluxTier>;
  travelTiers?: Iterable<TravelTier>;
  forceTiers?: Iterable<ForceTier>;
  presetIds?: Iterable<number>;
  polarities?: Iterable<MagnetPolarity>;
}

export interface SwitchGroup {
  id: string;
  title: string;
  subtitle?: string;
  accent?: string;
  switches: CatalogSwitch[];
}

export interface CatalogSwitch {
  id: string;
  name: string;
  brand: string;
  origin: SwitchOrigin;
  /** Non-null only for factory LUT profiles reported as native on the connected keyboard. */
  nativePresetId?: number;
  /** Canonical switch catalog ID this native firmware preset maps to (for deduplication & stock badges). */
  catalogRefId?: string;
  /** Optional factory-calibrated preset override (e.g. stock Epomaker switches calibrated on RY5088 Outemu #0). */
  recommendedPresetId?: number;
  /** Stem hex color (used as the switch accent color and center cross stem in SwitchIcon). */
  color: string;
  /** Outer top-housing hex color for the top-down SwitchIcon view. */
  housingColor?: string;
  /** True for clear / frosted polycarbonate top housings (adds glass highlight in SwitchIcon). */
  translucent?: boolean;
  /** True for dustproof box-wall stems (renders protective collar around the MX + cross). */
  boxStem?: boolean;
  /** Optional slider collar shape override ("circle" for cylindrical walls, "delta" for rounded-triangle Jade Delta stems). */
  stemShape?: "cross" | "box" | "circle" | "delta";
  /** Optional outer housing silhouette override ("ufo" for GravaStar's circular skeletal dome). */
  housingShape?: "square" | "ufo";
  /** Nominal total travel in mm. */
  travelMm: number;
  /** Nominal top-out (rest) magnetic flux in Gauss (Gs). */
  initFluxGs: number;
  /** Nominal bottom-out magnetic flux in Gauss (Gs). */
  bottomFluxGs: number;
  /** Datasheet reference PCB thickness in mm (defaults to STANDARD_PCB_MM = 1.6 mm). */
  measuredPcbMm?: number;
  /** Keyboard definition IDs that ship with this switch as stock. */
  stockFor?: readonly string[];
  /** Optional spring force range label (e.g. "36–50 gf"). */
  forceRange?: string;
  sound: SoundProfile;
  polarity: MagnetPolarity;
  notes?: string;
}

export interface SwitchMatchResult {
  presetId: number;
  presetName: string;
  score: number; // 0..100
  quality: "native" | "close" | "approx";
  travelDiffMm: number;
  bottomFluxDiffGs: number;
  /** PCB-adjusted initial flux at the Hall sensor (Gs). */
  effectiveInitFluxGs: number;
  /** PCB-adjusted bottom-out flux at the Hall sensor (Gs). */
  effectiveBottomFluxGs: number;
  /** Flux multiplier applied for the active PCB thickness relative to the switch's datasheet PCB. */
  pcbScale: number;
  deadzoneHint?: string;
  polarityWarning?: string;
}

export interface PcbThicknessPreset {
  mm: number;
  label: string;
  hint: string;
}

export interface PcbDepthEstimate {
  status: "need-press" | "saturated" | "ok" | "too-low";
  estimatedPcbMm?: number;
  fluxRatio?: number;
  fluxPct?: number;
  recommendedPresetId?: number;
  message: string;
}

/** Standard Hall-effect keyboard PCB thickness used by most switch datasheets (mm). */
export const STANDARD_PCB_MM = 1.6;
export const MIN_PCB_MM = 1.0;
export const MAX_PCB_MM = 2.2;

export const PCB_THICKNESS_PRESETS: readonly PcbThicknessPreset[] = [
  { mm: 1.2, label: "1.2 mm (Thin)", hint: "Sensor sits closer to magnet (~+24% flux)" },
  { mm: 1.6, label: "1.6 mm (Standard)", hint: "Datasheet reference thickness (0% offset)" },
  { mm: 2.0, label: "2.0 mm (Thick)", hint: "Sensor sits farther from magnet (~−20% flux)" },
];

export function clampPcbThickness(mm: number): number {
  if (!Number.isFinite(mm)) return STANDARD_PCB_MM;
  return Math.round(Math.max(MIN_PCB_MM, Math.min(MAX_PCB_MM, mm)) * 20) / 20;
}

/**
 * Flux attenuation factor when a switch rated on `refPcbMm` (typically 1.6 mm) is mounted on a
 * board with effective PCB/sensor depth `pcbThicknessMm`.
 *
 * Magnetic flux falls rapidly with magnet-to-sensor distance; empirically across 1.2–2.0 mm HE
 * boards, each +0.4 mm of extra depth reduces peak Hall-sensor Gauss by ~20% (0.58^Δmm).
 */
export function fluxScaleForPcb(pcbThicknessMm: number, refPcbMm = STANDARD_PCB_MM): number {
  const delta = clampPcbThickness(pcbThicknessMm) - refPcbMm;
  return Math.pow(0.58, delta);
}

/** Visual accent colors for the 6 RY5088 firmware LUT presets (0..5) and fallback palette for arbitrary board slots. */
export const SWITCH_PRESET_COLORS: readonly string[] = [
  "#9aa1b2", // 0: Outemu Stock
  "#3ddc97", // 1: Gateron Magnetic Jade
  "#22d3ee", // 2: Gateron Magnetic Jade Pro
  "#38bdf8", // 3: Gateron Magnetic Jade Gaming
  "#a78bfa", // 4: TTC Uranus
  "#fb923c", // 5: TTC Magneto / KOM
];

const EXTENDED_PRESET_PALETTE: readonly string[] = [
  "#3ddc97", "#22d3ee", "#8b6cff", "#fb923c", "#f472b6", "#38bdf8",
  "#facc15", "#a78bfa", "#34d399", "#f87171", "#60a5fa", "#c084fc",
];

function isTooPale(hex?: string): boolean {
  if (!hex || !/^#[0-9a-f]{6}$/i.test(hex)) return true;
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  return lum > 0.84 && (max - min) < 36;
}

/** Resolve a readable dot/bar accent color for any firmware preset ID on the active board. */
export function presetAccentColor(
  presetId: number,
  nativePresets: readonly CatalogSwitch[] = NATIVE_SWITCH_PRESETS,
): string {
  if (isRy5088NativeList(nativePresets) && presetId >= 0 && presetId < SWITCH_PRESET_COLORS.length) {
    return SWITCH_PRESET_COLORS[presetId];
  }
  const found = nativePresets.find((p) => p.nativePresetId === presetId);
  if (found) {
    if (!isTooPale(found.color)) return found.color;
    if (!isTooPale(found.housingColor)) return found.housingColor!;
  }
  return EXTENDED_PRESET_PALETTE[Math.abs(presetId) % EXTENDED_PRESET_PALETTE.length];
}

export const SOUND_LABELS: Record<SoundProfile, string> = {
  thocky: "Thocky / Deep",
  creamy: "Creamy / Marbly",
  clacky: "Clacky / Crisp",
  muted: "Muted / Pop",
  silent: "Silent / Damped",
};

export const FLUX_TIER_LABELS: Record<FluxTier, string> = {
  high: "High (>680 Gs)",
  medium: "Medium (550–680 Gs)",
  low: "Low (<550 Gs)",
};

export const TRAVEL_TIER_LABELS: Record<TravelTier, string> = {
  short: "Short (<3.4 mm)",
  standard: "Standard (3.4–3.6 mm)",
  long: "Long (>3.6 mm)",
};

export const FORCE_TIER_LABELS: Record<ForceTier, string> = {
  light: "Light (<34 gf)",
  medium: "Medium (34–37 gf)",
  heavy: "Heavy (≥38 gf)",
  unknown: "Unspecified",
};

export const GROUP_BY_LABELS: Record<SwitchGroupBy, string> = {
  origin: "Compatibility (Native / 3rd Party)",
  preset: "Mapped firmware LUT",
  sound: "Sound profile",
  flux: "Magnetic flux tier",
  travel: "Total travel distance",
  force: "Spring force weight",
  brand: "Brand",
  none: "None (single list)",
};

export function fluxTierOf(bottomFluxGs: number): FluxTier {
  if (bottomFluxGs < 550) return "low";
  if (bottomFluxGs <= 680) return "medium";
  return "high";
}

export function travelTierOf(travelMm: number): TravelTier {
  if (travelMm > 0 && travelMm < 3.4) return "short";
  if (travelMm > 3.6) return "long";
  return "standard";
}

/** Parse the leading spring actuation force (gf) from a forceRange string like "36–50 gf" or "40 / 50 gf". */
export function initialForceGf(forceRange?: string): number | null {
  if (!forceRange) return null;
  const m = forceRange.match(/(\d+(?:\.\d+)?)/);
  if (!m) return null;
  const v = Number(m[1]);
  return Number.isFinite(v) && v > 0 ? v : null;
}

export function forceTierOf(forceRange?: string): ForceTier {
  const gf = initialForceGf(forceRange);
  if (gf == null) return "unknown";
  if (gf < 34) return "light";
  if (gf < 38) return "medium";
  return "heavy";
}

/** Factory RY5088 flash calibration presets (SUBOP 252, IDs 0..5). */
export const NATIVE_SWITCH_PRESETS: readonly CatalogSwitch[] = [
  {
    id: "native-0",
    name: "Outemu Magnetic (Stock)",
    brand: "Outemu",
    origin: "native",
    nativePresetId: 0,
    color: "#9aa1b2",
    housingColor: "#e2e8f0",
    translucent: true,
    boxStem: true,
    travelMm: 3.8,
    initFluxGs: 120,
    bottomFluxGs: 700,
    forceRange: "35–55 gf",
    sound: "clacky",
    polarity: "N-down",
    notes: "Factory default curve (高特). Broad 3.5–4.0 mm travel range with ~580–800+ Gs end flux.",
  },
  {
    id: "native-1",
    name: "Gateron Magnetic Jade",
    brand: "Gateron",
    origin: "native",
    nativePresetId: 1,
    color: "#f8fafc",
    housingColor: "#86efac",
    translucent: true,
    boxStem: false,
    travelMm: 3.5,
    initFluxGs: 120,
    bottomFluxGs: 750,
    forceRange: "30–50 gf",
    sound: "thocky",
    polarity: "N-down",
    notes: "Original closed-bottom Mahjong-style Jade (磁玉). White POM stem, clear PC top over light jade-green nylon bottom. 120±15 → 700–800±80 Gs.",
  },
  {
    id: "native-2",
    name: "Gateron Magnetic Jade Pro",
    brand: "Gateron",
    origin: "native",
    nativePresetId: 2,
    color: "#e2e8f0",
    housingColor: "#5eead4",
    translucent: true,
    boxStem: false,
    travelMm: 3.5,
    initFluxGs: 120,
    bottomFluxGs: 700,
    forceRange: "36–50 gf",
    sound: "thocky",
    polarity: "N-down",
    notes: "Tighter-tolerance Jade Pro (磁玉pro) with 20 mm spring. Light grey/off-white POM stem with translucent turquoise-jade housing. 120±8 → 700±30 Gs.",
  },
  {
    id: "native-3",
    name: "Gateron Magnetic Jade Gaming",
    brand: "Gateron",
    origin: "native",
    nativePresetId: 3,
    color: "#d1fae5",
    housingColor: "#6ee7b7",
    translucent: true,
    boxStem: true,
    travelMm: 3.5,
    initFluxGs: 120,
    bottomFluxGs: 700,
    forceRange: "36–50 gf",
    sound: "clacky",
    polarity: "N-down",
    notes: "Esports-tuned Jade Gaming (磁玉gaming) with dual-wall dustproof box stem and clear PC top over jade PA66 bottom. 120±8 → 700±30 Gs.",
  },
  {
    id: "native-4",
    name: "TTC Uranus",
    brand: "TTC",
    origin: "native",
    nativePresetId: 4,
    color: "#38bdf8",
    housingColor: "#e2e8f0",
    translucent: true,
    boxStem: true,
    travelMm: 3.5,
    initFluxGs: 90,
    bottomFluxGs: 480,
    forceRange: "32–50 gf",
    sound: "muted",
    polarity: "N-down",
    notes: "Crystal-clear PC top with light-blue dustproof box stem (天王) and soft elastic dampening. 90±15 → 480±70 Gs.",
  },
  {
    id: "native-5",
    name: "TTC Magneto / KOM",
    brand: "TTC",
    origin: "native",
    nativePresetId: 5,
    color: "#dc2626",
    housingColor: "#a78bfa",
    translucent: true,
    boxStem: true,
    travelMm: 3.45,
    initFluxGs: 95,
    bottomFluxGs: 560,
    forceRange: "35–48 gf",
    sound: "clacky",
    polarity: "N-down",
    notes: "King of Magnetic (万磁王) mortise-tenon housing with crimson dustproof box stem and purple Magneto colorway. 90–100±15 → 480–640±60 Gs.",
  },
];

import { lazyAsync } from "./core/wasm-loader.ts";

export type CatalogLoadStatus = "idle" | "loading" | "ready" | "error";

const CATALOG_INDEX_CACHE = new WeakMap<
  readonly CatalogSwitch[],
  { byId: ReadonlyMap<string, CatalogSwitch>; byName: ReadonlyMap<string, CatalogSwitch> }
>();

const EMPTY_THIRD_PARTY: readonly CatalogSwitch[] = Object.freeze([]);

function normalizeSwitchName(name: string): string {
  return name
    .toLowerCase()
    .replace(/\([^)]*\)/g, " ")
    .replace(/\b(magnetic|hall[\s-]*effect|he|switch|switches)\b/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

const NAME_ALIASES: readonly [string, string][] = [
  ["jade", "native-1"],
  ["gateron jade", "native-1"],
  ["jade pro", "native-2"],
  ["gateron jade pro", "native-2"],
  ["jade gaming", "native-3"],
  ["gateron jade gaming", "native-3"],
  ["uranus", "native-4"],
  ["ttc uranus", "native-4"],
  ["magneto", "native-5"],
  ["ttc magneto", "native-5"],
  ["ttc kom", "native-5"],
  ["ttc king", "native-5"],
  ["king of magnetic", "native-5"],
  ["kom rgb", "ttc-kom-rgb"],
  ["ttc kom rgb", "ttc-kom-rgb"],
  ["ttc king rgb", "ttc-kom-rgb"],
  ["kom pom", "ttc-kom-pom"],
  ["ttc kom pom", "ttc-kom-pom"],
  ["ttc king pom", "ttc-kom-pom"],
  ["owlab ti", "owlab-ti-he"],
  ["geon raw", "geon-raw-he"],
  ["lekker l45", "lekker-l45-v2"],
  ["lekker l60", "lekker-l60-v2"],
  ["yongchun", "leobog-wing-chun"],
  ["wing chun", "leobog-wing-chun"],
  ["creamy jade", "epomaker-creamy-jade"],
  ["duskrise", "epomaker-duskrise"],
  ["ws dash", "ws-dash-he"],
];

function catalogIndexFor(thirdPartySwitches: readonly CatalogSwitch[]) {
  const key = thirdPartySwitches.length ? thirdPartySwitches : EMPTY_THIRD_PARTY;
  const cached = CATALOG_INDEX_CACHE.get(key);
  if (cached) return cached;

  const combined = [...NATIVE_SWITCH_PRESETS, ...thirdPartySwitches];
  const byId = new Map<string, CatalogSwitch>(combined.map((s) => [s.id, s]));
  const byName = new Map<string, CatalogSwitch>();
  for (const s of combined) {
    const exact = s.name.toLowerCase().trim();
    if (!byName.has(exact)) byName.set(exact, s);
    const norm = normalizeSwitchName(s.name);
    if (norm && !byName.has(norm)) byName.set(norm, s);
  }
  for (const [alias, id] of NAME_ALIASES) {
    const ref = byId.get(id);
    if (ref && !byName.has(alias)) byName.set(alias, ref);
  }
  const entry = { byId, byName };
  CATALOG_INDEX_CACHE.set(key, entry);
  return entry;
}

function parseTravelMm(raw?: string): number | null {
  if (!raw) return null;
  const m = raw.match(/(\d+(?:\.\d+)?)/);
  if (!m) return null;
  const v = Number(m[1]);
  return Number.isFinite(v) && v >= 1.5 && v <= 5.0 ? v : null;
}

function parseFluxPair(raw?: string): { initGs: number; botGs: number } | null {
  if (!raw) return null;
  const arrow = raw.match(/(\d+(?:\.\d+)?)[^0-9]*?(?:->|→)[^0-9]*?(\d+(?:\.\d+)?)/);
  if (!arrow) return null;
  const initGs = Math.round(Number(arrow[1]));
  const botGs = Math.round(Number(arrow[2]));
  if (initGs > 0 && botGs > initGs) return { initGs, botGs };
  return null;
}

function isRy5088NativeList(presets: readonly CatalogSwitch[]): boolean {
  return presets === NATIVE_SWITCH_PRESETS || (
    presets.length === NATIVE_SWITCH_PRESETS.length
    && presets.every((p, i) => p.nativePresetId === i && (p.catalogRefId ?? p.id) === NATIVE_SWITCH_PRESETS[i].id)
  );
}

/** Lazily load the 3rd-party switch database chunk on demand; retries automatically after failure. */
export const loadThirdPartySwitches = lazyAsync(async (): Promise<readonly CatalogSwitch[]> => {
  const mod = await import("./switch-database.ts");
  return mod.THIRD_PARTY_SWITCHES;
});

/** Stateful on-demand loader wrapper (first-use load, retry after error, cached once loaded). */
export function createCatalogLoader(loader: () => Promise<readonly CatalogSwitch[]> = loadThirdPartySwitches) {
  let status: CatalogLoadStatus = "idle";
  let error: string | null = null;
  let switches: readonly CatalogSwitch[] = [];
  let inflight: Promise<readonly CatalogSwitch[]> | null = null;

  return {
    get status() { return status; },
    get error() { return error; },
    get switches() { return switches; },
    async load(): Promise<readonly CatalogSwitch[]> {
      if (status === "ready") return switches;
      if (inflight) return inflight;
      status = "loading";
      error = null;
      inflight = loader().then(
        (list) => {
          switches = list;
          status = "ready";
          inflight = null;
          return list;
        },
        (e) => {
          error = e instanceof Error ? e.message : String(e);
          status = "error";
          inflight = null;
          throw e;
        },
      );
      return inflight;
    },
  };
}

/**
 * Convert a keyboard driver's reported firmware `switchTypes` into rich `CatalogSwitch` native
 * presets by linking each slot to our verified switch database (by explicit `catalogId` or
 * normalized name) while preserving firmware-reported travel, flux, and hardware slot IDs.
 */
export function resolveNativePresets(
  switchTypes: readonly SwitchOption[],
  thirdPartySwitches: readonly CatalogSwitch[] = [],
): CatalogSwitch[] {
  if (!switchTypes.length) return [...NATIVE_SWITCH_PRESETS];

  // Fast path: standard RY5088 0..5 firmware table.
  if (
    switchTypes.length === NATIVE_SWITCH_PRESETS.length
    && switchTypes.every((opt, i) => opt.id === i && opt.catalogId === NATIVE_SWITCH_PRESETS[i].id)
  ) {
    return [...NATIVE_SWITCH_PRESETS];
  }

  const { byId, byName } = catalogIndexFor(thirdPartySwitches);
  const resolvedRefs = switchTypes.map((opt) => {
    if (opt.catalogId) {
      const refById = byId.get(opt.catalogId);
      if (refById) return refById;
    }
    const lower = opt.name.toLowerCase().trim();
    const norm = normalizeSwitchName(opt.name);
    return byName.get(lower) ?? (norm ? byName.get(norm) : undefined);
  });

  const refCounts = new Map<string, number>();
  for (const ref of resolvedRefs) {
    if (ref) refCounts.set(ref.id, (refCounts.get(ref.id) ?? 0) + 1);
  }

  return switchTypes.map((opt, idx) => {
    const ref = resolvedRefs[idx];
    const parsedFlux = parseFluxPair(opt.flux);
    const travelMm = opt.travelMm ?? parseTravelMm(opt.travel) ?? ref?.travelMm ?? 3.5;
    const initFluxGs = opt.initFluxGs ?? parsedFlux?.initGs ?? ref?.initFluxGs ?? 105;
    const bottomFluxGs = opt.bottomFluxGs ?? parsedFlux?.botGs ?? ref?.bottomFluxGs ?? 620;
    const duplicateRef = ref ? (refCounts.get(ref.id) ?? 0) > 1 : false;

    let displayName = ref ? ref.name : opt.name;
    if (ref && duplicateRef) {
      const hasDistinctTravel = Math.abs(travelMm - ref.travelMm) >= 0.05 || Boolean(opt.travelMm);
      displayName = hasDistinctTravel ? `${ref.name} (${travelMm.toFixed(1)} mm)` : `${ref.name} · ${opt.name}`;
    }

    const fallbackColor = opt.color && /^#[0-9a-f]{6}$/i.test(opt.color)
      ? opt.color
      : EXTENDED_PRESET_PALETTE[Math.abs(opt.id) % EXTENDED_PRESET_PALETTE.length];

    return {
      id: `native-${opt.id}`,
      name: displayName,
      brand: opt.brand ?? ref?.brand ?? "",
      origin: "native" as const,
      nativePresetId: opt.id,
      catalogRefId: ref?.id,
      color: ref?.color ?? fallbackColor,
      housingColor: opt.housingColor ?? ref?.housingColor ?? "#e2e8f0",
      translucent: opt.translucent ?? ref?.translucent ?? true,
      boxStem: opt.boxStem ?? ref?.boxStem ?? true,
      stemShape: opt.stemShape ?? ref?.stemShape,
      housingShape: opt.housingShape ?? ref?.housingShape,
      travelMm,
      initFluxGs,
      bottomFluxGs,
      measuredPcbMm: ref?.measuredPcbMm,
      stockFor: ref?.stockFor,
      forceRange: opt.forceRange ?? ref?.forceRange,
      sound: opt.sound ?? ref?.sound ?? "clacky",
      polarity: opt.polarity ?? ref?.polarity ?? "N-down",
      notes: opt.notes ?? ref?.notes ?? `Firmware calibration preset #${opt.id}${opt.name && opt.name !== displayName ? ` (${opt.name})` : ""}.`,
    };
  });
}

/**
 * Build the active switch catalogue for a connected keyboard:
 * - Firmware-reported switches become `origin: "native"` with their exact hardware slot IDs.
 * - Any canonical RY5088 native switches NOT present on this board are automatically demoted
 *   to `origin: "third-party"` so they remain selectable and auto-matched.
 * - Any third-party switches promoted to native on this board are deduplicated out of 3rd-party.
 */
export function buildSwitchCatalog(
  switchTypes: readonly SwitchOption[],
  customSwitches: readonly CatalogSwitch[] = [],
  thirdPartySwitches: readonly CatalogSwitch[] = [],
): { nativePresets: CatalogSwitch[]; allSwitches: CatalogSwitch[] } {
  if (!switchTypes.length) {
    return {
      nativePresets: [...NATIVE_SWITCH_PRESETS],
      allSwitches: [...NATIVE_SWITCH_PRESETS, ...thirdPartySwitches, ...customSwitches],
    };
  }

  const nativePresets = resolveNativePresets(switchTypes, thirdPartySwitches);
  if (isRy5088NativeList(nativePresets)) {
    return {
      nativePresets,
      allSwitches: [...nativePresets, ...thirdPartySwitches, ...customSwitches],
    };
  }

  const claimed = new Set(
    nativePresets.map((p) => p.catalogRefId).filter((v): v is string => Boolean(v)),
  );

  const demotedDefaults: CatalogSwitch[] = NATIVE_SWITCH_PRESETS
    .filter((p) => !claimed.has(p.id))
    .map((p) => ({
      ...p,
      id: `tp-${p.id}`,
      origin: "third-party" as const,
      nativePresetId: undefined,
    }));

  const remainingThirdParty = thirdPartySwitches.filter((s) => !claimed.has(s.id));

  return {
    nativePresets,
    allSwitches: [...nativePresets, ...demotedDefaults, ...remainingThirdParty, ...customSwitches],
  };
}

/**
 * Funnel any switch's specs (travel, initial flux, bottom-out flux) to the closest
 * native firmware LUT preset on the active keyboard, compensating for effective PCB / sensor depth.
 */
export function matchFirmwarePreset(
  spec: {
    travelMm: number;
    initFluxGs: number;
    bottomFluxGs: number;
    polarity?: MagnetPolarity;
    measuredPcbMm?: number;
    recommendedPresetId?: number;
  },
  nativePresetId?: number,
  pcbThicknessMm = STANDARD_PCB_MM,
  nativePresets: readonly CatalogSwitch[] = NATIVE_SWITCH_PRESETS,
): SwitchMatchResult {
  const presets = nativePresets.length > 0 ? nativePresets : NATIVE_SWITCH_PRESETS;
  const boardPolarity = presets[0]?.polarity ?? "N-down";
  const polarityWarning = spec.polarity && spec.polarity !== boardPolarity
    ? `${spec.polarity} magnets are inverted relative to ${boardPolarity} Hall sensors and will not read accurately.`
    : undefined;

  const refPcb = spec.measuredPcbMm ?? STANDARD_PCB_MM;
  const pcbScale = fluxScaleForPcb(pcbThicknessMm, refPcb);
  const effInit = spec.initFluxGs * pcbScale;
  const effBottom = spec.bottomFluxGs * pcbScale;

  if (nativePresetId != null) {
    const p = presets.find((x) => x.nativePresetId === nativePresetId);
    if (p) {
      return {
        presetId: nativePresetId,
        presetName: p.name,
        score: 100,
        quality: "native",
        travelDiffMm: 0,
        bottomFluxDiffGs: 0,
        effectiveInitFluxGs: Math.round(p.initFluxGs * pcbScale),
        effectiveBottomFluxGs: Math.round(p.bottomFluxGs * pcbScale),
        pcbScale,
        polarityWarning,
      };
    }
  }

  // Factory-calibrated OEM switches (e.g. stock Epomaker switches calibrated on RY5088 Outemu #0)
  // bind directly to their known firmware preset curve when that exact native table is active.
  if (spec.recommendedPresetId != null && isRy5088NativeList(presets)) {
    const p = presets.find((x) => x.nativePresetId === spec.recommendedPresetId);
    if (p) {
      const travelDiffMm = Math.round((spec.travelMm - p.travelMm) * 100) / 100;
      const bottomFluxDiffGs = Math.round(effBottom - p.bottomFluxGs);
      return {
        presetId: p.nativePresetId!,
        presetName: p.name,
        score: 96,
        quality: "close",
        travelDiffMm,
        bottomFluxDiffGs,
        effectiveInitFluxGs: Math.round(effInit),
        effectiveBottomFluxGs: Math.round(effBottom),
        pcbScale,
        polarityWarning,
      };
    }
  }

  let best = presets[0];
  let bestDist = Infinity;

  for (const preset of presets) {
    const dBottom = (effBottom - preset.bottomFluxGs) / 180;
    const dInit = (effInit - preset.initFluxGs) / 45;
    const dTravel = (spec.travelMm - preset.travelMm) / 0.4;
    const dist = Math.sqrt(0.55 * dBottom * dBottom + 0.25 * dInit * dInit + 0.20 * dTravel * dTravel);
    if (dist < bestDist - 1e-6) {
      bestDist = dist;
      best = preset;
    }
  }

  const score = Math.max(25, Math.min(99, Math.round(100 * Math.exp(-0.55 * bestDist))));
  const travelDiffMm = Math.round((spec.travelMm - best.travelMm) * 100) / 100;
  const bottomFluxDiffGs = Math.round(effBottom - best.bottomFluxGs);

  let deadzoneHint: string | undefined;
  if (spec.travelMm < 3.35) {
    deadzoneHint = `Shorter ${spec.travelMm.toFixed(1)} mm travel — add ~0.10–0.20 mm bottom deadzone if bottom-out feels early.`;
  } else if (spec.travelMm > 3.85) {
    deadzoneHint = `Longer ${spec.travelMm.toFixed(1)} mm travel — verify full press in the live fit-check below.`;
  } else if (Math.abs(bottomFluxDiffGs) >= 90) {
    deadzoneHint = bottomFluxDiffGs > 0
      ? "Higher effective bottom flux than preset — check live travel to confirm it doesn't saturate early."
      : "Lower effective bottom flux than preset — check live travel to confirm full bottom-out range.";
  }

  return {
    presetId: best.nativePresetId!,
    presetName: best.name,
    score,
    quality: score >= 82 ? "close" : "approx",
    travelDiffMm,
    bottomFluxDiffGs,
    effectiveInitFluxGs: Math.round(effInit),
    effectiveBottomFluxGs: Math.round(effBottom),
    pcbScale,
    deadzoneHint,
    polarityWarning,
  };
}

/**
 * Estimate a keyboard's effective PCB / sensor depth (mm) from a live full-stroke peak reading
 * on a key with a known physical switch and active firmware LUT preset.
 *
 * When the reported peak sits below full-scale saturation (e.g. testing a 640 Gs switch on a
 * higher-flux native preset), the shortfall directly reveals the sensor-to-magnet distance.
 */
export function estimatePcbDepthFromPeak(params: {
  peakMm: number;
  maxTravelMm: number;
  activePresetId: number;
  switchSpec: {
    name?: string;
    travelMm: number;
    initFluxGs: number;
    bottomFluxGs: number;
    measuredPcbMm?: number;
  };
  nativePresets?: readonly CatalogSwitch[];
}): PcbDepthEstimate {
  const { peakMm, maxTravelMm, activePresetId, switchSpec } = params;
  const presets = params.nativePresets?.length ? params.nativePresets : NATIVE_SWITCH_PRESETS;
  const preset = presets.find((p) => p.nativePresetId === activePresetId) ?? presets[0];
  const highestFlux = presets.reduce((best, p) => (p.bottomFluxGs > best.bottomFluxGs ? p : best), presets[0]);

  if (!Number.isFinite(peakMm) || peakMm < 0.25) {
    return {
      status: "need-press",
      message: "Press the inspected key all the way down to bottom-out to measure effective PCB depth.",
    };
  }

  const maxT = Math.max(1.0, maxTravelMm);
  const frac = peakMm / maxT;

  if (peakMm >= maxT - 0.04) {
    const tip = activePresetId !== highestFlux.nativePresetId
      ? `Temporarily switch this key to #${highestFlux.nativePresetId} ${highestFlux.name.replace("Gateron Magnetic ", "")} (${highestFlux.bottomFluxGs} Gs) and press again so the sensor has headroom to measure exact depth.`
      : `Your sensor sees ≥${highestFlux.bottomFluxGs} Gs at bottom-out — your PCB is likely 1.2–1.5 mm (thin) or this switch has very high flux.`;
    return {
      status: "saturated",
      message: `Peak saturated at ${peakMm.toFixed(2)} / ${maxT.toFixed(2)} mm on Preset #${preset.nativePresetId}. ${tip}`,
    };
  }

  if (frac < 0.45) {
    return {
      status: "too-low",
      message: `Peak (${peakMm.toFixed(2)} / ${maxT.toFixed(2)} mm) is too low to estimate reliably — press fully to bottom-out and verify the switch is N-pole down.`,
    };
  }

  // Approximate the sensor's actual bottom-out Gauss from the unsaturated LUT travel fraction.
  const measuredBottomGs = preset.initFluxGs + (preset.bottomFluxGs - preset.initFluxGs) * Math.pow(frac, 1.45);
  const refPcb = switchSpec.measuredPcbMm ?? STANDARD_PCB_MM;
  const fluxRatio = measuredBottomGs / Math.max(100, switchSpec.bottomFluxGs);
  const rawPcbMm = refPcb + Math.log(fluxRatio) / Math.log(0.58);
  const estimatedPcbMm = clampPcbThickness(rawPcbMm);
  const fluxPct = Math.round((fluxScaleForPcb(estimatedPcbMm) - 1) * 100);
  const rec = matchFirmwarePreset(switchSpec, undefined, estimatedPcbMm, presets);
  const pctStr = fluxPct === 0 ? "0%" : fluxPct > 0 ? `+${fluxPct}%` : `${fluxPct}%`;

  return {
    status: "ok",
    estimatedPcbMm,
    fluxRatio,
    fluxPct,
    recommendedPresetId: rec.presetId,
    message: `Estimated effective PCB depth: ~${estimatedPcbMm.toFixed(2)} mm (${pctStr} flux, ~${Math.round(measuredBottomGs)} Gs at sensor) → best LUT for ${switchSpec.name ?? "this switch"} is #${rec.presetId} ${rec.presetName.replace("Gateron Magnetic ", "")}.`,
  };
}

const toSet = <T>(items?: Iterable<T>): Set<T> => new Set(items ?? []);

/** Multi-characteristic switch filter: OR within each facet, AND across facets. */
export function filterSwitches(
  switches: readonly CatalogSwitch[],
  criteria: SwitchFilterCriteria,
  pcbThicknessMm = STANDARD_PCB_MM,
  nativePresets: readonly CatalogSwitch[] = NATIVE_SWITCH_PRESETS,
): CatalogSwitch[] {
  const origin = criteria.origin ?? "all";
  const q = (criteria.search ?? "").trim().toLowerCase();
  const brands = toSet(criteria.brands);
  const sounds = toSet(criteria.sounds);
  const fluxTiers = toSet(criteria.fluxTiers);
  const travelTiers = toSet(criteria.travelTiers);
  const forceTiers = toSet(criteria.forceTiers);
  const presetIds = toSet(criteria.presetIds);
  const polarities = toSet(criteria.polarities);

  return switches.filter((sw) => {
    if (origin !== "all" && sw.origin !== origin) return false;
    if (brands.size > 0 && !brands.has(sw.brand)) return false;
    if (sounds.size > 0 && !sounds.has(sw.sound)) return false;
    if (fluxTiers.size > 0 && !fluxTiers.has(fluxTierOf(sw.bottomFluxGs))) return false;
    if (travelTiers.size > 0 && !travelTiers.has(travelTierOf(sw.travelMm))) return false;
    if (forceTiers.size > 0 && !forceTiers.has(forceTierOf(sw.forceRange))) return false;
    if (polarities.size > 0 && !polarities.has(sw.polarity)) return false;

    const match = presetIds.size > 0 || q ? matchFirmwarePreset(sw, sw.nativePresetId, pcbThicknessMm, nativePresets) : null;
    if (presetIds.size > 0 && !presetIds.has(match!.presetId)) return false;

    if (q) {
      const hay = [
        sw.name,
        sw.brand,
        sw.sound,
        SOUND_LABELS[sw.sound],
        sw.forceRange ?? "",
        `${sw.travelMm.toFixed(2)}mm`,
        `${sw.bottomFluxGs}gs`,
        `#${match!.presetId}`,
        match!.presetName,
        sw.stockFor?.length ? "stock default" : "",
        sw.notes ?? "",
      ].join(" ").toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export function sortSwitches(
  switches: readonly CatalogSwitch[],
  sortBy: SwitchSortBy,
  boardId?: string,
): CatalogSwitch[] {
  const isBoardStock = (s: CatalogSwitch) => Boolean(boardId && s.stockFor?.includes(boardId));
  const recommendedRank = (s: CatalogSwitch) => {
    if (s.origin === "native") return 0;
    if (isBoardStock(s)) return 1;
    if (s.origin === "custom") return 2;
    return 3;
  };
  return [...switches].sort((a, b) => {
    switch (sortBy) {
      case "name":
        return a.name.localeCompare(b.name);
      case "flux-asc":
        return a.bottomFluxGs - b.bottomFluxGs || a.name.localeCompare(b.name);
      case "flux-desc":
        return b.bottomFluxGs - a.bottomFluxGs || a.name.localeCompare(b.name);
      case "travel-asc":
        return a.travelMm - b.travelMm || a.name.localeCompare(b.name);
      case "force-asc": {
        const fa = initialForceGf(a.forceRange) ?? 999;
        const fb = initialForceGf(b.forceRange) ?? 999;
        return fa - fb || a.name.localeCompare(b.name);
      }
      default: {
        const r = recommendedRank(a) - recommendedRank(b);
        if (r !== 0) return r;
        if (a.nativePresetId != null && b.nativePresetId != null) return a.nativePresetId - b.nativePresetId;
        return a.name.localeCompare(b.name);
      }
    }
  });
}

const ORIGIN_META: readonly { key: SwitchOrigin; title: string; subtitle: string; accent: string }[] = [
  { key: "native", title: "Native Firmware Presets", subtitle: "Direct factory LUT curves reported by this keyboard's firmware", accent: "#3ddc97" },
  { key: "custom", title: "Custom Switches", subtitle: "Your saved specs auto-matched to the closest firmware curve", accent: "#ffb547" },
  { key: "third-party", title: "3rd-Party Magnetic Switches", subtitle: "Community & stock switches funneled to their closest factory curve", accent: "#8b6cff" },
];

const SOUND_META: readonly { key: SoundProfile; title: string; subtitle: string; accent: string }[] = [
  { key: "thocky", title: "Thocky / Deep", subtitle: "Lower-pitched, full-bodied bottom-out acoustics", accent: "#8b6cff" },
  { key: "creamy", title: "Creamy / Marbly", subtitle: "Smooth, buttery, mid-pitched poppy bottom-out", accent: "#f472b6" },
  { key: "clacky", title: "Clacky / Crisp", subtitle: "Bright, snappy stem-pole or hard-housing acoustics", accent: "#22d3ee" },
  { key: "muted", title: "Muted / Pop", subtitle: "Softened, rounded acoustic profile", accent: "#a78bfa" },
  { key: "silent", title: "Silent / Damped", subtitle: "Silicone-damped downstroke and return", accent: "#3ddc97" },
];

const FLUX_META: readonly { key: FluxTier; title: string; subtitle: string; accent: string }[] = [
  { key: "high", title: "High Flux (>680 Gs)", subtitle: "Strong bottom-out magnetic field (Jade / RAW / UFO class)", accent: "#22d3ee" },
  { key: "medium", title: "Medium Flux (550–680 Gs)", subtitle: "Balanced mid-strength field (Magneto / Six Realms / Creamy Jade class)", accent: "#fb923c" },
  { key: "low", title: "Low Flux (<550 Gs)", subtitle: "Lower end flux (TTC Uranus / Wing Chun / Akko Flash class)", accent: "#a78bfa" },
];

const TRAVEL_META: readonly { key: TravelTier; title: string; subtitle: string; accent: string }[] = [
  { key: "short", title: "Short Travel (<3.4 mm)", subtitle: "Snappy short-throw stroke — watch bottom deadzone", accent: "#38bdf8" },
  { key: "standard", title: "Standard Travel (3.4–3.6 mm)", subtitle: "Typical Hall-effect travel range", accent: "#3ddc97" },
  { key: "long", title: "Long Travel (>3.6 mm)", subtitle: "Full-length stroke (3.8–4.0 mm)", accent: "#fb923c" },
];

const FORCE_META: readonly { key: ForceTier; title: string; subtitle: string; accent: string }[] = [
  { key: "light", title: "Light (<34 gf)", subtitle: "Featherweight initial actuation for rapid tapping", accent: "#3ddc97" },
  { key: "medium", title: "Medium (34–37 gf)", subtitle: "Balanced all-around spring weight", accent: "#22d3ee" },
  { key: "heavy", title: "Heavy (≥38 gf)", subtitle: "Firmer initial resistance to reduce mispresses", accent: "#fb923c" },
  { key: "unknown", title: "Unspecified Force", subtitle: "Custom switches without a spring force range", accent: "#9aa1b2" },
];

/** Partition a switch list into physically distinct visual groups by the chosen characteristic. */
export function groupSwitches(
  switches: readonly CatalogSwitch[],
  groupBy: SwitchGroupBy,
  pcbThicknessMm = STANDARD_PCB_MM,
  nativePresets: readonly CatalogSwitch[] = NATIVE_SWITCH_PRESETS,
): SwitchGroup[] {
  if (groupBy === "none") {
    return switches.length ? [{ id: "all", title: "All switches", switches: [...switches] }] : [];
  }

  if (groupBy === "origin") {
    return ORIGIN_META
      .map((m) => ({
        id: `origin-${m.key}`,
        title: m.title,
        subtitle: m.subtitle,
        accent: m.accent,
        switches: switches.filter((s) => s.origin === m.key),
      }))
      .filter((g) => g.switches.length > 0);
  }

  if (groupBy === "preset") {
    const presets = nativePresets.length > 0 ? nativePresets : NATIVE_SWITCH_PRESETS;
    return presets
      .map((p) => {
        const pid = p.nativePresetId!;
        return {
          id: `preset-${pid}`,
          title: `Preset #${pid} · ${p.name}`,
          subtitle: `${p.travelMm.toFixed(2)} mm · ${p.initFluxGs}→${p.bottomFluxGs} Gs`,
          accent: presetAccentColor(pid, presets),
          switches: switches.filter((s) => matchFirmwarePreset(s, s.nativePresetId, pcbThicknessMm, presets).presetId === pid),
        };
      })
      .filter((g) => g.switches.length > 0);
  }

  if (groupBy === "sound") {
    return SOUND_META
      .map((m) => ({
        id: `sound-${m.key}`,
        title: m.title,
        subtitle: m.subtitle,
        accent: m.accent,
        switches: switches.filter((s) => s.sound === m.key),
      }))
      .filter((g) => g.switches.length > 0);
  }

  if (groupBy === "flux") {
    return FLUX_META
      .map((m) => ({
        id: `flux-${m.key}`,
        title: m.title,
        subtitle: m.subtitle,
        accent: m.accent,
        switches: switches.filter((s) => fluxTierOf(s.bottomFluxGs) === m.key),
      }))
      .filter((g) => g.switches.length > 0);
  }

  if (groupBy === "travel") {
    return TRAVEL_META
      .map((m) => ({
        id: `travel-${m.key}`,
        title: m.title,
        subtitle: m.subtitle,
        accent: m.accent,
        switches: switches.filter((s) => travelTierOf(s.travelMm) === m.key),
      }))
      .filter((g) => g.switches.length > 0);
  }

  if (groupBy === "force") {
    return FORCE_META
      .map((m) => ({
        id: `force-${m.key}`,
        title: m.title,
        subtitle: m.subtitle,
        accent: m.accent,
        switches: switches.filter((s) => forceTierOf(s.forceRange) === m.key),
      }))
      .filter((g) => g.switches.length > 0);
  }

  // groupBy === "brand"
  const byBrand = new Map<string, CatalogSwitch[]>();
  for (const sw of switches) {
    const key = sw.brand.trim() || "Other";
    const list = byBrand.get(key) ?? [];
    list.push(sw);
    byBrand.set(key, list);
  }
  return [...byBrand.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([brand, list]) => ({
      id: `brand-${brand.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
      title: brand,
      subtitle: list.some((s) => s.origin === "native") ? "Includes native flash preset(s)" : "3rd-party / custom lineup",
      accent: list[0]?.color,
      switches: list,
    }));
}


