import { defineConfig, type Plugin } from "vite";
import { createReadStream, existsSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

/**
 * Serves the repository's geography at /data/<file>.json, same-origin —
 * the same files net/src/geo.ts classifies epicentres with, so the map's
 * polygons and the NET's scoping come from one source of truth
 * (data/README.md holds the provenance). Read-only, json only, dev-only:
 * production mounts the same directory next to the bundle.
 */
function vremData(): Plugin {
  const ROOT = resolve(__dirname, "../../../data");
  const MIME: Record<string, string> = { ".json": "application/json; charset=utf-8" };
  return {
    name: "vrem-data",
    configureServer(server) {
      server.middlewares.use("/data", (req, res, next) => {
        const name = decodeURIComponent((req.url ?? "").replace(/^\//, "").split("?")[0]);
        if (!/^[\w.-]+\.json$/.test(name)) return next();
        const file = join(ROOT, name);
        if (!existsSync(file) || !statSync(file).isFile()) return next();
        res.setHeader("content-type", MIME[".json"]);
        res.setHeader("cache-control", "public, max-age=3600");
        createReadStream(file).pipe(res);
      });
    },
  };
}
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// The web shell reuses the shared @trem/core frontend, but ships ONLY the main
// window (no Tauri pip/settings windows) and runs in a real browser tab. Native
// features (Rust audio/config/ntp) are absent here — core already degrades via
// its `inTauri` guards (window.fetch, DEFAULT_CONFIG, …); a proper platform
// layer will make the web fallbacks first-class.
const coreRoot = resolve(__dirname, "../../packages/core");

export default defineConfig({
  root: coreRoot,
  plugins: [vremData(), react(), tailwindcss()],
  resolve: {
    alias: { "@": resolve(coreRoot, "src") },
  },
  // GitHub Pages project site is served under /<repo>/. Override via base if you
  // later use a custom domain or user/organization page.
  base: "/TREM-Lite/",
  // Files the web serves as they are (packages/core/static): the sound effects,
  // which the desktop embeds in its binary instead, and the intensity model,
  // which the desktop downloads from here. Only this build copies them — the
  // desktop frontend would otherwise carry 15 MB it never loads.
  publicDir: resolve(coreRoot, "static"),
  build: {
    target: "es2022",
    outDir: resolve(__dirname, "dist"),
    emptyOutDir: true,
    // Web is single-window: only the main entry, not pip/settings.
    rollupOptions: { input: resolve(coreRoot, "index.html") },
  },
  // VREM-NET, same-origin (the NET sends no CORS headers by design): the dev
  // server routes the NET paths to the local instance exactly as a production
  // reverse proxy would. Desktop needs none of this -- Tauri fetch is native.
  server: {
    port: 5173,
    proxy: {
      "/stream": "http://127.0.0.1:8787",
      "/alerts": "http://127.0.0.1:8787",
      "/health": "http://127.0.0.1:8787",
      "/records": "http://127.0.0.1:8787",
      "/felt": "http://127.0.0.1:8787",
      "/node": "http://127.0.0.1:8787",
    },
  },
  envPrefix: ["VITE_"],
});
