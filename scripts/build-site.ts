// Assembles the website in _site/: the homepage from site/ at the root, the built web app in app/.
// Run with `npm run build:site`, which builds the app first.

import { cpSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const out = join(ROOT, "_site");

rmSync(out, { recursive: true, force: true });
cpSync(join(ROOT, "site"), out, { recursive: true });
cpSync(join(ROOT, "dist"), join(out, "app"), { recursive: true });
console.log("build:site: wrote _site/");
