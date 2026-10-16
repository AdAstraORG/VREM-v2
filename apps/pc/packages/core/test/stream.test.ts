import { describe, expect, test } from "bun:test";

import { AlertSerial, dispatchStreamEvent, parseStreamEvent } from "../src/vrem/stream";
import type { AlertRecord, SourceHealthView, StreamEvent } from "../src/vrem/types";

function rec(over: Partial<AlertRecord> = {}): AlertRecord {
  return {
    schema_version: 3,
    record_id: "rec-1",
    kind: "authoritative-event",
    status: "confirmed",
    event: {
      origin_time_utc: "2026-10-15T12:00:00.000Z",
      location: { latitude: 10.5, longitude: -66.9, depth_km: 12 },
      magnitude: {
        value: 5.2,
        type: "Mw",
        uncalibrated: true,
        provenance: { kind: "source", source_ref: "usgs" },
      },
      place: { scope_class: "venezuela-mainland", state_name_es: "Distrito Capital", raw: "CARACAS" },
    },
    sources: [
      {
        source_id: "usgs",
        source_event_id: "us1234",
        retrieved_at_utc: "2026-10-15T12:00:10.000Z",
        freshness: "live",
        role: "anchor",
      },
    ],
    derived: {},
    issued_at_utc: "2026-10-15T12:00:20.000Z",
    ...over,
  };
}

const event = (e: StreamEvent): string => JSON.stringify(e);

describe("the frame parser", () => {
  test("reads a record frame", () => {
    const evt = parseStreamEvent(event({ type: "record", data: rec() }));
    expect(evt?.type).toBe("record");
  });

  test("reads an alert frame", () => {
    const evt = parseStreamEvent(event({ type: "alert", data: rec() }));
    expect(evt?.type).toBe("alert");
  });

  test("reads a health frame", () => {
    const evt = parseStreamEvent(event({ type: "health", data: [] }));
    expect(evt?.type).toBe("health");
  });

  test("a non-JSON frame is not ours, and is not fatal", () => {
    expect(parseStreamEvent(": ping 1760000000")).toBeNull();
    expect(parseStreamEvent("<html>")).toBeNull();
  });

  test("JSON that is not a stream event is not ours", () => {
    expect(parseStreamEvent(JSON.stringify({ hello: "world" }))).toBeNull();
    expect(parseStreamEvent(JSON.stringify({ type: "something-else", data: {} }))).toBeNull();
    expect(parseStreamEvent(JSON.stringify({ type: "record" }))).toBeNull();
    expect(parseStreamEvent(JSON.stringify([1, 2, 3]))).toBeNull();
  });
});

describe("the serial counter", () => {
  test("counts up per record, and separately", () => {
    const s = new AlertSerial();
    expect(s.next("a")).toBe(1);
    expect(s.next("a")).toBe(2);
    expect(s.next("b")).toBe(1);
    expect(s.next("a")).toBe(3);
  });

  test("forget drops one record's counter", () => {
    const s = new AlertSerial();
    s.next("a");
    s.next("a");
    s.forget("a");
    expect(s.next("a")).toBe(1);
  });

  test("is bounded — a long session cannot grow it without end", () => {
    const s = new AlertSerial();
    for (let i = 0; i < 1000; i++) s.next(`rec-${i}`);
    expect(s.size()).toBeLessThanOrEqual(256);
    // The most recent record is still tracked.
    expect(s.next("rec-999")).toBe(2);
  });
});

describe("the dispatch", () => {
  test("an alert frame is an alert, issued by the NET", () => {
    const action = dispatchStreamEvent({ type: "alert", data: rec() }, new AlertSerial());
    expect(action.kind).toBe("eew");
    if (action.kind !== "eew") return;
    expect(action.event).toBe("alert");
    expect(action.mapped.eew.status).toBe(1);
    expect(action.mapped.eew.author).toBe("vrem");
    expect(action.mapped.eew.id).toBe("rec-1");
  });

  test("a record frame is an advisory, not an alert", () => {
    const action = dispatchStreamEvent({ type: "record", data: rec() }, new AlertSerial());
    if (action.kind !== "eew") throw new Error("expected an eew action");
    expect(action.event).toBe("record");
    expect(action.mapped.eew.status).toBe(0);
  });

  test("a cancelled record is a cancellation, whatever the event", () => {
    const action = dispatchStreamEvent(
      { type: "record", data: rec({ status: "cancelled" }) },
      new AlertSerial(),
    );
    if (action.kind !== "eew") throw new Error("expected an eew action");
    expect(action.mapped.eew.status).toBe(3);
  });

  test("the serial moves forward so the state machine does not drop the update", () => {
    const s = new AlertSerial();
    const first = dispatchStreamEvent({ type: "record", data: rec() }, s);
    const second = dispatchStreamEvent({ type: "alert", data: rec() }, s);
    if (first.kind !== "eew" || second.kind !== "eew") throw new Error("expected eew actions");
    expect(first.mapped.eew.serial).toBe(1);
    expect(second.mapped.eew.serial).toBe(2);
  });

  test("the calibration status and provenance travel with the magnitude", () => {
    const action = dispatchStreamEvent({ type: "alert", data: rec() }, new AlertSerial());
    if (action.kind !== "eew") throw new Error("expected an eew action");
    expect(action.mapped.magnitude.uncalibrated).toBe(true);
    expect(action.mapped.magnitude.provenanceKind).toBe("source");
    expect(action.mapped.magnitude.provenanceRef).toBe("usgs");
  });

  test("the origin time reaches eq.time, which is what expiry is measured against", () => {
    const action = dispatchStreamEvent({ type: "alert", data: rec() }, new AlertSerial());
    if (action.kind !== "eew") throw new Error("expected an eew action");
    expect(action.mapped.eew.eq.time).toBe(Date.parse("2026-10-15T12:00:00.000Z"));
  });

  test("eq.max is the stated hole, not a fabricated intensity", () => {
    const action = dispatchStreamEvent({ type: "alert", data: rec() }, new AlertSerial());
    if (action.kind !== "eew") throw new Error("expected an eew action");
    expect(action.mapped.eew.eq.max).toBe(0);
  });

  test("the Spanish state name wins over the raw catalogue label", () => {
    const action = dispatchStreamEvent({ type: "alert", data: rec() }, new AlertSerial());
    if (action.kind !== "eew") throw new Error("expected an eew action");
    expect(action.mapped.eew.eq.loc).toBe("Distrito Capital");
  });

  test("health is health, not an alert", () => {
    const view = { source_id: "usgs", name: "USGS", role: "anchor", enabled: true, state: "live" } as SourceHealthView;
    const action = dispatchStreamEvent({ type: "health", data: [view] }, new AlertSerial());
    expect(action.kind).toBe("health");
    if (action.kind !== "health") return;
    expect(action.sources).toHaveLength(1);
  });

  test("a record arm whose data is not a record is ignored, never thrown on", () => {
    const action = dispatchStreamEvent({ type: "alert", data: { nope: true } } as unknown as StreamEvent, new AlertSerial());
    expect(action.kind).toBe("ignore");
  });
});
