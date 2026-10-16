import { describe, expect, test } from "bun:test";

import { nodePosition, rtsFromNodes, stationFromNode, stationMetadata } from "../src/vrem/nodes";
import type { NodeCoverage, NodeHealthView } from "../src/vrem/types";

function node(over: Partial<NodeHealthView> = {}): NodeHealthView {
  return {
    node_id: "node-a",
    trust: "trusted",
    role: "verify",
    state: "live",
    clock_offset_estimate_ms: 12,
    clock_verdict: "ok",
    frames_accepted: 100,
    observations_accepted: 900,
    open_outage: false,
    last_frame_at_utc: "2026-10-15T12:00:00.000Z",
    latitude: 10.5,
    longitude: -66.9,
    ...over,
  };
}

const measured = (peak_g: number | null): NodeCoverage => ({
  coverage: "measured",
  samples: 600,
  peak_g,
  window: { start_utc: "2026-10-15T11:59:00.000Z", end_utc: "2026-10-15T12:00:00.000Z" },
});

const unknown = (reason: "no-data-yet" | "silent" | "out-of-window"): NodeCoverage => ({
  coverage: "unknown",
  reason,
});

describe("a node's position", () => {
  test("a registered node has one", () => {
    expect(nodePosition(node())).toEqual({ lon: -66.9, lat: 10.5 });
  });

  test("an unregistered node has none — no placement, not a guessed one", () => {
    expect(nodePosition(node({ trust: "unregistered", latitude: null, longitude: null }))).toBeNull();
    expect(stationMetadata(node({ latitude: null, longitude: null }))).toBeNull();
  });

  test("a non-finite coordinate is not a position", () => {
    expect(nodePosition(node({ latitude: Number.NaN }))).toBeNull();
  });
});

describe("a node's reading", () => {
  test("no position means no station, whatever the coverage", () => {
    const r = stationFromNode(node({ latitude: null, longitude: null }), measured(0.05));
    expect(r).toEqual({ kind: "absent", reason: "no-position" });
  });

  test("unknown coverage is not a reading — a silent node is never intensity 0", () => {
    for (const reason of ["no-data-yet", "silent", "out-of-window"] as const) {
      const r = stationFromNode(node(), unknown(reason));
      expect(r).toEqual({ kind: "absent", reason: "no-coverage" });
    }
  });

  test("a measured window with a null peak is an absence with a reason", () => {
    expect(stationFromNode(node(), measured(null))).toEqual({ kind: "absent", reason: "no-peak" });
  });

  test("a small measured peak is a station, and not an alert", () => {
    const r = stationFromNode(node(), measured(0.001));
    if (r.kind !== "station") throw new Error("expected a station");
    expect(r.station.i).toBe(1);
    expect(r.station.alert).toBe(false);
    expect(r.station.pga).toBe(0.001);
  });

  test("1 g is MMI VIII at display index 7, and it alerts", () => {
    const r = stationFromNode(node(), measured(1));
    if (r.kind !== "station") throw new Error("expected a station");
    expect(r.station.i).toBe(7);
    expect(r.station.alert).toBe(true);
  });

  test("the position rides beside the reading, for the map's join", () => {
    const r = stationFromNode(node(), measured(0.05));
    if (r.kind !== "station") throw new Error("expected a station");
    expect(r.lon).toBe(-66.9);
    expect(r.lat).toBe(10.5);
  });
});

describe("a poll's worth of nodes", () => {
  test("only nodes with a reading become stations; the rest are stated absences", () => {
    const health = [
      node({ node_id: "live" }),
      node({ node_id: "silent" }),
      node({ node_id: "unplaced", latitude: null, longitude: null }),
    ];
    const coverage = {
      live: measured(0.2),
      silent: unknown("silent"),
      unplaced: measured(0.2),
    };
    const { rts, absent } = rtsFromNodes({ health, coverage, time: 1234 });

    expect(Object.keys(rts.station)).toEqual(["live"]);
    expect(absent).toEqual([
      { node_id: "silent", reason: "no-coverage" },
      { node_id: "unplaced", reason: "no-position" },
    ]);
  });

  test("a node with no coverage entry at all is absent, not zero", () => {
    const { rts, absent } = rtsFromNodes({ health: [node()], coverage: {}, time: 0 });
    expect(rts.station).toEqual({});
    expect(absent).toEqual([{ node_id: "node-a", reason: "no-coverage" }]);
  });

  test("the frame carries the time and no fabricated box or town list", () => {
    const { rts } = rtsFromNodes({ health: [node()], coverage: { "node-a": measured(0.2) }, time: 4242 });
    expect(rts.time).toBe(4242);
    expect(rts.box).toEqual({});
    expect(rts.int).toEqual([]);
  });
});

describe("a node's metadata", () => {
  test("a placed node yields a position entry", () => {
    expect(stationMetadata(node())).toEqual({ info: [{ code: 0, lat: 10.5, lon: -66.9 }] });
  });

  test("code 0 is the stated 'no town code yet', which names no place", () => {
    // The municipio code is the grid's to give (region.json, GLM's lane). Until
    // then the fork reads 0 as "no code" and renders an unnamed place — rather
    // than naming the wrong town with an unrelated number.
    const meta = stationMetadata(node());
    expect(meta?.info[0]?.code).toBe(0);
  });
});
