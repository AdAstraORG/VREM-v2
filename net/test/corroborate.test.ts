/** Corroboration tests — the `observed` → `trusted` contract (N11).
 *
 * The tests that matter most are the two the design turns on:
 *
 *   - "availability alone never reads corroborated" — the measured fact that the
 *     probers cannot supply ENERGY (Steim-2 MiniSEED, no ASCII route) means the
 *     only honest verdict without a decoder is `not-measurable`, STATED.
 *   - "the spatial gate is geometry, not opinion" — AM.R1818 (~6.3 km) qualifies
 *     for the one registered node; a Mérida instrument (~500 km) does not.
 *
 * A report is DATA: every test also pins `promotes: false`, because the
 * promotion is a human registry edit (§3), never this module's output. */

import { describe, expect, it } from "bun:test";

import {
  Corroborator,
  DEFAULT_CORROBORATION,
  dataselectReferencePort,
  resolveCorroborationConfig,
  type CorroborationInput,
  type ReferenceObservation,
  type ReferencePort,
} from "../src/corroborate.ts";
import { greatCircleKm } from "../src/geo.ts";
import { fillDataselectUrl } from "../src/prober.ts";
import type { SourceDescriptor } from "../src/types.ts";

const NOW = Date.parse("2026-10-15T18:00:00Z");

/** The one registered node — a table in Caracas (config/nodes.json). */
const NODE = { lat: 10.483015, lon: -66.884773 };
/** AM.R1818, ~6.3 km away — the measured closest instrument. */
const R1818 = { lat: 10.4775, lon: -66.8276 };
/** Mérida, ~500 km away — far outside any corroboration distance. */
const MERIDA = { lat: 8.5936, lon: -71.1473 };

function ref(station: string, lat: number, lon: number, obs: ReferenceObservation): ReferencePort {
  return { source_id: `s-${station}`, station, latitude: lat, longitude: lon, observe: async () => obs };
}

function det(t: string, peak: number | null, floor: number | null = 0.001): CorroborationInput {
  return { detection_id: `d-${t}`, origin_time_utc: t, node_peak_g: peak, node_floor_g: floor };
}

/** A reference that co-detects: peak/floor = 30, well above the ×3 bar. */
const SEES: ReferenceObservation = { availability: "data", energy: { peak_counts: 300, floor_counts: 10 } };
/** A reference with data that shows nothing: peak/floor = 2, below the bar. */
const BLIND: ReferenceObservation = { availability: "data", energy: { peak_counts: 20, floor_counts: 10 } };

const T1 = "2026-10-15T10:00:00Z";
const T2 = "2026-10-15T11:00:00Z";
const T3 = "2026-10-15T12:00:00Z";
const T4 = "2026-10-15T13:00:00Z";

describe("corroboration (N11): the spatial gate is geometry, not opinion", () => {
  it("AM.R1818 qualifies for the Caracas node; a Mérida instrument does not", () => {
    expect(greatCircleKm(NODE.lat, NODE.lon, R1818.lat, R1818.lon)).toBeLessThan(DEFAULT_CORROBORATION.max_reference_km);
    expect(greatCircleKm(NODE.lat, NODE.lon, R1818.lat, R1818.lon)).toBeGreaterThan(5);
    expect(greatCircleKm(NODE.lat, NODE.lon, MERIDA.lat, MERIDA.lon)).toBeGreaterThan(DEFAULT_CORROBORATION.max_reference_km);
  });

  it("with only a far reference, the verdict names the NETWORK, not the node", async () => {
    const c = new Corroborator([ref("IU.SDV", MERIDA.lat, MERIDA.lon, SEES)]);
    const r = await c.report("n1", NODE.lat, NODE.lon, [det(T1, 0.03)], NOW);
    expect(r.verdict).toBe("not-measurable");
    expect(r.reason).toContain("no reference instrument within");
    expect(r.references_used).toHaveLength(0);
    expect(r.events[0].availability).toBe("no-reference");
    expect(r.promotes).toBe(false);
  });

  it("the nearest in-range instrument is consulted first", async () => {
    const near = ref("AM.R1818", R1818.lat, R1818.lon, SEES);
    const far = ref("AM.RXXXX", 10.35, -66.80, SEES); // ~17 km, still in range
    const c = new Corroborator([far, near]); // deliberately unordered
    const r = await c.report("n1", NODE.lat, NODE.lon, [det(T1, 0.03)], NOW);
    expect(r.references_used).toHaveLength(2); // both in range, so the choice is real
    expect(r.events[0].reference?.station).toBe("AM.R1818");
    expect(r.references_used[0].station).toBe("AM.R1818");
  });
});

describe("corroboration (N11): availability alone never reads corroborated", () => {
  it("a recording reference with no decoder yields not-measurable, STATED", async () => {
    // The measured state today: the prober reaches the bytes but cannot decode
    // Steim-2, so energy is null. The verdict must not be "corroborated".
    const c = new Corroborator([ref("AM.R1818", R1818.lat, R1818.lon, { availability: "data", energy: null })]);
    const r = await c.report("n1", NODE.lat, NODE.lon, [det(T1, 0.03), det(T2, 0.03), det(T3, 0.03)], NOW);
    expect(r.verdict).toBe("not-measurable");
    expect(r.verdict).not.toBe("corroborated");
    expect(r.reason).toContain("energy axis could not be read");
    expect(r.reason).toContain("necessary and not sufficient");
    expect(r.events_unjudged).toBe(3);
    expect(r.events[0].note).toContain("no reference decoder wired");
    expect(r.promotes).toBe(false);
  });

  it("no data is not a disagreement — an absence of data is not an absence of shaking", async () => {
    const c = new Corroborator([ref("AM.R1818", R1818.lat, R1818.lon, { availability: "no-data" })]);
    const r = await c.report("n1", NODE.lat, NODE.lon, [det(T1, 0.03)], NOW);
    expect(r.verdict).toBe("not-measurable");
    expect(r.events_disagreed).toBe(0);
    expect(r.events[0].availability).toBe("no-data");
    expect(r.events[0].agreement).toBe("unjudged");
  });

  it("an unreachable nearest falls through to the next in-range instrument", async () => {
    const near = ref("AM.R1818", R1818.lat, R1818.lon, { availability: "unreachable", detail: "timeout" });
    const next = ref("AM.RXXXX", 10.35, -66.80, SEES);
    const c = new Corroborator([near, next]);
    const r = await c.report("n1", NODE.lat, NODE.lon, [det(T1, 0.03)], NOW);
    expect(r.references_used).toHaveLength(2);
    expect(r.events[0].reference?.station).toBe("AM.RXXXX");
    expect(r.events[0].agreement).toBe("agrees");
  });
});

describe("corroboration (N11): the energy axis, once a decoder exists", () => {
  it("≥3 co-detections with a disagreement records corroborated", async () => {
    let i = 0;
    const seq = [SEES, SEES, SEES, BLIND]; // three sees, one blind
    const c = new Corroborator([
      { source_id: "s", station: "AM.R1818", latitude: R1818.lat, longitude: R1818.lon, observe: async () => seq[i++]! },
    ]);
    const r = await c.report("n1", NODE.lat, NODE.lon, [det(T1, 0.03), det(T2, 0.03), det(T3, 0.03), det(T4, 0.03)], NOW);
    expect(r.verdict).toBe("corroborated");
    expect(r.events_agreed).toBe(3);
    expect(r.events_disagreed).toBe(1);
    expect(r.never_disagreed).toBe(false);
    expect(r.reason).toContain("with 1 disagreement");
    expect(r.promotes).toBe(false);
  });

  it("a reference that had data and saw nothing is a refutation", async () => {
    const c = new Corroborator([ref("AM.R1818", R1818.lat, R1818.lon, BLIND)]);
    const r = await c.report("n1", NODE.lat, NODE.lon, [det(T1, 0.03), det(T2, 0.03)], NOW);
    expect(r.verdict).toBe("refuted");
    expect(r.events_disagreed).toBe(2);
    expect(r.events[0].note).toContain("NO transient");
  });

  it("agreement with no disagreement is corroborated BUT flagged (§3)", async () => {
    const c = new Corroborator([ref("AM.R1818", R1818.lat, R1818.lon, SEES)]);
    const r = await c.report("n1", NODE.lat, NODE.lon, [det(T1, 0.03), det(T2, 0.03), det(T3, 0.03)], NOW);
    expect(r.verdict).toBe("corroborated");
    expect(r.never_disagreed).toBe(true);
    expect(r.reason).toContain("broken accelerometer");
  });

  it("co-detection stands when the node reports no amplitude", async () => {
    const c = new Corroborator([ref("AM.R1818", R1818.lat, R1818.lon, SEES)]);
    const r = await c.report("n1", NODE.lat, NODE.lon, [det(T1, null), det(T2, null), det(T3, null)], NOW);
    expect(r.verdict).toBe("corroborated");
    expect(r.events[0].note).toContain("no usable amplitude");
  });

  it("a grossly different transient ratio disagrees; a matching one agrees", async () => {
    // node snr = 0.03/0.001 = 30; ref snr = 30 → agrees
    const ok = new Corroborator([ref("AM.R1818", R1818.lat, R1818.lon, SEES)]);
    expect((await ok.report("n", NODE.lat, NODE.lon, [det(T1, 0.03)], NOW)).events[0].agreement).toBe("agrees");
    // node snr = 0.0003/0.001 = 0.3; ref snr = 30 → 2 dex apart → disagrees
    const bad = new Corroborator([ref("AM.R1818", R1818.lat, R1818.lon, SEES)]);
    const r = await bad.report("n", NODE.lat, NODE.lon, [det(T1, 0.0003)], NOW);
    expect(r.events[0].agreement).toBe("disagrees");
    expect(r.events[0].note).toContain("differ by");
  });

  it("a co-detection with a wrong amplitude is NOT 'the reference saw nothing'", async () => {
    // The reference sees a transient (snr 30); the node reports snr 0.3 → 2 dex.
    const c = new Corroborator([ref("AM.R1818", R1818.lat, R1818.lon, SEES)]);
    const r = await c.report("n1", NODE.lat, NODE.lon, [det(T1, 0.0003), det(T2, 0.0003), det(T3, 0.0003)], NOW);
    expect(r.events_co_detected).toBe(3); // the reference DID record the shaking
    expect(r.events_agreed).toBe(0); // but the amplitudes do not agree
    expect(r.events[0].co_detected).toBe(true);
    expect(r.events[0].agreement).toBe("disagrees");
    expect(r.verdict).not.toBe("refuted"); // it did not see nothing
    expect(r.reason).toContain("3 co-detected");
  });

  it("an unreadable energy axis is co_detected null, not false", async () => {
    const c = new Corroborator([ref("AM.R1818", R1818.lat, R1818.lon, { availability: "data", energy: null })]);
    const r = await c.report("n1", NODE.lat, NODE.lon, [det(T1, 0.03)], NOW);
    expect(r.events[0].co_detected).toBeNull();
    expect(r.events[0].co_detected).not.toBe(false);
  });

  it("too few events over a short window is insufficient, stated", async () => {
    const c = new Corroborator([ref("AM.R1818", R1818.lat, R1818.lon, SEES)]);
    const r = await c.report("n1", NODE.lat, NODE.lon, [det(T1, 0.03)], NOW);
    expect(r.verdict).toBe("insufficient");
    expect(r.reason).toContain("< 3");
    expect(r.reason).toContain("< 24 h");
  });
});

describe("corroboration (N11): config is data, with a safe fallback", () => {
  it("the region block overrides the defaults; absence falls back", () => {
    const withBlock = resolveCorroborationConfig({
      corroboration: { ...DEFAULT_CORROBORATION, max_reference_km: 40, min_events: 5 },
    } as never);
    expect(withBlock.max_reference_km).toBe(40);
    expect(withBlock.min_events).toBe(5);
    expect(resolveCorroborationConfig(undefined).max_reference_km).toBe(DEFAULT_CORROBORATION.max_reference_km);
  });

  it("the real region config carries the block and it loads", async () => {
    const { loadConfig } = await import("../src/registry.ts");
    const cfg = await loadConfig();
    const resolved = resolveCorroborationConfig(cfg.region);
    expect(resolved.max_reference_km).toBe(25);
    expect(resolved.min_events).toBe(3);
  });
});

describe("corroboration (N11): the availability port is real and energy-less", () => {
  const source = {
    source_id: "am-r1818",
    kind: "waveform",
    endpoints: [
      { purpose: "waveform", tier: "primary", url: "https://x/query?station=R1818&start={probe_start_iso}&end={probe_end_iso}" },
    ],
    poll: { interval_s: 600, timeout_s: 30 },
  } as unknown as SourceDescriptor;

  it("bytes present → data with energy null; empty → no-data", async () => {
    const withBytes = dataselectReferencePort(source, "R1818", R1818.lat, R1818.lon, async () => new Response(new ArrayBuffer(512), { status: 200 }));
    expect(await withBytes.observe(0, 30_000)).toEqual({ availability: "data", energy: null });

    const empty = dataselectReferencePort(source, "R1818", R1818.lat, R1818.lon, async () => new Response(null, { status: 404 }));
    expect(await empty.observe(0, 30_000)).toEqual({ availability: "no-data" });
  });

  it("a transport failure reads unreachable, not no-data", async () => {
    const boom = dataselectReferencePort(source, "R1818", R1818.lat, R1818.lon, async () => {
      throw new Error("ECONNRESET");
    });
    const obs = await boom.observe(0, 30_000);
    expect(obs.availability).toBe("unreachable");
  });

  it("fillDataselectUrl carries absolute times into the probe tokens", () => {
    const url = fillDataselectUrl("https://x?start={probe_start_iso}&end={probe_end_iso}", 0, 30_000);
    expect(url).toContain("start=1970-01-01T00:00:00");
    expect(url).toContain("end=1970-01-01T00:00:30");
  });
});
