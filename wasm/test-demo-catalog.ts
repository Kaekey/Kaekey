// Unit tests for demo device catalog metadata, form-factor classification,
// multi-token search, cross-faceted counts, grouping, and mini-layout geometry.
//   node wasm/test-demo-catalog.ts

import { readFileSync } from "node:fs";
import {
  buildDemoCatalog,
  classifyFormFactor,
  computeDemoFacets,
  computeMiniLayoutFrame,
  filterAndSortDemoDevices,
  groupDemoDevicesByVendor,
  measureKeyboardLayout,
  shouldGroupDemoByVendor,
  type DemoFilterState,
} from "../src/lib/demo-catalog.ts";
import type { KeyboardDefinition } from "../src/lib/types.ts";

let pass = 0;
const fails: string[] = [];
function check(name: string, ok: boolean, detail = "") {
  if (ok) pass++;
  else fails.push(`${name}${detail ? `: ${detail}` : ""}`);
}

function loadRealDefs(): KeyboardDefinition[] {
  const files: string[] = JSON.parse(readFileSync("public/keyboards/index.json", "utf8"));
  return files.map((f) => JSON.parse(readFileSync(`public/keyboards/${f}`, "utf8")));
}

function synthDef(id: string, name: string, vendor: string, rows: number, cols: number, wireless = false): KeyboardDefinition {
  const layout = Array.from({ length: rows }, (_, r) =>
    Array.from({ length: cols }, (_, c) => ({ id: `k_${r}_${c}`, label: `${r}_${c}` })),
  );
  return {
    id,
    name,
    vendor,
    driver: "mock",
    usb: wireless ? [{ vid: 1, pid: 2, dongle: "spi" }] : [{ vid: 1, pid: 1 }],
    travel: { min: 0.1, max: 3.5, step: 0.01, rtMin: 0.01, rtMax: 3.5 },
    layout,
  };
}

// ---- 1. Real shipped keyboard definitions -----------------------------------

const realDefs = loadRealDefs();
const realCatalog = buildDemoCatalog(realDefs);
const byId = new Map(realCatalog.map((e) => [e.def.id, e]));

check("1a. catalog loads all shipped definitions", realCatalog.length === realDefs.length && realCatalog.length >= 3);
check("1b. AULA WIN 68 classified as 65% with 68 keys",
  byId.get("aula-win68-he-max")?.formFactor === "65" && byId.get("aula-win68-he-max")?.keyCount === 68);
check("1c. Epomaker G84 JIS classified as TKL, 88 keys, wireless",
  byId.get("epomaker-g84-he-jis")?.formFactor === "tkl"
  && byId.get("epomaker-g84-he-jis")?.keyCount === 88
  && byId.get("epomaker-g84-he-jis")?.wireless === true);
check("1d. SayoDevice O3C classified as Keypad with 3 keys and 0.05–4.0 mm",
  byId.get("sayodevice-o3c")?.formFactor === "keypad"
  && byId.get("sayodevice-o3c")?.keyCount === 3
  && byId.get("sayodevice-o3c")?.travelText === "0.05–4.0 mm",
  byId.get("sayodevice-o3c")?.travelText);

// ---- 2. Form-factor classification across future sizes ----------------------

check("2a. 4-key keypad -> keypad", classifyFormFactor({ cols: 4, rows: 1, keyCount: 4, keys: [] }) === "keypad");
check("2b. 48-key ortholinear -> compact", classifyFormFactor({ cols: 12, rows: 4, keyCount: 48, keys: [] }) === "compact");
check("2c. 61-key 5-row -> 60%", classifyFormFactor({ cols: 15, rows: 5, keyCount: 61, keys: [] }) === "60");
check("2d. 68-key 5-row -> 65%", classifyFormFactor({ cols: 16, rows: 5, keyCount: 68, keys: [] }) === "65");
check("2e. 82-key 6-row -> 75%", classifyFormFactor({ cols: 16.5, rows: 6, keyCount: 82, keys: [] }) === "75");
check("2f. 87-key TKL -> tkl", classifyFormFactor({ cols: 18.25, rows: 6, keyCount: 87, keys: [] }) === "tkl");
check("2g. 104-key full-size -> full", classifyFormFactor({ cols: 22.5, rows: 6, keyCount: 104, keys: [] }) === "full");

// ---- 3. Multi-token search, filtering, and sorting --------------------------

const baseState: DemoFilterState = { query: "", vendor: null, formFactor: null, sortBy: "brand" };

const wirelessHit = filterAndSortDemoDevices(realCatalog, { ...baseState, query: "epomaker wireless" });
check("3a. multi-token search matches brand + wireless",
  wirelessHit.length === 1 && wirelessHit[0].def.id === "epomaker-g84-he-jis");

const sizeKeyHit = filterAndSortDemoDevices(realCatalog, { ...baseState, query: "keypad 3" });
check("3b. multi-token search matches form factor + key count",
  sizeKeyHit.length === 1 && sizeKeyHit[0].def.id === "sayodevice-o3c");

const sortedAsc = filterAndSortDemoDevices(realCatalog, { ...baseState, sortBy: "keys-asc" });
check("3c. keys-asc sorts from fewest to most keys",
  sortedAsc.map((e) => e.keyCount).join(",") === "3,68,88",
  sortedAsc.map((e) => e.keyCount).join(","));

const sortedDesc = filterAndSortDemoDevices(realCatalog, { ...baseState, sortBy: "keys-desc" });
check("3d. keys-desc sorts from most to fewest keys",
  sortedDesc.map((e) => e.keyCount).join(",") === "88,68,3",
  sortedDesc.map((e) => e.keyCount).join(","));

// ---- 4. Cross-faceted counts & automatic vendor grouping --------------------

const facetsWithVendor = computeDemoFacets(realCatalog, "", "AULA", null);
check("4a. form-factor counts narrow to selected vendor",
  facetsWithVendor.formFactors.find((f) => f.value === "65")?.count === 1
  && facetsWithVendor.formFactors.find((f) => f.value === "keypad")?.count === 0);
check("4b. vendor counts stay unfiltered by selected vendor so user can switch",
  facetsWithVendor.vendors.every((v) => v.count === 1));

check("4c. 3 single-brand devices do not fragment into vendor headers",
  shouldGroupDemoByVendor(realCatalog, baseState) === false);

const largeCatalog = buildDemoCatalog([
  synthDef("a1", "Alpha 60", "Alpha", 5, 12),
  synthDef("a2", "Alpha 75", "Alpha", 6, 13),
  synthDef("b1", "Beta TKL", "Beta", 6, 15, true),
  synthDef("b2", "Beta Full", "Beta", 6, 18),
]);
check("4d. multi-device brands trigger automatic grouping when sorted by brand",
  shouldGroupDemoByVendor(largeCatalog, baseState) === true);
check("4e. vendor grouping disabled when filtered to one vendor or sorted by keys",
  shouldGroupDemoByVendor(largeCatalog, { ...baseState, vendor: "Alpha" }) === false
  && shouldGroupDemoByVendor(largeCatalog, { ...baseState, sortBy: "keys-desc" }) === false);
check("4f. groupDemoDevicesByVendor produces expected groups",
  groupDemoDevicesByVendor(largeCatalog).map((g) => `${g.vendor}:${g.items.length}`).join(",") === "Alpha:2,Beta:2");

// ---- 5. Miniature SVG layout frame stays inside canvas bounds ---------------

for (const entry of realCatalog) {
  const layout = measureKeyboardLayout(entry.def);
  const frame = computeMiniLayoutFrame(layout, 220, 66, 15);
  const fits = frame.caseX >= 0 && frame.caseY >= 0
    && frame.caseX + frame.caseW <= 220.01
    && frame.caseY + frame.caseH <= 66.01
    && frame.unit > 0 && frame.unit <= 15;
  check(`5. mini layout frame fits canvas for ${entry.def.id}`, fits, JSON.stringify(frame));
}

if (fails.length) {
  console.error(`test-demo-catalog: ${fails.length} failed (${pass} passed):`);
  for (const f of fails) console.error(`  FAIL: ${f}`);
  process.exit(1);
}
console.log(`test-demo-catalog: ${pass} passed`);
