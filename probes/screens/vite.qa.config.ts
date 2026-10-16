/**
 * QA-only vite config for the app-ve lane visual run (NOT the shipped
 * apps/web/vite.config.ts, which stays pointed at the coordinator NET-A on
 * 8787). This one proxies to the lane own NET on 8793 - started with
 * `--replay data/replay/events/us1000gez7/feed.geojson` so a fresh load can
 * show real VREM records (Carupano 2018) even while NET-A store sits empty
 * between regional events. Same shape as the shipped config otherwise: same
 * root, alias, base path, same same-origin rule.
 *
 * The plugins resolve through apps/pc own dependencies (createRequire)
 * because this file lives under probes/, outside any node_modules tree.
 *
 *   bun x vite --port 5174 --config ../../../probes/screens/vite.qa.config.ts
 *   (from apps/pc/apps/web)
 */
import { createRequire } from "node:module";
import { join, resolve } from "node:path";

import { createReadStream, existsSync, statSync } from "node:fs";
import type { Plugin } from "vite";

/** Same /data route as the shipped shell (see apps/web/vite.config.ts). */
function vremData(): Plugin {
  const ROOT = resolve(QA, "data");
  return {
    name: "vrem-data",
    configureServer(server) {
      server.middlewares.use("/data", (req, res, next) => {
        const name = decodeURIComponent((req.url ?? "").replace(/^\//, "").split("?")[0]);
        if (!/^[\w.-]+\.json$/.test(name)) return next();
        const file = join(ROOT, name);
        if (!existsSync(file) || !statSync(file).isFile()) return next();
        res.setHeader("content-type", "application/json; charset=utf-8");
        createReadStream(file).pipe(res);
      });
    },
  };
}

const require_ = createRequire("D:/AdAstraORG/wt-app-ve/apps/pc/apps/web/package.json");
const react = require_("@vitejs/plugin-react").default ?? require_("@vitejs/plugin-react");
const tailwindcss = require_("@tailwindcss/vite").default;

const QA = resolve(__dirname, "..", "..");
const coreRoot = resolve(QA, "apps", "pc", "packages", "core");
const QA_NET = process.env.VREM_QA_NET ?? "http://127.0.0.1:8793";

export default {
  root: coreRoot,
  plugins: [vremData(), react(), tailwindcss()],
  resolve: { alias: { "@": resolve(coreRoot, "src") } },
  base: "/TREM-Lite/",
  publicDir: resolve(coreRoot, "static"),
  server: {
    port: 5174,
    strictPort: true,
    proxy: {
      "/stream": QA_NET,
      "/alerts": QA_NET,
      "/health": QA_NET,
      "/records": QA_NET,
      "/felt": QA_NET,
      "/node": QA_NET,
    },
  },
};