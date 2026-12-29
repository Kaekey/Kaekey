// Positive and negative fixture tests for scripts/check-architecture.ts.
//   node wasm/test-architecture-check.ts

import { checkArchitecture, checkArchitectureSource } from "../scripts/check-architecture.ts";

let pass = 0;
const fails: string[] = [];
function check(name: string, ok: boolean, detail = "") {
  if (ok) pass++;
  else fails.push(`${name}${detail ? `: ${detail}` : ""}`);
}

// ---- 1. Real repository passes with zero violations -------------------------

const repoViolations = checkArchitecture();
check("1. current src/ passes checkArchitecture with 0 violations", repoViolations.length === 0,
  JSON.stringify(repoViolations));

// ---- 2. Positive fixtures (allowed files & clean UI patterns) ---------------

check("2a. driver family implementation may import its own vendor modules",
  checkArchitectureSource("src/lib/drivers/epomaker.ts", `import { EPOMAKER_MODIFIERS } from "../epomaker-macro.ts";`).length === 0);

check("2b. family registry (families.ts) may import vendor tables",
  checkArchitectureSource("src/lib/drivers/families.ts", `import { aulaSwitchOptions } from "./aula/switches.ts";`).length === 0);

check("2c. hid-devices.ts may register all vendor drivers",
  checkArchitectureSource("src/lib/drivers/hid-devices.ts", `import { AulaDriver } from "./aula.ts";`).length === 0);

check("2d. tests in wasm/ are outside UI/state scope",
  checkArchitectureSource("wasm/test-epomaker-driver.ts", `import { EpomakerDriver } from "../src/lib/drivers/epomaker.ts";`).length === 0);

check("2e. clean UI page using Driver descriptors passes",
  checkArchitectureSource("src/pages/Remap.svelte", `
    import { isAbortError } from "../lib/drivers/base";
    import { resolveDomCodeKeycode } from "../lib/hid-keycodes";
    const codec = app.driver?.keycodeCodec ?? null;
    const constraints = app.driver?.advancedKeyConstraints;
  `).length === 0);

check("2f. switch catalog ID strings in Switches.svelte are allowed (not family checks)",
  checkArchitectureSource("src/pages/Switches.svelte", `const ids = ["epomaker-creamy-jade", "aula-win68-he-max"];`).length === 0);

check("2g. comments mentioning vendor names do not trigger false positives",
  checkArchitectureSource("src/pages/Remap.svelte", `// epomaker and aula both use driver.keycodeCodec`).length === 0);

// ---- 3. Negative fixtures (forbidden vendor leaks) --------------------------

check("3a. UI page importing epomaker-macro is flagged",
  checkArchitectureSource("src/pages/Macros.svelte", `import { measureEpomakerMacroBytes } from "../lib/epomaker-macro";`).length === 1);

check("3b. UI component importing epomaker-macro is flagged",
  checkArchitectureSource("src/components/KeyPicker.svelte", `import { resolveDomCodeKeycode } from "../lib/epomaker-macro";`).length === 1);

check("3c. AppState importing epomaker-macro is flagged",
  checkArchitectureSource("src/lib/state.svelte.ts", `import { formatEpomakerKeycode } from "./epomaker-macro";`).length === 1);

check("3d. UI page importing driver implementation directly is flagged",
  checkArchitectureSource("src/pages/Lighting.svelte", `import { AULA_EFFECTS } from "../lib/drivers/aula";`).length === 1);

check("3e. UI page comparing app.def?.driver === 'epomaker' is flagged",
  checkArchitectureSource("src/pages/AdvancedKeys.svelte", `const isEpo = app.def?.driver === "epomaker";`).length === 1);

check("3f. AppState comparing driver?.keycodeSet === 'epomaker' is flagged",
  checkArchitectureSource("src/lib/state.svelte.ts", `if (this.driver?.keycodeSet === "epomaker") {}`).length === 1);

check("3g. UI page comparing driver !== 'aula' is flagged",
  checkArchitectureSource("src/pages/Remap.svelte", `if (app.def?.driver !== "aula") {}`).length === 1);

check("3h. DemoDriver importing vendor module directly is flagged",
  checkArchitectureSource("src/lib/drivers/demo.ts", `import { EPOMAKER_SWITCH_TYPES } from "./epomaker.ts";`).length === 1);

check("3i. LocalServerDriver branching on definition.driver === 'aula' is flagged",
  checkArchitectureSource("src/lib/drivers/local-server.ts", `if (definition.driver === "aula") this.releasePoint = false;`).length === 1);

check("3j. Split state module importing vendor driver is flagged",
  checkArchitectureSource("src/lib/state/history.ts", `import { AulaDriver } from "../drivers/aula.ts";`).length === 1);

console.log(`architecture check: ${pass} passed, ${fails.length} failed`);
if (fails.length) {
  for (const f of fails) console.error("  FAIL", f);
  process.exit(1);
}
