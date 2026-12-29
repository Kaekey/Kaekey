// Enforces driver-boundary decoupling: UI components, pages, and global AppState must depend on
// the Driver interface (capabilities, keycodeCodec, macroCodec, advancedKeyConstraints) rather
// than importing vendor modules or branching on family names ("aula", "epomaker", "sayodevice").
// DemoDriver and LocalServerDriver must consume shared family metadata via drivers/families.ts.
//
// Run with `npm run check:architecture` (also included in `npm run check`).

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

export interface ArchitectureViolation {
  file: string;
  line: number;
  rule: string;
  snippet: string;
  fix: string;
}

interface BoundaryRule {
  name: string;
  appliesTo: (relPath: string) => boolean;
  pattern: RegExp;
  fix: string;
}

const VENDOR_FAMILIES = "aula|epomaker|sayodevice";

const isUiOrGlobalState = (rel: string) =>
  rel === "src/App.svelte"
  || rel === "src/lib/state.svelte.ts"
  || rel.startsWith("src/lib/state/")
  || rel.startsWith("src/pages/")
  || rel.startsWith("src/components/");

const isGenericAdapter = (rel: string) =>
  rel === "src/lib/drivers/demo.ts"
  || rel === "src/lib/drivers/local-server.ts";

const RULES: readonly BoundaryRule[] = [
  {
    name: "vendor import in UI or global state",
    appliesTo: isUiOrGlobalState,
    pattern: new RegExp(
      String.raw`(?:from\s+["']|import\(\s*["'])[^"']*(?:epomaker-macro|drivers\/(?:${VENDOR_FAMILIES})(?:\/|\.ts)?|core\/(?:${VENDOR_FAMILIES})-core)["']`,
    ),
    fix: "use Driver descriptors (keycodeCodec, macroCodec, advancedKeyConstraints) or src/lib/hid-keycodes.ts",
  },
  {
    name: "vendor family comparison in UI or global state",
    appliesTo: isUiOrGlobalState,
    pattern: new RegExp(
      String.raw`\.(?:driver|keycodeSet)\s*(?:===|!==|==|!=)\s*["'](?:${VENDOR_FAMILIES})["']|["'](?:${VENDOR_FAMILIES})["']\s*(?:===|!==|==|!=)\s*[\w.?]+\.(?:driver|keycodeSet)`,
    ),
    fix: "check driver capabilities or descriptors (keycodeCodec, macroCodec, advancedKeyConstraints) instead of vendor names",
  },
  {
    name: "direct vendor import in DemoDriver or LocalServerDriver",
    appliesTo: isGenericAdapter,
    pattern: new RegExp(
      String.raw`(?:from\s+["']|import\(\s*["'])[^"']*(?:epomaker-macro|\.\/(?:${VENDOR_FAMILIES})(?:\/|\.ts)?)["']`,
    ),
    fix: "read static per-family defaults and codecs through src/lib/drivers/families.ts",
  },
  {
    name: "vendor family comparison in DemoDriver or LocalServerDriver",
    appliesTo: isGenericAdapter,
    pattern: new RegExp(
      String.raw`\.driver\s*(?:===|!==|==|!=)\s*["'](?:${VENDOR_FAMILIES})["']`,
    ),
    fix: "look up family behavior via getFamilyMeta(definition.driver) in src/lib/drivers/families.ts",
  },
];

const SOURCE_RE = /\.(ts|svelte)$/;

function stripLineComment(line: string): string {
  // Ignore trailing // comments while preserving URLs like http://
  return line.replace(/(^|[^:])\/\/.*$/, "$1");
}

export function checkArchitectureSource(relPath: string, content: string): ArchitectureViolation[] {
  const normalized = relPath.split("\\").join("/");
  const active = RULES.filter((r) => r.appliesTo(normalized));
  if (!active.length) return [];

  const violations: ArchitectureViolation[] = [];
  const lines = content.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const code = stripLineComment(lines[i]);
    for (const rule of active) {
      if (!rule.pattern.test(code)) continue;
      violations.push({
        file: normalized,
        line: i + 1,
        rule: rule.name,
        snippet: lines[i].trim(),
        fix: rule.fix,
      });
    }
  }
  return violations;
}

function* walkSources(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* walkSources(p);
    else if (SOURCE_RE.test(name)) yield p;
  }
}

export function checkArchitecture(rootDir = fileURLToPath(new URL("..", import.meta.url))): ArchitectureViolation[] {
  const violations: ArchitectureViolation[] = [];
  for (const abs of walkSources(join(rootDir, "src"))) {
    const rel = relative(rootDir, abs).split(sep).join("/");
    violations.push(...checkArchitectureSource(rel, readFileSync(abs, "utf8")));
  }
  return violations;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const violations = checkArchitecture();
  if (violations.length) {
    for (const v of violations) {
      console.error(`${v.file}:${v.line}: ${v.rule}; ${v.fix}\n    ${v.snippet}`);
    }
    console.error(`\ncheck:architecture: ${violations.length} problem${violations.length === 1 ? "" : "s"}.`);
    process.exit(1);
  }
  console.log("check:architecture: ok");
}
