// Curated Hall-effect switch catalogue & firmware LUT preset recommendation engine.
// Framework-free so it can be unit-tested in Node alongside the drivers.

export type SwitchOrigin = "native" | "third-party" | "custom";
export type SoundProfile = "thocky" | "clacky" | "muted" | "silent";
export type FluxTier = "low" | "medium" | "high";
export type MagnetPolarity = "N-down" | "S-down";

export interface CatalogSwitch {
  id: string;
  name: string;
  brand: string;
  origin: SwitchOrigin;
  /** Non-null only for the 6 factory LUT profiles stored directly in RY5088 flash (0..5). */
  nativePresetId?: number;
  /** Accent hex color for the switch card and keyboard overlay. */
  color: string;
  /** Nominal total travel in mm. */
  travelMm: number;
  /** Nominal top-out (rest) magnetic flux in Gauss (Gs). */
  initFluxGs: number;
  /** Nominal bottom-out magnetic flux in Gauss (Gs). */
  bottomFluxGs: number;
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
  deadzoneHint?: string;
  polarityWarning?: string;
}

/** Visual accent colors for the 6 RY5088 firmware LUT presets (0..5). */
export const SWITCH_PRESET_COLORS: readonly string[] = [
  "#9aa1b2", // 0: Outemu Stock
  "#3ddc97", // 1: Gateron Magnetic Jade
  "#22d3ee", // 2: Gateron Magnetic Jade Pro
  "#38bdf8", // 3: Gateron Magnetic Jade Gaming
  "#a78bfa", // 4: TTC Uranus
  "#fb923c", // 5: TTC Magneto / KOM
];

export const SOUND_LABELS: Record<SoundProfile, string> = {
  thocky: "Thocky / Deep",
  clacky: "Clacky / Crisp",
  muted: "Muted / Pop",
  silent: "Silent / Damped",
};

export const FLUX_TIER_LABELS: Record<FluxTier, string> = {
  low: "Low (<550 Gs)",
  medium: "Medium (550–680 Gs)",
  high: "High (>680 Gs)",
};

export function fluxTierOf(bottomFluxGs: number): FluxTier {
  if (bottomFluxGs < 550) return "low";
  if (bottomFluxGs <= 680) return "medium";
  return "high";
}

/** Factory RY5088 flash calibration presets (SUBOP 252, IDs 0..5). */
export const NATIVE_SWITCH_PRESETS: readonly CatalogSwitch[] = [
  {
    id: "native-0",
    name: "Outemu Magnetic (Stock)",
    brand: "Outemu",
    origin: "native",
    nativePresetId: 0,
    color: SWITCH_PRESET_COLORS[0],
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
    color: SWITCH_PRESET_COLORS[1],
    travelMm: 3.5,
    initFluxGs: 120,
    bottomFluxGs: 750,
    forceRange: "30–50 gf",
    sound: "thocky",
    polarity: "N-down",
    notes: "Original closed-bottom Mahjong-style Jade (磁玉). 120±15 → 700–800±80 Gs.",
  },
  {
    id: "native-2",
    name: "Gateron Magnetic Jade Pro",
    brand: "Gateron",
    origin: "native",
    nativePresetId: 2,
    color: SWITCH_PRESET_COLORS[2],
    travelMm: 3.5,
    initFluxGs: 120,
    bottomFluxGs: 700,
    forceRange: "36–50 gf",
    sound: "thocky",
    polarity: "N-down",
    notes: "Tighter-tolerance Jade Pro (磁玉pro) with 20 mm spring. 120±8 → 700±30 Gs.",
  },
  {
    id: "native-3",
    name: "Gateron Magnetic Jade Gaming",
    brand: "Gateron",
    origin: "native",
    nativePresetId: 3,
    color: SWITCH_PRESET_COLORS[3],
    travelMm: 3.5,
    initFluxGs: 120,
    bottomFluxGs: 700,
    forceRange: "36–50 gf",
    sound: "clacky",
    polarity: "N-down",
    notes: "Esports-tuned Jade Gaming (磁玉gaming) with crisp bottom-out. 120±8 → 700±30 Gs.",
  },
  {
    id: "native-4",
    name: "TTC Uranus",
    brand: "TTC",
    origin: "native",
    nativePresetId: 4,
    color: SWITCH_PRESET_COLORS[4],
    travelMm: 3.5,
    initFluxGs: 90,
    bottomFluxGs: 480,
    forceRange: "32–50 gf",
    sound: "muted",
    polarity: "N-down",
    notes: "Full-POM low-flux linear (天王) with soft elastic dampening. 90±15 → 480±70 Gs.",
  },
  {
    id: "native-5",
    name: "TTC Magneto / KOM",
    brand: "TTC",
    origin: "native",
    nativePresetId: 5,
    color: SWITCH_PRESET_COLORS[5],
    travelMm: 3.45,
    initFluxGs: 95,
    bottomFluxGs: 560,
    forceRange: "35–48 gf",
    sound: "clacky",
    polarity: "N-down",
    notes: "King of Magnetic (万磁王) mortise-tenon housing. 90–100±15 → 480–640±60 Gs.",
  },
];

/** Popular third-party Hall-effect switches with published specs, funneled to the closest firmware preset. */
export const THIRD_PARTY_SWITCHES: readonly CatalogSwitch[] = [
  {
    id: "gateron-jade-air",
    name: "Gateron Magnetic Jade Air",
    brand: "Gateron",
    origin: "third-party",
    color: "#67e8f9",
    travelMm: 3.5,
    initFluxGs: 120,
    bottomFluxGs: 700,
    forceRange: "36–50 gf",
    sound: "clacky",
    polarity: "N-down",
    notes: "Fully clear RGB housing with dual-rail stem. Matches Jade Pro flux specs.",
  },
  {
    id: "gateron-jade-silent",
    name: "Gateron Magnetic Jade Silent",
    brand: "Gateron",
    origin: "third-party",
    color: "#86efac",
    travelMm: 3.2,
    initFluxGs: 120,
    bottomFluxGs: 700,
    forceRange: "33–50 gf",
    sound: "silent",
    polarity: "N-down",
    notes: "Silicone-damped downstroke & return with shorter 3.2 mm travel.",
  },
  {
    id: "gateron-jade-ultra",
    name: "Gateron Magnetic Jade Ultra",
    brand: "Gateron",
    origin: "third-party",
    color: "#7dd3fc",
    travelMm: 3.2,
    initFluxGs: 120,
    bottomFluxGs: 700,
    forceRange: "33–45 gf",
    sound: "clacky",
    polarity: "N-down",
    notes: "Short-throw 3.2 mm speed variant of the Jade family.",
  },
  {
    id: "gateron-dual-rail-orange",
    name: "Gateron Dual-Rail Magnetic Orange",
    brand: "Gateron",
    origin: "third-party",
    color: "#f97316",
    travelMm: 4.0,
    initFluxGs: 75,
    bottomFluxGs: 700,
    forceRange: "35–52 gf",
    sound: "muted",
    polarity: "N-down",
    notes: "Full 4.0 mm KS-20U travel with muted rail bottom-out.",
  },
  {
    id: "owlab-ti-he",
    name: "Owlab Ti HE",
    brand: "Owlab",
    origin: "third-party",
    color: "#94a3b8",
    travelMm: 3.4,
    initFluxGs: 120,
    bottomFluxGs: 750,
    forceRange: "40 / 50 gf",
    sound: "thocky",
    polarity: "N-down",
    notes: "PC top + closed nylon bottom with POM stem; deep thocky acoustics.",
  },
  {
    id: "geon-raw-he",
    name: "Geon RAW HE",
    brand: "Geonworks",
    origin: "third-party",
    color: "#cbd5e1",
    travelMm: 3.4,
    initFluxGs: 115,
    bottomFluxGs: 720,
    forceRange: "40 / 50 / 60 gf",
    sound: "clacky",
    polarity: "N-down",
    notes: "Low-cavity mold with MX-like stem-pole bottom-out and 3.4 mm travel.",
  },
  {
    id: "akko-astrolink",
    name: "Akko Astrolink Magnetic",
    brand: "Akko",
    origin: "third-party",
    color: "#818cf8",
    travelMm: 3.4,
    initFluxGs: 95,
    bottomFluxGs: 560,
    forceRange: "36–50 gf",
    sound: "thocky",
    polarity: "N-down",
    notes: "PC top + nylon bottom with integrated LED diffuser (90–100 → 480–640 Gs).",
  },
  {
    id: "akko-flash",
    name: "Akko Flash Magnetic",
    brand: "Akko",
    origin: "third-party",
    color: "#facc15",
    travelMm: 3.5,
    initFluxGs: 95,
    bottomFluxGs: 540,
    forceRange: "25–45 gf",
    sound: "clacky",
    polarity: "N-down",
    notes: "Featherweight 25 gf initial force with light diffuser.",
  },
  {
    id: "ttc-flip-king-kom",
    name: "TTC Flip King KOM",
    brand: "TTC",
    origin: "third-party",
    color: "#f59e0b",
    travelMm: 3.5,
    initFluxGs: 90,
    bottomFluxGs: 480,
    forceRange: "35–48 gf",
    sound: "thocky",
    polarity: "N-down",
    notes: "Encased reversed-magnet split stem for pure plastic-on-plastic sound.",
  },
  {
    id: "ws-flux-tears",
    name: "WS Flux Tears of the Sun",
    brand: "Wuque Studio",
    origin: "third-party",
    color: "#fbbf24",
    travelMm: 3.5,
    initFluxGs: 105,
    bottomFluxGs: 635,
    forceRange: "35–45 gf",
    sound: "clacky",
    polarity: "N-down",
    notes: "Faceted PC housing + perforated ring N52H magnet (~635±50 Gs).",
  },
  {
    id: "ws-flux-ocean",
    name: "WS Flux Heart of the Ocean",
    brand: "Wuque Studio",
    origin: "third-party",
    color: "#60a5fa",
    travelMm: 3.5,
    initFluxGs: 105,
    bottomFluxGs: 635,
    forceRange: "35–45 gf",
    sound: "thocky",
    polarity: "N-down",
    notes: "Deep thocky POM-stem Wuque Diamond series variant (~635 Gs).",
  },
  {
    id: "esptiger-focus",
    name: "ESPTiger FOCUS HE",
    brand: "ESPTiger",
    origin: "third-party",
    color: "#f43f5e",
    travelMm: 3.5,
    initFluxGs: 110,
    bottomFluxGs: 680,
    forceRange: "33–50 gf",
    sound: "clacky",
    polarity: "N-down",
    notes: "Stem-pole bottom-out tuned for mechanical-like acoustics and low wobble.",
  },
  {
    id: "kailh-magnetic-god",
    name: "Kailh Magnetic God",
    brand: "Kailh",
    origin: "third-party",
    color: "#34d399",
    travelMm: 3.5,
    initFluxGs: 115,
    bottomFluxGs: 700,
    forceRange: "35–50 gf",
    sound: "clacky",
    polarity: "N-down",
    notes: "Post-assembly magnetized ice-transparent PC housing for maximum RGB.",
  },
  {
    id: "gravastar-ufo",
    name: "GravaStar UFO Magnetic",
    brand: "GravaStar",
    origin: "third-party",
    color: "#c084fc",
    travelMm: 3.5,
    initFluxGs: 125,
    bottomFluxGs: 800,
    forceRange: "35–50 gf",
    sound: "thocky",
    polarity: "N-down",
    notes: "High-density 800 Gs N52H magnet with circular-rail stem stabilization.",
  },
];

export const BUILTIN_SWITCH_CATALOG: readonly CatalogSwitch[] = [
  ...NATIVE_SWITCH_PRESETS,
  ...THIRD_PARTY_SWITCHES,
];

/**
 * Funnel any switch's specs (travel, initial flux, bottom-out flux) to the closest
 * of the 6 factory RY5088 firmware LUT presets (0..5).
 */
export function matchFirmwarePreset(
  spec: { travelMm: number; initFluxGs: number; bottomFluxGs: number; polarity?: MagnetPolarity },
  nativePresetId?: number,
): SwitchMatchResult {
  const polarityWarning = spec.polarity === "S-down"
    ? "S-pole down magnets are inverted relative to RY5088 (N-pole down) sensors and will not read accurately."
    : undefined;

  if (nativePresetId != null && nativePresetId >= 0 && nativePresetId < NATIVE_SWITCH_PRESETS.length) {
    const p = NATIVE_SWITCH_PRESETS[nativePresetId];
    return {
      presetId: nativePresetId,
      presetName: p.name,
      score: 100,
      quality: "native",
      travelDiffMm: 0,
      bottomFluxDiffGs: 0,
      polarityWarning,
    };
  }

  // Prefer non-duplicate Jade Pro (#2) over Gaming (#3) on exact ties since both share 3.5mm / 120->700 Gs.
  let best = NATIVE_SWITCH_PRESETS[0];
  let bestDist = Infinity;

  for (const preset of NATIVE_SWITCH_PRESETS) {
    const dBottom = (spec.bottomFluxGs - preset.bottomFluxGs) / 180;
    const dInit = (spec.initFluxGs - preset.initFluxGs) / 45;
    const dTravel = (spec.travelMm - preset.travelMm) / 0.4;
    const dist = Math.sqrt(0.55 * dBottom * dBottom + 0.25 * dInit * dInit + 0.20 * dTravel * dTravel);
    if (dist < bestDist - 1e-6) {
      bestDist = dist;
      best = preset;
    }
  }

  const score = Math.max(25, Math.min(99, Math.round(100 * Math.exp(-0.55 * bestDist))));
  const travelDiffMm = Math.round((spec.travelMm - best.travelMm) * 100) / 100;
  const bottomFluxDiffGs = Math.round(spec.bottomFluxGs - best.bottomFluxGs);

  let deadzoneHint: string | undefined;
  if (spec.travelMm < 3.35) {
    deadzoneHint = `Shorter ${spec.travelMm.toFixed(1)} mm travel — add ~0.10–0.20 mm bottom deadzone if bottom-out feels early.`;
  } else if (spec.travelMm > 3.85) {
    deadzoneHint = `Longer ${spec.travelMm.toFixed(1)} mm travel — verify full press in the live fit-check below.`;
  } else if (Math.abs(bottomFluxDiffGs) >= 90) {
    deadzoneHint = bottomFluxDiffGs > 0
      ? "Higher bottom flux than preset — check live travel to confirm it doesn't saturate early."
      : "Lower bottom flux than preset — check live travel to confirm full bottom-out range.";
  }

  return {
    presetId: best.nativePresetId!,
    presetName: best.name,
    score,
    quality: score >= 82 ? "close" : "approx",
    travelDiffMm,
    bottomFluxDiffGs,
    deadzoneHint,
    polarityWarning,
  };
}
