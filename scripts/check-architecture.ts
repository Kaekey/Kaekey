// Enforces driver-boundary decoupling: UI components, pages, and global AppState must depend on
// the Driver interface (capabilities, keycodeCodec, macroCodec, advancedKeyConstraints) rather
// than importing vendor modules or branching on family names ("aula", "epomaker", "sayodevice").
// DemoDriver and LocalServerDriver must consume shared family metadata via drivers/families.ts.
//
// Parses TypeScript and Svelte <script> blocks with the TypeScript AST so explicit extensions,
// nested vendor modules, multiline imports, side-effect imports, re-exports, dynamic imports,
// type imports, and configured path aliases are all checked accurately without false positives
// in comments or switch catalog string literals.
//
// Run with `npm run check:architecture` (also included in `npm run check`).

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, posix, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

export interface ArchitectureViolation {
  file: string;
  line: number;
  rule: string;
  snippet: string;
  fix: string;
}

export interface CheckArchitectureOptions {
  /** Optional module alias map, e.g. `{ "$lib/*": "src/lib/*", "@/*": "src/*" }`. */
  aliases?: Readonly<Record<string, string>>;
}

const VENDOR_FAMILY_SET = new Set(["aula", "epomaker", "sayodevice"]);

const VENDOR_PATH_PATTERNS: readonly RegExp[] = [
  /^src\/lib\/epomaker-macro$/,
  /^src\/lib\/drivers\/(?:aula|epomaker|sayodevice)(?:\/.*)?$/,
  /^src\/lib\/core\/(?:aula|epomaker|sayodevice)-core$/,
  /^src\/lib\/transport\/epomaker-dongle$/,
];

const isGenericAdapter = (rel: string) =>
  rel === "src/lib/drivers/demo.ts"
  || rel === "src/lib/drivers/local-server.ts";

/** Intentional family metadata and HID driver registration glue. */
const isVendorRegistration = (rel: string) =>
  rel === "src/lib/drivers/families.ts"
  || rel === "src/lib/drivers/hid-devices.ts";

const isVendorImplementation = (rel: string) =>
  VENDOR_PATH_PATTERNS.some((re) => re.test(stripExtension(rel)));

const isUiOrSharedModule = (rel: string) =>
  rel.startsWith("src/")
  && !isVendorImplementation(rel)
  && !isVendorRegistration(rel)
  && !isGenericAdapter(rel);

const SOURCE_RE = /\.(ts|svelte)$/;
const EXT_STRIP_RE = /\.(?:[cm]?ts|[cm]?js)$/;

function stripExtension(p: string): string {
  return p.replace(EXT_STRIP_RE, "").replace(/\/index$/, "");
}

function applyAliases(specifier: string, aliases?: Readonly<Record<string, string>>): string {
  if (!aliases) return specifier;
  for (const [pattern, target] of Object.entries(aliases)) {
    const cleanTarget = target.replace(/^\.\//, "");
    if (pattern.endsWith("/*")) {
      const prefix = pattern.slice(0, -1); // keeps trailing "/"
      if (specifier.startsWith(prefix)) {
        const rest = specifier.slice(prefix.length);
        const targetPrefix = cleanTarget.endsWith("/*") ? cleanTarget.slice(0, -1) : `${cleanTarget.replace(/\/$/, "")}/`;
        return `${targetPrefix}${rest}`;
      }
    } else if (specifier === pattern || specifier.startsWith(`${pattern}/`)) {
      const rest = specifier.slice(pattern.length);
      return `${cleanTarget.replace(/\/$/, "")}${rest}`;
    }
  }
  return specifier;
}

/** Resolve a module specifier from `relPath` into a normalized repo-relative POSIX path (without extension). */
export function resolveModulePath(
  relPath: string,
  specifier: string,
  aliases?: Readonly<Record<string, string>>,
): string | null {
  const rewritten = applyAliases(specifier.trim(), aliases);
  if (!rewritten) return null;
  let resolved: string;
  if (rewritten.startsWith("./") || rewritten.startsWith("../")) {
    const dir = posix.dirname(relPath);
    resolved = posix.normalize(posix.join(dir, rewritten));
  } else if (rewritten.startsWith("/")) {
    resolved = posix.normalize(rewritten.slice(1));
  } else if (rewritten.startsWith("src/")) {
    resolved = posix.normalize(rewritten);
  } else {
    return null; // bare external package (e.g. "svelte", "node:fs")
  }
  return stripExtension(resolved);
}

function isForbiddenVendorPath(resolvedPath: string): boolean {
  return VENDOR_PATH_PATTERNS.some((re) => re.test(resolvedPath));
}

interface ScriptBlock {
  code: string;
  /** 0-based line offset in the original file. */
  lineOffset: number;
}

function extractScriptBlocks(relPath: string, content: string): ScriptBlock[] {
  if (!relPath.endsWith(".svelte")) {
    return [{ code: content, lineOffset: 0 }];
  }
  const blocks: ScriptBlock[] = [];
  const re = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(content)) !== null) {
    const bodyStart = match.index + match[0].indexOf(">") + 1;
    const lineOffset = content.slice(0, bodyStart).split("\n").length - 1;
    blocks.push({ code: match[1], lineOffset });
  }
  if (blocks.length > 0) return blocks;
  // Bare TS snippet fixture passed directly with a .svelte filename in unit tests.
  return [{ code: content, lineOffset: 0 }];
}

function stringLiteralValue(node: ts.Expression): string | null {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  return null;
}

function trailingPropertyName(expr: ts.Expression): string | null {
  let cur: ts.Expression = expr;
  while (ts.isParenthesizedExpression(cur) || ts.isNonNullExpression(cur) || ts.isAsExpression(cur)) {
    cur = cur.expression;
  }
  if (ts.isPropertyAccessExpression(cur)) return cur.name.text;
  return null;
}

function checkBlockAst(
  relPath: string,
  block: ScriptBlock,
  lines: readonly string[],
  uiScope: boolean,
  adapterScope: boolean,
  aliases: Readonly<Record<string, string>> | undefined,
  violations: ArchitectureViolation[],
): void {
  const sf = ts.createSourceFile(
    relPath.endsWith(".svelte") ? `${relPath}.ts` : relPath,
    block.code,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );

  const lineOf = (pos: number) => block.lineOffset + sf.getLineAndCharacterOfPosition(pos).line + 1;

  const checkSpecifier = (spec: string, pos: number) => {
    const resolved = resolveModulePath(relPath, spec, aliases);
    if (!resolved || !isForbiddenVendorPath(resolved)) return;
    const line = lineOf(pos);
    violations.push({
      file: relPath,
      line,
      rule: uiScope
        ? "vendor import in UI or global state"
        : "direct vendor import in DemoDriver or LocalServerDriver",
      snippet: (lines[line - 1] ?? "").trim(),
      fix: uiScope
        ? "use Driver descriptors (keycodeCodec, macroCodec, advancedKeyConstraints) or src/lib/hid-keycodes.ts"
        : "read static per-family defaults and codecs through src/lib/drivers/families.ts",
    });
  };

  const allowedPropNames = uiScope ? new Set(["driver", "keycodeSet"]) : new Set(["driver"]);

  const visit = (node: ts.Node) => {
    // 1. Static imports (named, default, namespace, multiline, type-only, side-effect)
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      checkSpecifier(node.moduleSpecifier.text, node.moduleSpecifier.getStart(sf));
    }

    // 2. Re-exports (`export { ... } from "..."`, `export * from "..."`)
    if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      checkSpecifier(node.moduleSpecifier.text, node.moduleSpecifier.getStart(sf));
    }

    // 3. Dynamic imports (`import("...")` / `import(\`...\`)`)
    if (
      ts.isCallExpression(node)
      && node.expression.kind === ts.SyntaxKind.ImportKeyword
      && node.arguments.length >= 1
    ) {
      const lit = stringLiteralValue(node.arguments[0]);
      if (lit !== null) checkSpecifier(lit, node.arguments[0].getStart(sf));
    }

    // 4. TypeScript import types (`import("...").Foo`)
    if (
      ts.isImportTypeNode(node)
      && ts.isLiteralTypeNode(node.argument)
      && ts.isStringLiteral(node.argument.literal)
    ) {
      checkSpecifier(node.argument.literal.text, node.argument.literal.getStart(sf));
    }

    // 5. CommonJS-style `import x = require("...")`
    if (
      ts.isImportEqualsDeclaration(node)
      && ts.isExternalModuleReference(node.moduleReference)
      && ts.isStringLiteral(node.moduleReference.expression)
    ) {
      checkSpecifier(node.moduleReference.expression.text, node.moduleReference.expression.getStart(sf));
    }

    // 6. Vendor family string comparisons (e.g. `app.def?.driver === "epomaker"`)
    if (ts.isBinaryExpression(node)) {
      const op = node.operatorToken.kind;
      if (
        op === ts.SyntaxKind.EqualsEqualsEqualsToken
        || op === ts.SyntaxKind.ExclamationEqualsEqualsToken
        || op === ts.SyntaxKind.EqualsEqualsToken
        || op === ts.SyntaxKind.ExclamationEqualsToken
      ) {
        const leftLit = stringLiteralValue(node.left);
        const rightLit = stringLiteralValue(node.right);
        const leftProp = trailingPropertyName(node.left);
        const rightProp = trailingPropertyName(node.right);
        const matched =
          (rightLit !== null && VENDOR_FAMILY_SET.has(rightLit) && leftProp !== null && allowedPropNames.has(leftProp))
          || (leftLit !== null && VENDOR_FAMILY_SET.has(leftLit) && rightProp !== null && allowedPropNames.has(rightProp));
        if (matched) {
          const line = lineOf(node.getStart(sf));
          violations.push({
            file: relPath,
            line,
            rule: uiScope
              ? "vendor family comparison in UI or global state"
              : "vendor family comparison in DemoDriver or LocalServerDriver",
            snippet: (lines[line - 1] ?? "").trim(),
            fix: uiScope
              ? "check driver capabilities or descriptors (keycodeCodec, macroCodec, advancedKeyConstraints) instead of vendor names"
              : "look up family behavior via getFamilyMeta(definition.driver) in src/lib/drivers/families.ts",
          });
        }
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(sf);
}

/** Also check Svelte template markup outside `<script>` blocks for vendor family comparisons. */
function checkSvelteTemplateComparisons(
  relPath: string,
  content: string,
  lines: readonly string[],
  violations: ArchitectureViolation[],
): void {
  if (!relPath.endsWith(".svelte") || !/<script\b/i.test(content)) return;
  // Blank out <script>, <style>, and HTML comments while preserving newlines so line numbers stay exact.
  const stripped = content
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, (m) => m.replace(/[^\n]/g, " "))
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, (m) => m.replace(/[^\n]/g, " "))
    .replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, " "));

  const re = /\.(?:driver|keycodeSet)\s*(?:===|!==|==|!=)\s*["'](?:aula|epomaker|sayodevice)["']|["'](?:aula|epomaker|sayodevice)["']\s*(?:===|!==|==|!=)\s*[\w.?]+\.(?:driver|keycodeSet)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(stripped)) !== null) {
    const line = stripped.slice(0, m.index).split("\n").length;
    violations.push({
      file: relPath,
      line,
      rule: "vendor family comparison in UI or global state",
      snippet: (lines[line - 1] ?? "").trim(),
      fix: "check driver capabilities or descriptors (keycodeCodec, macroCodec, advancedKeyConstraints) instead of vendor names",
    });
  }
}

/** Read `compilerOptions.paths` from tsconfig.json (if present) into a flat alias map. */
export function loadTsconfigAliases(rootDir: string): Record<string, string> {
  const aliases: Record<string, string> = {};
  const tsconfigPath = join(rootDir, "tsconfig.json");
  if (!existsSync(tsconfigPath)) return aliases;
  try {
    const parsed = ts.readConfigFile(tsconfigPath, (p) => readFileSync(p, "utf8"));
    const paths = parsed.config?.compilerOptions?.paths as Record<string, string[]> | undefined;
    if (!paths || typeof paths !== "object") return aliases;
    for (const [key, targets] of Object.entries(paths)) {
      if (Array.isArray(targets) && typeof targets[0] === "string") {
        aliases[key] = targets[0];
      }
    }
  } catch {
    // Ignore unreadable tsconfig
  }
  return aliases;
}

export function checkArchitectureSource(
  relPath: string,
  content: string,
  opts: CheckArchitectureOptions = {},
): ArchitectureViolation[] {
  const normalized = relPath.split("\\").join("/");
  const uiScope = isUiOrSharedModule(normalized);
  const adapterScope = isGenericAdapter(normalized);
  if (!uiScope && !adapterScope) return [];

  const violations: ArchitectureViolation[] = [];
  const lines = content.split("\n");
  for (const block of extractScriptBlocks(normalized, content)) {
    checkBlockAst(normalized, block, lines, uiScope, adapterScope, opts.aliases, violations);
  }
  if (uiScope) {
    checkSvelteTemplateComparisons(normalized, content, lines, violations);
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

export function checkArchitecture(
  rootDir = fileURLToPath(new URL("..", import.meta.url)),
  opts: CheckArchitectureOptions = {},
): ArchitectureViolation[] {
  const aliases = { ...loadTsconfigAliases(rootDir), ...(opts.aliases ?? {}) };
  const violations: ArchitectureViolation[] = [];
  for (const abs of walkSources(join(rootDir, "src"))) {
    const rel = relative(rootDir, abs).split(sep).join("/");
    violations.push(...checkArchitectureSource(rel, readFileSync(abs, "utf8"), { aliases }));
  }
  return violations;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const violations = checkArchitecture();
  if (violations.length) {
    console.error("Architecture boundary check failed:");
    for (const v of violations) {
      console.error(`  ${v.file}:${v.line}: ${v.rule}`);
      console.error(`    ${v.snippet}`);
      console.error(`    fix: ${v.fix}`);
    }
    process.exit(1);
  }
  console.log("check:architecture: ok");
}
