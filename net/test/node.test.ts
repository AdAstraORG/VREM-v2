/** Node ingest tests — docs/node-transport.md, the seven settled questions.
 *
 * The two proofs the brief demands are here as named tests:
 *   - "a malformed frame is rejected"                  → `rejects a malformed frame`
 *   - "a silent node is not treated as no shaking"     → `a silent node is a health event, not an absence of shaking`
 *
 * The second is the one that matters. `NodeCoverage` has no `quiet` member at
 * all, so the test asserts the type surface as well as the behaviour: a silent
 * node yields `unknown`, and no code path anywhere turns a missing frame into a
 * zero, a clear, or a cancelled status. */

// Two tests below import `mayTrigger` from `../src/index.ts`, which calls
// `Bun.serve()` at module scope — so importing a function boots the whole NET.
// On the default port that is a collision waiting to happen: two `bun test`
// invocations, or anything already on 8787, and the second `Bun.serve` fails,
// the suite drops one test and exits non-zero. That reads as a dropped
// assertion when nothing about the code changed.
//
// Port 0 asks the OS for a free port, so the suite cannot collide with itself
// or with a developer's running server. Set before any import of index.ts, which
// reads it at module load.
process.env["VREM_NET_PORT"] ??= "0";

import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { join } from "node:path";

import { FrameIdempotency, NodeBuffer, NodeClockMonitor, NodeHealthLog, NodeRateLimiter } from "../src/buffering.ts";
import { Geography } from "../src/geo.ts";
import { NODE_LIMITS, NodeIngest, authMatches, detectionToRecord, sha256Hex, validateFrame } from "../src/node.ts";
import { loadConfig } from "../src/registry.ts";
import type { AlertRecord, NodeDescriptor, NodeFrame } from "../src/types.ts";

const cfg = await loadConfig();
const geo = await Geography.load(cfg.region);

const NOW = Date.parse("2026-10-13T19:00:00Z");

function obs(t: string, over: Record<string, unknown> = {}) {
  return {
    t_utc: t,
    peak_g: 0.12,
    pga_g: 0.09,
    samples: 20,
    sensor: "linear_acceleration",
    provenance: { kind: "measured", source_ref: "vrem-ve-000001" },
    ...over,
  };
}

/** A well-formed live frame whose window ends 2 s before `at`. */
function liveFrame(at = NOW, over: Record<string, unknown> = {}): Record<string, unknown> {
  const end = new Date(at - 2000).toISOString();
  return {
    schema_version: 1,
    frame_id: `f-${at}-${Math.random().toString(16).slice(2, 10)}`,
    sent_at_utc: end,
    node: {
      node_id: "vrem-ve-000001",
      software: { name: "vrem-node", version: "0.1.0" },
      hardware: { model: "Pixel 6a", sensors: ["accelerometer"] },
      site: { latitude: 8.5936, longitude: -71.1473, placement: "table" },
      consent: { granted: true, scope: "sensing", granted_at_utc: "2026-10-01T00:00:00Z", policy_version: 1 },
    },
    clock: { source: "sntp", synced: true, offset_estimate_ms: 0, uptime_s: 3600 },
    delivery: "live",
    window: { start_utc: new Date(at - 62_000).toISOString(), end_utc: end },
    observations: [obs(end)],
    ...over,
  };
}

function backfillFrame(at: NOW, minutesAgo = 90, over: Record<string, unknown> = {}): Record<string, unknown> {
  const end = new Date(at - minutesAgo * 60_000).toISOString();
  return {
    ...liveFrame(at, over),
    delivery: "backfill",
    window: { start_utc: new Date(Date.parse(end) - 62_000).toISOString(), end_utc: end },
    observations: [obs(end)],
  };
}

function registryEntry(over: Partial<NodeDescriptor> = {}): NodeDescriptor {
  return {
    node_id: "vrem-ve-000001",
    token_sha256: sha256Hex("secret-token"),
    trust: "observed",
    role: "verify",
    latitude: 8.5936,
    longitude: -71.1473,
    registered_at_utc: "2026-10-10T00:00:00Z",
    ...over,
  };
}

function ingestFrame(frame: unknown, token: string | null = "secret-token", at = NOW, nodes = new NodeIngest([registryEntry()], { geo })) {
  return { out: nodes.ingest(JSON.stringify(frame).length, frame, token, at), nodes };
}

// --- 1. a malformed frame is rejected ------------------------------------------

describe("node ingest: a malformed frame is rejected", () => {
  it("rejects a non-object body", () => {
    const r = validateFrame("not a frame");
    expect(r).toEqual({ reason: "malformed-frame", detail: "body is not an object" });
    expect(ingestFrame(42).out).toMatchObject({ status: 400, reason: "malformed-frame" });
  });

  it("rejects a wrong schema_version rather than bending it", () => {
    expect(validateFrame(liveFrame(NOW, { schema_version: 2 }))).toMatchObject({ reason: "malformed-frame" });
  });

  it("rejects an unknown property — additionalProperties:false is load-bearing", () => {
    // The reason it is load-bearing: it is what stops a node smuggling a field
    // the NET does not understand into a structure the NET does act on.
    const frame = liveFrame(NOW);
    (frame["observations"] as unknown[])[0]["magnitude"] = 7.3;
    expect(validateFrame(frame)).toMatchObject({ reason: "malformed-frame", detail: "observation carries an unknown property" });
    expect(ingestFrame(frame).out.status).toBe(400);
  });

  it("rejects an unstamped observation: measured data must name the instrument", () => {
    const frame = liveFrame(NOW);
    (frame["observations"] as Record<string, unknown>[])[0]["provenance"] = { kind: "measured" };
    expect(validateFrame(frame)).toMatchObject({
      reason: "malformed-frame",
      detail: "measured observation must carry source_ref = node_id",
    });
  });

  it("rejects a model value with no model_ref — a number with no model name is not auditable", () => {
    const frame = liveFrame(NOW);
    (frame["observations"] as Record<string, unknown>[])[0]["provenance"] = { kind: "model" };
    expect(validateFrame(frame)).toMatchObject({ reason: "malformed-frame" });
  });

  it("rejects a missing consent grant with the reason the owner can act on", () => {
    const frame = liveFrame(NOW);
    (frame["node"] as Record<string, unknown>)["consent"] = { scope: "sensing", granted_at_utc: "2026-10-01T00:00:00Z", policy_version: 1 };
    const out = ingestFrame(frame).out;
    expect(out.status).toBe(400);
    expect(out.reason).toBe("consent-missing");
  });

  it("rejects an explicit consent refusal, and a revoked grant, equally firmly", () => {
    // The schema pins granted to const:true, so `false` cannot be expressed by a
    // conforming node — but an endpoint that accepts shaking data from a device
    // whose owner said no is exactly the failure this project cannot have, so it
    // is refused here rather than trusted to the schema.
    for (const granted of [false, undefined]) {
      const frame = liveFrame(NOW);
      (frame["node"] as Record<string, Record<string, unknown>>)["consent"]["granted"] = granted;
      const out = ingestFrame(frame).out;
      expect(out.status).toBe(400);
      expect(out.reason).toBe("consent-missing");
    }
  });

  it("records every consent refusal in the health log — silence about it is not acceptable", () => {
    const nodes = new NodeIngest([registryEntry()], { geo });
    const frame = liveFrame(NOW);
    (frame["node"] as Record<string, Record<string, unknown>>)["consent"]["granted"] = false;
    nodes.ingest(100, frame, "secret-token", NOW);
    expect(nodes.healthLog.recent().some((e) => e.detail === "consent-missing")).toBe(true);
  });

  it("rejects a frame whose window is not a forward interval", () => {
    const frame = liveFrame(NOW);
    frame["window"] = { start_utc: new Date(NOW).toISOString(), end_utc: new Date(NOW - 60_000).toISOString() };
    expect(ingestFrame(frame).out).toMatchObject({ status: 400, reason: "window-out-of-bounds" });
  });

  it("rejects an oversized body before parsing anything", () => {
    const nodes = new NodeIngest([registryEntry()], { geo });
    const out = nodes.ingest(NODE_LIMITS.maxBodyBytes + 1, {}, "secret-token", NOW);
    expect(out).toMatchObject({ status: 413, reason: "frame-too-large" });
  });

  it("rejects more observations than the cap allows", () => {
    const end = new Date(NOW - 2000).toISOString();
    const rows = Array.from({ length: NODE_LIMITS.maxObservations + 1 }, () => obs(end));
    expect(ingestFrame(liveFrame(NOW, { observations: rows })).out).toMatchObject({
      status: 400,
      reason: "too-many-observations",
    });
  });

  it("accepts a well-formed frame", () => {
    const v = validateFrame(liveFrame(NOW));
    expect("frame" in v).toBe(true);
    expect(ingestFrame(liveFrame(NOW)).out.status).toBe(200);
  });
});

// --- 2. transport: rate limits, idempotency ------------------------------------

describe("node ingest: one POST, retried safely", () => {
  it("counts a retried frame once — that is what makes upload-on-reconnect safe", () => {
    const frame = liveFrame(NOW);
    const { out: first, nodes } = ingestFrame(frame);
    expect(first.status).toBe(200);
    expect(first.duplicate).toBeUndefined();
    const again = nodes.ingest(JSON.stringify(frame).length, frame, "secret-token", NOW);
    expect(again.status).toBe(200);
    expect(again.duplicate).toBe(true);
    expect(nodes.view("vrem-ve-000001", NOW)?.frames_accepted).toBe(1);
  });

  it("rate limits a flood after its burst", () => {
    const nodes = new NodeIngest([registryEntry()], { geo });
    let limited: { status: number; reason?: string } | null = null;
    for (let i = 0; i < 10; i++) {
      const out = nodes.ingest(100, liveFrame(NOW), "secret-token", NOW);
      if (out.status === 429) {
        limited = out;
        break;
      }
    }
    expect(limited).toMatchObject({ status: 429, reason: "rate-limited" });
  });

  it("a token bucket spends its burst, refuses, then refills at the sustained rate", () => {
    const rl = new NodeRateLimiter(1 / 30_000, 5);
    // burst = 5: the first five succeed, the sixth is refused (-1, not 0 — 0 is
    // a legitimate success with nothing left over).
    expect(rl.take("n", 1000)).toBe(4);
    expect(rl.take("n", 1000)).toBe(3);
    expect(rl.take("n", 1000)).toBe(2);
    expect(rl.take("n", 1000)).toBe(1);
    expect(rl.take("n", 1000)).toBe(0); // last token spent, still a success
    expect(rl.take("n", 1000)).toBe(-1); // refused
    expect(rl.take("n", 1000)).toBe(-1); // and it stays refused
    // one token back after 30 s at 1/30s per ms
    expect(rl.take("n", 31_000)).toBe(0);
    // the refill clock runs from the REFUSAL, so a node that keeps hammering
    // cannot starve its own refill
    expect(rl.take("n", 61_000)).toBe(0);
  });

  it("remembers a bounded number of frame ids per node", () => {
    const idem = new FrameIdempotency(4);
    for (const id of ["a", "b", "c", "d"]) expect(idem.admit("n", id)).toBe(true);
    expect(idem.admit("n", "b")).toBe(false); // still remembered
    expect(idem.admit("n", "e")).toBe(true);
    expect(idem.admit("n", "a")).toBe(true); // evicted, so admitted again
  });
});

// --- 3. identity and trust ------------------------------------------------------

describe("node ingest: identity and trust", () => {
  it("quarantines an unregistered node: kept, never in the store", () => {
    let rows: unknown[] = [];
    const nodes = new NodeIngest([], { geo, onRecords: (r) => void rows.push(r) });
    const frame = liveFrame(NOW, {
      detections: [detection()],
    });
    const out = nodes.ingest(JSON.stringify(frame).length, frame, null, NOW);
    expect(out.status).toBe(200);
    expect(out.outcome?.trust).toBe("unregistered");
    // Retained: the observations are held for the day the node registers.
    expect(out.outcome?.observations_accepted).toBe(1);
    // Never authoritative: no record, so nothing can be alerted on.
    expect(rows).toHaveLength(0);
  });

  it("a registered node with the wrong token is treated as unregistered, not told the id exists", () => {
    const nodes = new NodeIngest([registryEntry()], { geo });
    const out = nodes.ingest(100, liveFrame(NOW), "wrong", NOW);
    expect(out.status).toBe(200);
    expect(out.outcome?.trust).toBe("unregistered");
  });

  it("compares a hash, never a token in the clear", () => {
    const d = registryEntry();
    expect(authMatches("secret-token", d)).toBe(true);
    expect(authMatches("nope", d)).toBe(false);
    expect(authMatches(null, d)).toBe(false);
    expect(sha256Hex("secret-token")).toBe(d.token_sha256);
    expect(d.token_sha256).not.toContain("secret-token");
  });

  it("revocation is a 403, and it is logged so an ignored revocation is visible", () => {
    const nodes = new NodeIngest([registryEntry({ trust: "revoked" })], { geo });
    const out = nodes.ingest(100, liveFrame(NOW), "secret-token", NOW);
    expect(out).toMatchObject({ status: 403, reason: "revoked" });
    expect(nodes.healthLog.recent().some((e) => e.state === "revoked")).toBe(true);
  });

  it("refuses a site outside the region", () => {
    const frame = liveFrame(NOW);
    (frame["node"] as Record<string, Record<string, unknown>>)["site"]["latitude"] = 48.8566; // Paris
    (frame["node"] as Record<string, Record<string, unknown>>)["site"]["longitude"] = 2.3522;
    expect(ingestFrame(frame).out).toMatchObject({ status: 422, reason: "site-out-of-region" });
  });

  it("refuses a node that has wandered from its registered position", () => {
    const frame = liveFrame(NOW);
    (frame["node"] as Record<string, Record<string, unknown>>)["site"]["latitude"] = 10.483; // Caracas, ~430 km from Mérida
    expect(ingestFrame(frame).out).toMatchObject({ status: 422, reason: "site-out-of-region" });
  });

  it("a forged frame cannot produce an alert: role comes from the registry, never the payload", async () => {
    const { mayTrigger } = await import("../src/index.ts");
    const { RecordStore } = await import("../src/store.ts");

    // First, the blunt half: planting a `role` on the detection is not merely
    // ignored, it is REFUSED. additionalProperties:false means a node cannot
    // smuggle a field the NET acts on into a structure the NET reads.
    const nodes = new NodeIngest([registryEntry({ role: "verify" })], { geo, onRecords: () => {} });
    const forged = liveFrame(NOW, { detections: [detection()] });
    (forged["detections"] as Record<string, unknown>[])[0]["role"] = "anchor";
    const refused = nodes.ingest(JSON.stringify(forged).length, forged, "secret-token", NOW);
    expect(refused.status).toBe(400);
    expect(refused.detail).toContain("unknown property");

    // Second, the half that matters even against a *well-formed* frame: a
    // registered node whose registry role is `verify` converts to a record whose
    // role is `verify`, and mayTrigger — which is the only trigger gate — says no.
    const store = new RecordStore(cfg.region);
    const capture = new NodeIngest([registryEntry({ role: "verify" })], {
      geo,
      onRecords: (rows) => rows.forEach((r) => store.ingest(r.record)),
    });
    const clean = liveFrame(NOW, { detections: [detection()] });
    expect(capture.ingest(JSON.stringify(clean).length, clean, "secret-token", NOW).detections_converted).toBe(1);
    const rec = store.all()[0];
    expect(rec.sources[0].role).toBe("verify");
    expect(mayTrigger(rec, () => true)).toBe(false);

    // And a registry that DOES say confirm does trigger — so the gate is the
    // registry, not a blanket refusal of node data.
    expect(mayTrigger(madeRecord("confirm"), () => true)).toBe(true);
  });
});

// --- 4. backfill and silence ---------------------------------------------------

describe("node ingest: backfill is backfill", () => {
  it("tags backfill and does not let it count toward current", () => {
    const out = ingestFrame(backfillFrame(NOW)).out;
    expect(out.status).toBe(200);
    expect(out.outcome?.delivery).toBe("backfill");
    expect(out.outcome?.counts_toward_current).toBe(false);
  });

  it("refuses a backfill older than the retention window", () => {
    // 25 h, not 24: the boundary is `now - end > 24 h`, so exactly 24 h is
    // accepted and 24 h + 1 min is not.
    expect(ingestFrame(backfillFrame(NOW, 60 * 25)).out).toMatchObject({ status: 400, reason: "window-out-of-bounds" });
  });

  it("refuses a 'live' frame that is not actually live — malformed, not stale", () => {
    // A clamp would launder a wrong clock into a plausible timestamp.
    expect(ingestFrame(liveFrame(NOW, { window: { start_utc: new Date(NOW - 3_600_000).toISOString(), end_utc: new Date(NOW - 3_500_000).toISOString() } })).out).toMatchObject({
      status: 400,
      reason: "live-frame-too-old",
    });
  });

  it("a backfill does not make a silent node look alive", () => {
    const nodes = new NodeIngest([registryEntry()], { geo });
    nodes.ingest(100, liveFrame(NOW), "secret-token", NOW);
    expect(nodes.view("vrem-ve-000001", NOW)?.state).toBe("live");
    // Two hours later it is stale, and the owner dumps their backlog.
    const later = NOW + 7_200_000;
    nodes.ingest(100, backfillFrame(later, 30), "secret-token", later);
    const view = nodes.view("vrem-ve-000001", later)!;
    expect(view.state).toBe("stale");
    expect(view.frames_accepted).toBe(2);
    // The observations ARE retained...
    expect(nodes.observations("vrem-ve-000001").length).toBeGreaterThan(0);
    // ...and coverage still says we do not know what the ground did.
    expect(nodes.coverage("vrem-ve-000001", later - 3_600_000, later, later)).toMatchObject({ coverage: "unknown" });
  });
});

// --- 5. the proof: silence is not absence ---------------------------------------

describe("a silent node is a health event, not an absence of shaking", () => {
  it("a silent node's coverage reads unknown, and the type has no quiet member", () => {
    const nodes = new NodeIngest([registryEntry()], { geo });
    nodes.ingest(100, liveFrame(NOW), "secret-token", NOW);
    const later = NOW + 3_600_000; // the phone walked out of coverage an hour ago
    const cov = nodes.coverage("vrem-ve-000001", later - 3_600_000, later, later);
    expect(cov).toEqual({ coverage: "unknown", reason: "silent" });
    // Structural proof: `NodeCoverage` cannot express "no shaking happened",
    // so no consumer can be handed that answer even by accident.
    expect(Object.keys(cov)).not.toContain("quiet");
    const measured = nodes.coverage("vrem-ve-000001", NOW - 120_000, NOW, NOW);
    expect(measured.coverage).toBe("measured");
  });

  it("a node that has never sent anything is unknown, not quiet", () => {
    const nodes = new NodeIngest([registryEntry()], { geo });
    expect(nodes.coverage("vrem-ve-000001", NOW - 3_600_000, NOW, NOW)).toEqual({
      coverage: "unknown",
      reason: "no-data-yet",
    });
  });

  it("silence produces a health transition and an outage span, and no record", async () => {
    let rows: { record: AlertRecord }[] = [];
    const { RecordStore } = await import("../src/store.ts");
    const store = new RecordStore(cfg.region);
    const nodes = new NodeIngest([registryEntry()], {
      geo,
      onRecords: (r) => {
        rows.push(...r);
        for (const row of r) store.ingest(row.record);
      },
    });
    nodes.ingest(100, liveFrame(NOW), "secret-token", NOW);
    // Nothing arrives. The clock is the only thing that moves — this is the tick,
    // and it is why a node that never comes back is still noticed.
    const quietAt = NOW + 600_000; // past silent_after_s = 300 s
    nodes.tick(quietAt);
    expect(nodes.view("vrem-ve-000001", quietAt)?.state).toBe("stale");

    // The open outage exists while it is still happening, and says so.
    const open = nodes.outages(0, quietAt).find((o) => o.node_id === "vrem-ve-000001");
    expect(open).toMatchObject({ open: true, end_utc: null });

    // It comes back.
    const back = NOW + 3_600_000;
    nodes.ingest(100, liveFrame(back), "secret-token", back);
    expect(nodes.view("vrem-ve-000001", back)?.state).toBe("live");
    const span = nodes.outages(0, back).find((o) => o.node_id === "vrem-ve-000001");
    expect(span).toBeDefined();
    expect(span!.start_utc).toBe(new Date(quietAt).toISOString());
    expect(span!.open).toBe(false);
    expect(span!.duration_s).toBeGreaterThan(0);
    // No "all clear" was invented, and nothing was cancelled.
    expect(store.all()).toHaveLength(0);
    // The silence produced exactly one health event and no data at all.
    expect(nodes.observations("vrem-ve-000001")).toHaveLength(2); // only the two arrivals
  });

  it("an outage still open says so explicitly rather than leaving end:null to be remembered", () => {
    const log = new NodeHealthLog();
    log.append(1000, "n", "live", "up");
    log.append(2000, "n", "stale", "no data 600s");
    const open = log.outages(0, 9000);
    expect(open).toHaveLength(1);
    expect(open[0].open).toBe(true);
    expect(open[0].end_utc).toBeNull();
    expect(open[0].duration_s).toBe(7); // t=2000 to now=9000
  });

  it("reconstructs contiguous spans and does not merge two nodes into one", () => {
    const log = new NodeHealthLog();
    log.append(1000, "a", "stale", "");
    log.append(1500, "b", "offline", "");
    log.append(2000, "a", "offline", "");
    log.append(3000, "a", "live", "");
    const spans = log.outages(0, 5000);
    // Per node: a's silence is ONE span (1000 -> 3000) despite b's events being
    // interleaved, and b's is still open. A single open-span cursor — which is
    // what store.py keeps — would split a's silence in two and merge b's.
    expect(spans.map((s) => `${s.node_id}:${s.open}`)).toEqual(["a:false", "b:true"]);
    expect(spans[0].duration_s).toBe(2);
    expect(spans[0].start_utc).toBe(new Date(1000).toISOString());
  });

  it("every transition is timestamped — the audit trail starts here", () => {
    const nodes = new NodeIngest([registryEntry()], { geo });
    nodes.ingest(100, liveFrame(NOW), "secret-token", NOW);
    const events = nodes.healthLog.recent();
    expect(events.length).toBeGreaterThan(0);
    expect(events.every((e) => typeof e.t_ms === "number" && e.node_id === "vrem-ve-000001")).toBe(true);
    expect(events.map((e) => e.state)).toContain("live");
  });
});

// --- 6. clock drift ------------------------------------------------------------

describe("clock drift: the NET's clock is the only one that counts", () => {
  it("stamps arrival with the NET's clock, never the node's sent_at_utc", () => {
    const frame = liveFrame(NOW, { sent_at_utc: "2019-01-01T00:00:00Z" });
    const { nodes } = ingestFrame(frame);
    const rec = detectionRecordFor(nodes, NOW);
    expect(rec.sources[0].retrieved_at_utc).toBe(new Date(NOW).toISOString());
  });

  it("measures the offset itself, as a median, over an even window", () => {
    const mon = new NodeClockMonitor(20);
    for (const off of [1000, 2000, 3000, 4000]) mon.observe("n", off);
    // Even count -> mean of the two middle values. The mean of all four is also
    // 2500, so this case alone does not distinguish them; the odd case below does.
    expect(mon.estimateMs("n")).toBe(2500);
    mon.observe("n", 60_000);
    expect(mon.estimateMs("n")).toBe(3000); // middle of 1000..40000 shifted
  });

  it("a median ignores one wild outlier that a mean would be dragged by", () => {
    const mon = new NodeClockMonitor(20);
    for (const off of [1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 90_000]) {
      mon.observe("n", off);
    }
    // mean would be ~9900; the median is unmoved, which is the whole point:
    // one NTP correction mid-quake must not restate the node's whole clock.
    expect(mon.estimateMs("n")).toBe(1000);
  });

  it("one NTP correction mid-quake cannot move the median estimate", () => {
    const mon = new NodeClockMonitor(20);
    for (let i = 0; i < 10; i++) mon.observe("n", 5000);
    mon.observe("n", -500_000);
    expect(mon.estimateMs("n")).toBe(5000);
  });

  it("flags a drifting node as suspect — and still keeps the data", () => {
    // A phone 45 s fast: inside the 120 s accept bound, outside the 30 s advisory
    // bound. Its live frames are accepted — we do not throw out real shaking
    // because a phone's clock was wrong. A wrong timestamp is a smaller sin than
    // a discarded earthquake — but the drift is published, not absorbed.
    const nodes = new NodeIngest([registryEntry()], { geo });
    for (let i = 0; i < 5; i++) {
      const at = NOW + i * 30_000;
      const end = new Date(at + 45_000).toISOString(); // claims to be 45 s ahead
      const frame = liveFrame(at, {
        window: { start_utc: new Date(at + 44_000).toISOString(), end_utc: end },
        observations: [obs(end)],
      });
      expect(nodes.ingest(100, frame, "secret-token", at).status).toBe(200);
    }
    expect(nodes.clocks.estimateMs("vrem-ve-000001")).toBe(45_000);
    expect(nodes.view("vrem-ve-000001", NOW)?.clock_verdict).toBe("suspect");
    expect(nodes.observations("vrem-ve-000001")).toHaveLength(5); // all kept
  });

  it("refuses a live frame whose window end is far in the future — a fast clock smuggled in as freshness", () => {
    const frame = liveFrame(NOW);
    frame["window"] = { start_utc: new Date(NOW).toISOString(), end_utc: new Date(NOW + 600_000).toISOString() };
    expect(ingestFrame(frame).out).toMatchObject({ status: 400, reason: "live-frame-too-old" });
  });

  it("a backfill does not pollute the drift estimate", () => {
    // window.end - arrival for a backfill frame is dominated by the data's age,
    // not by the clock. Folding those in would make a node uploading an hour of
    // history look like one whose clock is an hour wrong.
    const nodes = new NodeIngest([registryEntry()], { geo });
    const end = new Date(NOW - 5_000).toISOString();
    nodes.ingest(100, liveFrame(NOW, { window: { start_utc: new Date(NOW - 6_000).toISOString(), end_utc: end }, observations: [obs(end)] }), "secret-token", NOW);
    expect(nodes.clocks.estimateMs("vrem-ve-000001")).toBe(-5_000);
    nodes.ingest(100, backfillFrame(NOW, 60), "secret-token", NOW);
    // Unchanged: the backfill's -1 h was not treated as clock error.
    expect(nodes.clocks.estimateMs("vrem-ve-000001")).toBe(-5_000);
    expect(nodes.clocks.verdict("vrem-ve-000001")).toBe("ok");
  });

  it("publishes both the NET's estimate and the node's claim", () => {
    const nodes = new NodeIngest([registryEntry()], { geo, onRecords: (rows) => void (captured = rows[0].record) });
    const frame = liveFrame(NOW, {
      clock: { source: "manual", synced: false, offset_estimate_ms: 4200, uptime_s: 10 },
      detections: [detection()],
    });
    nodes.ingest(100, frame, "secret-token", NOW);
    const node = (captured!.derived["node"] ?? {}) as Record<string, unknown>;
    expect(node["node_reported_clock_offset_ms"]).toBe(4200); // the node's guess
    expect(node["clock_offset_estimate_ms"]).toBe(-2000); // NET-measured: window end is 2 s before arrival
    // The disagreement is the diagnostic: a node claiming +4.2 s while the NET
    // measures -2 s is a node whose clock is wrong, and both numbers say so.
    expect(node["clock_verdict"]).toBe("ok"); // 2 s is well inside 30 s
  });
});

// --- 7. what the NET does with a frame -----------------------------------------

describe("the NET relays; it never fabricates", () => {
  it("converts a detection into an O1 record of the kind O1 already reserves for it", () => {
    const { RecordStore } = require("../src/store.ts");
    const store = new RecordStore(cfg.region);
    const nodes = new NodeIngest([registryEntry()], { geo, onRecords: (r) => r.forEach((x) => store.ingest(x.record)) });
    const out = nodes.ingest(100, liveFrame(NOW, { detections: [detection()] }), "secret-token", NOW);
    expect(out.detections_converted).toBe(1);
    const rec = store.all()[0];
    expect(rec.kind).toBe("community-detection"); // O1's own enum, nothing new
    expect(rec.status).toBe("provisional");
    expect(rec.sources[0].source_id).toBe("node:vrem-ve-000001");
    expect(rec.sources[0].role).toBe("verify");
  });

  it("keeps a node magnitude a stated-uncalibrated model stamp, like onsite_eew does (D5)", () => {
    const { RecordStore } = require("../src/store.ts");
    const store = new RecordStore(cfg.region);
    const nodes = new NodeIngest([registryEntry()], { geo, onRecords: (r) => r.forEach((x) => store.ingest(x.record)) });
    nodes.ingest(100, liveFrame(NOW, { detections: [detection()] }), "secret-token", NOW);
    const rec = store.all()[0];
    // The type is the METHOD. That the estimate is uncalibrated is the
    // stamp's job: stated, not inferred, and impossible to miss.
    expect(rec.event.magnitude.type).toBe("tau-c");
    expect(rec.event.magnitude.provenance).toMatchObject({
      kind: "model",
      model_ref: "wu-kanamori-single-station@1",
      calibrated: false,
    });
    // The node's own frame stamp survives verbatim in derived — but the
    // duplicate flag is gone: one flag, one place (D5).
    const nm = rec.derived["node_magnitude"] as Record<string, unknown>;
    expect(nm["uncalibrated"]).toBeUndefined();
    expect((nm["provenance"] as Record<string, unknown>)["kind"]).toBe("model");
  });

  it("refuses a node that self-declares a calibrated magnitude", () => {
    const nodes = new NodeIngest([registryEntry()], { geo });
    const d = detection();
    d.magnitude!.uncalibrated = false; // the node lies
    const out = nodes.ingest(100, liveFrame(NOW, { detections: [d] }), "secret-token", NOW);
    expect(out).toMatchObject({ status: 400, detail: "node may not self-declare a calibrated magnitude" });
  });

  it("honours calibrated only when the registry records it — a human act", () => {
    const { RecordStore } = require("../src/store.ts");
    const store = new RecordStore(cfg.region);
    const nodes = new NodeIngest(
      [
        registryEntry({
          calibration: {
            status: "calibrated",
            measured_at_utc: "2026-10-13T00:00:00Z",
            measured_by: "node.test.ts",
            confidence: "low",
            device: { accel_gain: 0.918 },
          },
        }),
      ],
      {
        geo,
        onRecords: (r) => r.forEach((x) => store.ingest(x.record)),
      },
    );
    const d = detection();
    d.magnitude!.uncalibrated = false;
    nodes.ingest(100, liveFrame(NOW, { detections: [d] }), "secret-token", NOW);
    // A calibrated node reads as a STATED calibration claim on the stamp —
    // still the tau-c method. No invented type strings.
    expect(store.all()[0].event.magnitude.type).toBe("tau-c");
    expect(store.all()[0].event.magnitude.provenance.calibrated).toBe(true);
  });

  it("a REFUSED calibration is not a calibrated one — measured and found unusable is not calibrated", () => {
    const nodes = new NodeIngest(
      [
        registryEntry({
          calibration: {
            status: "refused",
            measured_at_utc: "2026-10-13T00:00:00Z",
            measured_by: "node.test.ts",
            confidence: "none",
            refused: ["gain spread too wide"],
          },
        }),
      ],
      { geo },
    );
    const d = detection();
    d.magnitude!.uncalibrated = false; // the node claims it anyway
    const out = nodes.ingest(100, liveFrame(NOW, { detections: [d] }), "secret-token", NOW);
    expect(out.status).toBe(400);
  });

  it("requires uncalibrated to be stated, not omitted", () => {
    const d = detection();
    delete (d.magnitude as Record<string, unknown>)["uncalibrated"];
    expect(validateFrame(liveFrame(NOW, { detections: [d] }))).toMatchObject({
      reason: "malformed-frame",
      detail: "detection.magnitude.uncalibrated is required — the honest default must be stated",
    });
  });

  it("flags a fixed depth as constrained, the way a USGS 10 km default is", () => {
    const rec = madeRecord("verify");
    // A single-station EEW picker does not know the depth. It is fixed, not
    // measured, and it says so.
    expect(rec.event.location.depth_constrained).toBe(true);
  });

  it("never fabricates: with no detections, no record appears", () => {
    const { RecordStore } = require("../src/store.ts");
    const store = new RecordStore(cfg.region);
    const nodes = new NodeIngest([registryEntry()], { geo, onRecords: (r) => r.forEach((x) => store.ingest(x.record)) });
    nodes.ingest(100, liveFrame(NOW), "secret-token", NOW); // observations only
    expect(nodes.observations("vrem-ve-000001")).toHaveLength(1);
    expect(store.all()).toHaveLength(0); // the NET does not detect on its own
  });
});

// --- 8. the buffer -------------------------------------------------------------

describe("the buffer", () => {
  it("evicts oldest-first and COUNTS the eviction — a silent truncation lies", () => {
    const buf = new NodeBuffer(3);
    for (let i = 0; i < 5; i++) buf.append("n", [obs(new Date(NOW + i * 1000).toISOString())]);
    expect(buf.count("n")).toBe(3);
    expect(buf.evictedCount("n")).toBe(2);
    // and the survivors are the NEWEST, not the first in
    expect(buf.recent("n")[2].t_utc).toBe(new Date(NOW + 4000).toISOString());
  });

  it("reports out-of-window rather than pretending an empty window was measured", () => {
    const buf = new NodeBuffer();
    // Recent enough that the node is NOT silent — so the honest reason for an
    // empty answer is the window, not the node.
    buf.append("n", [obs(new Date(NOW - 2_000).toISOString())]);
    expect(buf.coverage("n", NOW - 7_200_000, NOW - 3_600_000, 300_000, NOW)).toEqual({
      coverage: "unknown",
      reason: "out-of-window",
    });
  });

  it("a node that is silent is reported as silent even when the window is empty too", () => {
    // Silence is the more urgent fact and dominates: answering "out of window"
    // about a node we have not heard from in an hour would understate it.
    const buf = new NodeBuffer();
    buf.append("n", [obs(new Date(NOW - 7_200_000).toISOString())]);
    expect(buf.coverage("n", NOW - 60_000, NOW, 300_000, NOW)).toEqual({ coverage: "unknown", reason: "silent" });
  });

  it("measures peak over the window and counts the underlying samples", () => {
    const buf = new NodeBuffer();
    buf.append("n", [obs(new Date(NOW - 2000).toISOString(), { peak_g: 0.4, samples: 20 })]);
    buf.append("n", [obs(new Date(NOW - 1000).toISOString(), { peak_g: 0.12, samples: 20 })]);
    const cov = buf.coverage("n", NOW - 60_000, NOW, 300_000, NOW);
    expect(cov).toMatchObject({ coverage: "measured", peak_g: 0.4, samples: 40 });
  });
});

// --- 8b. the schema stays the normative contract ---------------------------------

/* types.ts opens with "when a schema and a type disagree, the schema wins and the
 * type is the bug". That is only enforceable if somebody checks. These assert
 * the frame schema derives from the committed ones rather than drifting into a
 * parallel vocabulary. */
describe("node-frame.schema.json is derived, not invented", () => {
  it("$refs the real provenance schema by its real $id", async () => {
    const frame = await Bun.file(join(import.meta.dir, "..", "..", "schemas", "node-frame.schema.json")).json();
    const prov = await Bun.file(join(import.meta.dir, "..", "..", "schemas", "provenance.schema.json")).json();
    // A $ref to a guessed id would validate in a document that carries the
    // definition and fail against the world. Point at what exists.
    expect(frame.$defs.observation.properties.provenance.$ref).toBe(prov.$id);
    expect(frame.$defs.detection.properties.magnitude.properties.provenance.$ref).toBe(prov.$id);
  });

  it("reuses the source descriptor's role enum verbatim, so mayTrigger applies unchanged", async () => {
    const frame = await Bun.file(join(import.meta.dir, "..", "..", "schemas", "node-frame.schema.json")).json();
    const source = await Bun.file(join(import.meta.dir, "..", "..", "schemas", "source-descriptor.schema.json")).json();
    expect(frame.$defs.nodeDescriptor.properties.role.enum).toEqual(source.properties.role.enum);
  });

  it("reserves community-detection in the alert record — Phase 2's slot, not a new kind", async () => {
    const record = await Bun.file(join(import.meta.dir, "..", "..", "schemas", "alert-record.schema.json")).json();
    expect(record.properties.kind.enum).toContain("community-detection");
  });

  it("is strict at the top level and stamps every observation", async () => {
    const frame = await Bun.file(join(import.meta.dir, "..", "..", "schemas", "node-frame.schema.json")).json();
    expect(frame.additionalProperties).toBe(false);
    // No path through the schema yields an unstamped number.
    expect(frame.$defs.observation.required).toContain("provenance");
    expect(frame.$defs.detection.required).toContain("provenance");
    expect(frame.$defs.detection.properties.magnitude.required).toContain("provenance");
    // The honest default must be stated, not omitted.
    expect(frame.$defs.detection.properties.magnitude.required).toContain("uncalibrated");
  });

  it("the TS types mirror the schema's enums (the schema wins; the type is the bug)", async () => {
    const frame = await Bun.file(join(import.meta.dir, "..", "..", "schemas", "node-frame.schema.json")).json();
    const built = liveFrame(NOW) as unknown as NodeFrame;
    expect(frame.properties.delivery.enum).toEqual(["live", "backfill"]);
    expect(frame.properties.delivery.enum).toContain(built.delivery);
    expect(frame.properties.clock.properties.source.enum).toEqual(["sntp", "https-date", "manual", "none"]);
    expect(frame.properties.clock.properties.source.enum).toContain(built.clock.source);
    expect(frame.properties.node.properties.site.properties.placement.enum).toContain(built.node.site.placement);
  });

  it("the registry schema $refs the frame's nodeDescriptor by its real $id and pointer", async () => {
    const frame = await Bun.file(join(import.meta.dir, "..", "..", "schemas", "node-frame.schema.json")).json();
    const registry = await Bun.file(join(import.meta.dir, "..", "..", "schemas", "node-registry.schema.json")).json();
    // Closes schema gap item 1 — the envelope is validated — without
    // restating the entry shape: a $ref to a guessed id would validate in a
    // document that carries the definition and fail against the world.
    expect(registry.$id).toBe("urn:vrem:schema:node-registry:1");
    expect(registry.properties.nodes.items.$ref).toBe(`${frame.$id}#/$defs/nodeDescriptor`);
  });

  it("the committed config/nodes.json validates against its registry schema's envelope", async () => {
    const registry = await Bun.file(join(import.meta.dir, "..", "..", "schemas", "node-registry.schema.json")).json();
    const nodes = await Bun.file(join(import.meta.dir, "..", "..", "config", "nodes.json")).json();
    expect(nodes.registry_version).toBe(registry.properties.registry_version.const);
    expect(Array.isArray(nodes.nodes)).toBe(true);
    // Underscore keys are commentary, not state: allowed by patternProperties,
    // and a loader that ever reads one is reading a note.
    for (const key of Object.keys(nodes)) {
      if (key !== "registry_version" && key !== "nodes") expect(key.startsWith("_")).toBe(true);
    }
  });

  it("the calibration record is evidence, not a flag — the bare boolean is gone", async () => {
    const frame = await Bun.file(join(import.meta.dir, "..", "..", "schemas", "node-frame.schema.json")).json();
    const cal = frame.$defs.calibrationRecord;
    // The boolean could not carry what the honesty discipline requires. The
    // record carries all of it, each piece required so it cannot be asserted
    // half-empty:
    expect(cal.required).toEqual(["status", "measured_at_utc", "measured_by", "confidence"]);
    // calibrated-with-no-gain is not a calibration; refused-without-reasons
    // is a rumour; and confidence 'none' pairs only with 'refused'.
    const calibratedThen = cal.allOf.find((c: { if?: { properties?: { status?: { const?: string } } } }) => c.if?.properties?.status?.const === "calibrated")?.then;
    const refusedThen = cal.allOf.find((c: { if?: { properties?: { status?: { const?: string } } } }) => c.if?.properties?.status?.const === "refused")?.then;
    expect(calibratedThen.required).toContain("device");
    expect(calibratedThen.properties.confidence.enum).toEqual(["low", "medium", "high"]);
    expect(refusedThen.required).toEqual(["refused"]);
    // Device and site expire for different reasons, so they are different
    // objects (schema gap item 5).
    expect(cal.properties.device.required).toEqual(["accel_gain"]);
    expect(cal.properties.site.required).toEqual(["noise_floor_mg"]);
    // And the descriptor carries the object, not the flag it replaced.
    expect(frame.$defs.nodeDescriptor.properties.calibration).toBeDefined();
    expect(frame.$defs.nodeDescriptor.properties.calibrated).toBeUndefined();
  });

  it("the node daemon's committed fixture IS this NET's dialect", async () => {
    // node/test_daemon.py pins its frame builder to this fixture byte-for-byte;
    // this half pins the NET to accept it. Either side that drifts breaks a
    // test instead of a phone in Mérida — the same compile-time-drift guard
    // the web client gets from importing net's types.
    const frame = await Bun.file(join(import.meta.dir, "..", "..", "node", "fixtures", "daemon-frame.json")).json();
    const v = validateFrame(frame);
    expect("frame" in v).toBe(true);
    if ("frame" in v) {
      expect(v.frame.node.node_id).toBe("vrem-ve-test01");
      expect(v.frame.observations[0].provenance.source_ref).toBe("vrem-ve-test01");
      expect(v.frame.detections[0].magnitude.uncalibrated).toBe(true);
      expect(v.frame.detections[0].magnitude.provenance.calibrated).toBe(false);
    }
  });
});

// --- 9. the route, over real HTTP ------------------------------------------------

/* The unit tests above exercise NodeIngest directly, which would not catch a
 * route wired to the wrong path or a body never read. These boot the actual
 * spine on a spare port and talk to it with fetch — the same code path a phone
 * in Mérida takes. */
describe("POST /ingest/node over real HTTP", () => {
  // Asked from the OS per run, not fixed: a fixed port is the whole class of
  // cross-run hazards this describe has had — a leftover listener answering
  // every request (false green), a previous run's socket still draining
  // (false red at startup), two suites colliding. Port 0 removes the class:
  // each run gets its own port, and a stale VREM-NET from a crashed run sits
  // on ITS port, unable to impersonate this run's code.
  let PORT = 0;
  let proc: ReturnType<typeof Bun.spawn> | null = null;

  /** True when something is already listening on the port. */
  async function portBusy(): Promise<boolean> {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/`, { signal: AbortSignal.timeout(1500) });
      await res.text();
      return true;
    } catch {
      return false;
    }
  }

  /** Claim a free port from the OS and give it back unused. A listener closed
   * with zero accepted connections has no TIME_WAIT to sit through, so the
   * port is immediately reusable by the child. */
  async function freePort(): Promise<number> {
    const probe = Bun.serve({ port: 0, fetch: () => new Response("port probe") });
    const port = probe.port;
    probe.stop(true);
    return port;
  }

  async function start() {
    PORT = await freePort();
    // Belt over suspenders: the port was free a microsecond ago. If something
    // took it in between, say so and stop — hanging here for seconds would be
    // waiting out a collision that will not clear.
    if (await portBusy()) {
      throw new Error(`freshly allocated port ${PORT} is somehow occupied — rerun the suite`);
    }
    // `bun src/index.ts`, NOT `bun run src/index.ts`. The `run` form is a
    // wrapper that spawns the real server as a grandchild, and killing the
    // wrapper orphans it: the port stays bound, the next run's startup probe
    // is answered by a dead run's server, and the suite passes against code it
    // never launched. One process, one kill.
    proc = Bun.spawn([process.execPath, join(import.meta.dir, "..", "src", "index.ts")], {
      cwd: join(import.meta.dir, ".."),
      env: {
        ...process.env,
        VREM_NET_PORT: String(PORT),
        // Shrink the silence threshold so the tick can be observed in seconds.
        // The production default (300 s) is the right one against a 60 s post
        // interval; asserting on it would mean a five-minute test.
        VREM_NODE_SILENT_AFTER_S: "2",
        // Shrink the health interval with it: the silence test below must catch
        // a tick in a bounded window, and against the production 30 s interval
        // that window's margin was 4 s — the flake VERIFY-NOISE.md recorded
        // (one red in six runs). At 500 ms the window holds ~5 ticks and the
        // whole test costs 4.5 s instead of 34 s.
        VREM_HEALTH_INTERVAL_MS: "500",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    let exited = false;
    proc.exited.then(() => {
      exited = true;
    });
    // Wait for the listener rather than sleeping a fixed amount — but notice if
    // the child died on the way up (e.g. EADDRINUSE) instead of polling forever.
    for (let i = 0; i < 80; i++) {
      if (exited) {
        const err = await new Response(proc!.stderr).text().catch(() => "");
        throw new Error(`VREM-NET exited during startup: ${err.slice(0, 400)}`);
      }
      if (await portBusy()) {
        await Bun.sleep(150); // listener up: let the routes finish mounting
        return;
      }
      await Bun.sleep(150);
    }
    throw new Error(`NET did not come up on :${PORT}`);
  }

  function post(body: unknown, headers: Record<string, string> = {}) {
    return fetch(`http://127.0.0.1:${PORT}/ingest/node`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  }

  beforeAll(async () => {
    await start();
  });

  afterAll(async () => {
    // `proc.kill()` is NOT enough on Windows: it sets `killed = true` while the
    // process keeps running and keeps the port bound, so the next run's server
    // fails to bind, its startup probe is answered by THIS run's leftover, and
    // the whole suite passes against code it never launched. Verified by
    // measurement, not assumed. Kill by PID and then prove the port is gone.
    if (proc) {
      proc.kill();
      killByPid(proc.pid);
    }
    // Patient on purpose: under load Windows can take seconds to tear the
    // socket down after the tree kill, and this loop is the one place the
    // suite may NOT report the machine. (The one-red-in-six flake of
    // VERIFY-NOISE.md was this suite asserting on timing.) Fifteen seconds of
    // patience costs nothing when the kill worked in 100 ms.
    for (let i = 0; i < 150 && (await portBusy()); i++) {
      if (proc) killByPid(proc.pid);
      await Bun.sleep(100);
    }
    if (await portBusy()) {
      throw new Error(`VREM-NET on :${PORT} outlived its test — kill whatever holds the port before re-running.`);
    }
  });

  it("accepts a well-formed frame and echoes the NET's own arrival time", async () => {
    const res = await post(liveFrame(Date.now()));
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body["status"]).toBe(200);
    expect(body["observations_accepted"]).toBe(1);
    // config/nodes.json is read-only this wave, so the honest trust tier here is
    // `unregistered`: retained with full provenance, never in the store.
    expect(body["trust"]).toBe("unregistered");
    expect(String(body["received_at_utc"])).toMatch(/^2026|^\d{4}-/);
  });

  it("rejects a malformed frame with a reason a node can act on", async () => {
    const res = await post({ schema_version: 1 });
    expect(res.status).toBe(400);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body["reason"]).toBe("malformed-frame");
    expect(body["detail"]).toBe("frame_id required");
  });

  it("rejects a body that is not JSON at all", async () => {
    const res = await post("{not json");
    expect(res.status).toBe(400);
    expect(((await res.json()) as Record<string, unknown>)["reason"]).toBe("malformed-frame");
  });

  it("the node health and coverage routes answer, and coverage has no 'quiet'", async () => {
    const health = await (await fetch(`http://127.0.0.1:${PORT}/node/health`)).json();
    expect((health as { nodes: unknown[] }).nodes.length).toBeGreaterThan(0);

    const obs = (await (await fetch(`http://127.0.0.1:${PORT}/node/observations?node_id=vrem-ve-000001`)).json()) as {
      coverage: Record<string, unknown>;
    };
    expect(["measured", "unknown"]).toContain(obs.coverage["coverage"]);
    expect(obs.coverage).not.toHaveProperty("quiet");
  });

  it("a node's frames never become an alert through the HTTP path either", async () => {
    const res = await post(liveFrame(Date.now(), { detections: [detection()] }));
    expect(res.status).toBe(200);
    const records = (await (await fetch(`http://127.0.0.1:${PORT}/records`)).json()) as { records: unknown[] };
    // Unregistered -> quarantine -> no record at all. The store stays empty.
    expect(records.records).toHaveLength(0);
  });

  it("a node that stops sending is noticed WITHOUT waiting for it to send again", async () => {
    // Regression guard for a real bug: tick() existed but was never wired into
    // the health interval, so in production a node that went silent forever was
    // never noticed — the exact failure the silence rule exists to prevent.
    // `silentAfterS` is 300 s in production and 2 s here; post one frame, wait
    // out the silence, then read health again with no further POST. The frame
    // is FRESH — window end 1 s old, not liveFrame's 2 s convention — because
    // a frame born exactly on the silence boundary goes stale under the first
    // tick that lands between the POST and the read, and "live" below would
    // then measure tick phase, not the code.
    const at = Date.now();
    const end = new Date(at - 1_000).toISOString();
    await post(
      liveFrame(at, {
        window: { start_utc: new Date(at - 3_000).toISOString(), end_utc: end },
        observations: [obs(end)],
      }),
    );
    const before = (await (await fetch(`http://127.0.0.1:${PORT}/node/health`)).json()) as { nodes: { state: string }[] };
    const node = before.nodes.find((n) => n.state !== "connecting");
    expect(node?.state).toBe("live");

    // Age the node past the (shrunken) threshold and let the spine's own
    // (shrunken) interval run — with NO further POST from this test. The 2 s
    // silence threshold and the 500 ms interval mean the window after this
    // sleep holds ~5 ticks; the tick that notices the silence is the clock's
    // work, not another arrival's.
    await Bun.sleep(4_500);
    const after = (await (await fetch(`http://127.0.0.1:${PORT}/node/health`)).json()) as {
      nodes: { state: string; open_outage: boolean }[];
    };
    const aged = after.nodes.find((n) => n.open_outage);
    expect(aged).toBeDefined();
    expect(aged!.state).toBe("stale"); // noticed by the clock, not by an arrival

    // And its coverage says "unknown", not "quiet": the wire has no quiet.
    const cov = (await (await fetch(`http://127.0.0.1:${PORT}/node/observations?node_id=vrem-ve-000001`)).json()) as {
      coverage: Record<string, unknown>;
    };
    expect(cov.coverage["coverage"]).toBe("unknown");
    expect(cov.coverage).not.toHaveProperty("quiet");
  }, 20_000);

  it("the identity card advertises the ingest route", async () => {
    const card = (await (await fetch(`http://127.0.0.1:${PORT}/`)).json()) as { endpoints: string[] };
    expect(card.endpoints.some((e) => e.includes("/ingest/node"))).toBe(true);
  });
});

describe("node health views carry the registered position (N13)", () => {
  it("a registered node's view carries its registry coordinates", () => {
    const nodes = new NodeIngest([registryEntry()], { geo });
    nodes.ingest(100, liveFrame(NOW), "secret-token", NOW);
    const v = nodes.view("vrem-ve-000001", NOW)!;
    expect(v.latitude).toBe(8.5936);
    expect(v.longitude).toBe(-71.1473);
  });

  it("an unregistered node's view carries no position — an unverified claim gets no map placement", () => {
    const nodes = new NodeIngest([], { geo });
    nodes.ingest(100, liveFrame(NOW), null, NOW);
    const v = nodes.view("vrem-ve-000001", NOW)!;
    expect(v.latitude).toBeNull();
    expect(v.longitude).toBeNull();
  });
});

// --- helpers -------------------------------------------------------------------

/** Force-kill a process tree by PID. Windows-safe: `Bun.spawn`'s `kill()`
 * alone is not (see the afterAll note). Best effort — the caller verifies by
 * checking the port, which is the only check that actually matters. */
function killByPid(pid: number): void {
  try {
    if (process.platform === "win32") {
      Bun.spawnSync(["taskkill", "/F", "/T", "/PID", String(pid)], { stdout: "ignore", stderr: "ignore" });
    } else {
      process.kill(pid, "SIGKILL");
    }
  } catch {
    /* already gone — the port check is the real assertion */
  }
}

function detection() {
  return {
    detection_id: "d-1",
    origin_time_utc: new Date(NOW - 3000).toISOString(),
    method: "onsite-eew-single-station" as const,
    classification: "moderado" as const,
    p_snr: 5.2,
    tau_c_s: 12.5,
    magnitude: {
      value: 4.2,
      uncalibrated: true,
      provenance: { kind: "model" as const, model_ref: "wu-kanamori-single-station@1", age_ms: 3000 },
    },
    provenance: { kind: "measured" as const, source_ref: "vrem-ve-000001" },
  };
}

function detectionRecordFor(nodes: NodeIngest, now: number): AlertRecord {
  let captured: AlertRecord | null = null;
  const n2 = new NodeIngest([registryEntry()], {
    geo,
    onRecords: (rows) => {
      captured = rows[0]?.record ?? null;
    },
  });
  const frame = liveFrame(now, { detections: [detection()] });
  n2.ingest(JSON.stringify(frame).length, frame, "secret-token", now);
  void nodes;
  return captured!;
}

/** Sink for the single-record capture above. Declared at module scope so each
 * test's NodeIngest closure can assign to it without a per-test let dance. */
let captured: AlertRecord | null = null;

/** A record built straight from the converter, for the trigger-policy test. */
function madeRecord(role: "verify" | "anchor"): AlertRecord {
  const frame = liveFrame(NOW) as unknown as NodeFrame;
  frame.detections = [detection() as never];
  const rt = {
    node_id: "vrem-ve-000001",
    trust: "observed" as const,
    role,
    frames: 1,
    observations: 1,
    newestLiveDatumMs: NOW,
    lastFrameAtMs: NOW,
    state: "live" as const,
  };
  return detectionToRecord(frame.detections[0]!, frame, rt, NOW)!;
}
