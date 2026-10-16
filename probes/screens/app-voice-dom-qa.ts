/**
 * DOM QA for the spoken countdown (app-voice lane).
 *
 * Usage:  bun run probes/screens/app-voice-dom-qa.ts [url]
 *   default url: http://localhost:5175/TREM-Lite/  (own vite, NET-A proxied)
 *
 * Machine-checkable assertions, not vibes:
 *   1. the app boots with ZERO page errors (the countdown module sits in the
 *      boot path via initFeatures — a boot failure here is a lane failure);
 *   2. VREM-NET is reached same-origin (200s on /stream, /health, /node…);
 *   3. `window.__vremCountdown` exists and is well-formed: a state from the
 *      declared set, the mute as a boolean, the listener point sourced from
 *      the configured station (or an honest null), phrase language null or a
 *      supported one, degraded null or a declared reason;
 *   4. the mute surface EXISTS and WORKS: the settings modal's 語音播報
 *      switch toggles, and `__vremCountdown.muted` follows it live — the
 *      countdown's mute is the fork's one speech switch, not a second one;
 *   5. screenshots of both surfaces for human review.
 *
 * Playwright resolves from apps/pc's own dependency tree, falling back to the
 * main checkout's (the same pattern tool/shot.ts uses).
 */
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";

function loadPlaywright(): { chromium: { launch(): { newPage(): Promise<any>; close(): Promise<void> } } } {
  for (const base of [
    "D:/AdAstraORG/wt-app-voice/apps/pc/packages/core/package.json",
    "D:/AdAstraORG/VREM/apps/pc/packages/core/package.json",
  ]) {
    try {
      return createRequire(base)("playwright");
    } catch {
      /* try the next checkout */
    }
  }
  throw new Error("playwright not resolvable from any checkout");
}

const { chromium } = loadPlaywright();
const url = process.argv[2] ?? "http://localhost:5175/TREM-Lite/";
mkdirSync("probes/screens", { recursive: true });

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const netCalls: string[] = [];
const errors: string[] = [];
page.on("response", (r: any) => {
  const u = new URL(r.url());
  if (["/stream", "/health", "/records", "/node/"].some((p) => u.pathname.startsWith(p)))
    netCalls.push(`${r.status()} ${u.pathname}`);
});
page.on("pageerror", (e: unknown) => errors.push(String(e)));

let failures = 0;
function check(name: string, ok: boolean, detail?: string): void {
  console.log(`${ok ? "ok  " : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
}

await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45000 });
await page.waitForTimeout(8000);

// 1. boot
check("app boots with no page errors", errors.length === 0, errors.join(" | ") || "clean");
await page.screenshot({ path: "probes/screens/app-voice-ui.png" });

// 2. same-origin NET
const okNet = netCalls.length > 0 && netCalls.every((c) => c.startsWith("200"));
check("VREM-NET reached same-origin with 200s", okNet, netCalls.join(" | ") || "(none)");

// 3. the countdown status object
const status = await page.evaluate(() =>
  (window as any).__vremCountdown
    ? JSON.parse(JSON.stringify((window as any).__vremCountdown))
    : null,
);
check("__vremCountdown is published", status !== null, status ? JSON.stringify(status) : "absent");
if (status) {
  const STATES = ["idle", "held", "running", "arrived", "muted"];
  check("state is a declared state", STATES.includes(status.state), status.state);
  check("mute is a boolean", typeof status.muted === "boolean", String(status.muted));
  check(
    "listener point is station-sourced or honestly null",
    status.listener === null ||
      (status.listener.source === "station" &&
        typeof status.listener.lat === "number" &&
        typeof status.listener.lon === "number"),
    JSON.stringify(status.listener),
  );
  check(
    "phrase language is null (degrade) or a supported one",
    status.phraseLang === null || status.phraseLang === "es-VE" || status.phraseLang === "en-US",
    String(status.phraseLang),
  );
  check(
    "degraded is null or a declared reason",
    status.degraded === null || status.degraded === "no-voice" || status.degraded === "unavailable",
    String(status.degraded),
  );
  check("armed is a list of ids", Array.isArray(status.armed), JSON.stringify(status.armed));
}

// 4. the mute surface: the fork's one speech switch, in the settings modal
// The web welcome stands in the way on purpose — its button is the user
// gesture that unlocks speech. Dismissing it is part of the QA.
const welcome = page.getByRole("button", { name: "開始使用" });
check("the web welcome (speech unlock) is shown", (await welcome.count()) === 1);
await welcome.click();
await page.waitForTimeout(300);
await page.getByTitle("設定").click();
await page.getByRole("button", { name: "警報" }).click();
const row = page.locator(".settings-row", { hasText: "語音播報" });
check("語音播報 switch exists in settings", (await row.count()) === 1);
const sw = row.locator('input[role="switch"]');
const before = await sw.isChecked();
check("speech announcements default to ON", before === true, String(before));
await page.screenshot({ path: "probes/screens/app-voice-mute-on.png" });

await sw.click();
await page.waitForTimeout(1200); // one engine tick: the mute is read live
const mutedNow = await page.evaluate(() => (window as any).__vremCountdown?.muted);
check("flipping the switch mutes the countdown live", mutedNow === true, String(mutedNow));
await page.screenshot({ path: "probes/screens/app-voice-mute-off.png" });

await sw.click();
await page.waitForTimeout(1200);
const mutedBack = await page.evaluate(() => (window as any).__vremCountdown?.muted);
check("flipping back unmutes live", mutedBack === false, String(mutedBack));

console.log(failures === 0 ? "DOM QA: ALL GREEN" : `DOM QA: ${failures} FAILURES`);
await browser.close();
process.exit(failures === 0 ? 0 : 1);