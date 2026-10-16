/** VREM-NET spine tests: normalise (O1/O3), geography classifier, store
 * dedup + restart guard, health state machine, URL templates.
 *
 * The 2018 Carúpano fixture is a real USGS response (see the file's note);
 * its expected scope_class/VE code are pinned in fixtures/scenarios/ — the
 * normaliser must reproduce them from the live datasets, not from hardcoded
 * coordinates.
 *
 * Port 0 asks the OS for a free port before any import of index.ts (which
 * reads VREM_NET_PORT at module load and boots the whole NET): without it two
 * concurrent gate runs collide on 8787 and the suite dies mid-boot — seen for
 * real twice during the Phase-3 wave. node.test.ts has done this since birth. */

process.env["VREM_NET_PORT"] ??= "0";

import { describe, expect, it } from "bun:test";
import { join } from "node:path";

import { mayTrigger } from "../src/index.ts";
import { WaveformProber } from "../src/prober.ts";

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
    // v2 (D5): the published magnitude states where it came from.
    expect(r.event.magnitude.provenance).toEqual({ kind: "source", source_ref: "usgs:us1000gez7" });
    expect(r.schema_version).toBe(3);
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

describe("trigger policy (B3): roles decide, liveness decides", () => {
  it("an anchor at live triggers", async () => {
    const f = await loadReplayFixture();
    const r = normaliseFeature(f, ctx()).record!;
    expect(mayTrigger(r, () => true)).toBe(true);
  });

  it("an anchor that is not live does not", async () => {
    const f = await loadReplayFixture();
    const r = normaliseFeature(f, ctx()).record!;
    expect(mayTrigger(r, () => false)).toBe(false);
    expect(mayTrigger(r, (id) => id === "emsc")).toBe(false); // usgs is the only source here
  });

  it("a verify-role record never triggers, even fully live", async () => {
    const f = await loadReplayFixture();
    const r = normaliseFeature(f, ctx(usgsSource, "live")).record!;
    r.sources[0].role = "verify";
    expect(mayTrigger(r, () => true)).toBe(false);
  });

  it("a placeholder never triggers", async () => {
    const f = await loadReplayFixture();
    const r = normaliseFeature(f, ctx(usgsSource, "live")).record!;
    r.sources[0].role = "placeholder";
    expect(mayTrigger(r, () => true)).toBe(false);
  });
});

describe("waveform prober (B3): bracketing questions, honest states", () => {
  function stubFetch(responses: { status: number; bytes: number }[]) {
    let i = 0;
    const calls: string[] = [];
    const impl = (url: string) => {
      calls.push(url);
      const r = responses[Math.min(i++, responses.length - 1)];
      return new Response(r.bytes ? new ArrayBuffer(r.bytes) : null, { status: r.status });
    };
    return { impl, calls };
  }

  const r1818 = cfg.registry.sources.find((s) => s.source_id === "am-r1818")!;

  it("tail data means live", async () => {
    const h = new SourceHealth("am-r1818", r1818.freshness.stale_after_s, r1818.freshness.offline_after_s);
    const { impl } = stubFetch([{ status: 200, bytes: 5000 }]);
    const p = new WaveformProber(r1818, h, impl);
    await p.cycle(1_000_000);
    expect(h.current).toBe("live");
  });

  it("data only at the lag window reads live-with-age, and the age tells the truth", async () => {
    // The O2 state answers "is the source delivering within its descriptor's
    // expectations?" — R1818's thresholds tolerate its ~1 h latency, so data
    // an hour old is `live` BY ITS OWN DESCRIPTOR. Whether that may ever
    // ground an alert is the ROLE's job (verify: never). State and role are
    // different questions on purpose; conflating them hides one of the two.
    const h = new SourceHealth("am-r1818", r1818.freshness.stale_after_s, r1818.freshness.offline_after_s);
    const { impl } = stubFetch([
      { status: 404, bytes: 0 }, // tail: nothing real-time
      { status: 200, bytes: 72000 }, // lag (~1 h): data flows, slowly
    ]);
    const p = new WaveformProber(r1818, h, impl);
    await p.cycle(1_000_000);
    expect(h.current).toBe("live");
    const view = h.view(1_000_000, r1818.name, r1818.role, r1818.enabled);
    expect(view.newest_datum_age_s).toBeGreaterThanOrEqual(4200); // ~70 min: not real-time, and visible
    expect(view.role).toBe("verify");
  });

  it("nothing anywhere reads offline — IU.SDV's quiet, stated plainly", async () => {
    const iu = cfg.registry.sources.find((s) => s.source_id === "iu-sdv")!;
    const h = new SourceHealth("iu-sdv", iu.freshness.stale_after_s, iu.freshness.offline_after_s);
    const { impl } = stubFetch([
      { status: 404, bytes: 0 },
      { status: 404, bytes: 0 },
    ]);
    const p = new WaveformProber(iu, h, impl);
    await p.cycle(1_000_000);
    expect(h.current).toBe("offline");
  });

  it("probe URLs carry station params from the registry, not from code", async () => {
    const { calls } = stubFetch([{ status: 404, bytes: 0 }, { status: 404, bytes: 0 }]);
    const h = new SourceHealth("am-r1818", r1818.freshness.stale_after_s, r1818.freshness.offline_after_s);
    const p = new WaveformProber(r1818, h, impl(calls));
    await p.cycle(1_000_000);
    expect(calls[0]).toContain("station=R1818");
    expect(calls[0]).toContain("location=00");
    expect(calls[0]).toContain("start=");
  });
});

function impl(calls: string[]) {
  return (url: string) => {
    calls.push(url);
    return new Response(null, { status: 404 });
  };
}
