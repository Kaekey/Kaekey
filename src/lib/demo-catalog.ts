// Framework-free metadata, layout geometry, filtering, and sorting for Demo devices.
// Derived purely from KeyboardDefinition data (no vendor-specific branching).

import type { KeyboardDefinition } from "./types.ts";

export type FormFactorId = "keypad" | "compact" | "60" | "65" | "75" | "tkl" | "full";

export const FORM_FACTOR_LABELS: Readonly<Record<FormFactorId, string>> = Object.freeze({
  keypad: "Keypad",
  compact: "Compact",
  "60": "60%",
  "65": "65%",
  "75": "75%",
  tkl: "TKL",
  full: "Full-size",
});

export const FORM_FACTOR_ORDER: readonly FormFactorId[] = Object.freeze([
  "keypad",
  "compact",
  "60",
  "65",
  "75",
  "tkl",
  "full",
]);

export interface MiniKeyRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface LayoutGeometry {
  cols: number;
  rows: number;
  keyCount: number;
  keys: MiniKeyRect[];
}

export interface DemoDeviceEntry {
  def: KeyboardDefinition;
  vendor: string;
  keyCount: number;
  formFactor: FormFactorId;
  formFactorLabel: string;
  layout: LayoutGeometry;
  wireless: boolean;
  travelText: string;
  searchText: string;
}

export type DemoSortBy = "brand" | "name" | "keys-asc" | "keys-desc";

export interface DemoFilterState {
  query: string;
  vendor: string | null;
  formFactor: FormFactorId | null;
  sortBy: DemoSortBy;
}

export interface DemoFacetOption<T extends string = string> {
  value: T;
  label: string;
  count: number;
}

export interface DemoVendorGroup {
  vendor: string;
  items: DemoDeviceEntry[];
}

/** Compute normalized key rectangles and bounding box (in key units) from a KeyboardDefinition. */
export function measureKeyboardLayout(def: KeyboardDefinition): LayoutGeometry {
  const keys: MiniKeyRect[] = [];
  let maxX = 0;
  let maxY = def.layout.length;

  def.layout.forEach((row, y) => {
    let x = 0;
    for (const k of row) {
      x += k.x ?? 0;
      const w = k.w ?? 1;
      const h = k.h ?? 1;
      keys.push({ x, y, w, h });
      if (x + w > maxX) maxX = x + w;
      if (y + h > maxY) maxY = y + h;
      x += w;
    }
  });

  return {
    cols: Math.max(1, maxX),
    rows: Math.max(1, maxY),
    keyCount: keys.length,
    keys,
  };
}

/** Classify a keyboard's physical form factor purely from its layout geometry and key count. */
export function classifyFormFactor(layout: LayoutGeometry): FormFactorId {
  const { keyCount, rows, cols } = layout;
  if (keyCount <= 24) return "keypad";
  if (keyCount <= 54) return "compact";
  if (rows <= 5 && keyCount <= 64) return "60";
  if (rows <= 5 && keyCount <= 74) return "65";
  if (cols >= 20 || keyCount >= 96) return "full";
  if (cols >= 17.5 || keyCount >= 87) return "tkl";
  return "75";
}

function formatMm(v: number): string {
  const rounded = Math.round(v * 100) / 100;
  return Number.isInteger(rounded) ? `${rounded}.0` : String(rounded);
}

/** Build searchable, geometry-annotated catalog entries from loaded keyboard definitions. */
export function buildDemoCatalog(defs: readonly KeyboardDefinition[]): DemoDeviceEntry[] {
  return defs.map((def) => {
    const layout = measureKeyboardLayout(def);
    const formFactor = classifyFormFactor(layout);
    const formFactorLabel = FORM_FACTOR_LABELS[formFactor];
    const vendor = def.vendor?.trim() || "Other";
    const wireless = (def.usb ?? []).some((u) => !!u.dongle);
    const travelText = `${formatMm(def.travel.min)}–${formatMm(def.travel.max)} mm`;

    const searchParts = [
      def.name,
      def.id,
      vendor,
      def.driver,
      formFactorLabel,
      `${layout.keyCount}`,
      `${layout.keyCount} keys`,
      wireless ? "wireless 2.4ghz dongle" : "wired usb",
    ];

    return {
      def,
      vendor,
      keyCount: layout.keyCount,
      formFactor,
      formFactorLabel,
      layout,
      wireless,
      travelText,
      searchText: searchParts.join(" ").toLowerCase(),
    };
  });
}

function tokenizeQuery(query: string): string[] {
  return query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
}

function matchesTokens(entry: DemoDeviceEntry, tokens: readonly string[]): boolean {
  if (tokens.length === 0) return true;
  for (const token of tokens) {
    if (!entry.searchText.includes(token)) return false;
  }
  return true;
}

/** Compute cross-faceted vendor and form-factor options with live match counts. */
export function computeDemoFacets(
  entries: readonly DemoDeviceEntry[],
  query: string,
  selectedVendor: string | null,
  selectedFormFactor: FormFactorId | null,
): {
  vendors: DemoFacetOption<string>[];
  formFactors: DemoFacetOption<FormFactorId>[];
} {
  const tokens = tokenizeQuery(query);
  const queryMatches = entries.filter((e) => matchesTokens(e, tokens));

  // Vendor list includes all vendors present in the catalog; counts reflect query + active form factor.
  const allVendors = new Set<string>(entries.map((e) => e.vendor));
  const vendorCounts = new Map<string, number>();
  for (const e of queryMatches) {
    if (selectedFormFactor && e.formFactor !== selectedFormFactor) continue;
    vendorCounts.set(e.vendor, (vendorCounts.get(e.vendor) ?? 0) + 1);
  }
  const vendors: DemoFacetOption<string>[] = [...allVendors]
    .sort((a, b) => a.localeCompare(b))
    .map((v) => ({ value: v, label: v, count: vendorCounts.get(v) ?? 0 }));

  // Form-factor list includes only sizes present in the catalog; counts reflect query + active vendor.
  const allSizes = new Set<FormFactorId>(entries.map((e) => e.formFactor));
  const sizeCounts = new Map<FormFactorId, number>();
  for (const e of queryMatches) {
    if (selectedVendor && e.vendor !== selectedVendor) continue;
    sizeCounts.set(e.formFactor, (sizeCounts.get(e.formFactor) ?? 0) + 1);
  }
  const formFactors: DemoFacetOption<FormFactorId>[] = FORM_FACTOR_ORDER
    .filter((id) => allSizes.has(id))
    .map((id) => ({ value: id, label: FORM_FACTOR_LABELS[id], count: sizeCounts.get(id) ?? 0 }));

  return { vendors, formFactors };
}

/** Filter and sort demo catalog entries according to the active picker controls. */
export function filterAndSortDemoDevices(
  entries: readonly DemoDeviceEntry[],
  state: DemoFilterState,
): DemoDeviceEntry[] {
  const tokens = tokenizeQuery(state.query);
  const filtered = entries.filter((entry) => {
    if (state.vendor && entry.vendor !== state.vendor) return false;
    if (state.formFactor && entry.formFactor !== state.formFactor) return false;
    return matchesTokens(entry, tokens);
  });

  const sorted = [...filtered];
  sorted.sort((a, b) => {
    switch (state.sortBy) {
      case "name":
        return a.def.name.localeCompare(b.def.name);
      case "keys-asc":
        return a.keyCount - b.keyCount || a.def.name.localeCompare(b.def.name);
      case "keys-desc":
        return b.keyCount - a.keyCount || a.def.name.localeCompare(b.def.name);
      case "brand":
      default:
        return a.vendor.localeCompare(b.vendor) || a.def.name.localeCompare(b.def.name);
    }
  });
  return sorted;
}

/** Group entries by vendor while preserving input order of groups. */
export function groupDemoDevicesByVendor(entries: readonly DemoDeviceEntry[]): DemoVendorGroup[] {
  const byVendor = new Map<string, DemoDeviceEntry[]>();
  for (const entry of entries) {
    const list = byVendor.get(entry.vendor);
    if (list) list.push(entry);
    else byVendor.set(entry.vendor, [entry]);
  }
  return [...byVendor.entries()].map(([vendor, items]) => ({ vendor, items }));
}

/** True when showing vendor section headers adds clarity rather than fragmenting single-item brands. */
export function shouldGroupDemoByVendor(
  entries: readonly DemoDeviceEntry[],
  state: DemoFilterState,
): boolean {
  if (state.sortBy !== "brand" || state.vendor !== null || entries.length < 4) return false;
  const groups = groupDemoDevicesByVendor(entries);
  if (groups.length <= 1) return false;
  return entries.length >= 8 || groups.some((g) => g.items.length >= 2);
}

/** Compute SVG coordinates for rendering a miniature physical keyboard silhouette inside a fixed canvas. */
export function computeMiniLayoutFrame(
  layout: LayoutGeometry,
  canvasWidth: number,
  canvasHeight: number,
  maxUnit: number,
): {
  caseX: number;
  caseY: number;
  caseW: number;
  caseH: number;
  unit: number;
  gap: number;
  originX: number;
  originY: number;
} {
  const pad = Math.max(2.5, Math.min(5, canvasHeight * 0.08));
  const innerW = Math.max(8, canvasWidth - pad * 2 - 4);
  const innerH = Math.max(8, canvasHeight - pad * 2 - 4);
  const unit = Math.min(maxUnit, innerW / layout.cols, innerH / layout.rows);
  const gap = Math.max(0.7, unit * 0.14);
  const boardW = layout.cols * unit - gap;
  const boardH = layout.rows * unit - gap;
  const caseW = boardW + pad * 2;
  const caseH = boardH + pad * 2;
  const caseX = (canvasWidth - caseW) / 2;
  const caseY = (canvasHeight - caseH) / 2;
  return {
    caseX,
    caseY,
    caseW,
    caseH,
    unit,
    gap,
    originX: caseX + pad,
    originY: caseY + pad,
  };
}
