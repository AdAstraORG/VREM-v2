/** VREM-NET spine tests: normalise (O1/O3), geography classifier, store
 * dedup + restart guard, health state machine, URL templates.
 *
 * The 2018 Carúpano fixture is a real USGS response (see the file's note);
 * its expected scope_class/VE code are pinned in fixtures/scenarios/ — the
 * normaliser must reproduce them from the live datasets, not from hardcoded
 * coordinates. */

import { describe, expect, it } from "bun:test";
import { join } from "node:path";

import { Geography } from "../src/geo.ts";
import { SourceHealth } from "../src/health.ts";
import { magnitudeRank, normaliseFeature, type NormaliseContext } from "../src/normalise.ts";
import { substituteTemplates } from "../src/poller.ts";
import { RecordStore } from "../src/store.ts";
import { loadConfig } from "../src/registry.ts";
import type { AlertRecord, EventFeature, SourceDescriptor } from "../src/types.ts";

const cfg = await loadConfig();
const geo = await Geography.load(cfg.region);

const usgsSource: SourceDescriptor = cfg.registry.sources.find((s) => s.source_id === "usgs")!;
const emscSource: SourceDescriptor = cfg.registry.sources.find((s) => s.source_id === "emsc")!;

function ctx(source = usgsSource, freshness: "live" | "stale" | "offline" = "live"): NormaliseContext {
  return { source, region: cfg.region, geo, freshness, retrievedAt: new Date("2026-10-13T17:00:00Z") };
}

function feature(over: Record<string, unknown>, coords: number[], id = "test-feature"): EventFeature {
  return {
    id,
    properties: {
      mag: 5.2,
      magType: "mb",
      time: Date.parse("2026-10-13T16:50:00Z"),
      place: "somewhere",
      status: "automatic",
      type: "earthquake",
      ...over,
    },
    geometry: { coordinates: coords },
  };
}

async function loadReplayFixture(): Promise<EventFeature> {
  const feed = (await Bun.file(join(import.meta.dir, "fixtures", "usgs-2018-carupano.json")).json()) as { features: EventFeature[] };
  return feed.features[0];
}

describe("normalise: a real USGS feature becomes the O1 record", () => {
  it("reproduces the scenario fixture's expected scoping", async () => {
    const f = await loadReplayFixture();
    const { record, skipped } = normaliseFeature(f, ctx());
    expect(skipped).toBeNull();
    const r = record!;
    expect(r.kind).toBe("authoritative-event");
    expect(r.status).toBe("confirmed"); // USGS status: reviewed
    expect(r.event.magnitude.type).toBe("mww");
    expect(r.event.magnitude.value).toBe(7.3);
    expect(r.event.location.depth_km).toBeCloseTo(146.82, 2);
    expect(r.event.location.depth_constrained).toBe(false); // 146.8 km is measured, not the 10 km default
    expect(r.event.place?.scope_class).toBe("venezuela-offshore"); // sea east of the Paria margin
    expect(r.event.place?.state_name_es).toBe("Sucre");
    expect(r.event.place?.state_code).toBe("VE-R");
    expect(r.sources[0].role).toBe("anchor");
    expect(r.sources[0].source_event_id).toBe("us1000gez7");
    expect(r.schema_version).toBe(1);
    expect(r.derived).toEqual({});
  });

  it("flags the USGS 10 km fixed default as depth_constrained", () => {
    const { record } = normaliseFeature(feature({}, [-66.9, 10.5, 10]), ctx());
    expect(record!.event.location.depth_constrained).toBe(true);
  });

  it("clamps nonsense depth into the honest band", () => {
    const { record } = normaliseFeature(feature({}, [-66.9, 10.5, -8]), ctx());
    expect(record!.event.location.depth_km).toBe(0);
  });

  it("refuses what it should refuse", () => {
    expect(normaliseFeature(feature({ mag: 1.0 }, [-66.9, 10.5, 10]), ctx()).skipped).toBe("below-threshold");
    expect(normaliseFeature(feature({}, [2.35, 48.85, 10]), ctx()).skipped).toBe("outside"); // Paris
    const volcanic = feature({}, [-66.9, 10.5, 10]);
    volcanic.properties["type"] = "volcanic eruption";
    expect(normaliseFeature(volcanic, ctx()).skipped).toBe("not-earthquake");
  });

  it("keeps a neighbour below its higher bar", () => {
    // Port of Spain: foreign land inside the box. M5 does not alert on it.
    const { skipped } = normaliseFeature(feature({}, [-61.52, 10.65, 10]), ctx());
    expect(skipped).toBe("below-threshold");
  });
});

describe("geography: the classifier separates the D3 pair", () => {
  it("Cariaco 1997 is venezuela-mainland / Sucre", () => {
    const a = geo.classify(10.598, -63.486);
    expect(a.scope_class).toBe("venezuela-mainland");
    expect(a.state_code).toBe("VE-R");
  });

  it("Carúpano 2018 is venezuela-offshore / Sucre", () => {
    const a = geo.classify(10.7731, -62.9019);
    expect(a.scope_class).toBe("venezuela-offshore");
    expect(a.state_code).toBe("VE-R");
  });

  it("Trinidad is a neighbour, not Venezuelan offshore", () => {
    const a = geo.classify(10.65, -61.52);
    expect(a.scope_class).toBe("neighbour");
  });

  it("Caracas is the Distrito Capital", () => {
    const a = geo.classify(10.48304, -66.88477);
    expect(a.scope_class).toBe("venezuela-mainland");
    expect(a.state_code).toBe("VE-A");
    expect(a.state_name_es).toBe("Distrito Capital");
  });

  it("puts Paris outside", () => {
    expect(geo.classify(48.8566, 2.3522).scope_class).toBe("outside");
  });
});

describe("store: dedup, update, and the restart guard", () => {
  it("merges a second source's report into one record", async () => {
    const store = new RecordStore(cfg.region);
    const f = await loadReplayFixture();
    const a = normaliseFeature(f, ctx()).record!;
    const first = store.ingest(a);
    expect(first.action).toBe("inserted");

    // EMSC reports the same quake: close in time/epicentre/magnitude.
    const emscFeature: EventFeature = {
      id: "20261013_0000001",
      properties: {
        mag: 7.2,
        magtype: "m",
        time: "2018-08-21T21:31:40.0Z",
        lat: 10.8,
        lon: -62.95,
        depth: 140.0,
        flynn_region: "VENEZUELA",
        evtype: "ke",
        unid: "20261013_0000001",
      },
      geometry: { coordinates: [-62.95, 10.8, 140] },
    };
    const b = normaliseFeature(emscFeature, ctx(emscSource)).record!;
    const second = store.ingest(b);
    expect(second.action).toBe("merged");
    expect(second.record.record_id).toBe(a.record_id);
    expect(second.record.sources.length).toBe(2);
    // Both magnitudes survive verbatim; the published one is the anchor's.
    expect(second.record.event.magnitude.raw?.map((r) => r.source_id).sort()).toEqual(["emsc", "usgs"]);
    expect(second.record.event.magnitude.value).toBe(7.3);
    expect(second.record.event.magnitude.type).toBe("mww");
  });

  it("treats a same-source republication as an update, keeping the id", async () => {
    const store = new RecordStore(cfg.region);
    const f = await loadReplayFixture();
    const a = normaliseFeature(f, ctx()).record!;
    store.ingest(a);
    const revised = structuredClone(a);
    revised.status = "cancelled";
    const out = store.ingest(revised);
    expect(out.action).toBe("updated");
    expect(out.record.record_id).toBe(a.record_id);
    expect(out.record.status).toBe("cancelled");
  });

  it("age-suppresses history replayed after a boot", async () => {
    const store = new RecordStore(cfg.region);
    const f = await loadReplayFixture(); // origin 2018 — ancient against a 900 s guard
    const a = normaliseFeature(f, ctx()).record!;
    const out = store.ingest(a);
    expect(out.ageSuppressed).toBe(true);
  });
});

describe("health: the O2 state machine", () => {
  it("walks connecting -> live -> stale -> offline", () => {
    const h = new SourceHealth("x", 600, 3600);
    expect(h.current).toBe("connecting");
    const t0 = 1_000_000;
    h.onPollSuccess(t0, t0 - 30_000); // datum 30 s old
    expect(h.current).toBe("live");
    h.tick(t0 + 700_000); // datum now ~12 min old: stale, still polled
    expect(h.current).toBe("stale");
    h.tick(t0 + 4_000_000); // > offline_after_s
    expect(h.current).toBe("offline");
    h.onPollSuccess(t0 + 4_100_000, t0 + 4_100_000); // fresh datum rescues it
    expect(h.current).toBe("live");
  });

  it("a datum can never carry 'connecting'", () => {
    const h = new SourceHealth("x", 600, 3600);
    expect(h.freshnessForRecord(0)).toBe("stale");
  });

  it("poll failures offline a source that never answered", () => {
    const h = new SourceHealth("x", 600, 3600);
    h.onPollFailure(5_000_000, "HTTP 500");
    expect(h.current).toBe("offline");
  });
});

describe("plumbing", () => {
  it("magnitude precedence prefers moment types", () => {
    expect(magnitudeRank("mww")).toBeLessThan(magnitudeRank("mb"));
    expect(magnitudeRank("m")).toBeLessThan(magnitudeRank("ml"));
  });

  it("URL templates are data-driven windows", () => {
    const out = substituteTemplates("https://x/query?starttime={window_start_iso}&s={probe_start_iso}&e={probe_end_iso}", Date.parse("2026-10-13T17:00:00Z"));
    expect(out).toContain("starttime=2026-10-13T16:50:00");
    expect(out).toContain("s=2026-10-13T16:58:00");
    expect(out).toContain("e=2026-10-13T17:00:00");
  });
});
