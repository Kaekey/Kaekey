// Keeps the web app and the desktop (Tauri) app on one codebase: browser-only or Tauri-only APIs
// may appear only in the files that wrap them for both. Run with `npm run check:platform`.
//
// If this fails, call the wrapper instead (src/lib/platform.ts: saveFile, confirmDialog, hid, ...)
// or, for a genuinely new platform API, add a helper there and allow it below.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

interface Rule {
  what: string;
  pattern: RegExp;
  allowed: string[];
  fix: string;
}

const RULES: Rule[] = [
  {
    what: "WebHID (navigator.hid)",
    pattern: /navigator\.hid\b/,
    allowed: ["src/lib/transport/webhid.ts", "src/lib/transport/webhid-api.d.ts"],
    fix: "use `hid` from src/lib/platform.ts, or the glue in src/lib/drivers/hid-devices.ts",
  },
  {
    what: "Tauri API",
    pattern: /@tauri-apps\//,
    allowed: ["src/lib/platform.ts", "src/lib/transport/native-hid.ts", "src/lib/native-capture.ts"],
    fix: "add a helper to src/lib/platform.ts",
  },
  {
    what: "browser media capture (navigator.mediaDevices)",
    pattern: /navigator\.mediaDevices\b/,
    allowed: [],
    fix: "screen and audio capture are desktop-only: use src/lib/native-capture.ts",
  },
  {
    what: "file download (a.download / createObjectURL)",
    pattern: /\.download\s*=|URL\.createObjectURL\(/,
    allowed: ["src/lib/platform.ts"],
    fix: "use saveFile() from src/lib/platform.ts",
  },
  {
    what: "window.confirm / alert / prompt",
    // Not a method signature like `prompt(): Promise<void>` (the PWA install prompt).
    pattern: /(?<![\w.$])(?:window\.)?(?:confirm|alert|prompt)\((?!\)\s*:)/,
    allowed: ["src/lib/platform.ts"],
    fix: "use confirmDialog() from src/lib/platform.ts, or an in-app dialog",
  },
];

const ROOT = new URL("..", import.meta.url).pathname;
const SOURCE = /\.(ts|svelte)$/;

function* files(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) yield* files(path);
    else if (SOURCE.test(name)) yield path;
  }
}

let failures = 0;
for (const path of files(join(ROOT, "src"))) {
  const rel = relative(ROOT, path).split(sep).join("/");
  const lines = readFileSync(path, "utf8").split("\n");
  for (const rule of RULES) {
    if (rule.allowed.includes(rel)) continue;
    lines.forEach((line, i) => {
      const code = line.replace(/\/\/.*$/, ""); // ignore line comments
      if (!rule.pattern.test(code)) return;
      failures++;
      console.error(`${rel}:${i + 1}: ${rule.what} outside its wrapper; ${rule.fix}\n    ${line.trim()}`);
    });
  }
}

if (failures) {
  console.error(`\ncheck:platform: ${failures} problem${failures === 1 ? "" : "s"}. Shared code must work in the browser and the desktop app.`);
  process.exit(1);
}
console.log("check:platform: ok");
