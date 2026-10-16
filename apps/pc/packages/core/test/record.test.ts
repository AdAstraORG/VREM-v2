/**
 * The alert mapping's contract.
 *
 * The two things these tests guard are the two the mapping is *not* allowed to
 * get from a rename: which announcement code a record carries (a cancelled
 * alert that arrives as a warning stays on screen) and whether the calibration
 * status survives the trip into a display model that has no field for it.
 */

import { describe, expect, test } from "bun:test";

import { EEW_STATUS, VREM_AUTHOR, originTimeMs, toEewData, toEewStatus } from "../src/vrem/record";
import type { AlertRecord } from "../src/vrem/types";

function makeRecord(overrides: Partial<AlertRecord> = {}): AlertRecord {
  return {
    schema_version: 3,
    record_id: "usgs-2026abc",
    kind: "authoritative-event",
    status: "confirmed",
    event: {
      origin_time_utc: "2026-10-15T12:34:56.000Z",
      location: { latitude: 10.5, longitude: -66.9, depth_km: 12.3 },
      magnitude: {
        value: 5.4,
        type: "mww",
        uncalibrated: false,
        provenance: { kind: "source", source_ref: "usgs" },
        raw: [],
      },
      place: {
        raw: "10 km NE of Caracas",
        scope_class: "venezuela-mainland",
        state_name_es: "Miranda",
      },
    },
    sources: [
      {
        source_id: "usgs",
        source_event_id: "2026abc",
        retrieved_at_utc: "2026-10-15T12:35:10.000Z",
        freshness: "live",
        role: "anchor",
      },
    ],
    derived: {},
    issued_at_utc: "2026-10-15T12:35:10.000Z",
    ...overrides,
  };
}

const opts = { event: "alert" as const, serial: 1 };

describe("the announcement code", () => {
  test("an alert event is a hard alert", () => {
    expect(toEewStatus(makeRecord(), "alert")).toBe(EEW_STATUS.ALERT);
  });

  test("a bare record is a warning", () => {
    expect(toEewStatus(makeRecord(), "record")).toBe(EEW_STATUS.WARN);
  });

  test("withdrawal wins over the event it arrived on", () => {
    // Both events: a cancellation must reach the pipeline as a cancellation, or
    // the alert box stays up over ground that is no longer shaking.
    const cancelled = makeRecord({ status: "cancelled" });
    expect(toEewStatus(cancelled, "alert")).toBe(EEW_STATUS.CANCEL);
    expect(toEewStatus(cancelled, "record")).toBe(EEW_STATUS.CANCEL);
  });

  test("a provisional record is NOT downgraded when the NET raised it", () => {
    // The trap: mapping lifecycle → loudness would turn a deliberate alert into
    // a warning. The NET already gated it with `mayTrigger`; this client's job
    // is to show what it was sent.
    const provisional = makeRecord({ status: "provisional" });
    expect(toEewStatus(provisional, "alert")).toBe(EEW_STATUS.ALERT);
  });

  test("a revised record is still an alert", () => {
    expect(toEewStatus(makeRecord({ status: "revised" }), "alert")).toBe(EEW_STATUS.ALERT);
  });

  test("the codes are TREM-Lite's own", () => {
    expect(EEW_STATUS.WARN).toBe(0);
    expect(EEW_STATUS.ALERT).toBe(1);
    expect(EEW_STATUS.CANCEL).toBe(3);
  });
});

describe("the author is the issuer, not the upstream agency", () => {
  test("every mapped alert is authored by VREM-NET", () => {
    expect(toEewData(makeRecord(), opts).eew.author).toBe(VREM_AUTHOR);
  });

  test("the upstream agency is not lost — it rides in sources", () => {
    const mapped = toEewData(makeRecord(), opts);
    expect(mapped.sources[0]?.source_id).toBe("usgs");
  });

  test("the author is the value the CWA gate now admits", async () => {
    // `lib/constants.ts`'s EEW_AUTHOR must contain this, or every alert is
    // silently dropped by `data.ts`'s filter. Asserted here so the two cannot
    // drift apart without a red test.
    const { EEW_AUTHOR } = await import("../src/lib/constants");
    expect([...EEW_AUTHOR]).toContain(VREM_AUTHOR);
  });
});

describe("the earthquake block", () => {
  test("position, depth and magnitude come through unchanged", () => {
    const { eq } = toEewData(makeRecord(), opts).eew;
    expect(eq.lat).toBe(10.5);
    expect(eq.lon).toBe(-66.9);
    expect(eq.depth).toBe(12.3);
    expect(eq.mag).toBe(5.4);
  });

  test("origin time becomes epoch milliseconds", () => {
    const { eq } = toEewData(makeRecord(), opts).eew;
    expect(eq.time).toBe(Date.parse("2026-10-15T12:34:56.000Z"));
    expect(originTimeMs(makeRecord())).toBe(eq.time);
  });

  test("issue time becomes epoch milliseconds too", () => {
    expect(toEewData(makeRecord(), opts).eew.time).toBe(Date.parse("2026-10-15T12:35:10.000Z"));
  });

  test("an unparseable origin time is NaN, which the state machine drops", () => {
    // `data.ts` guards on `item.eq?.time`, and NaN is falsy — so a record with
    // no usable time is discarded rather than drawn at the epoch.
    const broken = makeRecord({
      event: {
        ...makeRecord().event,
        origin_time_utc: "not a timestamp",
      },
    });
    const time = originTimeMs(broken);
    expect(Number.isNaN(time)).toBe(true);
    expect(Boolean(time)).toBe(false);
  });

  test("the Spanish state name is the place shown", () => {
    expect(toEewData(makeRecord(), opts).eew.eq.loc).toBe("Miranda");
  });

  test("the raw catalogue string is the fallback", () => {
    const record = makeRecord();
    record.event.place = { raw: "10 km NE of Caracas", scope_class: "venezuela-mainland" };
    expect(toEewData(record, opts).eew.eq.loc).toBe("10 km NE of Caracas");
  });

  test("an absent place stays empty rather than being invented", () => {
    const record = makeRecord();
    delete record.event.place;
    expect(toEewData(record, opts).eew.eq.loc).toBe("");
  });
});

describe("the intensity hole is visible, not silent", () => {
  test("with no scan wired, eq.max is 0", () => {
    expect(toEewData(makeRecord(), opts).eew.eq.max).toBe(0);
  });

  test("a supplied index passes through", () => {
    expect(toEewData(makeRecord(), { ...opts, maxDisplayIndex: 6 }).eew.eq.max).toBe(6);
  });

  test("index 0 renders as the not-felt marker, which is the hole", async () => {
    const { labelForDisplayIndex } = await import("../src/vrem/intensity");
    const { eq } = toEewData(makeRecord(), { ...opts, maxDisplayIndex: null }).eew;
    expect(labelForDisplayIndex(eq.max)).toBe("—");
  });
});

describe("what the display model cannot carry still travels", () => {
  test("the serial is the caller's", () => {
    expect(toEewData(makeRecord(), { ...opts, serial: 7 }).eew.serial).toBe(7);
  });

  test("record_id becomes the alert id", () => {
    expect(toEewData(makeRecord(), opts).eew.id).toBe("usgs-2026abc");
  });

  test("an uncalibrated magnitude says so", () => {
    const record = makeRecord();
    record.event.magnitude.uncalibrated = true;
    record.event.magnitude.provenance = { kind: "model", model_ref: "wu-attenuation@2-ve" };
    const mapped = toEewData(record, opts);
    expect(mapped.magnitude.uncalibrated).toBe(true);
    expect(mapped.magnitude.provenanceKind).toBe("model");
    expect(mapped.magnitude.provenanceRef).toBe("wu-attenuation@2-ve");
  });

  test("a calibrated magnitude says so, and silence never reads as trust", () => {
    const mapped = toEewData(makeRecord(), opts);
    expect(mapped.magnitude.uncalibrated).toBe(false);
    expect(mapped.magnitude.provenanceKind).toBe("source");
    expect(mapped.magnitude.provenanceRef).toBe("usgs");
  });

  test("the record's lifecycle status rides beside the announcement code", () => {
    // `eew.status` is loudness; this is lifecycle. They are different axes and
    // the display needs both.
    const mapped = toEewData(makeRecord({ status: "revised" }), opts);
    expect(mapped.eew.status).toBe(EEW_STATUS.ALERT);
    expect(mapped.recordStatus).toBe("revised");
  });

  test("the magnitude value is carried on both sides of the boundary", () => {
    const mapped = toEewData(makeRecord(), opts);
    expect(mapped.magnitude.value).toBe(mapped.eew.eq.mag);
    expect(mapped.magnitude.type).toBe("mww");
  });
});
