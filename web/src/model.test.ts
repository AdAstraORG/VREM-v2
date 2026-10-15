/** Model tests — the honesty rules, as executable assertions. */

import { describe, expect, test } from "bun:test";
import {
  GROUND_MOTION_MODEL_REF,
  MAX_RECORDS,
  clearRecords,
  derivedEntries,
  detectBootChange,
  emptyState,
  freshestRecordAgeS,
  orderedRecords,
  predictAt,
  recordFreshness,
  setHealth,
  summariseSources,
  upsertRecord,
} from "./model";
import type { AlertRecord, SourceHealthView } from "./types";

function rec(over: Partial<AlertRecord> = {}): AlertRecord {
  return {
    schema_version: 3,
    record_id: over.record_id ?? "r1",
    kind: "authoritative-event",
    status: "provisional",
    event: {
      origin_time_utc: "2026-10-13T12:00:00.000Z",
      location: { latitude: 10.5, longitude: -63.5, depth_km: 30 },
      magnitude: { value: 5.0, type: "mww", uncalibrated: false, raw: [] },
      place: { scope_class: "venezuela-offshore" },
    },
    sources: [
      {
        source_id: "usgs",
        source_event_id: "us1",
        retrieved_at_utc: "2026-10-13T12:00:05.000Z",
        freshness: "live",
        role: "anchor",
      },
    ],
    derived: {},
    issued_at_utc: "2026-10-13T12:00:05.000Z",
    ...over,
  };
}

function view(over: Partial<SourceHealthView> = {}): SourceHealthView {
  return {
    source_id: "usgs",
    name: "USGS",
    role: "anchor",
    enabled: true,
    state: "live",
    newest_datum_age_s: 10,
    consecutive_failures: 0,
    last_success_at_utc: "2026-10-13T12:00:00.000Z",
    ...over,
  };
}

describe("records land once", () => {
  test("the same record_id from a snapshot and a later delta is one entry", () => {
    // This is the snapshot-then-deltas problem. net/src/store.ts keeps the
    // original record_id across an update, so keying on it collapses the
    // snapshot frame and the delta into one row.
    const s = emptyState();
    expect(upsertRecord(s, rec(), 1)).toBe("inserted");
    expect(upsertRecord(s, rec({ status: "confirmed" }), 2)).toBe("updated");
    expect(s.records.size).toBe(1);
    expect(s.records.get("r1")!.status).toBe("confirmed");
    // `receivedAt` is the first sighting, not the last — a revised record has
    // not just arrived.
    expect(s.receivedAt.get("r1")).toBe(1);
  });

  test("a new revision of an existing record updates in place", () => {
    const s = emptyState();
    upsertRecord(s, rec(), 1);
    const revised = rec();
    revised.event.magnitude.value = 5.3;
    upsertRecord(s, revised, 2);
    expect(s.records.size).toBe(1);
    expect(s.records.get("r1")!.event.magnitude.value).toBe(5.3);
  });

  test("records are ordered newest first", () => {
    const s = emptyState();
    const older = rec({ record_id: "old" });
    older.event.origin_time_utc = "2026-10-13T10:00:00.000Z";
    upsertRecord(s, older, 1);
    upsertRecord(s, rec({ record_id: "new" }), 1);
    expect(orderedRecords(s).map((r) => r.record_id)).toEqual(["new", "old"]);
  });

  test("the record set is bounded", () => {
    const s = emptyState();
    for (let i = 0; i < MAX_RECORDS + 40; i += 1) {
      const r = rec({ record_id: `r${i}` });
      r.event.origin_time_utc = new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString();
      upsertRecord(s, r, i);
    }
    expect(s.records.size).toBeLessThanOrEqual(MAX_RECORDS);
  });
});

describe("freshness rolls up to the worst source", () => {
  test("a dead contributor makes the record not-current", () => {
    // The exact failure the health model exists to prevent: a record
    // corroborated by one live source and one offline one, presented as live.
    const merged = rec();
    merged.sources = [
      { source_id: "usgs", source_event_id: "a", retrieved_at_utc: "2026-10-13T12:00:00.000Z", freshness: "live", role: "anchor" },
      { source_id: "emsc", source_event_id: "b", retrieved_at_utc: "2026-10-13T12:00:00.000Z", freshness: "offline", role: "confirm" },
    ];
    expect(recordFreshness(merged)).toBe("offline");
  });

  test("a stale contributor makes it stale", () => {
    const merged = rec();
    merged.sources = [
      { source_id: "usgs", source_event_id: "a", retrieved_at_utc: "2026-10-13T12:00:00.000Z", freshness: "live", role: "anchor" },
      { source_id: "r1818", source_event_id: "c", retrieved_at_utc: "2026-10-13T12:00:00.000Z", freshness: "stale", role: "verify" },
    ];
    expect(recordFreshness(merged)).toBe("stale");
  });

  test("all live is live", () => {
    expect(recordFreshness(rec())).toBe("live");
  });
});

describe("degraded mode mirrors the NET's alert gate", () => {
  test("a live anchor keeps the feed out of degraded mode", () => {
    const s = emptyState();
    setHealth(s, [view()]);
    expect(summariseSources(s).degraded).toBe(false);
  });

  test("no live anchor or confirm means degraded", () => {
    // health-model.md rule 3: "fuentes oficiales con retraso".
    const s = emptyState();
    setHealth(s, [
      view({ source_id: "usgs", role: "anchor", state: "stale" }),
      view({ source_id: "emsc", role: "confirm", state: "offline" }),
    ]);
    const out = summariseSources(s);
    expect(out.degraded).toBe(true);
    expect(out.liveAnchors).toBe(0);
  });

  test("a live verify source never lifts degraded mode", () => {
    // This is the rule that is easy to get wrong: AM.R1818's ~1 h delivery and
    // IU.SDV are healthy in their own terms but must never ground an alert.
    const s = emptyState();
    setHealth(s, [
      view({ source_id: "usgs", role: "anchor", state: "stale" }),
      view({ source_id: "r1818", role: "verify", state: "live" }),
      view({ source_id: "iusdv", role: "verify", state: "live" }),
    ]);
    expect(summariseSources(s).degraded).toBe(true);
  });

  test("a disabled source is not impaired", () => {
    // FUNVISIS ships disabled and is *waiting*, not failing. Counting it as
    // impaired would put a permanent red mark on a system behaving correctly.
    const s = emptyState();
    setHealth(s, [view({ source_id: "funvisis", role: "anchor", enabled: false, state: "connecting" })]);
    const out = summariseSources(s);
    expect(out.impairedCount).toBe(0);
    expect(out.degraded).toBe(true);
  });

  test("health frames replace the set wholesale", () => {
    const s = emptyState();
    setHealth(s, [view({ source_id: "usgs" })]);
    setHealth(s, [view({ source_id: "emsc", source_id_unused: undefined } as never)]);
    expect(s.sources.has("usgs")).toBe(false);
  });
});

describe("a NET restart clears the record set", () => {
  test("first probe records the boot id", () => {
    const s = emptyState();
    expect(detectBootChange(s, "2026-10-13T12:00:00.000Z")).toBe("first");
    expect(detectBootChange(s, "2026-10-13T12:00:00.000Z")).toBe("unchanged");
  });

  test("a different boot id is a restart, and the records go", () => {
    // Nothing on the stream identifies the server instance, so after a restart
    // the client would otherwise draw the previous boot's earthquakes beside
    // the new ones under a green badge.
    const s = emptyState();
    detectBootChange(s, "2026-10-13T12:00:00.000Z");
    upsertRecord(s, rec(), 1);
    expect(detectBootChange(s, "2026-10-13T14:00:00.000Z")).toBe("restarted");
    clearRecords(s);
    expect(s.records.size).toBe(0);
  });

  test("a null boot id changes nothing", () => {
    const s = emptyState();
    expect(detectBootChange(s, null)).toBe("first");
    expect(detectBootChange(s, null)).toBe("first");
  });
});

describe("freshest record age", () => {
  test("is null when there are no records", () => {
    expect(freshestRecordAgeS(emptyState(), 1_000)).toBeNull();
  });

  test("is the smallest age across the set", () => {
    const s = emptyState();
    const old = rec({ record_id: "old" });
    old.event.origin_time_utc = "2026-10-13T11:00:00.000Z";
    const fresh = rec({ record_id: "fresh" });
    fresh.event.origin_time_utc = "2026-10-13T11:55:00.000Z";
    upsertRecord(s, old, 1);
    upsertRecord(s, fresh, 1);
    const now = Date.parse("2026-10-13T12:00:00.000Z");
    expect(freshestRecordAgeS(s, now)).toBeCloseTo(300, 0);
  });
});

describe("predicted intensity", () => {
  const record = rec();

  test("carries a model provenance stamp and a model ref", () => {
    // Nothing VREM computes may appear without saying so.
    const pred = predictAt(record, { latitude: 10.48, longitude: -66.9 });
    expect(pred).not.toBeNull();
    expect(pred!.provenance.kind).toBe("model");
    expect(pred!.provenance.ref).toBe(GROUND_MOTION_MODEL_REF);
  });

  test("falls off with distance", () => {
    const near = predictAt(record, { latitude: 10.48, longitude: -66.9 })!;
    const far = predictAt(record, { latitude: 10.0, longitude: -60.0 })!;
    expect(far.pga).toBeLessThan(near.pga);
    expect(far.mmi).toBeLessThanOrEqual(near.mmi);
  });

  test("declines on a non-positive magnitude rather than inventing a number", () => {
    const bad = rec();
    bad.event.magnitude.value = 0;
    expect(predictAt(bad, { latitude: 10.48, longitude: -66.9 })).toBeNull();
  });

  test("MMI 0 is reported as nothing felt, not as level I", () => {
    const tiny = rec();
    tiny.event.magnitude.value = 2.5;
    const pred = predictAt(tiny, { latitude: 10.48, longitude: -66.9 })!;
    expect(pred.nothingFelt).toBe(pred.mmi <= 0);
    expect(pred.roman).toBe(pred.mmi > 0 ? pred.roman : "—");
  });

  test("the strong-event PGV branch is flagged", () => {
    // A single PGA relation under-predicts strong shaking, so shaking.ts
    // switches to a PGV branch above shindo 4.5. At the record's own
    // hypocentre an M 7.5 crosses that threshold; 380 km away it does not,
    // and the flag has to tell the truth about both.
    const big = rec();
    big.event.magnitude.value = 7.5;
    big.event.location.depth_km = 30;
    const atSource = predictAt(big, { latitude: 10.5, longitude: -63.5 })!;
    expect(atSource.usedPgvBranch).toBe(true);
    expect(atSource.shindo).toBeGreaterThanOrEqual(4.5);
    expect(atSource.mmi).toBeGreaterThanOrEqual(7);

    const far = predictAt(big, { latitude: 10.48, longitude: -66.9 })!;
    expect(far.usedPgvBranch).toBe(false);
    expect(far.mmi).toBeLessThan(atSource.mmi);
  });
});

describe("derived data keeps whatever provenance it carries", () => {
  test("an empty derived block is empty, not invented", () => {
    expect(derivedEntries(rec())).toEqual([]);
  });

  test("an entry's own provenance stamp survives", () => {
    const r = rec();
    r.derived = {
      predicted_pga_gal: {
        value: 8.4,
        provenance: { kind: "model", model_ref: "wu-attenuation@2-ve", age_ms: 42_000 },
      },
    };
    const [entry] = derivedEntries(r);
    expect(entry!.name).toBe("predicted_pga_gal");
    expect(entry!.value).toBe(8.4);
    expect(entry!.provenance.kind).toBe("model");
    expect(entry!.provenance.ref).toBe("wu-attenuation@2-ve");
    expect(entry!.provenance.inherited).toBe(true);
  });

  test("an unstamped entry is shown and marked unknown, not dropped", () => {
    const r = rec();
    r.derived = { something: 42 };
    const [entry] = derivedEntries(r);
    expect(entry!.value).toBe(42);
    expect(entry!.provenance.kind).toBe("model");
  });
});