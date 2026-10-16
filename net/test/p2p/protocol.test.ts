/** Relay protocol unit tests -- docs/p2p-relay.md.
 *
 * The hash is the whole identity system (section 3), so it is pinned to a
 * literal vector, not just to its own properties. The revalidation matrix is
 * section 7 as behaviour: every refusal the doc promises, one test each. */

import { describe, expect, it } from "bun:test";

import { canonical, seenId, sha256Hex } from "../../p2p/canonical.ts";
import { SeenSet } from "../../p2p/seen.ts";
import { checkEnvelopeShape, P2P_MAX_FUTURE_MS, P2P_MAX_RECORD_AGE_MS, revalidateRecord } from "../../p2p/validate.ts";
import { normalizePeerUrl, parsePeerHeader } from "../../p2p/relay.ts";
import { loadP2PConfig, p2pBootLine } from "../../p2p/attach.ts";
import type { AlertRecord } from "../../src/types.ts";
import type { P2PEnvelope } from "../../p2p/types.ts";

let made = 0;

/** A minimal, fully valid O1 record (schema v3) that passes revalidation. */
function makeRecord(over: Record<string, unknown> = {}): AlertRecord {
  made += 1;
  const t = new Date(Date.now() - 60_000).toISOString();
  return {
    schema_version: 3,
    record_id: crypto.randomUUID(),
    kind: "authoritative-event",
    status: "provisional",
    event: {
      origin_time_utc: t,
      location: { latitude: 10.5, longitude: -66.9, depth_km: 10 },
      magnitude: {
        value: 5.2,
        type: "mb",
        uncalibrated: false,
        provenance: { kind: "source", source_ref: `usgs:test-${made}` },
      },
    },
    sources: [{ source_id: "usgs", source_event_id: `test-${made}`, retrieved_at_utc: t, freshness: "live", role: "anchor" }],
    derived: {},
    issued_at_utc: t,
    ...over,
  } as AlertRecord;
}

function makeEnvelope(record: AlertRecord, origin: string, ttl: number, seq = 1): P2PEnvelope {
  return { v: 1, origin, seq, ttl, sent_at_utc: new Date().toISOString(), hash: seenId(record), record };
}

/** Apply one mutation to a fresh valid record. */
function mutated(fn: (r: Record<string, unknown>) => void): AlertRecord {
  const r = makeRecord() as unknown as Record<string, unknown>;
  fn(r);
  return r as unknown as AlertRecord;
}

// --- the seen-id (section 3) --------------------------------------------------

describe("canonical hash: the seen-id", () => {
  it("is key-order independent at every depth", () => {
    const x = { b: 1, a: { d: 2, c: [3, { f: 4, e: 5 }] } };
    const y = { a: { c: [3, { e: 5, f: 4 }], d: 2 }, b: 1 };
    expect(canonical(x)).toBe(canonical(y));
    expect(seenId(x)).toBe(seenId(y));
  });

  it("is pinned to a literal sha256 vector", () => {
    expect(canonical({ b: 2, a: 1 })).toBe('{"a":1,"b":2}');
    expect(sha256Hex(canonical({ b: 2, a: 1 }))).toBe("43258cff783fe7036d8a43033f830adfc60ec037382473548ac742b888292777");
  });

  it("changes when the record changes -- a revision is a new frame", () => {
    const r = makeRecord();
    const revised = makeRecord({ record_id: r.record_id, status: "revised" });
    expect(seenId(r)).not.toBe(seenId(revised));
  });
});

// --- the seen-set (section 4) ---------------------------------------------------

describe("the seen-set", () => {
  it("admits a hash once and counts every repeat as a duplicate", () => {
    const s = new SeenSet(8, 60_000);
    expect(s.admit("h1")).toBe(true);
    expect(s.admit("h1")).toBe(false);
    expect(s.admit("h1")).toBe(false);
    expect(s.duplicates).toBe(2);
    expect(s.size).toBe(1);
  });

  it("forgets hashes past the window -- with the store's age guard as the backstop", () => {
    const s = new SeenSet(8, 50);
    expect(s.admit("h1", 1000)).toBe(true);
    expect(s.admit("h1", 1030)).toBe(false); // still inside the window
    expect(s.admit("h1", 2000)).toBe(true); // pruned: 1000 ms past a 50 ms window
    expect(s.pruned).toBe(1);
  });

  it("evicts the oldest first at the cap", () => {
    const s = new SeenSet(2, 3_600_000);
    expect(s.admit("h1")).toBe(true);
    expect(s.admit("h2")).toBe(true);
    expect(s.admit("h3")).toBe(true);
    expect(s.evicted).toBe(1);
    expect(s.has("h1")).toBe(false); // oldest out
    expect(s.has("h3")).toBe(true);
    expect(s.admit("h1")).toBe(true); // and re-admissible, as section 4 states
  });
});

// --- record revalidation (section 7) --------------------------------------------

describe("record revalidation", () => {
  it("accepts a valid record", () => {
    expect(revalidateRecord(makeRecord()).ok).toBe(true);
  });

  it("accepts the schema's optional shapes", () => {
    const r = makeRecord({
      correlation: { method: "origin-time window", time_spread_s: 0.5, notes: "2 sources" },
      derived: { predicted_pga_g: 0.03, anything: { goes: true } },
    });
    (r.event as Record<string, unknown>)["place"] = {
      raw: "offshore Sucre",
      scope_class: "venezuela-offshore",
      state_code: null,
      state_name_es: null,
      nearest_state_km: 12.5,
    };
    (r.event.location as Record<string, unknown>)["epicentre_uncertainty_km"] = 0.7;
    (r.event.location as Record<string, unknown>)["depth_constrained"] = false;
    const v = revalidateRecord(r);
    expect(v.ok).toBe(true);
  });

  it("accepts a 23 h old record and refuses one past the 24 h retention bound", () => {
    const fresh = makeRecord();
    (fresh.event as Record<string, unknown>)["origin_time_utc"] = new Date(Date.now() - 23 * 3_600_000).toISOString();
    expect(revalidateRecord(fresh).ok).toBe(true);

    const old = makeRecord();
    (old.event as Record<string, unknown>)["origin_time_utc"] = new Date(Date.now() - P2P_MAX_RECORD_AGE_MS - 60_000).toISOString();
    expect(revalidateRecord(old).ok).toBe(false);
  });

  it("refuses an issued_at more than 120 s in the future -- never clamped, refused", () => {
    const r = makeRecord();
    r.issued_at_utc = new Date(Date.now() + P2P_MAX_FUTURE_MS + 60_000).toISOString();
    expect(revalidateRecord(r).ok).toBe(false);
    const ok = makeRecord();
    ok.issued_at_utc = new Date(Date.now() + 60_000).toISOString();
    expect(revalidateRecord(ok).ok).toBe(true);
  });

  it.each([
    ["an unknown top property", (r: Record<string, unknown>) => { r["extra"] = 1; }],
    ["a wrong schema_version", (r: Record<string, unknown>) => { r["schema_version"] = 2; }],
    ["a non-uuid record_id", (r: Record<string, unknown>) => { r["record_id"] = "not-a-uuid"; }],
    ["an unknown kind", (r: Record<string, unknown>) => { r["kind"] = "rumour"; }],
    ["an unknown status", (r: Record<string, unknown>) => { r["status"] = "maybe"; }],
    ["a non-ISO origin_time", (r: Record<string, unknown>) => { (r["event"] as Record<string, unknown>)["origin_time_utc"] = "yesterday"; }],
    ["an unknown event property", (r: Record<string, unknown>) => { (r["event"] as Record<string, unknown>)["felt"] = true; }],
    ["an out-of-range latitude", (r: Record<string, unknown>) => { (r["event"]["location"] as Record<string, unknown>)["latitude"] = 91; }],
    ["an out-of-range depth", (r: Record<string, unknown>) => { (r["event"]["location"] as Record<string, unknown>)["depth_km"] = 801; }],
    ["a non-positive epicentre uncertainty", (r: Record<string, unknown>) => { (r["event"]["location"] as Record<string, unknown>)["epicentre_uncertainty_km"] = 0; }],
    ["a non-boolean depth_constrained", (r: Record<string, unknown>) => { (r["event"]["location"] as Record<string, unknown>)["depth_constrained"] = "no"; }],
    ["a magnitude without the uncalibrated statement", (r: Record<string, unknown>) => { delete (r["event"]["magnitude"] as Record<string, unknown>)["uncalibrated"]; }],
    ["an out-of-range magnitude", (r: Record<string, unknown>) => { (r["event"]["magnitude"] as Record<string, unknown>)["value"] = 13; }],
    ["a model provenance that will not say whether it is calibrated", (r: Record<string, unknown>) => { (r["event"]["magnitude"] as Record<string, unknown>)["provenance"] = { kind: "model", model_ref: "picker@1" }; }],
    ["a source provenance without its source_ref", (r: Record<string, unknown>) => { (r["event"]["magnitude"] as Record<string, unknown>)["provenance"] = { kind: "source" }; }],
    ["an unknown provenance kind", (r: Record<string, unknown>) => { (r["event"]["magnitude"] as Record<string, unknown>)["provenance"] = { kind: "vibes" }; }],
    ["a raw magnitude entry missing its type", (r: Record<string, unknown>) => { (r["event"]["magnitude"] as Record<string, unknown>)["raw"] = [{ source_id: "usgs", value: 5.2 }]; }],
    ["an unknown place property", (r: Record<string, unknown>) => { (r["event"])["place"] = { vibes: "immaculate" }; }],
    ["an unknown scope class", (r: Record<string, unknown>) => { (r["event"])["place"] = { scope_class: "luna" }; }],
    ["an empty sources array", (r: Record<string, unknown>) => { r["sources"] = []; }],
    ["a source missing its freshness", (r: Record<string, unknown>) => { r["sources"] = [{ source_id: "usgs", source_event_id: "x", retrieved_at_utc: new Date().toISOString() }]; }],
    ["a source with an unknown role", (r: Record<string, unknown>) => { r["sources"] = [{ source_id: "usgs", source_event_id: "x", retrieved_at_utc: new Date().toISOString(), freshness: "live", role: "boss" }]; }],
    ["a non-ISO retrieved_at", (r: Record<string, unknown>) => { r["sources"] = [{ source_id: "usgs", source_event_id: "x", retrieved_at_utc: "now", freshness: "live" }]; }],
    ["a negative correlation spread", (r: Record<string, unknown>) => { r["correlation"] = { time_spread_s: -1 }; }],
    ["a non-object derived section", (r: Record<string, unknown>) => { r["derived"] = "0.03 g"; }],
    ["a non-ISO issued_at", (r: Record<string, unknown>) => { r["issued_at_utc"] = "soon"; }],
  ])("refuses %s", (_name, fn) => {
    const r = mutated(fn);
    const v = revalidateRecord(r);
    expect(v.ok).toBe(false);
  });
});

// --- envelope shape (section 2) -------------------------------------------------

describe("envelope shape", () => {
  it("accepts a well-formed envelope", () => {
    expect(checkEnvelopeShape(makeEnvelope(makeRecord(), "peer-x", 8)).ok).toBe(true);
  });

  it.each([
    ["a wrong version", (e: Record<string, unknown>) => { e["v"] = 2; }],
    ["an empty origin", (e: Record<string, unknown>) => { e["origin"] = ""; }],
    ["a zero seq", (e: Record<string, unknown>) => { e["seq"] = 0; }],
    ["a fractional seq", (e: Record<string, unknown>) => { e["seq"] = 1.5; }],
    ["a zero ttl", (e: Record<string, unknown>) => { e["ttl"] = 0; }],
    ["a ttl past the 255 cap", (e: Record<string, unknown>) => { e["ttl"] = 256; }],
    ["a non-integer ttl", (e: Record<string, unknown>) => { e["ttl"] = "8"; }],
    ["a junk sent_at", (e: Record<string, unknown>) => { e["sent_at_utc"] = "now"; }],
    ["a non-hex hash", (e: Record<string, unknown>) => { e["hash"] = "zz"; }],
    ["a missing record", (e: Record<string, unknown>) => { delete e["record"]; }],
    ["an unknown envelope property", (e: Record<string, unknown>) => { e["sig"] = "0xdeadbeef"; }],
  ])("refuses %s", (_name, fn) => {
    const e = makeEnvelope(makeRecord(), "peer-x", 8) as unknown as Record<string, unknown>;
    fn(e);
    expect(checkEnvelopeShape(e).ok).toBe(false);
  });
});

// --- discovery helpers (sections 1 and 5) -----------------------------------------

describe("peer url helpers", () => {
  it("normalises bare ws URLs onto the /p2p path", () => {
    expect(normalizePeerUrl("ws://relay.example.ve:8788")).toBe("ws://relay.example.ve:8788/p2p");
    expect(normalizePeerUrl("  ws://relay.example.ve:8788/some/path ")).toBe("ws://relay.example.ve:8788/some/path");
    expect(normalizePeerUrl("wss://relay.example.ve/p2p")).toBe("wss://relay.example.ve/p2p");
    expect(normalizePeerUrl("http://relay.example.ve:8788")).toBeNull();
    expect(normalizePeerUrl("not a url")).toBeNull();
  });

  it("parses the x-vrem-peers header", () => {
    expect(parsePeerHeader(null)).toEqual([]);
    expect(parsePeerHeader("ws://a:1/p2p, ws://b:2/p2p ,,ws://c:3/p2p")).toEqual(["ws://a:1/p2p", "ws://b:2/p2p", "ws://c:3/p2p"]);
    expect(parsePeerHeader(Array(12).fill("ws://x:1").join(","))).toHaveLength(8);
  });
});

// --- configuration (sections 9 and 10): data, not code; off is the default -------

describe("p2p config: data, not code; off is the default", () => {
  it("is off when no file exists and no env seeds are set", async () => {
    expect(await loadP2PConfig({ VREM_P2P_PATH: "test/p2p/fixtures/no-such-config.json" })).toBeNull();
    expect(p2pBootLine(null)).toContain("off");
  });

  it("reads the documented file shape", async () => {
    const cfg = await loadP2PConfig({ VREM_P2P_PATH: "test/p2p/fixtures/p2p.json" });
    expect(cfg).not.toBeNull();
    expect(cfg!.origin).toBe("0f0e0d0c-0b0a-4938-8726-35d4c9b1a2f3");
    expect(cfg!.listen).toEqual({ enabled: true, port: 8790 });
    expect(cfg!.advertise).toBe("ws://this-relay.example.ve:8788/p2p");
    expect(cfg!.seeds).toEqual(["ws://seed.example.ve:8788/p2p"]);
  });

  it("lets env win per key, and generates an origin when none is set", async () => {
    const cfg = await loadP2PConfig({
      VREM_P2P_PATH: "test/p2p/fixtures/p2p.json",
      VREM_P2P_LISTEN: "0",
      VREM_P2P_PORT: "0",
      VREM_P2P_SEEDS: "ws://env-seed.example.ve:1",
    });
    expect(cfg!.listen).toEqual({ enabled: false, port: 0 });
    expect(cfg!.seeds).toEqual(["ws://env-seed.example.ve:1/p2p"]);
    expect(cfg!.origin!.length).toBeGreaterThan(0);

    const generated = await loadP2PConfig({ VREM_P2P_PATH: "test/p2p/fixtures/no-such-config.json", VREM_P2P_SEEDS: "ws://s:1" });
    expect(generated).not.toBeNull();
    expect(generated!.origin).not.toBe("0f0e0d0c-0b0a-4938-8726-35d4c9b1a2f3");
  });
});
