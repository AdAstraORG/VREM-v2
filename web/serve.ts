/** Static file server + bundler for the VREM web client.
 *
 * DEVELOPMENT ONLY, and stated as such: production should put this bundle
 * behind a real reverse proxy that also terminates TLS. It exists because the
 * N4 surface needs three things at once and nothing in the repo does them:
 *
 *  1. **A bundler.** `bun build` bundles `src/main.ts` (TypeScript, no
 *     transpile step, no framework) into `public/app.js`. `maplibre-gl` is left
 *     external and served from `public/vendor/` by the dev server, because
 *     MapLibre v6 derives its Web Worker URL from `import.meta.url` — bundling
 *     it moves the file and the worker 404s, which takes the whole map with it.
 *
 *  2. **A same-origin proxy to VREM-NET.** The client requests `/stream`,
 *     `/health` and `/records` on its own origin. This is not a convenience:
 *     VREM-NET sets no `Access-Control-Allow-Origin`, so a browser client
 *     served from any other origin could not read the stream at all. Serving
 *     the client same-origin with the NET is the workaround that needs no
 *     change to the NET. Reported as a NET gap in the README: the stream
 *     should either send CORS headers or document that clients must be
 *     same-origin.
 *
 *  3. **The repository's geography as static files.** `/data/*.json` maps to
 *     `../data/`, which is where `data/README.md` already documents these
 *     files living. No copy, no duplication, no build step for the basemap.
 *
 * Run: `bun run start` (builds, then serves on :8080).
 */

import { existsSync } from "node:fs";
import { mkdir, copyFile, readdir, stat } from "node:fs/promises";
import { join, dirname, extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// fileURLToPath rather than hand-stripping the leading slash: the drive-letter
// form of a Windows file URL is exactly the case a regex gets subtly wrong.
const WEB = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(WEB, "..");
const PUBLIC = join(WEB, "public");
const VENDOR = join(PUBLIC, "vendor");
const SRC = join(WEB, "src");
const PORT = Number(process.env["VREM_WEB_PORT"] ?? 8080);
const NET = process.env["VREM_NET_ORIGIN"] ?? "http://127.0.0.1:8787";

const VENDOR_FILES = [
  "maplibre-gl.mjs",
  "maplibre-gl-worker.mjs",
  "maplibre-gl.css",
];

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

let building: Promise<void> | null = null;
let builtAt = 0;
const BUNDLE = join(PUBLIC, "app.js");

async function ensureVendor(): Promise<void> {
  await mkdir(VENDOR, { recursive: true });
  const dist = join(WEB, "node_modules", "maplibre-gl", "dist");
  if (!existsSync(dist)) {
    throw new Error(
      "maplibre-gl is not installed. Run `bun install` inside VREM/web first.",
    );
  }
  for (const file of VENDOR_FILES) {
    const src = join(dist, file);
    if (existsSync(src)) await copyFile(src, join(VENDOR, file));
  }
}

/** Rebuild when any source file is newer than the last build. Cheap enough
 *  (a ~200 KB bundle) to do per request, and it removes the "did I remember to
 *  run the build" step from the edit loop entirely. */
async function ensureBuild(): Promise<void> {
  if (building) return building;
  building = (async () => {
    await mkdir(PUBLIC, { recursive: true });
    await ensureVendor();
    const newest = await newestMtime(SRC);
    if (existsSync(BUNDLE) && builtAt > 0 && newest <= builtAt) return;
    const t0 = Date.now();
    const result = await Bun.build({
      entrypoints: [join(SRC, "main.ts")],
      outdir: PUBLIC,
      target: "browser",
      format: "esm",
      splitting: false,
      minify: false,
      sourcemap: "linked",
      // External: see the header. MapLibre's worker URL is derived from
      // import.meta.url, so a bundled copy looks for the worker next to the
      // bundle and never finds it.
      external: ["maplibre-gl"],
      naming: { entry: "app.js", chunk: "[name]-[hash].js", asset: "[name]-[hash].[ext]" },
    });
    if (!result.success) {
      for (const log of result.logs) console.error(String(log));
      throw new Error("bundle failed");
    }
    builtAt = Date.now();
    console.log(`[web] built app.js in ${Date.now() - t0}ms`);
  })();
  try {
    await building;
  } finally {
    building = null;
  }
}

async function newestMtime(dir: string): Promise<number> {
  let newest = 0;
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      newest = Math.max(newest, await newestMtime(path));
    } else {
      const info = await stat(path);
      newest = Math.max(newest, info.mtimeMs);
    }
  }
  return newest;
}

/** Proxy an SSE endpoint to VREM-NET, preserving the streaming body.
 *
 *  `fetch` against the NET and returning its body unbuffered is what keeps
 *  `/stream` a stream. Any code that awaited `res.json()` or `res.text()` here
 *  would hang forever waiting for a stream that never ends — which is exactly
 *  the bug that turns a live client into a permanently "connecting" one. */
async function proxy(req: Request, pathname: string): Promise<Response> {
  // `req.url` is already an absolute URL in Bun's server, so it is parsed
  // rather than concatenated: string-concatenating `NET + req.url` produces
  // `http://127.0.0.1:8787http://…` and a fetch error that reads like the NET
  // is down when it never received a request at all.
  const incoming = new URL(req.url);
  const query = incoming.search;
  const upstream = await fetch(`${NET}${pathname}${query}`, {
    method: req.method,
    headers: { accept: req.headers.get("accept") ?? "*/*" },
  });
  const headers = new Headers();
  headers.set("content-type", upstream.headers.get("content-type") ?? "application/json");
  headers.set("cache-control", "no-store, no-transform");
  // Compression must not be applied to an event stream: a buffered gzip would
  // hold frames until the buffer filled, reintroducing the latency SSE exists
  // to remove.
  headers.set("x-accel-buffering", "no");
  return new Response(upstream.body, { status: upstream.status, headers });
}

const server = Bun.serve({
  port: PORT,
  idleTimeout: 255,
  async fetch(req) {
    const url = new URL(req.url);
    let path = url.pathname;

    // VREM-NET passthrough. Same-origin, so the browser sees no cross-origin
    // request and needs no CORS grant that the NET does not send.
    if (
    path === "/stream" ||
    path === "/alerts" ||
    path === "/health" ||
    path === "/records" ||
    path === "/felt" ||
    path === "/felt/aggregate"
  ) {
      try {
        return await proxy(req, path);
      } catch (e) {
        // The NET being down is the single most likely failure here, and it
        // must not look like a client bug: the client's own state machine will
        // see the failed connection and render `offline`.
        return new Response(
          JSON.stringify({ error: `VREM-NET unreachable at ${NET}: ${String(e)}` }),
          { status: 502, headers: { "content-type": "application/json" } },
        );
      }
    }

    // The repository's geography, served from where it already lives.
    if (path.startsWith("/data/")) {
      const name = path.slice("/data/".length);
      if (!/^[\w.-]+\.json$/.test(name)) return new Response("not found", { status: 404 });
      const file = Bun.file(join(REPO, "data", name));
      if (!(await file.exists())) return new Response("not found", { status: 404 });
      return new Response(file, { headers: { "content-type": MIME[".json"] } });
    }

    if (path.startsWith("/vendor/")) {
      const name = path.slice("/vendor/".length);
      if (!/^[\w.-]+$/.test(name)) return new Response("not found", { status: 404 });
      const file = Bun.file(join(VENDOR, name));
      if (!(await file.exists())) return new Response("not found", { status: 404 });
      return new Response(file, {
        headers: {
          "content-type": MIME[extname(name)] ?? "application/octet-stream",
          "cache-control": "public, max-age=3600",
        },
      });
    }

    try {
      await ensureBuild();
    } catch (e) {
      return new Response(`build failed: ${String(e)}`, { status: 500 });
    }

    if (path === "/" || path === "/index.html") {
      return new Response(Bun.file(join(PUBLIC, "index.html")), {
        headers: { "content-type": MIME[".html"], "cache-control": "no-store" },
      });
    }
    if (path === "/app.js" || path === "/app.js.map") {
      const file = Bun.file(join(PUBLIC, path.slice(1)));
      if (!(await file.exists())) return new Response("not found", { status: 404 });
      return new Response(file, {
        headers: { "content-type": MIME[extname(path)] ?? "text/plain", "cache-control": "no-store" },
      });
    }

    const staticFile = Bun.file(join(PUBLIC, path.slice(1)));
    if (await staticFile.exists()) {
      return new Response(staticFile, {
        headers: { "content-type": MIME[extname(path)] ?? "application/octet-stream" },
      });
    }

    return new Response("not found", { status: 404 });
  },
});

console.log(`[web] VREM client on http://localhost:${server.port}  (NET: ${NET})`);
console.log("[web] start VREM-NET separately: bun run net/start");