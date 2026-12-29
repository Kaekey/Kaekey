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

// ---- 4. Audit #29 missed-path regression fixtures ---------------------------

check("4a. nested vendor module with explicit .ts extension is flagged (audit probe 1)",
  checkArchitectureSource("src/pages/Test.svelte", `import { EPOMAKER_MACRO_CODEC } from "../lib/drivers/epomaker/codecs.ts";`).length === 1);

check("4b. vendor WASM core with explicit .ts extension is flagged (audit probe 2)",
  checkArchitectureSource("src/pages/Test.svelte", `import { EpomakerCore } from "../lib/core/epomaker-core.ts";`).length === 1);

check("4c. epomaker-macro with explicit .ts extension is flagged (audit probe 3)",
  checkArchitectureSource("src/pages/Test.svelte", `import { formatEpomakerKeycode } from "../lib/epomaker-macro.ts";`).length === 1);

check("4d. multiline import declaration is flagged with accurate line number", (() => {
  const vs = checkArchitectureSource("src/pages/Macros.svelte", [
    "<script lang=\"ts\">",
    "  import {",
    "    EPOMAKER_MACRO_CODEC,",
    "  } from \"../lib/drivers/epomaker/codecs.ts\";",
    "</script>",
  ].join("\n"));
  return vs.length === 1 && vs[0].line === 4;
})());

check("4e. side-effect import of nested vendor module is flagged",
  checkArchitectureSource("src/components/KeyPicker.svelte", `import "../lib/drivers/aula/constants.ts";`).length === 1);

check("4f. re-export from vendor module (named and star) is flagged",
  checkArchitectureSource("src/lib/state/reexport.ts", `
    export { AulaDriver } from "../drivers/aula.ts";
    export * from "../epomaker-macro.ts";
  `).length === 2);

check("4g. dynamic import() with multiline whitespace/newlines is flagged",
  checkArchitectureSource("src/pages/Lighting.svelte", `
    const mod = await import(
      "../lib/drivers/sayodevice/context.ts"
    );
  `).length === 1);

check("4h. TypeScript import() type expression referencing vendor module is flagged",
  checkArchitectureSource("src/pages/Remap.svelte", `type T = import("../lib/drivers/aula.ts").AulaDriver;`).length === 1);

check("4i. configured alias resolving to a vendor module is flagged",
  checkArchitectureSource(
    "src/pages/Remap.svelte",
    `import { EPOMAKER_KEYCODE_CODEC } from "$lib/drivers/epomaker/codecs.ts";`,
    { aliases: { "$lib/*": "src/lib/*" } },
  ).length === 1);

check("4j. vendor family comparison inside Svelte template markup is flagged", (() => {
  const vs = checkArchitectureSource("src/pages/Remap.svelte", [
    "<script lang=\"ts\">",
    "  import { app } from \"../lib/state.svelte\";",
    "</script>",
    "{#if app.def?.driver === \"epomaker\"}",
    "  <p>Vendor branch</p>",
    "{/if}",
  ].join("\n"));
  return vs.length === 1 && vs[0].line === 4;
})());

check("4k. block comments and HTML comments mentioning vendor imports or families do not trigger false positives",
  checkArchitectureSource("src/pages/Remap.svelte", [
    "<script lang=\"ts\">",
    "  /* import { AulaDriver } from '../lib/drivers/aula.ts'; app.def?.driver === 'aula' */",
    "  import { DRIVERS } from \"../lib/drivers/registry\";",
    "  const sw = \"epomaker-creamy-jade\";",
    "</script>",
    "<!-- app.def?.driver === \"epomaker\" -->",
  ].join("\n")).length === 0);

check("4l. DemoDriver importing nested vendor module via relative path is flagged",
  checkArchitectureSource("src/lib/drivers/demo.ts", `import { EPOMAKER_SWITCH_TYPES } from "./epomaker/constants.ts";`).length === 1);

// ---- 5. Audit #38 shared src/lib module guardrails --------------------------

check("5a. backup.ts importing AulaDriver is flagged (audit #38 exact probe)",
  checkArchitectureSource("src/lib/backup.ts", `import { AulaDriver } from "./drivers/aula.ts";`).length === 1);

check("5b. backup submodule importing nested vendor module is flagged",
  checkArchitectureSource("src/lib/backup/prepare.ts", `import { EPOMAKER_MACRO_CODEC } from "../drivers/epomaker/codecs.ts";`).length === 1);

check("5c. generic src/lib modules (quick-presets, overlay, key-groups, live-rgb-controller) reject vendor imports and aliases",
  checkArchitectureSource("src/lib/quick-presets.ts", `import { AULA_EFFECTS } from "./drivers/aula.ts";`).length === 1
  && checkArchitectureSource("src/lib/overlay.ts", `import { SayoDeviceDriver } from "$lib/drivers/sayodevice.ts";`, { aliases: { "$lib/*": "src/lib/*" } }).length === 1
  && checkArchitectureSource("src/lib/key-groups.ts", `import { EPOMAKER_MODIFIERS } from "./epomaker-macro.ts";`).length === 1
  && checkArchitectureSource("src/lib/live-rgb-controller.ts", `if (driver.definition.driver === "aula") {}`).length === 1);

check("5d. registry.ts cannot import vendor modules directly (storage contract lives in base.ts)",
  checkArchitectureSource("src/lib/drivers/registry.ts", `import type { KeyValueStorage } from "./epomaker.ts";`).length === 1);

check("5e. vendor implementations and registration glue remain permitted",
  checkArchitectureSource("src/lib/drivers/aula/magnetic.ts", `import { FIELD } from "../../core/aula-core.ts";`).length === 0
  && checkArchitectureSource("src/lib/drivers/families.ts", `import { EPOMAKER_SWITCH_TYPES } from "./epomaker/constants.ts";`).length === 0
  && checkArchitectureSource("src/lib/drivers/hid-devices.ts", `import { SayoDeviceDriver } from "./sayodevice.ts";`).length === 0);

console.log(`architecture check: ${pass} passed, ${fails.length} failed`);
if (fails.length) {
  for (const f of fails) console.error("  FAIL", f);
  process.exit(1);
}
