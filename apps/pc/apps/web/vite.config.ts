import { defineConfig, type Plugin } from "vite";
import { createReadStream, existsSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

import { vremPwa } from "./vremPwa";

/**
 * VREM web shell (browser + installable PWA). Reuses @trem/core and ships the
 * main window only. Base defaults to "/" (Docker / Cloudflare Pages); set
 * VITE_BASE for a subpath deployment such as GitHub Pages.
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

const coreRoot = resolve(__dirname, "../../packages/core");
const netTarget = process.env.VREM_NET_URL ?? "http://127.0.0.1:8787";

export default defineConfig({
  root: coreRoot,
  plugins: [vremData(), react(), tailwindcss(), vremPwa()],
  resolve: {
    alias: { "@": resolve(coreRoot, "src") },
  },
  base: process.env.VITE_BASE ?? "/",
  publicDir: resolve(coreRoot, "static"),
  build: {
    target: "es2022",
    outDir: resolve(__dirname, "dist"),
    emptyOutDir: true,
    rollupOptions: { input: resolve(coreRoot, "index.html") },
  },
  server: {
    port: 5173,
    proxy: {
      "/stream": netTarget,
      "/alerts": netTarget,
      "/health": netTarget,
      "/records": netTarget,
      "/felt": netTarget,
      "/node": netTarget,
      "/push": netTarget,
      "/eew": netTarget,
    },
  },
  envPrefix: ["VITE_"],
});
