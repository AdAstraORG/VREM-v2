/** Felt-report tests — docs/felt-reports.md, enforced.
 *
 *  The proofs the contract rests on, as named tests:
 *    - the precise location NEVER survives: coarsening is a data-flow
 *      property, and the test reads the accepted view and the stream frame
 *      looking for the reporter's coordinates (§3);
 *    - a retried nonce is a duplicate SUCCESS and costs no rate-limit token,
 *      because dedupe runs before the limiter (§4.3);
 *    - the aggregate is deterministic: identical inputs, identical bytes,
 *      with `now` as a parameter (§5);
 *    - the schema's band enum and the code's FELT_BANDS cannot drift apart
 *      (the schema is normative; this is the pin).
 */

import { describe, expect, it } from "bun:test";
import { join } from "node:path";

import { greatCircleKm, Geography } from "../src/geo.ts";
import {
  aggregateFelt,
  FELT_BANDS,
  FELT_BAND_MMI,
  FELT_HALF_LIFE_S,
  feltWeight,
} from "../src/felt-aggregate.ts";
import { FeltIngest, FELT_LIMITS, validateReport } from "../src/felt.ts";
import { loadConfig } from "../src/registry.ts";
import type { FeltView, RegionConfig } from "../src/types.ts";

const cfg = await loadConfig();
const geo = await Geography.load(cfg.region);
const NOW = Date.parse("2026-10-13T19:00:00Z");

const felt = await FeltIngest.load({ region: cfg.region, geo });

/** Caracas' municipio centroid, read from the same table the NET uses — so
 *  the privacy test measures a real coarsening, not a guess about one. */
const table = (await Bun.file(join(import.meta.dir, "..", "..", "data", cfg.region.place_naming.municipios)).json()) as Record<string, Record<string, { lat: number; lon: number }>>;
const CARACAS = table["Distrito Capital"]["Libertador"];

function uuid(): string {
  return crypto.randomUUID();
}

function report(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema_version: 1,
    nonce: uuid(),
    client_id: uuid(),
    felt_at_utc: new Date(NOW - 60_000).toISOString(),
    intensity: "light",
    location: { latitude: CARACAS.lat + 0.02, longitude: CARACAS.lon + 0.05 },
    ...over,
  };
}

function ingest(body: unknown, ip = "203.0.113.9", at = NOW, f = felt): ReturnType<FeltIngest["ingest"]> {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return f.ingest(new TextEncoder().encode(text).byteLength, typeof body === "string" ? JSON.parse(text) : body, ip, at);
}

const schema = (await Bun.file(join(import.meta.dir, "..", "..", "schemas", "felt-report.schema.json")).json()) as Record<string, unknown>;

// --- 0. the schema and the code cannot drift ---------------------------------

describe("schema pin", () => {


  it("carries the felt-report $id and is closed", () => {
    expect(schema["$id"]).toBe("urn:vrem:schema:felt-report:1");
    expect(schema["additionalProperties"]).toBe(false);
  });

  it("requires exactly what the NET enforces", () => {
    expect([...(schema["required"] as string[])]).toEqual([
      "schema_version",
      "nonce",
      "client_id",
      "felt_at_utc",
      "intensity",
    ]);
  });

  it("the intensity enum is FELT_BANDS, in order", () => {
    expect((schema as { properties: { intensity: { enum: string[] } } }).properties.intensity.enum).toEqual([...FELT_BANDS]);
  });

  it("the band→MMI table is contiguous from I to XII and ordinal", () => {
    let expected = 1;
    for (const band of FELT_BANDS) {
      const [lo, hi] = FELT_BAND_MMI[band];
      expect(lo).toBe(expected);
      expect(hi).toBeGreaterThanOrEqual(lo);
      expected = hi + 1;
    }
    expect(expected).toBe(13);
  });
});

// --- 1. validation ------------------------------------------------------------

describe("validation", () => {
  it("a malformed body is refused with a reason, not a bare 400", async () => {
    const res = await felt.handlePost(new Request("http://net/felt", { method: "POST", body: "{nope" }), NOW);
    expect(res.status).toBe(400);
    const body = (await res.json()) as { reason?: string };
    expect(body.reason).toBe("malformed-report");
  });

  it("an unknown field is refused — additionalProperties:false is enforced", () => {
    const out = validateReport({ ...report(), address: "calle 1" });
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.detail).toContain("address");
  });

  it("a wrong nonce, band, comment length or location shape is refused by name", () => {
    for (const over of [
      { nonce: "not-a-uuid" },
      { intensity: "huge" },
      { comment: "x".repeat(281) },
      { location: { latitude: 10, longitude: -66, accuracy: 5 } },
      { felt_at_utc: "yesterday" },
    ]) {
      const out = validateReport(report(over));
      expect(out.ok, JSON.stringify(over)).toBe(false);
    }
  });

  it("an oversized body is 413 before it is parsed", () => {
    const out = ingest({ garbage: "x".repeat(FELT_LIMITS.maxBodyBytes + 1) });
    expect(out.status).toBe(413);
    expect(out.reason).toBe("report-too-large");
  });
});

// --- 2. acceptance, coarsening, and the privacy property ----------------------

describe("acceptance and coarsening", () => {
  it("a valid Caracas report is accepted and resolved to the municipio", () => {
    const out = ingest(report());
    expect(out.status).toBe(200);
    const place = out.report!.place!;
    expect(place.scope_class).toBe("venezuela-mainland");
    expect(place.state_code).toBe("VE-A");
    expect(place.state_name_es).toBe("Distrito Capital");
    expect(place.municipio).toBe("Libertador");
    expect(place.latitude).toBe(CARACAS.lat);
    expect(place.longitude).toBe(CARACAS.lon);
  });

  it("the precise location never survives — not in the view, not on the stream", () => {
    const input = { latitude: CARACAS.lat + 0.02, longitude: CARACAS.lon + 0.05 };
    const out = ingest(report({ location: input }));
    const view = out.report as FeltView;
    // The published point is the PUBLIC centroid, and it is not the input.
    expect(view.place!.latitude).toBe(CARACAS.lat);
    expect(view.place!.longitude).toBe(CARACAS.lon);
    expect(greatCircleKm(input.latitude, input.longitude, view.place!.latitude!, view.place!.longitude!)).toBeGreaterThan(4);
    const event = felt.feltEvent(view);
    const wire = JSON.stringify(event);
    expect(wire).not.toContain(String(input.latitude));
    expect(wire).not.toContain(String(input.longitude));
    expect(wire).not.toContain('"location"');
  });

  it("the arrival time is the NET's clock", () => {
    const out = ingest(report());
    expect(out.report!.received_at_utc).toBe(new Date(NOW).toISOString());
  });

  it("a retried nonce is a duplicate success and is stored once", () => {
    const body = report();
    const first = ingest(body);
    expect(first.status).toBe(200);
    const second = ingest(body);
    expect(second.status).toBe(200);
    expect(second.duplicate).toBe(true);
    expect(second.report).toBeUndefined();
    expect(felt.reports(NOW).filter((r) => r.nonce === (body as { nonce: string }).nonce)).toHaveLength(1);
  });

  it("a report without a location is accepted, aggregated nowhere", () => {
    const out = ingest(report({ location: undefined }));
    expect(out.status).toBe(200);
    expect(out.report!.place).toBeNull();
    const agg = aggregateFelt(felt.reports(NOW), NOW);
    expect(agg.total_reports).toBeGreaterThan(0);
  });

  it("a claim in the future is malformed, not clamped", () => {
    const out = ingest(report({ felt_at_utc: new Date(NOW + 6 * 60_000).toISOString() }));
    expect(out.status).toBe(400);
    expect(out.reason).toBe("felt-at-in-future");
  });

  it("a report older than the retention window is refused, not aged out", () => {
    const out = ingest(report({ felt_at_utc: new Date(NOW - 25 * 3_600_000).toISOString() }));
    expect(out.status).toBe(422);
    expect(out.reason).toBe("felt-too-old");
  });

  it("a location outside the bbox is refused, as a node's site is", () => {
    const out = ingest(report({ location: { latitude: 40.4168, longitude: -3.7038 } }));
    expect(out.status).toBe(422);
    expect(out.reason).toBe("outside-region");
  });

  it("inside the bbox but beyond the fallback: kept, scoped, municipio null", async () => {
    const noFallback = { ...cfg.region, place_naming: { ...cfg.region.place_naming, nearest_fallback_km: 0 } } as RegionConfig;
    const f = await FeltIngest.load({ region: noFallback, geo });
    const out = f.ingest(JSON.stringify(report()).length, report(), "203.0.113.1", NOW);
    expect(out.status).toBe(200);
    expect(out.report!.place!.municipio).toBeNull();
    expect(out.report!.place!.scope_class).toBe("venezuela-mainland");
  });
});

// --- 2.5 the aggregate over ACCEPTED views (the bucketing regression) ----------

describe("aggregating accepted views", () => {
  /** The regression this pins: FeltView.place carries the contract's §6
   *  fields and NOT the aggregation's key/state — so the aggregate endpoint
   *  must map at the boundary, or every report collapses into the first
   *  report's bucket (found live: six reports in two municipios, one circle). */
  it("two municipios stay two buckets, with their own states", async () => {
    const f = await FeltIngest.load({ region: cfg.region, geo });
    const meridaTable = table["Mérida"]["Libertador"];
    const first = f.ingest(
      JSON.stringify(report()).length,
      report({ nonce: uuid() }),
      "203.0.113.20",
      NOW,
    );
    const second = f.ingest(
      JSON.stringify(report({ location: { latitude: meridaTable.lat, longitude: meridaTable.lon } })).length,
      report({ location: { latitude: meridaTable.lat, longitude: meridaTable.lon }, nonce: uuid() }),
      "203.0.113.21",
      NOW,
    );
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    const agg = f.aggregate(NOW);
    expect(agg.total_reports).toBe(2);
    expect(agg.municipios).toHaveLength(2);
    const keys = agg.municipios.map((m) => m.key).sort();
    expect(keys).toEqual(["Distrito Capital/Libertador", "Mérida/Libertador"]);
    const merida = agg.municipios.find((m) => m.state === "Mérida");
    expect(merida?.municipio).toBe("Libertador");
    expect(merida?.latitude).toBe(meridaTable.lat);
  });

  it("the accepted view stays the contract's §6 wire shape — no aggregate plumbing leaks", () => {
    const out = ingest(report());
    const place = out.report!.place! as unknown as Record<string, unknown>;
    expect(Object.keys(place).sort()).toEqual([
      "latitude",
      "longitude",
      "municipio",
      "nearest_km",
      "scope_class",
      "state_code",
      "state_name_es",
    ]);
  });
});
// --- 3. rate limits ------------------------------------------------------------

describe("rate limits", () => {
  it("a client gets its burst, then 429 with a retry-after", () => {
    const f = new Promise<FeltIngest>((resolve) => resolve(felt));
    void f;
    const cid = uuid();
    for (let i = 0; i < FELT_LIMITS.clientBurst; i += 1) {
      const out = ingest(report({ client_id: cid, nonce: uuid() }));
      expect(out.status).toBe(200);
    }
    const refused = ingest(report({ client_id: cid }));
    expect(refused.status).toBe(429);
    expect(refused.reason).toBe("rate-limited");
    expect(refused.retry_after_s).toBe(300);
  });

  it("the IP bucket is independent of client ids", async () => {
    const f = await FeltIngest.load({ region: cfg.region, geo });
    for (let i = 0; i < FELT_LIMITS.ipBurst; i += 1) {
      const out = ingest(report(), "198.51.100.7", NOW, f);
      expect(out.status).toBe(200);
    }
    const refused = ingest(report(), "198.51.100.7", NOW, f);
    expect(refused.status).toBe(429);
    expect(refused.retry_after_s).toBe(30);
    // A different address is not punished for it.
    expect(ingest(report(), "198.51.100.8", NOW, f).status).toBe(200);
  });

  it("a duplicate costs no token, even past the burst (dedupe before the limiter)", () => {
    const f = FeltIngest.prototype; // marker only; using the shared instance below
    void f;
    const cid = uuid();
    const body = report({ client_id: cid });
    expect(ingest(body).status).toBe(200);
    for (let i = 0; i < FELT_LIMITS.clientBurst; i += 1) ingest(report({ client_id: cid, nonce: uuid() }));
    expect(ingest(body).status).toBe(200); // duplicate:true, not 429
    expect(ingest(report({ client_id: cid })).status).toBe(429); // a NEW report is limited
  });
});

// --- 4. aggregation: the method, and its determinism ---------------------------

describe("aggregation", () => {
  const H = FELT_HALF_LIFE_S * 1000;

  it("a report's weight halves exactly one half-life later", () => {
    expect(feltWeight(NOW, NOW)).toBe(1);
    expect(feltWeight(NOW - H, NOW)).toBeCloseTo(0.5, 12);
    expect(feltWeight(NOW - 2 * H, NOW)).toBeCloseTo(0.25, 12);
  });

  it("the same reports and the same now give byte-identical output", () => {
    const rows = Array.from({ length: 12 }, (_, i) => ({
      nonce: uuid(),
      intensity: (["not-felt", "weak", "light", "moderate", "strong", "severe"] as const)[i % 6],
      felt_at_utc: new Date(NOW - (i + 1) * 7 * 60_000).toISOString(),
      place: {
        key: `Estado ${i % 3}/Municipio ${i % 3}`,
        state: `Estado ${i % 3}`,
        municipio: `Municipio ${i % 3}`,
        latitude: 8 + i % 3,
        longitude: -70 + i % 3,
      },
    }));
    const a = aggregateFelt(rows, NOW);
    const b = aggregateFelt([...rows].reverse(), NOW);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  it("older-than-window reports do not participate", () => {
    const fresh = { nonce: uuid(), intensity: "light" as const, felt_at_utc: new Date(NOW - 60_000).toISOString(), place: null };
    const stale = { nonce: uuid(), intensity: "severe" as const, felt_at_utc: new Date(NOW - 7 * 3_600_000).toISOString(), place: null };
    expect(aggregateFelt([fresh, stale], NOW).total_reports).toBe(1);
    expect(aggregateFelt([fresh, stale], NOW, 86_400).total_reports).toBe(2);
  });

  it("the median is the weighted median band, conservatively", () => {
    const at = new Date(NOW - 60_000).toISOString();
    const place = { key: "S/M", state: "S", municipio: "M", latitude: 10, longitude: -66 };
    // Two light + one strong, equal weights: cumulative light = 2 ≥ 1.5 → light.
    const rows = [
      { nonce: "a", intensity: "light" as const, felt_at_utc: at, place },
      { nonce: "b", intensity: "light" as const, felt_at_utc: at, place },
      { nonce: "c", intensity: "strong" as const, felt_at_utc: at, place },
    ];
    expect(aggregateFelt(rows, NOW).municipios[0].median_band).toBe("light");
    // One not-felt + one severe: cumulative not-felt = 1 ≥ 1 → not-felt. A tie
    // resolves DOWNWARD — the aggregate must not manufacture alarm.
    const tied = [
      { nonce: "a", intensity: "not-felt" as const, felt_at_utc: at, place },
      { nonce: "b", intensity: "severe" as const, felt_at_utc: at, place },
    ];
    expect(aggregateFelt(tied, NOW).municipios[0].median_band).toBe("not-felt");
  });

  it("decay moves the median: fresh severe beats stale light", () => {
    const place = { key: "S/M", state: "S", municipio: "M", latitude: 10, longitude: -66 };
    const rows = [
      { nonce: "a", intensity: "light" as const, felt_at_utc: new Date(NOW - 6 * H).toISOString(), place },
      { nonce: "b", intensity: "severe" as const, felt_at_utc: new Date(NOW - 60_000).toISOString(), place },
    ];
    expect(aggregateFelt(rows, NOW).municipios[0].median_band).toBe("severe");
  });

  it("totals include the placeless; municipios sort by weight then key", () => {
    const at = (min: number): string => new Date(NOW - min * 60_000).toISOString();
    const mk = (key: string, nonce: string, min: number): { nonce: string; intensity: "light"; felt_at_utc: string; place: { key: string; state: string; municipio: string; latitude: number; longitude: number } } => ({
      nonce,
      intensity: "light",
      felt_at_utc: at(min),
      place: { key, state: key.split("/")[0], municipio: key.split("/")[1], latitude: 10, longitude: -66 },
    });
    const rows = [
      mk("B/b", uuid(), 10),
      mk("B/b", uuid(), 10),
      mk("A/a", uuid(), 10),
      { nonce: uuid(), intensity: "weak" as const, felt_at_utc: at(5), place: null },
    ];
    const agg = aggregateFelt(rows, NOW);
    expect(agg.total_reports).toBe(4);
    expect(agg.placed_reports).toBe(3);
    expect(agg.municipios.map((m) => m.key)).toEqual(["B/b", "A/a"]);
    expect(agg.provenance.model_ref).toBe("felt-decayed-median@1");
    expect(agg.provenance.calibrated).toBe(false);
  });
});

// --- 5. the aggregate endpoint ---------------------------------------------------

describe("GET /felt/aggregate", () => {
  it("answers with the aggregate and clamps the window", async () => {
    const res = felt.handleAggregate(new URL("http://net/felt/aggregate?window_s=10"), NOW);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { window_s: number; total_reports: number };
    expect(body.window_s).toBe(300);
    expect(body.total_reports).toBeGreaterThan(0);
  });
});
