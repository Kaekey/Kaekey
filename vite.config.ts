import { svelte } from "@sveltejs/vite-plugin-svelte";
import { defineConfig, type Plugin } from "vite";

const BACKEND_ORIGIN = "http://127.0.0.1:8765";

interface HttpReq extends AsyncIterable<Uint8Array> {
  url?: string;
  method?: string;
  headers: Record<string, string | string[] | undefined>;
}
interface HttpRes {
  headersSent: boolean;
  writeHead(status: number, headers?: Record<string, string>): void;
  end(body?: string | Uint8Array): void;
}

/**
 * Forward /api requests to the optional local Python backend without Vite's
 * noisy `[vite] http proxy error ... ECONNREFUSED` stack traces when the
 * user is running WebHID-only (no Python server on port 8765).
 */
function localApiProxy(): Plugin {
  const middleware = async (rawReq: unknown, rawRes: unknown, next: () => void) => {
    const req = rawReq as HttpReq;
    const res = rawRes as HttpRes;
    const url = req.url ?? "";
    if (!url.startsWith("/api/") && url !== "/api") {
      next();
      return;
    }

    const method = req.method ?? "GET";
    const isProbe = req.headers["x-kaekey-probe"] === "1";
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers)) {
      if (v == null || k === "host" || k === "connection" || k === "content-length") continue;
      headers[k] = Array.isArray(v) ? v.join(", ") : v;
    }

    let body: Uint8Array<ArrayBuffer> | undefined;
    if (method !== "GET" && method !== "HEAD") {
      const chunks: Uint8Array[] = [];
      let total = 0;
      for await (const chunk of req) {
        chunks.push(chunk);
        total += chunk.byteLength;
      }
      if (total > 0) {
        body = new Uint8Array(new ArrayBuffer(total));
        let off = 0;
        for (const c of chunks) { body.set(c, off); off += c.byteLength; }
      }
    }

    try {
      const up = await fetch(`${BACKEND_ORIGIN}${url}`, { method, headers, body });
      const outHeaders: Record<string, string> = {};
      up.headers.forEach((v, k) => {
        if (k !== "transfer-encoding" && k !== "content-encoding") outHeaders[k] = v;
      });
      const data = new Uint8Array(await up.arrayBuffer());
      res.writeHead(up.status, outHeaders);
      res.end(data);
    } catch {
      if (res.headersSent) return;
      if (isProbe) {
        res.writeHead(200, { "Content-Type": "application/json", "X-Kaekey-Server-Offline": "1" });
        res.end("[]");
        return;
      }
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "the local server isn't running (start it with: npm run server)" }));
    }
  };

  return {
    name: "kaekey-local-api-proxy",
    configureServer(server) { server.middlewares.use(middleware); },
    configurePreviewServer(server) { server.middlewares.use(middleware); },
  };
}

/**
 * Populate dist/sw.js with every built static asset (HTML, hashed JS/CSS, WASM,
 * keyboard definitions, keycodes, icons) and a deterministic build hash so the
 * PWA works 100% offline with automatic cache invalidation on new builds.
 */
function offlinePwaPlugin(): Plugin {
  let rootDir = ".";
  let buildOutDir = "dist";
  const nodeMod = <T>(id: string): Promise<T> => import(/* @vite-ignore */ id) as Promise<T>;

  interface DirEnt { name: string; isDirectory(): boolean; isFile(): boolean }
  interface NodeFs {
    existsSync(p: string): boolean;
    readdirSync(p: string, opts: { withFileTypes: true }): DirEnt[];
    readFileSync(p: string): Uint8Array;
    readFileSync(p: string, enc: "utf8"): string;
    writeFileSync(p: string, data: string): void;
  }
  interface NodePath {
    join(...parts: string[]): string;
    relative(from: string, to: string): string;
    resolve(...parts: string[]): string;
  }
  interface NodeCrypto {
    createHash(alg: string): { update(d: string | Uint8Array): unknown; digest(enc: "hex"): string };
  }

  return {
    name: "viber-offline-pwa",
    apply: "build",
    configResolved(cfg) {
      rootDir = cfg.root;
      buildOutDir = cfg.build.outDir;
    },
    async closeBundle() {
      const [fs, path, crypto] = await Promise.all([
        nodeMod<NodeFs>("node:fs"),
        nodeMod<NodePath>("node:path"),
        nodeMod<NodeCrypto>("node:crypto"),
      ]);
      const outDir = path.resolve(rootDir, buildOutDir);
      const swPath = path.join(outDir, "sw.js");
      if (!fs.existsSync(swPath)) return;

      const walk = (dir: string): string[] => {
        const out: string[] = [];
        for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, ent.name);
          if (ent.isDirectory()) out.push(...walk(full));
          else if (ent.isFile()) out.push(full);
        }
        return out;
      };

      const files = walk(outDir)
        .map((f) => ({ full: f, rel: path.relative(outDir, f).replace(/\\/g, "/") }))
        .filter((f) => f.rel !== "sw.js" && !f.rel.endsWith(".map"))
        .sort((a, b) => a.rel.localeCompare(b.rel));
      const hash = crypto.createHash("sha256");
      for (const f of files) {
        hash.update(f.rel);
        hash.update(fs.readFileSync(f.full));
      }
      const buildHash = hash.digest("hex").slice(0, 10);
      const urls = ["./", ...files.map((f) => `./${f.rel}`)];
      const tpl = fs.readFileSync(swPath, "utf8");
      const patched = tpl
        .replace("__VIBER_BUILD_HASH__", buildHash)
        .replace(/\/\*__VIBER_PRECACHE__\*\/[\s\S]*?\];/, `${JSON.stringify(urls, null, 2)};`);
      fs.writeFileSync(swPath, patched);
    },
  };
}

// base "./" so the built app works from any static path (WebHID needs HTTPS or localhost).
export default defineConfig({
  base: "./",
  plugins: [svelte(), localApiProxy(), offlinePwaPlugin()],
  server: { host: "127.0.0.1", port: 5173 },
  preview: { host: "127.0.0.1", port: 4173 },
});
