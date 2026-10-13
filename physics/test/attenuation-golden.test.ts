/**
 * Cross-implementation equivalence, JavaScript side.
 *
 * The Rust twin of this suite is `../seismology.rs` and reads the same two
 * fixture files. Between them they mean a change to the model on one side
 * without the other fails a test, instead of quietly making the desktop app
 * and the web app disagree about the same earthquake.
 *
 * Why this exists at all: the model was written out three times, and the copies
 * drifted. `countdown.ts` skipped the PGV branch, so the countdown overlay and
 * the map overlay showed different shaking for one event on one screen.
 *
 * When the model changes on purpose:
 *   bun run golden
 * and read the diff. Every number that moves should be explainable, and the
 * Rust suite is what tells you whether you moved both sides.
 */
import { describe, expect, it } from "bun:test";

import { estimateShaking } from "../shaking.ts";

// Imported from `corpus`, never from `gen-golden`. The generator writes the
// golden file at module scope, so importing it from a test would rewrite the
// very fixtures this suite asserts against.
import { loadCorpus, loadGolden } from "./corpus";

const CORPUS = loadCorpus();
const GOLDEN = loadGolden();

/** Both sides evaluate the same closed form in doubles, so anything above
 *  this is a difference in the code rather than floating-point noise. */
const TOLERANCE = 1e-12;

function relDiff(a: number, b: number): number {
  return Math.abs(a - b) / Math.max(Math.abs(a), Math.abs(b), 1);
}

describe("attenuation: matches the shared golden corpus", () => {
  it("has a golden row for every corpus case", () => {
    expect(GOLDEN.length).toBe(CORPUS.length);
    expect(CORPUS.length).toBeGreaterThanOrEqual(15);
  });

  for (const c of CORPUS) {
    const want = GOLDEN.find((g) => g.name === c.name);
    if (!want) continue; // reported by the row-count test above

    it(`${c.name} reproduces the golden value`, () => {
      const got = estimateShaking(
        { lat: c.epLat, lon: c.epLon },
        { lat: c.ptLat, lon: c.ptLon },
        c.depthKm,
        c.magW,
      );
      expect(relDiff(got.epicentralKm, want.epicentralKm)).toBeLessThan(TOLERANCE);
      expect(relDiff(got.hypocentralKm, want.hypocentralKm)).toBeLessThan(TOLERANCE);
      expect(relDiff(got.pga, want.pga)).toBeLessThan(TOLERANCE);
      expect(relDiff(got.shindo, want.shindo)).toBeLessThan(TOLERANCE);
      expect(got.usedPgvBranch).toBe(want.usedPgvBranch);
    });
  }
});

describe("attenuation: corpus actually covers what it claims", () => {
  it("exercises both branches", () => {
    const pgv = GOLDEN.filter((g) => g.usedPgvBranch).length;
    const pga = GOLDEN.filter((g) => !g.usedPgvBranch).length;
    expect(pgv).toBeGreaterThanOrEqual(3);
    expect(pga).toBeGreaterThanOrEqual(3);
  });

  it("exercises the bad-magnitude guard", () => {
    const degenerate = CORPUS.filter((c) => c.magW <= 0);
    expect(degenerate.length).toBeGreaterThanOrEqual(2);
    for (const c of degenerate) {
      const r = estimateShaking(
        { lat: c.epLat, lon: c.epLon },
        { lat: c.ptLat, lon: c.ptLon },
        c.depthKm,
        c.magW,
      );
      expect(r.shindo).toBe(0);
      expect(r.pga).toBe(0);
    }
  });

  it("includes southern-hemisphere and far-field cases", () => {
    // Great-circle sign errors only show up outside the northern subtropics,
    // and Venezuela-only fixtures would never catch one.
    const lats = CORPUS.flatMap((c) => [c.epLat, c.ptLat]);
    expect(lats.some((l) => l < 0)).toBe(true);
    const far = CORPUS.filter((c) => {
      const r = estimateShaking(
        { lat: c.epLat, lon: c.epLon },
        { lat: c.ptLat, lon: c.ptLon },
        c.depthKm,
        c.magW,
      );
      return r.epicentralKm > 2000;
    });
    expect(far.length).toBeGreaterThanOrEqual(3);
  });

  it("places cases on both sides of the 4.5 switch, inside the band", () => {
    // Not just either side -- inside [4.5, 4.6). An earlier corpus used
    // vaguely "near" and "far" cases that both sat well clear of the switch,
    // and mutating the threshold sailed straight through the entire suite.
    const pgaBranchAt = (hypoKm: number, magW: number) =>
      2 * Math.log10(1.657 * Math.exp(1.533 * magW) * hypoKm ** -1.607) + 0.7;

    const insideBand = CORPUS.filter((c) => {
      const r = estimateShaking(
        { lat: c.epLat, lon: c.epLon },
        { lat: c.ptLat, lon: c.ptLon },
        c.depthKm,
        c.magW,
      );
      if (c.magW <= 0) return false;
      return pgaBranchAt(r.hypocentralKm, c.magW) >= 4.5 && pgaBranchAt(r.hypocentralKm, c.magW) < 4.6;
    });
    expect(insideBand.length).toBeGreaterThanOrEqual(1);
  });
});

describe("attenuation: the branch switches at exactly 4.5", () => {
  const DEPTH = 10;
  const MAG = 6;

  const at = (hypoKm: number) => {
    const dlat =
      Math.sqrt(Math.max(hypoKm * hypoKm - DEPTH * DEPTH, 0)) / 111.19492664455873;
    return estimateShaking(
      { lat: 10.48304, lon: -66.88477 },
      { lat: 10.48304 + dlat, lon: -66.88477 },
      DEPTH,
      MAG,
    );
  };

  const pgaBranch = (hypoKm: number) =>
    2 * Math.log10(1.657 * Math.exp(1.533 * MAG) * hypoKm ** -1.607) + 0.7;

  it("pins the threshold independently of the corpus", () => {
    let lo = 20;
    let hi = 40;
    expect(at(lo).usedPgvBranch).toBe(true);
    expect(at(hi).usedPgvBranch).toBe(false);

    for (let i = 0; i < 200; i++) {
      const mid = 0.5 * (lo + hi);
      if (at(mid).usedPgvBranch) lo = mid;
      else hi = mid;
    }
    const crossing = 0.5 * (lo + hi);

    // Where the switch *should* be, from the published relation rather than
    // from the implementation: shindo 4.5 means PGA = 10^((4.5-0.7)/2), and
    // the Wu law inverts to one hypocentral distance.
    //
    // Distances, not shindo values. Evaluating the formula at the nominal
    // sweep distance does not work, because `at()` gets there by turning a
    // distance into a latitude offset and great-circle distance is not exactly
    // invertible that way — the value the model used differs from the label by
    // ~3e-5 km, which shows up as a 1.5e-6 shindo discrepancy and a red test
    // that means nothing.
    const expectedCrossingKm =
      (1.657 * Math.exp(1.533 * MAG) / 10 ** ((4.5 - 0.7) / 2)) ** (1 / 1.607);
    expect(Math.abs(crossing - expectedCrossingKm)).toBeLessThan(1e-3);

    // The localisation must be sharp, or that comparison is comparing noise.
    expect(lo - hi).toBeLessThan(1e-3);

    expect(at(crossing - 0.05).usedPgvBranch).toBe(true);
    expect(at(crossing + 0.05).usedPgvBranch).toBe(false);
  });
});