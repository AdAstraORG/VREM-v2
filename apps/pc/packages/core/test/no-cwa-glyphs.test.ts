/**
 * The source sweep: no CWA intensity sub-grade may survive in live code.
 *
 * WHY A SOURCE SWEEP AND NOT A UNIT TEST
 * --------------------------------------
 * The label table turned out to live in **three** places upstream, not one:
 * `lib/constants.ts` (`INTENSITY_LIST`), `domain/utils.ts` (`int_to_string()`,
 * whose fallback was `${max}級`), and `features/map/map.ts`, which wrote the ten
 * labels out again to build the map's sprite text. `map.ts` imports maplibre
 * and browser assets, so it cannot be loaded by `bun test` — but the thing that
 * went wrong there is textual, and a textual guard catches it.
 *
 * WHAT IS CHECKED, AND WHY ONLY THE SUPERSCRIPT GLYPHS
 * ----------------------------------------------------
 * `⁻` (U+207B) and `⁺` (U+207A) are used for exactly one thing in this
 * codebase: the Chinese weather bureau's half-step intensity sub-grades. They
 * have no other meaning, so a hit is never a false positive.
 *
 * The grade *words* — `弱`, `強`, `級` — are deliberately NOT swept: they are
 * ordinary Chinese characters that upstream uses for legitimate UI copy
 * (`SettingsApp.tsx`'s "檢知・弱", `eventLog.ts`'s "最高的那級"), and the
 * fork's Chinese strings belong to the i18n lane, not here. A blanket CJK ban
 * would fail on correct code.
 *
 * THE COMMENT EXEMPTION
 * ---------------------
 * Comments are allowed to carry the glyphs: the substitution is documented in
 * `physics/mmi.ts`, `domain/utils.ts` and `lib/constants.ts`, and a reader
 * needs to see what was replaced. The rule is therefore "a glyph on a line that
 * also carries code is a finding, even inside a trailing comment" — put the
 * explanation on its own line. That direction is chosen on purpose: it can only
 * produce a strict failure, never a silent miss.
 */

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { Glob } from "bun";

const SRC_DIR = join(import.meta.dir, "..", "src");

/** U+207B SUPERSCRIPT MINUS and U+207A SUPERSCRIPT PLUS. */
const SUB_GRADE = /[\u207B\u207A]/;

function sourceFiles(): string[] {
  return [...new Glob("**/*.{ts,tsx}").scanSync({ cwd: SRC_DIR })].map((f) => f.replace(/\\/g, "/"));
}

function isCommentLine(line: string): boolean {
  const trimmed = line.trimStart();
  return trimmed.startsWith("*") || trimmed.startsWith("//") || trimmed.startsWith("/*");
}

function readSource(file: string): string {
  return readFileSync(join(SRC_DIR, file), "utf8");
}

describe("the sweep actually looks at the tree", () => {
  test("it finds the fork's sources", () => {
    // 89 at the time of writing. A count dropping is a finding, not a floor to
    // lower — it would mean files stopped being scanned.
    expect(sourceFiles().length).toBeGreaterThan(80);
  });

  test("it includes the file this guard exists for", () => {
    // If `map.ts` ever moves or is renamed, the guard must fail loudly rather
    // than quietly stop covering the one file that shipped the bug.
    expect(sourceFiles()).toContain("features/map/map.ts");
  });

  test("the comment exemption is real, not vacuous", () => {
    // At least one comment line in the tree carries a sub-grade — the
    // documentation of what was replaced. If this ever goes to zero, the
    // exemption below is untested and could be hiding anything.
    const documented = sourceFiles().some((file) =>
      readSource(file)
        .split(/\r?\n/)
        .some((line) => isCommentLine(line) && SUB_GRADE.test(line)),
    );
    expect(documented).toBe(true);
  });
});

describe("no CWA sub-grade survives in live code", () => {
  test("every source file is clean", () => {
    const offenders: string[] = [];
    for (const file of sourceFiles()) {
      readSource(file)
        .split(/\r?\n/)
        .forEach((line, index) => {
          if (isCommentLine(line)) return;
          if (SUB_GRADE.test(line)) {
            offenders.push(`${file}:${index + 1} ${line.trim()}`);
          }
        });
    }
    expect(offenders).toEqual([]);
  });

  test("the map's sprite list is derived, not written out a fourth time", () => {
    // `map.ts` built its icons from a hand-written copy of the ten labels,
    // which is how two tables that disagreed came to exist in one app. The
    // list must come from `INTENSITY_LIST`.
    const mapSource = readSource("features/map/map.ts");
    expect(mapSource).toContain("INTENSITY_LIST.map(");
    expect(mapSource).not.toContain('id: "5');
    expect(mapSource).not.toContain('id: "6');
  });

  test("the intensity label table is a single declaration", () => {
    // One literal table (`lib/constants.ts`) and one derived table
    // (`vrem/intensity.ts`), pinned together by `scale-lockstep.test.ts`.
    const declarers = sourceFiles().filter((file) =>
      /export const INTENSITY_LIST\s*=/.test(readSource(file)),
    );
    expect(declarers).toEqual(["lib/constants.ts"]);
  });
});

describe("the sprite fits the numerals it now renders", () => {
  test("no sprite hard-codes a font size that four characters would overflow", () => {
    // 60×60 SVG, 56 px disc, and upstream's labels were at most two characters.
    // A literal 36 px with `VIII` spills outside the circle, so both generators
    // must size the text from the label they are given.
    const source = readSource("domain/utils.ts");
    expect(source).not.toContain('font-size="36"');
    // One helper, used by both the circle and the square generator.
    const uses = source.match(/font-size="\$\{spriteFontSize\(intensity\)\}"/g) ?? [];
    expect(uses.length).toBe(2);
  });
});
