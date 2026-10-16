/**
 * The intensity scale's contract, pinned.
 *
 * These tests exist because the thing they guard is a *naming* bug that looks
 * like a cosmetic one and is not: a user in Caracas being shown a Japanese
 * index on a screen whose whole job is telling them how hard the ground moved
 * (`physics/mmi.ts`). They run with no `bun install` — the module and its one
 * import (`physics/mmi.ts`) have no dependencies — so this suite cannot SKIP
 * for a missing toolchain.
 */

import { describe, expect, test } from "bun:test";

import {
  DISPLAY_INDEX_MAX,
  DISPLAY_INDEX_MIN,
  GAL_PER_G,
  INTENSITY_LABELS,
  MMI_CEILING,
  displayIndexForMmi,
  isSaturated,
  isUnreachableFromIndex,
  labelForDisplayIndex,
  mmiForDisplayIndex,
  mmiFromPeakG,
  nodeIntensity,
  shindoFromPgaGal,
} from "../src/vrem/intensity";

describe("the label table", () => {
  test("has one label per display index, 0..9", () => {
    expect(INTENSITY_LABELS.length).toBe(DISPLAY_INDEX_MAX - DISPLAY_INDEX_MIN + 1);
    expect(INTENSITY_LABELS.length).toBe(10);
  });

  test("names MMI levels, in order", () => {
    expect([...INTENSITY_LABELS]).toEqual([
      "—",
      "II",
      "III",
      "IV",
      "V",
      "VI",
      "VII",
      "VIII",
      "IX",
      "X",
    ]);
  });

  test("index 0 is the em dash, not a level", () => {
    // `MMI_ROMAN[0]` is `—` on purpose: "0" is not a Mercalli level.
    expect(labelForDisplayIndex(0)).toBe("—");
    expect(labelForDisplayIndex(0)).not.toBe("0");
  });

  test("carries no CWA sub-grade residue", () => {
    // The whole point of the module. A `⁻`/`⁺` would assert a half-step
    // resolution no VREM measurement produces.
    for (const label of INTENSITY_LABELS) {
      expect(label).not.toContain("⁻");
      expect(label).not.toContain("⁺");
      expect(label).not.toContain("弱");
      expect(label).not.toContain("強");
      expect(label).not.toContain("級");
    }
  });

  test("carries no bare numeric CWA grade", () => {
    // Upstream's table was `["0".."4", "5⁻".."7"]`; indices 1..4 were the
    // literal digits. None of them may survive.
    for (let index = 1; index <= DISPLAY_INDEX_MAX; index++) {
      expect(INTENSITY_LABELS[index]).not.toBe(String(index));
    }
  });

  test("every label is unique", () => {
    expect(new Set(INTENSITY_LABELS).size).toBe(INTENSITY_LABELS.length);
  });
});

describe("index and MMI are inverses where the index can carry the answer", () => {
  const reachable = [2, 3, 4, 5, 6, 7, 8, 9, 10];

  test("every reachable MMI round-trips", () => {
    for (const mmi of reachable) {
      expect(mmiForDisplayIndex(displayIndexForMmi(mmi))).toBe(mmi);
    }
  });

  test("the label at a round-tripped index is that MMI's numeral", () => {
    for (const mmi of reachable) {
      const index = displayIndexForMmi(mmi);
      expect(labelForDisplayIndex(index)).toBe(
        ["—", "I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X", "XI", "XII"][mmi],
      );
    }
  });

  test("the mapping is monotonic", () => {
    for (let mmi = 2; mmi <= 10; mmi++) {
      expect(displayIndexForMmi(mmi)).toBeGreaterThan(displayIndexForMmi(mmi - 1));
    }
  });

  test("not-felt is index 0", () => {
    expect(displayIndexForMmi(0)).toBe(0);
    expect(mmiForDisplayIndex(0)).toBe(0);
  });
});

describe("the ceiling saturates, with a stated reason", () => {
  test("the ceiling is MMI X", () => {
    expect(MMI_CEILING).toBe(10);
    expect(isSaturated(MMI_CEILING)).toBe(false);
  });

  test("XI and XII are saturated", () => {
    expect(isSaturated(11)).toBe(true);
    expect(isSaturated(12)).toBe(true);
  });

  test("XI and XII clamp to the top of the ramp, not to a wrong level", () => {
    expect(displayIndexForMmi(11)).toBe(DISPLAY_INDEX_MAX);
    expect(displayIndexForMmi(12)).toBe(DISPLAY_INDEX_MAX);
    expect(labelForDisplayIndex(displayIndexForMmi(12))).toBe("X");
  });

  test("saturation is also unreachability — the wider notion", () => {
    // The index cannot name XI or XII either; it names X for all three. So
    // saturation implies unreachable, and `isSaturated` is the narrower
    // question a caller asks when it needs to tell the two apart.
    expect(isUnreachableFromIndex(11)).toBe(true);
    expect(isUnreachableFromIndex(12)).toBe(true);
    expect(isSaturated(12) && isUnreachableFromIndex(12)).toBe(true);
  });

  test("the gap is unreachable without being saturated", () => {
    // The other direction, which is what keeps the two notions distinct.
    expect(isUnreachableFromIndex(1)).toBe(true);
    expect(isSaturated(1)).toBe(false);
  });
});

describe("the gap at MMI I", () => {
  test("MMI I is unreachable from the index", () => {
    expect(isUnreachableFromIndex(1)).toBe(true);
  });

  test("MMI I renders as the index it collapses into", () => {
    expect(displayIndexForMmi(1)).toBe(0);
    expect(labelForDisplayIndex(displayIndexForMmi(1))).toBe("—");
  });

  test("MMI II is reachable, so the gap is exactly one level wide", () => {
    expect(isUnreachableFromIndex(2)).toBe(false);
  });

  test("nothing below MMI I is unreachable — it is simply not felt", () => {
    expect(isUnreachableFromIndex(0)).toBe(false);
    expect(isUnreachableFromIndex(-1)).toBe(false);
  });
});

describe("labels clamp at the ramp's ends", () => {
  test("below the ramp", () => {
    expect(labelForDisplayIndex(-5)).toBe("—");
  });

  test("above the ramp", () => {
    expect(labelForDisplayIndex(99)).toBe("X");
  });

  test("a fractional index floors rather than throwing", () => {
    expect(labelForDisplayIndex(4.7)).toBe("V");
  });

  test("a non-finite index falls back to the not-felt label", () => {
    expect(labelForDisplayIndex(Number.NaN)).toBe("—");
  });
});

describe("PGA becomes intensity through VREM's own documented relation", () => {
  test("the gal conversion is the definition, not a model", () => {
    expect(GAL_PER_G).toBe(980.665);
    // 1 g = 980.665 gal is an enormous acceleration, and the relation puts it
    // near the top of the scale. That is the sanity check that the unit is
    // right: a `g`/`gal` mix-up would land three levels lower.
    expect(shindoFromPgaGal(GAL_PER_G)).toBeCloseTo(2.0 * Math.log10(980.665) + 0.7, 6);
    expect(shindoFromPgaGal(GAL_PER_G)).toBeGreaterThan(6);
    expect(mmiFromPeakG(1)).toBe(8);
  });

  test("the relation is the one physics/shaking.ts names", () => {
    expect(shindoFromPgaGal(100)).toBeCloseTo(2.0 * Math.log10(100) + 0.7, 10);
  });

  test("a non-positive or non-finite acceleration has no intensity", () => {
    expect(shindoFromPgaGal(0)).toBe(Number.NEGATIVE_INFINITY);
    expect(shindoFromPgaGal(-1)).toBe(Number.NEGATIVE_INFINITY);
    expect(shindoFromPgaGal(Number.NaN)).toBe(Number.NEGATIVE_INFINITY);
  });

  test("peak_g maps to a sane level for a felt event", () => {
    // 0.1 g ≈ 98 gal ≈ shindo 4.7 → MMI VI.
    expect(mmiFromPeakG(0.1)).toBe(6);
  });

  test("a whisper of acceleration is not felt, not level I", () => {
    expect(mmiFromPeakG(1e-9)).toBe(0);
  });

  test("peak_g is monotonic in the MMI it yields", () => {
    let previous = -1;
    for (const peakG of [0.001, 0.005, 0.02, 0.05, 0.1, 0.2, 0.4, 0.8]) {
      const mmi = mmiFromPeakG(peakG);
      expect(mmi).toBeGreaterThanOrEqual(previous);
      previous = mmi;
    }
  });
});

describe("a silent node is never rendered as calm ground", () => {
  test("unknown coverage yields no level, whatever the peak says", () => {
    expect(nodeIntensity(0.5, "unknown")).toEqual({ kind: "unknown", reason: "no-coverage" });
  });

  test("unknown coverage wins over a perfectly good peak", () => {
    // The trap this whole type exists for: a node that stopped reporting has
    // a stale peak in hand, and rendering it would be a lie about the present.
    const result = nodeIntensity(0.25, "unknown");
    expect(result.kind).toBe("unknown");
    expect(result.kind === "level").toBe(false);
  });

  test("a measured window with no peak is unknown, not zero", () => {
    expect(nodeIntensity(null, "measured")).toEqual({ kind: "unknown", reason: "no-peak" });
    expect(nodeIntensity(undefined, "measured")).toEqual({ kind: "unknown", reason: "no-peak" });
  });

  test("an implausible peak is unknown, not a level", () => {
    expect(nodeIntensity(-0.1, "measured")).toEqual({
      kind: "unknown",
      reason: "implausible-peak",
    });
    expect(nodeIntensity(Number.NaN, "measured")).toEqual({
      kind: "unknown",
      reason: "implausible-peak",
    });
  });

  test("a measured peak yields a level carrying its own label", () => {
    const result = nodeIntensity(0.1, "measured");
    expect(result.kind).toBe("level");
    if (result.kind !== "level") throw new Error("unreachable");
    expect(result.mmi).toBe(6);
    expect(result.index).toBe(5);
    expect(result.label).toBe("VI");
    expect(result.saturated).toBe(false);
  });

  test("no reason code is prose", () => {
    const reasons = [
      nodeIntensity(0.1, "unknown"),
      nodeIntensity(null, "measured"),
      nodeIntensity(-1, "measured"),
    ].map((r) => (r.kind === "unknown" ? r.reason : ""));
    for (const reason of reasons) {
      expect(reason).toMatch(/^[a-z-]+$/);
    }
  });
});
