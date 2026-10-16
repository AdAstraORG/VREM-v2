/**
 * The predicted intensity field: the assembly, not the physics.
 *
 * WHAT THIS DOES *NOT* RE-TEST
 * ----------------------------
 * `estimateShaking`'s numbers are pinned by 44 tests in the physics suite, and
 * re-deriving them here would only pin them twice. What this file covers is the
 * **assembly**: that the field is evaluated at every grid point, that `dist` is
 * the hypocentral distance the physics module reports, that `level` is the
 * fork's 0..9 display index and never an MMI, and that N18's caveat leaves the
 * module attached to the numbers.
 *
 * WHY THE GRID IS INJECTED
 * ------------------------
 * `regionReady` does not settle under `bun test`: it is a fetch of a
 * Vite-emitted asset URL, and there is no bundler here to resolve one. That is
 * why `vremAreaIntensity` takes its grid as a parameter — the predictor is
 * physics over a list of coordinates, and handing it a list is the only way to
 * exercise the wiring without a browser. It also means this suite runs with no
 * `node_modules` and no network, like the rest of the fork's tests.
 */

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  AREA_PROVENANCE,
  areaFromTowns,
  gridOf,
  GROUND_MOTION_MODEL_REF,
  vremAreaIntensity,
  type GridSource,
  type Town,
} from "../src/vrem/area";
import type { Region } from "../src/domain/region";
import { displayIndexForMmi } from "../src/vrem/intensity";
import { estimateShaking } from "../src/vrem/physics";

/** On the epicentre. */
const NEAR: Town = { code: 101, lat: 10.5, lon: -66.9 };
/** ~300 km east of it. */
const FAR: Town = { code: 102, lat: 10.5, lon: -63.0 };

const EPI = { lat: 10.5, lon: -66.9 };
const DEPTH = 10;
const MAG = 6;

describe("the field is evaluated over the grid it is given", () => {
  test("every point in the grid appears, exactly once", () => {
    const area = areaFromTowns([NEAR, FAR], EPI.lat, EPI.lon, DEPTH, MAG);
    expect(Object.keys(area).map(Number).sort((a, b) => a - b)).toEqual([101, 102]);
  });

  test("a nearer point is never weaker than a farther one", () => {
    const area = areaFromTowns([NEAR, FAR], EPI.lat, EPI.lon, DEPTH, MAG);
    expect(area[NEAR.code].level).toBeGreaterThan(area[FAR.code].level);
    expect(area[NEAR.code].dist).toBeLessThan(area[FAR.code].dist);
  });

  test("dist is the hypocentral distance, as the ML evaluator reported it", () => {
    const area = areaFromTowns([FAR], EPI.lat, EPI.lon, DEPTH, MAG);
    const shaking = estimateShaking(EPI, { lat: FAR.lat, lon: FAR.lon }, DEPTH, MAG);
    expect(area[FAR.code].dist).toBe(shaking.hypocentralKm);
  });

  test("level is the fork's display index, and never an MMI", () => {
    const area = areaFromTowns([NEAR, FAR], EPI.lat, EPI.lon, DEPTH, MAG);
    const shaking = estimateShaking(EPI, { lat: FAR.lat, lon: FAR.lon }, DEPTH, MAG);
    // The correspondence lives in `vrem/intensity.ts`; this asserts the field
    // routes through it rather than shipping an MMI into a 0..9 slot.
    expect(area[FAR.code].level).toBe(displayIndexForMmi(shaking.mmi));
    for (const { level } of Object.values(area)) {
      expect(Number.isInteger(level)).toBe(true);
      expect(level).toBeGreaterThanOrEqual(0);
      expect(level).toBeLessThanOrEqual(9);
    }
  });

  test("an empty grid is empty, not an error", () => {
    expect(areaFromTowns([], EPI.lat, EPI.lon, DEPTH, MAG)).toEqual({});
  });
});

describe("a report we cannot evaluate fails instead of painting", () => {
  test("non-finite inputs throw, rather than colouring a plausible map", () => {
    expect(() => areaFromTowns([NEAR], Number.NaN, EPI.lon, DEPTH, MAG)).toThrow(/non-finite/);
    expect(() => areaFromTowns([NEAR], EPI.lat, EPI.lon, Number.NaN, MAG)).toThrow(/non-finite/);
    expect(() => areaFromTowns([NEAR], EPI.lat, EPI.lon, DEPTH, Number.POSITIVE_INFINITY)).toThrow(
      /non-finite/,
    );
  });
});

describe("the near-field guard belongs to the physics module", () => {
  test("a point on the hypocentre reads not-felt, not a division by zero", () => {
    // depth 0 and a centroid on the epicentre: hypocentralKm is exactly 0,
    // which `estimateShaking` refuses to evaluate. The field must carry that
    // refusal through as "nothing felt" rather than as a NaN level.
    const area = areaFromTowns([NEAR], EPI.lat, EPI.lon, 0, MAG);
    expect(area[NEAR.code].dist).toBe(0);
    expect(area[NEAR.code].level).toBe(0);
  });

  test("a non-positive magnitude is a bad reading, not a weak earthquake", () => {
    const area = areaFromTowns([NEAR, FAR], EPI.lat, EPI.lon, DEPTH, 0);
    expect(Object.values(area).every((t) => t.level === 0)).toBe(true);
  });
});

describe("N18's caveat leaves attached to the numbers", () => {
  test("the provenance names the model and admits it is partial", () => {
    expect(AREA_PROVENANCE.kind).toBe("model");
    expect(AREA_PROVENANCE.ref).toBe(GROUND_MOTION_MODEL_REF);
    expect(AREA_PROVENANCE.partial).toBe(true);
  });

  test("the uncalibrated domains are stated, not summarised", () => {
    // "partially calibrated" with no location is a disclaimer; the three
    // domains are the statement. The PGA branch is the one that is easy to
    // forget, because the fit that exists is PGV-only.
    expect(AREA_PROVENANCE.calibrated).toContain("PGV");
    expect(AREA_PROVENANCE.uncalibrated.length).toBeGreaterThanOrEqual(3);
    expect(AREA_PROVENANCE.uncalibrated.join(" ")).toContain("PGA");
    expect(AREA_PROVENANCE.uncalibrated.join(" ")).toContain("30 km");
  });

  test("the wrapper returns the provenance beside the area, never without it", async () => {
    const grid: GridSource = async () => [NEAR, FAR];
    const estimate = await vremAreaIntensity(EPI.lat, EPI.lon, DEPTH, MAG, grid);
    expect(estimate.provenance).toBe(AREA_PROVENANCE);
    expect(Object.keys(estimate.area).map(Number).sort((a, b) => a - b)).toEqual([101, 102]);
    expect(estimate.area[NEAR.code].level).toBeGreaterThan(estimate.area[FAR.code].level);
  });
});

describe("the grid is flattened from whatever the region table decoded", () => {
  test("it reads the codes and coordinates, not the names", () => {
    const region: Region = {
      "Distrito Capital": { Caracas: { code: 9001, lat: 10.5, lon: -66.9 } },
      Sucre: { Cumaná: { code: 9002, lat: 10.46, lon: -64.17 } },
    };
    expect(gridOf(region)).toEqual([
      { code: 9001, lat: 10.5, lon: -66.9 },
      { code: 9002, lat: 10.46, lon: -64.17 },
    ]);
  });

  test("an undecoded table flattens to nothing, not to a throw", () => {
    expect(gridOf({})).toEqual([]);
  });
});

describe("the model ref is one string in two places", () => {
  // It is data, not code, so a drift is not a compile error. `physics/shaking.ts`
  // names it in prose and this module declares it — both are read and compared,
  // the way `test_code_lockstep` pins the D6 vocabulary. (The third leg was the
  // scratch web client, removed with it in 04b203a; when the TREM-Lite fork
  // grows its own consumer of this constant, its leg comes back here.)
  const ROOT = join(import.meta.dir, "..", "..", "..", "..", "..");

  test("physics/shaking.ts documents it", () => {
    const source = readFileSync(join(ROOT, "physics", "shaking.ts"), "utf8");
    expect(source).toContain(GROUND_MOTION_MODEL_REF);
  });

  test("src/vrem/area.ts declares the same value", () => {
    const source = readFileSync(join(import.meta.dir, "..", "src", "vrem", "area.ts"), "utf8");
    const declared = source.match(/export const GROUND_MOTION_MODEL_REF = "([^"]+)"/);
    expect(declared?.[1]).toBe(GROUND_MOTION_MODEL_REF);
  });
});
