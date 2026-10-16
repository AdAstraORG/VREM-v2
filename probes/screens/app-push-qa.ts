/**
 * Visual QA for the app-push banner (docs/push.md grammar, in the fork).
 *
 * Two modes, both DOM-asserted (machine-checkable, not vibes):
 *
 *   bun run probes/screens/app-push-qa.ts preview [base-url]
 *
 *     Drives the dev-only overlay harness (`src/preview.tsx`) through the
 *     REAL announce path (remember → announce → policy → store; only the OS
 *     sink is absent):
 *       ?state=apppush-alert    → the M7.3 banner at priority 5, then dismissed
 *       ?state=apppush-cancel   → the same event after cancellation
 *       ?state=apppush-advisory → a record the NET did not raise: NO banner
 *     Screens: app-push-banner.png, app-push-cancel.png, app-push-quiet.png
 *
 *   bun run probes/screens/app-push-qa.ts live [base-url] [wait-ms]
 *
 *     The end-to-end proof: the real app against the real VREM-NET (same
 *     origin through the vite proxy). Requires an alert frame to arrive live
 *     — a replayed M7.3 (fresh origin, or the client's 240 s expiry drops it)
 *     fired while this page is connected. Screens: app-push-banner-live.png
 *
 * Exit 0 = every assertion held. Results append to app-push-qa-assertions.txt.
 */
import { createRequire } from "node:module";
import { appendFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";

const require = createRequire(resolve(import.meta.dir, "../../apps/pc/packages/core/package.json"));
const { chromium } = require("playwright");

const mode = process.argv[2] ?? "preview";
const base = process.argv[3] ?? "http://localhost:5176/TREM-Lite/";
const liveWaitMs = Number(process.argv[4] ?? 300_000);
mkdirSync("probes/screens", { recursive: true });

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors: string[] = [];
const results: string[] = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => {
  if (m.type() === "error") errors.push(`console: ${m.text()}`);
});

function check(name: string, ok: boolean, detail = ""): void {
  results.push(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) process.exitCode = 1;
}

const banner = page.locator('[data-testid="vrem-alert-banner"]');

async function assertAlertContent(): Promise<void> {
  await banner.waitFor({ timeout: 20_000 });
  const title = (await banner.locator('[data-testid="vrem-alert-banner-title"]').innerText()).trim();
  const line = (await banner.locator('[data-testid="vrem-alert-banner-line"]').innerText()).trim();
  const priority = await banner.getAttribute("data-priority");
  check("banner title is the contract's p5 title", title.includes("ALERTA SÍSMICA") && title.includes("M7.3"), title);
  check("banner first line stands alone", line.includes("frente a la costa de Sucre") && line.includes("prof. 147 km"), line);
  check("banner priority is 5", priority === "5", String(priority));
  const errorsHere = errors.length;
  check("no page errors while the banner is up", errorsHere === 0, errors.slice(0, errorsHere).join(" | "));
}

if (mode === "preview") {
  // 1 — the alert banner
  await page.goto(`${base}preview.html?state=apppush-alert`, { waitUntil: "domcontentloaded", timeout: 45_000 });
  await assertAlertContent();
  await page.screenshot({ path: "probes/screens/app-push-banner.png" });
  await banner.locator('[data-testid="vrem-alert-banner-dismiss"]').click();
  await banner.waitFor({ state: "detached", timeout: 5000 });
  check("dismiss removes the banner from the DOM", (await banner.count()) === 0);

  // 2 — the same event, cancelled
  await page.goto(`${base}preview.html?state=apppush-cancel`, { waitUntil: "domcontentloaded", timeout: 45_000 });
  await banner.waitFor({ timeout: 20_000 });
  const cTitle = (await banner.locator('[data-testid="vrem-alert-banner-title"]').innerText()).trim();
  const cancelled = await banner.getAttribute("data-cancelled");
  const cPriority = await banner.getAttribute("data-priority");
  check("cancelled banner carries the retraction title", cTitle.includes("Cancelado") && cTitle.includes("M7.3"), cTitle);
  check("cancelled banner is marked cancelled at priority 2", cancelled === "true" && cPriority === "2", `cancelled=${cancelled} priority=${cPriority}`);
  await page.screenshot({ path: "probes/screens/app-push-cancel.png" });

  // 3 — an advisory: the NET did not raise it, so nothing shows
  await page.goto(`${base}preview.html?state=apppush-advisory`, { waitUntil: "domcontentloaded", timeout: 45_000 });
  await page.waitForTimeout(1500);
  check("an advisory shows no banner", (await banner.count()) === 0);
  await page.screenshot({ path: "probes/screens/app-push-quiet.png" });
} else {
  // live: the real app, the real stream, an alert that must arrive live.
  const netCalls: string[] = [];
  page.on("response", (r) => {
    const u = new URL(r.url());
    if (["/stream", "/health", "/records", "/node/"].some((p) => u.pathname.startsWith(p)))
      netCalls.push(`${r.status()} ${u.pathname}`);
  });
  await page.goto(base, { waitUntil: "domcontentloaded", timeout: 45_000 });
  console.log(`waiting up to ${liveWaitMs} ms for a live alert frame…`);
  try {
    await banner.waitFor({ timeout: liveWaitMs });
    // the same-origin check reads the responses the WHOLE wait accumulated —
    // a streaming /stream response has no headers to count at domcontentloaded.
    check("the app reached VREM-NET same-origin", netCalls.some((c) => c.startsWith("200 /stream")), netCalls.slice(0, 4).join(" | "));
    await assertAlertContent();
    await page.screenshot({ path: "probes/screens/app-push-banner-live.png" });
  } catch {
    check("live banner appeared", false, `no alert frame within ${liveWaitMs} ms`);
    await page.screenshot({ path: "probes/screens/app-push-live-timeout.png" });
  }
}

await browser.close();
results.push(`page errors: ${errors.length ? errors.join(" | ") : "(none)"}`);
const report = `[${mode}] ${new Date().toISOString()}\n${results.join("\n")}\n`;
console.log(report);
appendFileSync("probes/screens/app-push-qa-assertions.txt", report);
