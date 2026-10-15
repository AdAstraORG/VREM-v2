/** Tests for the wavefront + felt-area layer.
 *
 *  The numbers asserted here are physics-derived ranges, not exact iasp91
 *  values: the point is that P is ahead of S, that fronts grow with time,
 *  that the felt radius grows with magnitude — and that nothing comes out
 *  NaN on a screen people read at 3 a.m. */

import { describe, expect, it } from "bun:test";

import {
  circleRing,
  frontsGeo,
  frontRadiusKm,
  SHAKE_MMI_THRESHOLD,
  SHAKE_WINDOW_S,
  shakeRadiusKm,
} from "./fronts";
import type { AlertRecord } from "./types";

const CARACAS = { latitude: 10.48304, longitude: -66.88477 };

function record(over: {
  mag?: number;
  depth?: number;
  ageS?: number;
  status?: AlertRecord["status"];
} = {}): AlertRecord {
  const ageS = over.ageS ?? 45;
  return {
    schema_version: 3,
    record_id: over.status === "cancelled" ? "cancelled-1" : "rec-1",
    kind: "authoritative-event",
    status: over.status ?? "confirmed",
    event: {
      origin_time_utc: new Date(Date.now() - ageS * 1000).toISOString(),
      location: {
        latitude: CARACAS.latitude + 0.3,
        longitude: CARACAS.longitude + 0.3,
        depth_km: over.depth ?? 10,
        depth_constrained: false,
      },
      magnitude: {
        value: over.mag ?? 6.0,
        type: "mb",
        uncalibrated: false,
        provenance: { kind: "source", source_ref: "usgs:test" },
      },
      place: { scope_class: "venezuela-mainland", state_code: "VE-A", state_name_es: "Distrito Capital" },
    },
    sources: [
      {
        source_id: "usgs",
        source_event_id: "test-1",
        retrieved_at_utc: new Date().toISOString(),
        freshness: "live",
        role: "anchor",
      },
    ],
    derived: {},
    issued_at_utc: new Date().toISOString(),
  };
}

const NOW = Date.now();

describe("frontRadiusKm", () => {
  it("is zero at or before the origin time", () => {
    expect(frontRadiusKm(10, 0, "P")).toBe(0);
    expect(frontRadiusKm(10, -5, "S")).toBe(0);
  });

  it("grows with elapsed time and stays monotonic", () => {
    const r30 = frontRadiusKm(10, 30, "P");
    const r60 = frontRadiusKm(10, 60, "P");
    const r120 = frontRadiusKm(10, 120, "P");
    expect(r30).toBeGreaterThan(0);
    expect(r60).toBeGreaterThan(r30);
    expect(r120).toBeGreaterThan(r60);
  });

  it("keeps P ahead of S at the same elapsed time", () => {
    expect(frontRadiusKm(10, 60, "P")).toBeGreaterThan(frontRadiusKm(10, 60, "S"));
  });

  it("lands in a physically plausible band one minute out", () => {
    // iasp91 P averages ~6-8 km/s over the first minute; the table is a
    // 1-D average, so a wide band, not a point.
    const r = frontRadiusKm(10, 60, "P");
    expect(r).toBeGreaterThan(250);
    expect(r).toBeLessThan(700);
  });

  it("caps at the table edge instead of wedging the bisection", () => {
    expect(frontRadiusKm(10, 1e7, "P")).toBeGreaterThan(0);
  });
});

describe("circleRing", () => {
  it("is closed, has the requested vertex count, and stays on the radius", () => {
    const ring = circleRing(10.5, -66.9, 300, 64);
    expect(ring.length).toBe(65);
    expect(ring[0]).toEqual(ring[ring.length - 1]);
    // Haversine per vertex (the ring is geodesic; a planar approximation at
    // this latitude is off by ~9% east-west, which is the test's own error).
    for (const [lon, lat] of ring) {
      const d2r = Math.PI / 180;
      const la1 = 10.5 * d2r, lo1 = -66.9 * d2r;
      const la2 = lat * d2r, lo2 = lon * d2r;
      const h = Math.sin((la2 - la1) / 2) ** 2 +
        Math.cos(la1) * Math.cos(la2) * Math.sin((lo2 - lo1) / 2) ** 2;
      const km = 2 * 6371.008 * Math.asin(Math.min(1, Math.sqrt(h)));
      expect(Math.abs(km - 300)).toBeLessThan(3);
    }
  });
});

describe("shakeRadiusKm", () => {
  it("grows with magnitude at the same depth", () => {
    const small = shakeRadiusKm(record({ mag: 5.5, depth: 10 }), SHAKE_MMI_THRESHOLD);
    const big = shakeRadiusKm(record({ mag: 7.0, depth: 10 }), SHAKE_MMI_THRESHOLD);
    expect(small).not.toBeNull();
    expect(big).not.toBeNull();
    expect(big!).toBeGreaterThan(small!);
  });

  it("returns null when nothing is felt even at the epicentre", () => {
    expect(shakeRadiusKm(record({ mag: 2.0, depth: 10 }), SHAKE_MMI_THRESHOLD)).toBeNull();
  });

  it("respects the calibrated near-field taper (factor 1 below 30 km hypo)", () => {
    // A shallow M7 just outside Caracas: the calibrated factor is 1.0 at this
    // distance, so this must still predict strong near-field shaking.
    const r = shakeRadiusKm(record({ mag: 7.0, depth: 10 }), SHAKE_MMI_THRESHOLD);
    expect(r).not.toBeNull();
    expect(r!).toBeGreaterThan(30);
  });
});

describe("frontsGeo", () => {
  it("draws P, S and the felt area for a fresh event", () => {
    const geo = frontsGeo([record({ mag: 6.5, ageS: 45 })], NOW);
    const kinds = geo.features.map((f) => f.properties.kind).sort();
    expect(kinds).toContain("p");
    expect(kinds).toContain("s");
    expect(kinds).toContain("shake");
  });

  it("keeps the felt area but drops the rings once the waves have passed", () => {
    const geo = frontsGeo([record({ mag: 6.5, ageS: 600 })], NOW);
    const kinds = geo.features.map((f) => f.properties.kind);
    expect(kinds).not.toContain("p");
    expect(kinds).not.toContain("s");
    expect(kinds).toContain("shake");
  });

  it("drops everything past the felt-area shelf", () => {
    const geo = frontsGeo([record({ mag: 6.5, ageS: SHAKE_WINDOW_S + 60 })], NOW);
    expect(geo.features.length).toBe(0);
  });

  it("never draws rings for a cancelled record", () => {
    const geo = frontsGeo([record({ mag: 6.5, ageS: 45, status: "cancelled" })], NOW);
    expect(geo.features.length).toBe(0);
  });
});
