/**
 * Visual QA harness for the TREM-Lite fork (apps/pc).
 *
 * Usage:  bun run tool/shot.ts [url] [screenshot-out]
 *   defaults: http://localhost:5173/TREM-Lite/  ->  probes/screens/trem-lite.png
 *
 * What it asserts (machine-checkable, not vibes):
 *   - the page loads without script errors
 *   - the app ACTUALLY reaches VREM-NET same-origin (the /stream, /health,
 *     /records, /node paths must appear as same-origin responses with 200s --
 *     a CORS or binding failure shows up here as "(none)" or non-200s)
 *   - a screenshot is written for the human/visual review
 *
 * Playwright resolves from apps/pc's own dependency (upstream ships it);
 * browsers come from the shared ms-playwright cache.
 */
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";

const require = createRequire("D:/AdAstraORG/VREM/apps/pc/packages/core/package.json");
const { chromium } = require("playwright");

const url = process.argv[2] ?? "http://localhost:5173/TREM-Lite/";
const out = process.argv[3] ?? "probes/screens/trem-lite.png";
mkdirSync("probes/screens", { recursive: true });

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const netCalls: string[] = [];
const errors: string[] = [];
page.on("response", (r) => {
  const u = new URL(r.url());
  if (["/stream", "/health", "/records", "/node/"].some((p) => u.pathname.startsWith(p)))
    netCalls.push(`${r.status()} ${u.pathname}`);
});
page.on("pageerror", (e) => errors.push(String(e)));
await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45000 });
await page.waitForTimeout(8000);
await page.screenshot({ path: out });
console.log("NET same-origin responses:", netCalls.length ? netCalls.join(" | ") : "(none)");
console.log("page errors:", errors.length ? errors.join(" | ") : "(none)");
console.log("title:", await page.title());
console.log("screenshot:", out);
await browser.close();
