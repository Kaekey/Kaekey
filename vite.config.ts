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
    const isProbe = req.headers["x-viber-probe"] === "1";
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
        res.writeHead(200, { "Content-Type": "application/json", "X-Viber-Server-Offline": "1" });
        res.end("[]");
        return;
      }
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "the local server isn't running (start it with: npm run server)" }));
    }
  };

  return {
    name: "viber-local-api-proxy",
    configureServer(server) { server.middlewares.use(middleware); },
    configurePreviewServer(server) { server.middlewares.use(middleware); },
  };
}

// base "./" so the built app works from any static path (WebHID needs HTTPS or localhost).
export default defineConfig({
  base: "./",
  plugins: [svelte(), localApiProxy()],
  server: { host: "127.0.0.1", port: 5173 },
  preview: { host: "127.0.0.1", port: 4173 },
});
