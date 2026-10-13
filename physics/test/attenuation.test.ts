/**
 * Attenuation model consolidation.
 *
 * The Wu et al. model existed in three places: the Rust path, `domain/eewMath.ts`
 * and a private `pgaAt()` in `domain/countdown.ts`. They were not identical --
 * the countdown copy skipped the PGV branch above shindo 4.5, so the countdown
 * overlay and the map overlay gave *different intensities for the same
 * earthquake*, on one screen, at the moment it matters most.
 *
 * `domain/shaking.ts` is now the single JS implementation. These pin it and
 * assert the two call sites agree.
 */
import { describe, expect, it } from "bun:test";

import { estimateShaking, greatCircleKm, EARTH_R_KM } from "../shaking.ts";
import { computeCountdown } from "../countdown.ts";
import { intensityFloatToMmi, mmiRoman, MMI_LEVEL } from "../mmi.ts";

/**
 * The shape `computeCountdown` needs from an alert record's `eq` block.
 *
 * Declared locally rather than imported. In TREM-Lite this came from the app's
 * `@/lib/types`, which is exactly the app-core dependency the physics must not
 * carry: this module is consumed by the NET and by any shell, so it may not
 * reach into a UI package's types. Only these fields are ever read.
 */
interface EewEq {
  lat: number;
  lon: number;
  depth: number;
  mag: number;
  loc: string;
  time: number;
  area: Record<string, unknown>;
}

const CARACAS = { lat: 10.48304, lon: -66.88477 };

function eq(over: Partial<EewEq> = {}): EewEq {
  return {
    lat: CARACAS.lat,
    lon: CARACAS.lon,
    depth: 10,
    mag: 4,
    loc: "test",
    time: Date.now(),
    area: {},
    ...over,
  };
}

describe("greatCircleKm", () => {
  it("is ~zero at a point", () => {
    // acos() is ill-conditioned near 1, so a coincident pair returns a few
    // centimetres rather than exactly 0. Physical noise, not a defect -- but
    // it is worth pinning so nobody "fixes" it into a real bug later.
    expect(greatCircleKm(10, -66, 10, -66)).toBeLessThan(1e-3);
  });

  it("matches a known distance", () => {
    // Caracas -> Maracaibo, ~515 km great-circle (mirrors the Rust test).
    const d = greatCircleKm(10.48, -66.9, 10.63, -71.65);
    expect(d).toBeGreaterThan(490);
    expect(d).toBeLessThan(540);
  });

  it("is symmetric", () => {
    expect(greatCircleKm(10, -66, 11, -68)).toBeCloseTo(
      greatCircleKm(11, -68, 10, -66),
      9,
    );
  });

  it("spans half the globe for antipodes", () => {
    expect(greatCircleKm(0, 0, 0, 180)).toBeCloseTo(Math.PI * EARTH_R_KM, 0);
  });
});

describe("estimateShaking", () => {
  it("reproduces the Wu PGA law on the PGA branch", () => {
    const mag = 4;
    const depth = 5;
    const point = { lat: 10.58304, lon: -66.88477 };
    const r = estimateShaking(CARACAS, point, depth, mag);

    expect(r.usedPgvBranch).toBe(false);
    // Closed form, using the module's own epicentral distance rather than a
    // guessed one.
    const hypo = Math.sqrt(r.epicentralKm ** 2 + depth ** 2);
    const expectedPga = 1.657 * Math.exp(1.533 * mag) * hypo ** -1.607;
    expect(r.pga).toBeCloseTo(expectedPga, 6);
    expect(r.shindo).toBeCloseTo(2 * Math.log10(expectedPga) + 0.7, 6);
  });

  it("switches to the PGV branch for strong shaking", () => {
    const r = estimateShaking(CARACAS, CARACAS, 10, 7);
    expect(r.usedPgvBranch).toBe(true);
    expect(Number.isFinite(r.shindo)).toBe(true);
  });

  it("decreases with distance", () => {
    const e = { lat: CARACAS.lat, lon: CARACAS.lon };
    const a = estimateShaking(e, { lat: 10.58, lon: -66.88 }, 10, 6);
    const b = estimateShaking(e, { lat: 11.5, lon: -66.88 }, 10, 6);
    const c = estimateShaking(e, { lat: 13.0, lon: -66.88 }, 10, 6);
    expect(a.shindo).toBeGreaterThan(b.shindo);
    expect(b.shindo).toBeGreaterThan(c.shindo);
  });

  it("increases with magnitude", () => {
    expect(estimateShaking(CARACAS, CARACAS, 10, 6).shindo).toBeGreaterThan(
      estimateShaking(CARACAS, CARACAS, 10, 4).shindo,
    );
  });

  it("refuses a non-physical magnitude instead of inventing one", () => {
    // A zero or negative magnitude is a bad reading, not a quiet earthquake.
    for (const bad of [0, -3, NaN, undefined as unknown as number]) {
      const r = estimateShaking(CARACAS, { lat: 10.58, lon: -66.88 }, 10, bad);
      expect(r.shindo).toBe(0);
      expect(r.mmi).toBe(MMI_LEVEL.NONE);
    }
  });

  it("never returns NaN at zero depth or a coincident point", () => {
    const a = estimateShaking(CARACAS, CARACAS, 0, 5);
    expect(Number.isFinite(a.shindo)).toBe(true);
    const b = estimateShaking(CARACAS, CARACAS, 1, 5);
    expect(Number.isFinite(b.pga)).toBe(true);
    expect(b.pga).toBeGreaterThan(0);
  });

  it("always carries an MMI level alongside the shindo index", () => {
    const r = estimateShaking(CARACAS, { lat: 10.58, lon: -66.88 }, 10, 5);
    expect(r.mmi).toBe(intensityFloatToMmi(r.shindo));
  });
});

describe("MMI translation", () => {
  it("is monotonic in shindo", () => {
    let prev = 0;
    for (let s = 0; s <= 7; s += 0.25) {
      const m = intensityFloatToMmi(s);
      expect(m).toBeGreaterThanOrEqual(prev);
      prev = m;
    }
  });

  it("stays within the published range", () => {
    for (let s = -2; s <= 9; s += 0.1) {
      const m = intensityFloatToMmi(s);
      expect(m).toBeGreaterThanOrEqual(MMI_LEVEL.NONE);
      expect(m).toBeLessThanOrEqual(MMI_LEVEL.XII);
    }
  });

  it("renders roman numerals for everything it can return", () => {
    for (let m = 1; m <= 12; m++) expect(mmiRoman(m)).toMatch(/^[IVX]+$/);
  });
});

describe("countdown and map agree", () => {
  it("gives the same intensity for the same earthquake", () => {
    // The regression this file exists for.
    const map = estimateShaking(CARACAS, CARACAS, 10, 6.5);
    const cd = computeCountdown(eq({ mag: 6.5, depth: 10 }), CARACAS, 0);
    expect(cd.intensityFloat).toBeCloseTo(map.shindo, 1);
  });

  it("puts S-P later for a distant event", () => {
    const near = computeCountdown(eq({ mag: 5 }), CARACAS, 0);
    const far = computeCountdown(
      eq({ mag: 5 }),
      { lat: 12.5, lon: -66.88477 },
      0,
    );
    expect(near.pSec).toBeGreaterThan(0);
    expect(far.sSec).toBeGreaterThan(far.pSec);
    expect(near.sSec - near.pSec).toBeLessThan(far.sSec - far.pSec);
  });

  it("counts down to zero and never goes negative", () => {
    const e = eq({ mag: 6 });
    const early = computeCountdown(e, CARACAS, 0);
    const late = computeCountdown(e, CARACAS, 10_000);
    expect(early.pSec).toBeGreaterThan(0);
    expect(late.pSec).toBe(0);
    expect(late.sSec).toBe(0);
  });

  it("is finite for every input shape the app can hand it", () => {
    // The countdown sits in the alert path; a NaN seconds-remaining renders as
    // "NaN s" in the one overlay meant to be read at a glance.
    for (const m of [0, -1, 3, 6.5, 9]) {
      for (const d of [0, 1, 10, 700]) {
        const r = computeCountdown(eq({ mag: m, depth: d }), CARACAS, 0);
        expect(Number.isFinite(r.pSec)).toBe(true);
        expect(Number.isFinite(r.sSec)).toBe(true);
        expect(Number.isFinite(r.intensityFloat)).toBe(true);
        expect(r.pSec).toBeGreaterThanOrEqual(0);
        expect(r.sSec).toBeGreaterThanOrEqual(0);
      }
    }
  });
});