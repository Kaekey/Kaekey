import { svelte } from "@sveltejs/vite-plugin-svelte";
import { defineConfig } from "vite";

// base "./" so the built app works from any static path (WebHID needs HTTPS or localhost).
export default defineConfig({
  base: "./",
  plugins: [svelte()],
  // /api goes to the optional local Python backend when it's running.
  server: { host: "127.0.0.1", port: 5173, proxy: { "/api": { target: "http://127.0.0.1:8765", changeOrigin: true } } },
  preview: { host: "127.0.0.1", port: 4173, proxy: { "/api": { target: "http://127.0.0.1:8765", changeOrigin: true } } },
});
