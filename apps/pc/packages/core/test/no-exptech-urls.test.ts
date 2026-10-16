/**
 * The Taiwan-service sweep: no URL of the upstream's services may sit on a
 * code line this shell can reach at runtime.
 *
 * WHY A SOURCE SWEEP AND NOT A UNIT TEST
 * --------------------------------------
 * A Taiwan service reference is not one importable symbol — it is a URL
 * string inside whichever module builds its own request (`report.ts` polled
 * the CWA API, `ntp.ts` asked an upstream time server, `map.ts` drew Taiwan
 * tiles, `regions.ts` routed four balanced names to regional nodes). A unit
 * test per module is four tests that rot; the property is textual and the
 * guard is textual: `exptech.dev`, `exptech.com.tw` and the upstream fork's
 * GitHub URL must appear on no code line under `src/`.
 *
 * THE COMMENT EXEMPTION
 * ---------------------
 * Comments name the upstream constantly and legitimately — ported-from
 * headers, the reason a binding changed, the defect a module exists to
 * prevent. The rule is the no-cwa-glyphs rule: a hit on a line that also
 * carries code is a finding, even inside a trailing comment — put the
 * explanation on its own line.
 *
 * What this deliberately does NOT sweep: the word "ExpTech" or "TREM" in
 * prose, i18n strings or identifiers (VREM is a fork of TREM; the upstream's
 * name is provenance, and the settings screen says whose station network the
 * legacy layer was). Only reachable service endpoints are a dependency.
 */

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Glob } from "bun";

const SRC_DIR = join(import.meta.dir, "..", "src");

/** The upstream service endpoints, and the upstream fork's own page. */
const TAIWAN_SERVICE_URL = /(exptech\.dev|exptech\.com\.tw|github\.com\/ExpTechTW)/;

function sourceFiles(): string[] {
  return [...new Glob("**/*.{ts,tsx}").scanSync({ cwd: SRC_DIR })].map((f) => f.replace(/\\/g, "/"));
}

function isCommentLine(line: string): boolean {
  const trimmed = line.trimStart();
  return trimmed.startsWith("*") || trimmed.startsWith("//") || trimmed.startsWith("/*");
}

describe("the sweep actually looks at the tree", () => {
  test("it finds the fork's sources", () => {
    expect(sourceFiles().length).toBeGreaterThan(80);
  });

  test("it covers the files this lane rebound", () => {
    for (const file of [
      "features/report/report.ts",
      "lib/ntp.ts",
      "features/map/map.ts",
      "lib/http/regions.ts",
      "overlays/WebWelcome.tsx",
      "features/settings/SettingsApp.tsx",
    ]) {
      expect(sourceFiles()).toContain(file);
    }
  });
});

describe("no Taiwan service URL on a code line", () => {
  const findings: string[] = [];

  for (const file of sourceFiles()) {
    const lines = readFileSync(join(SRC_DIR, file), "utf8").split("\n");
    lines.forEach((line, i) => {
      if (isCommentLine(line)) return;
      if (TAIWAN_SERVICE_URL.test(line)) {
        findings.push(`${file}:${i + 1}: ${line.trim().slice(0, 100)}`);
      }
    });
  }

  test("the sweep finds none", () => {
    expect(findings).toEqual([]);
  });

  test("the guard itself is live, not vacuous", () => {
    // The pattern must match what it exists to catch, and the comment
    // exemption must actually exempt — one false negative either way and the
    // next Taiwan URL ships green.
    expect(TAIWAN_SERVICE_URL.test('const U = "https://api.core.exptech.dev/api/v2/eq/report";')).toBe(true);
    expect(TAIWAN_SERVICE_URL.test('const R = "https://github.com/ExpTechTW/TREM-Lite";')).toBe(true);
    expect(TAIWAN_SERVICE_URL.test("// see api.lb.exptech.dev (history)")).toBe(true);
    expect(TAIWAN_SERVICE_URL.test('const U = "https://basemaps.cartocdn.com/dark_all/{z}/{x}/{y}.png";')).toBe(false);
  });
});
