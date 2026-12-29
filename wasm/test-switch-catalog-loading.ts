// Tests for PR 11 on-demand switch catalog loading:
// - Verifies switch-database.ts is absent from the initial static import graph (src/main.ts)
// - Verifies first-use lazy loading, retry after failure, caching, and custom switch persistence
//   both before and after the 3rd-party database chunk resolves.
//   node wasm/test-switch-catalog-loading.ts

import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildSwitchCatalog,
  createCatalogLoader,
  loadThirdPartySwitches,
  type CatalogSwitch,
} from "../src/lib/switch-catalog-core.ts";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");

let pass = 0;
const fails: string[] = [];
function check(name: string, ok: boolean, detail = "") {
  if (ok) pass++;
  else fails.push(`${name}${detail ? `: ${detail}` : ""}`);
}

// ---- 1. Static import graph check from src/main.ts --------------------------

function resolveLocal(fromFile: string, spec: string): string | null {
  if (!spec.startsWith(".")) return null;
  const base = resolve(dirname(fromFile), spec);
  const candidates = [base, `${base}.ts`, `${base}.svelte`, `${base}.js`, join(base, "index.ts")];
  for (const c of candidates) {
    if (existsSync(c) && !c.endsWith(sep)) {
      try { readFileSync(c); return c; } catch { /* dir */ }
    }
  }
  return null;
}

function collectStaticImports(entry: string): Set<string> {
  const visited = new Set<string>();
  const stack = [entry];
  // Match static ESM import/export-from statements (NOT dynamic `import(...)` and NOT `import type`)
  const staticImportRe = /^\s*(?:import|export)\s+(?!type\b)[\s\S]*?\bfrom\s+["']([^"']+)["']/gm;
  const sideEffectImportRe = /^\s*import\s+["']([^"']+)["']/gm;

  while (stack.length) {
    const file = stack.pop()!;
    if (visited.has(file)) continue;
    visited.add(file);
    const src = readFileSync(file, "utf8");
    for (const re of [staticImportRe, sideEffectImportRe]) {
      re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(src))) {
        const target = resolveLocal(file, m[1]);
        if (target && !visited.has(target)) stack.push(target);
      }
    }
  }
  return visited;
}

const initialGraph = [...collectStaticImports(join(root, "src/main.ts"))]
  .map((p) => relative(root, p).split(sep).join("/"));

check("1a. initial static import graph includes src/lib/switch-catalog-core.ts",
  initialGraph.includes("src/lib/switch-catalog-core.ts"));
check("1b. src/lib/switch-database.ts is ABSENT from the initial static import graph",
  !initialGraph.includes("src/lib/switch-database.ts"),
  "switch-database.ts was statically imported from src/main.ts!");
check("1c. eager barrel src/lib/switch-catalog.ts is ABSENT from the initial static import graph",
  !initialGraph.includes("src/lib/switch-catalog.ts"));
const catalogCoreImports = [...collectStaticImports(join(root, "src/lib/switch-catalog-core.ts"))]
  .map((p) => relative(root, p).split(sep).join("/"));
check("1d. switch-catalog-core.ts does not import WASM loader code",
  !catalogCoreImports.some((p) => p.includes("wasm-loader")),
  JSON.stringify(catalogCoreImports));

// ---- 2. First-use loading, retry after failure, and caching -----------------

{
  let calls = 0;
  const sample: CatalogSwitch = {
    id: "tp-sample",
    name: "Sample HE",
    brand: "Test",
    origin: "third-party",
    color: "#22d3ee",
    travelMm: 3.5,
    initFluxGs: 100,
    bottomFluxGs: 650,
    sound: "creamy",
    polarity: "N-down",
  };
  const ctl = createCatalogLoader(async () => {
    calls++;
    if (calls === 1) throw new Error("chunk fetch failed");
    return [sample];
  });

  check("2a. loader starts idle with empty switches", ctl.status === "idle" && ctl.switches.length === 0);

  let errMsg = "";
  try { await ctl.load(); } catch (e) { errMsg = (e as Error).message; }
  check("2b. failed load transitions to error state and records message",
    ctl.status === "error" && ctl.error === "chunk fetch failed" && errMsg === "chunk fetch failed");

  const list1 = await ctl.load();
  const list2 = await ctl.load();
  check("2c. retry after failure succeeds and caches result on subsequent calls",
    ctl.status === "ready" && ctl.error === null && list1.length === 1 && list2 === list1 && calls === 2);
}

// ---- 3. Real dynamic import & custom switch persistence before/after load ---

{
  const custom: CatalogSwitch = {
    id: "custom-user-1",
    name: "My Custom HE",
    brand: "DIY",
    origin: "custom",
    color: "#8b6cff",
    travelMm: 3.4,
    initFluxGs: 110,
    bottomFluxGs: 680,
    sound: "thocky",
    polarity: "N-down",
  };

  // Before 3rd-party DB loads: native + custom switches work immediately
  const before = buildSwitchCatalog([], [custom], []);
  check("3a. custom switches persist and are selectable before 3rd-party DB loads",
    before.nativePresets.length === 6
    && before.allSwitches.length === 7
    && before.allSwitches.some((s) => s.id === "custom-user-1"));

  // Load real 3rd-party DB chunk on demand
  const loaded = await loadThirdPartySwitches();
  check("3b. loadThirdPartySwitches() dynamically loads full 3rd-party database", loaded.length > 50, `count=${loaded.length}`);

  const after = buildSwitchCatalog([], [custom], loaded);
  check("3c. custom switch remains preserved after 3rd-party DB resolves",
    after.allSwitches.length === 6 + loaded.length + 1
    && after.allSwitches.some((s) => s.id === "custom-user-1"));
}

console.log(`switch catalog loading: ${pass} passed, ${fails.length} failed`);
if (fails.length) {
  for (const f of fails) console.error("  FAIL", f);
  process.exit(1);
}
