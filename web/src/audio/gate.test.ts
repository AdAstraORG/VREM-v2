/** Tests for the speak-gate and the S-arrival math (`gate.ts`).
 *
 *  The gate is the safety predicate of the voice lane: it decides which
 *  events may interrupt a room. These tests pin it to `predictAt` — the SAME
 *  predicted intensity the detail panel and the felt-area layer read — so the
 *  voice can never disagree with the screen about what matters.
 */

import { describe, expect, it } from "bun:test";

import { waveTimeByDistance } from "../../../physics/countdown";
import { greatCircleKm } from "../../../physics/shaking";
import { SPEAK_WINDOW_S, gateRecord, sArrivalS } from "./gate";
import { predictAt } from "../model";
import type { AlertRecord, Point } from "../types";

const CARACAS = { latitude: 10.48304, longitude: -66.88477 } as const;
const MADRID = { latitude: 40.4168, longitude: -3.7038 } as const;
const EPI = { latitude: 10.73, longitude: -66.6 } as const; // ~41 km SE of Caracas

function record(over: {
  mag?: number;
  depth?: number;
  status?: AlertRecord["status"];
  originTimeUtc?: string;
  id?: string;
} = {}): AlertRecord {
  const ageS = over.status === "cancelled" ? 90 : 5;
  return {
    schema_version: 3,
    record_id: over.id ?? (over.status === "cancelled" ? "cancelled-1" : "rec-1"),
    kind: "authoritative-event",
    status: over.status ?? "confirmed",
    event: {
      origin_time_utc:
        over.originTimeUtc ?? new Date(Date.now() - ageS * 1000).toISOString(),
      location: {
        latitude: EPI.latitude,
        longitude: EPI.longitude,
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

describe("gate — relevance is the tier at the listener's own point", () => {
  it("speaks for a strong event felt at the point", () => {
    const v = gateRecord(record({ mag: 6.0 }), CARACAS);
    expect(v.speak).toBe(true);
    expect(v.reason).toBe("relevant");
    expect(v.tier).toBe("alert");
  });

  it("speaks for the soft tier too — MMI IV is worth a countdown", () => {
    const v = gateRecord(record({ mag: 5.5 }), CARACAS);
    expect(v.speak).toBe(true);
    expect(v.tier).toBe("soft");
  });

  it("stays silent below the threshold (MMI < IV)", () => {
    const v = gateRecord(record({ mag: 5.0, depth: 30 }), CARACAS);
    expect(v.speak).toBe(false);
    expect(v.reason).toBe("below-threshold");
    expect(v.tier).toBe(null);
  });

  it("stays silent for an event the point cannot feel", () => {
    const v = gateRecord(record({ mag: 6.5 }), MADRID);
    expect(v.speak).toBe(false);
    expect(v.reason).toBe("below-threshold");
  });

  it("refuses to guess without a point", () => {
    const v = gateRecord(record({ mag: 7.2 }), null);
    expect(v.speak).toBe(false);
    expect(v.reason).toBe("no-point");
  });

  it("refuses a cancelled record — a withdrawal, not an event", () => {
    const v = gateRecord(record({ status: "cancelled" }), CARACAS);
    expect(v.speak).toBe(false);
    expect(v.reason).toBe("cancelled");
  });

  it("refuses what the model declines to predict (no magnitude)", () => {
    const v = gateRecord(record({ mag: 0 }), CARACAS);
    expect(v.speak).toBe(false);
    expect(v.reason).toBe("no-eta");
  });

  it("never disagrees with predictAt across a spread of events", () => {
    for (const mag of [3.0, 4.0, 4.5, 5.0, 5.5, 6.0, 6.5, 7.5]) {
      for (const point of [CARACAS, MADRID]) {
        const rec = record({ mag });
        const pred = predictAt(rec, point);
        const v = gateRecord(rec, point);
        if (!pred) {
          expect(v.speak).toBe(false);
        } else {
          expect(v.speak).toBe(pred.tier !== "none");
          if (pred.tier !== "none") expect(v.tier).toBe(pred.tier);
        }
      }
    }
  });
});

describe("gate — the S arrival comes from the shared travel-time table", () => {
  it("is origin time plus the iasp91 S travel time, nothing else", () => {
    const rec = record({ mag: 6.0 });
    const originS = Date.parse(rec.event.origin_time_utc) / 1000;
    const distKm = greatCircleKm(EPI.latitude, EPI.longitude, CARACAS.latitude, CARACAS.longitude);
    const travelS = waveTimeByDistance(rec.event.location.depth_km, distKm, "S");
    const arrival = sArrivalS(rec, CARACAS);
    expect(arrival).not.toBe(null);
    expect(arrival! - (originS + travelS)).toBeLessThan(0.01);
  });

  it("is null on an unreadable origin time, never guessed", () => {
    const rec = record({ mag: 6.0, originTimeUtc: "not-a-date" });
    expect(sArrivalS(rec, CARACAS)).toBe(null);
  });

  it("the speak window is the reference countdown's 90 s", () => {
    expect(SPEAK_WINDOW_S).toBe(90);
  });
});
