/** Intensity presentation tests.
 *
 *  `PRODUCT.md`: "usar color como señal semántica, acompañado por texto o
 *  forma" and, under accessibility, "no depender solo del color para
 *  comunicar estados". Those are mechanical requirements, so they are
 *  enforced mechanically here rather than trusted to review. */

import { describe, expect, test } from "bun:test";
import { DEFAULT_TIERS, MMI_LEVEL, alertTier } from "../../physics/mmi";
import { DICT } from "./i18n";
import {
  CLASS_ORDER,
  CLASS_STYLE,
  classifyMmi,
  legendRows,
  markerSize,
} from "./intensity";

describe("the scale comes from physics/mmi.ts", () => {
  test("tier boundaries are the module's, not this client's", () => {
    // IV is the notice; V is the alert. Those thresholds are DEFAULT_TIERS in
    // physics/mmi.ts and are not re-declared anywhere under web/.
    expect(DEFAULT_TIERS.softMmi).toBe(MMI_LEVEL.IV);
    expect(DEFAULT_TIERS.alertMmi).toBe(MMI_LEVEL.V);
    expect(classifyMmi(MMI_LEVEL.IV)).toBe("soft");
    expect(classifyMmi(MMI_LEVEL.V)).toBe("alert");
    expect(classifyMmi(MMI_LEVEL.XII)).toBe("alert");
  });

  test("agrees with mmi.ts's own tier decision above the notice threshold", () => {
    for (let mmi = DEFAULT_TIERS.softMmi; mmi <= 12; mmi += 1) {
      const tier = alertTier(mmi);
      const cls = classifyMmi(mmi);
      if (tier === "alert") expect(cls).toBe("alert");
      else expect(cls).toBe("soft");
    }
  });

  test("MMI 0 is 'not felt' and I-III are 'felt', not both 'not felt'", () => {
    // `alertTier`'s `none` means "not worth a notice", NOT "nobody felt it".
    // MMI III is "perceptible en interiores; vibración leve" — people did feel
    // that. Calling it "no perceptible" would understate a real earthquake,
    // which is the same category error as showing a Venezuelan reader a
    // Japanese index: the screen asserting something the scale does not say.
    expect(classifyMmi(MMI_LEVEL.NONE)).toBe("not-felt");
    expect(classifyMmi(MMI_LEVEL.I)).toBe("felt");
    expect(classifyMmi(MMI_LEVEL.II)).toBe("felt");
    expect(classifyMmi(MMI_LEVEL.III)).toBe("felt");
  });

  test("the legend's not-felt row shows the em dash, never 'I'", () => {
    // MMI_ROMAN[0] is "—" on purpose: "0" is not a Mercalli level.
    const rows = legendRows();
    expect(rows.find((r) => r.cls === "not-felt")!.roman).toBe("—");
    expect(rows.find((r) => r.cls === "felt")!.roman).toBe("I–III");
    expect(rows.find((r) => r.cls === "soft")!.roman).toBe("IV");
    expect(rows.find((r) => r.cls === "alert")!.roman).toBe("V+");
  });

  test("Mercalli, not shindo", () => {
    // A regression guard on the mistake physics/mmi.ts was written to fix: a
    // Venezuelan reader being shown a Japanese seismic index.
    expect(legendRows().map((r) => r.roman)).not.toContain("5弱");
    expect(legendRows().map((r) => r.roman)).not.toContain("6強");
    expect(CLASS_STYLE).toBeDefined();
  });
});

describe("colour never travels alone", () => {
  test("every class has a distinct shape", () => {
    const shapes = CLASS_ORDER.map((c) => CLASS_STYLE[c].shape);
    expect(new Set(shapes).size).toBe(shapes.length);
  });

  test("every class has a distinct stroke colour", () => {
    const strokes = CLASS_ORDER.map((c) => CLASS_STYLE[c].stroke);
    expect(new Set(strokes).size).toBe(strokes.length);
  });

  test("every class is reachable from classifyMmi or the withdrawal flag", () => {
    const reachable = new Set<string>();
    for (let mmi = 0; mmi <= 12; mmi += 1) reachable.add(classifyMmi(mmi));
    reachable.add(classifyMmi(4, { cancelled: true }));
    reachable.add(classifyMmi(Number.NaN, { computable: false }));
    for (const cls of CLASS_ORDER) expect(reachable.has(cls), `${cls} unreachable`).toBe(true);
  });

  test("'felt' is distinct from 'not felt' in all three channels", () => {
    // The three quiet classes must not collapse into each other: not-felt,
    // felt, and soft are three different facts about the same earthquake.
    expect(CLASS_STYLE.felt.shape).not.toBe(CLASS_STYLE["not-felt"].shape);
    expect(CLASS_STYLE.felt.shape).not.toBe(CLASS_STYLE.soft.shape);
    expect(CLASS_STYLE.felt.stroke).not.toBe(CLASS_STYLE["not-felt"].stroke);
    expect(CLASS_STYLE.felt.stroke).not.toBe(CLASS_STYLE.soft.stroke);
  });

  test("every legend row carries a numeral and a translated band name", () => {
    for (const row of legendRows()) {
      const hasText =
        row.roman.trim().length > 0 || CLASS_STYLE[row.cls].glyph.trim().length > 0;
      expect(hasText, `${row.cls} has no numeral or glyph`).toBe(true);
      // The band name is a dictionary key, never a hard-coded Spanish literal:
      // an inlined string is how a legend ends up half-translated.
      expect(row.bandKey in DICT, `${row.cls} band key missing`).toBe(true);
      const [, english] = DICT[row.bandKey];
      expect(english.trim().length, `${row.cls} en-US band is empty`).toBeGreaterThan(0);
    }
  });

  test("the intensity classes have both-language labels for every class", () => {
    for (const cls of CLASS_ORDER) {
      const row = legendRows().find((r) => r.cls === cls)!;
      expect(DICT[row.bandKey][0].trim().length, `${cls} es-VE`).toBeGreaterThan(0);
      expect(DICT[row.bandKey][1].trim().length, `${cls} en-US`).toBeGreaterThan(0);
    }
  });

  test("'unknown' is visually distinct from 'not felt'", () => {
    // Both are quiet classes and a reader must still tell them apart: one says
    // "nothing here", the other says "we do not know".
    expect(CLASS_STYLE.unknown.shape).not.toBe(CLASS_STYLE["not-felt"].shape);
  });
});

describe("withdrawals are shown, never hidden", () => {
  test("a cancelled record is marked cancelled whatever its intensity", () => {
    expect(classifyMmi(MMI_LEVEL.X, { cancelled: true })).toBe("cancelled");
    expect(classifyMmi(0, { cancelled: true })).toBe("cancelled");
  });
});

describe("marker size", () => {
  test("is clamped at both ends", () => {
    expect(markerSize(-5)).toBeGreaterThanOrEqual(14);
    expect(markerSize(99)).toBeLessThanOrEqual(44);
    expect(markerSize(Number.NaN)).toBeGreaterThan(0);
  });

  test("grows with magnitude and never non-monotonically", () => {
    for (let m = 2.5; m < 8; m += 0.1) {
      expect(markerSize(m + 0.1)).toBeGreaterThanOrEqual(markerSize(m));
    }
  });
});