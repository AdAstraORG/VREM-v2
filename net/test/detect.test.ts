/** Detection publish tests — the Phase-2 exit proof.
 *
 * ROADMAP Phase 2's exit is "a locally-detected event, not just a relayed
 * official one". This file proves the whole chain with ONE end-to-end
 * assertion, from the committed daemon frame (node/fixtures/daemon-frame.json
 * — the bytes the daemon actually POSTs, schema-validated by the gate's
 * schema suite) to the first-class `detection` record on /stream:
 *
 *   daemon frame → NodeIngest (ingest+convert) → detect.ts (publish gate)
 *                → the SSE envelope the NET writes
 *
 * Determinism is a requirement, not a style: every clock is injected
 * (`now`), so the proof does not depend on when it runs. The one value the
 * test cannot pin is `record_id` (crypto.randomUUID inside node.ts); the
 * replay test strips exactly that field and demands the rest identical.
 *
 * The flip side is asserted with equal weight: the detection record cannot
 * ground an alert (role `verify`, mayTrigger untouched), and the publish gate
 * refuses anything that lost its stamps on the way. A local detection that
 * could masquerade as an authority record would be the one failure worse than
 * no detection at all. */

// mayTrigger lives in ../src/index.ts, whose module scope boots the whole NET.
// Port 0 asks the OS for a free port, so the suite cannot collide with
// anything already listening (same reasoning as node.test.ts, same guard).
process.env["VREM_NET_PORT"] ??= "0";

import { describe, expect, it } from "bun:test";
import { join } from "node:path";

import { detectionEvent, DETECTION_EVENT_TYPE, isDetectionRecord, validateDetectionRecord } from "../src/detect.ts";
import { NodeIngest } from "../src/node.ts";
import { mayTrigger } from "../src/index.ts";
import { Geography } from "../src/geo.ts";
import { loadConfig } from "../src/registry.ts";
import { sha256Hex } from "../src/node.ts";
import type { AlertRecord, NodeDescriptor, StreamEvent } from "../src/types.ts";

const cfg = await loadConfig();
const geo = await Geography.load(cfg.region);

/** 2 s after the fixture's window end: a live frame arriving just after the
 * node posted it — inside the 120 s skew bound, and a FIXED instant. */
const NOW = Date.parse("2026-10-13T23:00:02Z");

const FIXTURE_PATH = join(import.meta.dir, "..", "..", "node", "fixtures", "daemon-frame.json");
const FIXTURE = (await Bun.file(FIXTURE_PATH).json()) as Record<string, unknown>;

/** The fixture's node, registered — an `observed`, `verify` node, exactly what
 * a freshly-registered volunteer is. Nothing here grants it authority. */
function registryEntry(): NodeDescriptor {
  return {
    node_id: "vrem-ve-test01",
    token_sha256: sha256Hex("secret-token"),
    trust: "observed",
    role: "verify",
    latitude: 8.5936,
    longitude: -71.1473,
    registered_at_utc: "2026-10-01T00:00:00Z",
  };
}

type Row = { record: AlertRecord; ageSuppressed: boolean };

function ingestFixture(frame: unknown = FIXTURE, at = NOW) {
  const rows: Row[] = [];
  const nodes = new NodeIngest([registryEntry()], {
    geo,
    onRecords: (r) => rows.push(...r),
  });
  const body = JSON.stringify(frame);
  const out = nodes.ingest(body.length, JSON.parse(body), "secret-token", at);
  return { out, rows, nodes };
}

// --- 1. the exit proof ----------------------------------------------------------

describe("the Phase-2 exit: a locally-detected event travels", () => {
  it("carries the daemon's onsite trigger from its committed frame to the SSE stream", () => {
    const { out, rows } = ingestFixture();

    // Ingest accepted the daemon's frame and converted its one detection.
    expect(out.status).toBe(200);
    expect(out.duplicate).toBeFalsy();
    expect(out.detections_converted).toBe(1);
    expect(rows.length).toBe(1);

    // The record is O1's own kind — the slot the schema reserved for Phase 2 —
    // carrying the picker's numbers and nothing invented.
    const rec = rows[0]!.record;
    expect(rec.kind).toBe("community-detection");
    expect(rec.status).toBe("provisional");
    expect(rec.event.origin_time_utc).toBe("2026-10-13T23:00:00.000Z");
    expect(rec.event.location).toMatchObject({ latitude: 8.5936, longitude: -71.1473, depth_km: 10, depth_constrained: true });
    expect(rec.event.magnitude).toMatchObject({
      value: 4.2,
      type: "tau-c",
      uncalibrated: true,
      provenance: { kind: "model", model_ref: "wu-kanamori-single-station@1", calibrated: false, age_ms: 2000 },
    });

    // Provenance: the detection traces to its node, and arrival is the NET's
    // clock — the literal fixture-adjacent instant, not a stamp from run time.
    expect(rec.sources[0]).toMatchObject({
      source_id: "node:vrem-ve-test01",
      source_event_id: "vrem-ve-test01-1791932400000",
      retrieved_at_utc: "2026-10-13T23:00:02.000Z",
      role: "verify",
      freshness: "live",
    });
    expect(rec.derived.node).toMatchObject({ node_id: "vrem-ve-test01", trust: "observed", delivery: "live", clock_offset_estimate_ms: -2000, clock_verdict: "ok" });
    expect(rec.derived.node_magnitude).toMatchObject({ value: 4.2 });

    // Publish: the first-class frame, carrying the same record.
    const evt = detectionEvent(rec, { origin: "node", age_suppressed: rows[0]!.ageSuppressed });
    expect(evt).not.toBeNull();
    expect(DETECTION_EVENT_TYPE).toBe("detection");
    expect(evt!.type).toBe("detection");
    expect(evt!.data).toBe(rec);
    expect(evt!.meta).toEqual({ origin: "node", age_suppressed: false });
    // And it IS a stream frame: the envelope type accepts it, so the one
    // shared writer in index.ts sends it like any other event.
    const asStream: StreamEvent = evt!;
    expect(asStream.type).toBe("detection");
  });

  it("replays deterministically — the same frame at the same NET clock yields the same record", () => {
    const a = ingestFixture();
    const b = ingestFixture();
    expect(a.out.status).toBe(200);
    expect(b.out.status).toBe(200);
    const strip = (r: AlertRecord) => {
      const { record_id, ...rest } = r;
      return rest;
    };
    expect(strip(b.rows[0]!.record)).toEqual(strip(a.rows[0]!.record));
  });

  it("stamps arrival with the NET's clock, never the node's claims", () => {
    // The fixture's sent_at_utc is 23:00:01Z and its window ends 23:00:00Z;
    // the NET arrives at NOW. Only the NET's clock may appear as arrival.
    const { rows } = ingestFixture();
    const rec = rows[0]!.record;
    expect(rec.sources[0]!.retrieved_at_utc).toBe(new Date(NOW).toISOString());
    expect(rec.issued_at_utc).toBe(new Date(NOW).toISOString());
  });
});

// --- 2. the honesty proof: a local detection is not an alert --------------------

describe("a locally-detected event cannot ground an alert", () => {
  it("a verify-role node's detection fails mayTrigger even with every source live", () => {
    const { rows } = ingestFixture();
    const rec = rows[0]!.record;
    // The role comes from the REGISTRY (verify), never from the payload; this
    // is the same gate index.ts applies unchanged.
    expect(rec.sources[0]!.role).toBe("verify");
    expect(mayTrigger(rec, () => true)).toBe(false);
  });
});

// --- 3. the publish gate ---------------------------------------------------------

describe("the publish gate refuses a detection that lost its stamps", () => {
  it("accepts the real record", () => {
    const { rows } = ingestFixture();
    expect(validateDetectionRecord(rows[0]!.record)).toEqual({ ok: true });
  });

  it("refuses a record that is not a detection", () => {
    const { rows } = ingestFixture();
    const rec = { ...rows[0]!.record, kind: "authoritative-event" as const };
    expect(isDetectionRecord(rec)).toBe(false);
    expect(validateDetectionRecord(rec)).toMatchObject({ ok: false, reason: "not-a-detection" });
    expect(detectionEvent(rec, { origin: "node", age_suppressed: false })).toBeNull();
  });

  it("refuses a record whose magnitude stopped stating uncalibrated (D5)", () => {
    const { rows } = ingestFixture();
    const rec = rows[0]!.record;
    delete (rec.event.magnitude as Partial<AlertRecord["event"]["magnitude"]>).uncalibrated;
    expect(validateDetectionRecord(rec)).toMatchObject({ ok: false, reason: "calibration-not-stated" });
    expect(detectionEvent(rec, { origin: "node", age_suppressed: false })).toBeNull();
  });

  it("refuses a magnitude dressed as an authority value instead of a model output", () => {
    const { rows } = ingestFixture();
    const rec = rows[0]!.record;
    rec.event.magnitude.provenance = { kind: "source", source_ref: "usgs" };
    expect(validateDetectionRecord(rec)).toMatchObject({ ok: false, reason: "magnitude-not-model-stamped" });
    expect(detectionEvent(rec, { origin: "node", age_suppressed: false })).toBeNull();
  });

  it("refuses a detection with no node behind it", () => {
    const { rows } = ingestFixture();
    const rec = rows[0]!.record;
    rec.sources = [{ ...rec.sources[0]!, source_id: "usgs:nc7334671" }];
    expect(validateDetectionRecord(rec)).toMatchObject({ ok: false, reason: "no-node-source" });
  });
});

// --- 4. backfill is history, never a trigger ------------------------------------

describe("a backfilled detection publishes tagged as history", () => {
  it("rides age_suppressed: true so no consumer warns the present from it", () => {
    const backfill = structuredClone(FIXTURE) as Record<string, unknown>;
    const end = NOW - 91 * 60_000; // 91 minutes old: inside the 24 h retention bound
    backfill["delivery"] = "backfill";
    backfill["window"] = {
      start_utc: new Date(end - 2000).toISOString(),
      end_utc: new Date(end).toISOString(),
    };
    const { out, rows } = ingestFixture(backfill);
    expect(out.status).toBe(200);
    expect(out.detections_converted).toBe(1);
    expect(rows[0]!.record.derived.node).toMatchObject({ delivery: "backfill" });
    const evt = detectionEvent(rows[0]!.record, { origin: "node", age_suppressed: rows[0]!.ageSuppressed });
    expect(evt!.meta).toEqual({ origin: "node", age_suppressed: true });
  });
});

// --- 5. the schema stays the normative contract ----------------------------------

describe("detection-frame.schema.json is derived, not invented", () => {
  it("is node-frame's $defs/detection verbatim, addressable standalone", async () => {
    const det = await Bun.file(join(import.meta.dir, "..", "..", "schemas", "detection-frame.schema.json")).json();
    const frame = await Bun.file(join(import.meta.dir, "..", "..", "schemas", "node-frame.schema.json")).json();
    expect(det.additionalProperties).toBe(false);
    expect(det.properties).toEqual(frame.$defs.detection.properties);
    expect(det.required).toEqual(frame.$defs.detection.required);
  });

  it("$refs the real provenance schema by its real $id", async () => {
    const det = await Bun.file(join(import.meta.dir, "..", "..", "schemas", "detection-frame.schema.json")).json();
    const prov = await Bun.file(join(import.meta.dir, "..", "..", "schemas", "provenance.schema.json")).json();
    expect(det.properties.provenance.$ref).toBe(prov.$id);
    expect(det.properties.magnitude.properties.provenance.$ref).toBe(prov.$id);
  });

  it("the committed daemon payload is schema-true", async () => {
    const det = await Bun.file(join(import.meta.dir, "..", "..", "schemas", "detection-frame.schema.json")).json();
    const d = (FIXTURE["detections"] as Record<string, unknown>[])[0]!;
    for (const k of Object.keys(d)) expect(Object.keys(det.properties), `unknown property ${k}`).toContain(k);
    for (const k of det.required as string[]) expect(d, `missing required ${k}`).toHaveProperty(k);
    expect(det.properties.method.enum).toContain(d["method"]);
    expect(det.properties.classification.enum).toContain(d["classification"]);
    const mag = d["magnitude"] as Record<string, unknown>;
    expect(det.properties.magnitude.required as string[]).toEqual(expect.arrayContaining(Object.keys(mag)));
  });
});
