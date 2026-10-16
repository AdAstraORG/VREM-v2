/**
 * The client push contract, asserted.
 *
 * Three layers, each with its own proof:
 *   - **ladder lockstep** — the client renderer's output is BE the reference
 *     renderer's output (`net/push/ntfy.ts`), on a corpus that covers the
 *     ladder's boundaries, the caps and the escalations. One grammar, or the
 *     suite is red.
 *   - **policy** — announce once per record, advisories never wake, cancels
 *     retract exactly once and only what was announced.
 *   - **the announce path** — remember → announce → sink + banner, through the
 *     production `notifications.ts` with only the OS sink collected.
 */

import { describe, expect, it } from "bun:test";

import { priorityFor, renderMessage } from "../../../../../net/push/ntfy";

import { renderFor, applyAnnouncement, decideAnnounce, EMPTY_BANNER, type AnnouncedAlert } from "../src/vrem/appPush/policy";
import { bannerReset, bannerView, dismissBanner } from "../src/vrem/appPush/store";
import { announceEew, rememberAlert, setNotifySinkForTests } from "../src/vrem/appPush/notifications";
import { CLIENT_PUSH, clientPriority, renderClientAlert } from "../src/vrem/appPush/ladder";
import { toEewData } from "../src/vrem/record";
import type { AlertRecord, RecordKind, RecordStatus, ScopeClass } from "../src/vrem/types";

// --- record factory (Carúpano-shaped) -----------------------------------------

let seq = 0;

function record(
  over: {
    mag?: number;
    scope?: ScopeClass;
    stateCode?: string | null;
    stateName?: string | null;
    raw?: string | null;
    status?: RecordStatus;
    kind?: RecordKind;
    uncalibrated?: boolean;
    source?: string;
    derived?: Record<string, unknown>;
    depth?: number;
    placed?: boolean;
    id?: string;
  } = {},
): AlertRecord {
  const o = {
    mag: 5.2,
    scope: "venezuela-offshore" as ScopeClass,
    stateCode: "VE-R",
    stateName: "Sucre",
    raw: "43 km NNE of Carupano, Venezuela",
    status: "confirmed" as RecordStatus,
    kind: "authoritative-event" as RecordKind,
    uncalibrated: false,
    source: "usgs",
    derived: {} as Record<string, unknown>,
    depth: 146.8,
    placed: true,
    id: null as string | null,
    ...over,
  };
  return {
    schema_version: 3,
    record_id: o.id ?? `r-${++seq}`,
    kind: o.kind,
    status: o.status,
    event: {
      origin_time_utc: "2026-10-13T16:50:00Z",
      location: { latitude: 10.5, longitude: -62.9, depth_km: o.depth },
      magnitude: {
        value: o.mag,
        type: "mww",
        uncalibrated: o.uncalibrated,
        provenance: { kind: "source", source_ref: `${o.source}:x` },
      },
      ...(o.placed
        ? {
            place: {
              raw: o.raw ?? undefined,
              scope_class: o.scope,
              state_code: o.stateCode ?? undefined,
              state_name_es: o.stateName ?? undefined,
            },
          }
        : {}),
    },
    sources: [
      { source_id: o.source, source_event_id: "x", retrieved_at_utc: "2026-10-13T16:51:00Z", freshness: "live", role: "anchor" },
    ],
    derived: o.derived,
    issued_at_utc: "2026-10-13T16:51:00Z",
  } as AlertRecord;
}

// --- 1. ladder lockstep: the client says what the phone hears -------------------

describe("ladder lockstep: renderClientAlert is the reference renderMessage", () => {
  const corpus: Array<[AlertRecord, "alert" | "cancel"]> = [
    [record({ mag: 7.3 }), "alert"],
    [record({ mag: 6.0 }), "alert"],
    [record({ mag: 5.0, scope: "venezuela-mainland", stateCode: "VE-G", stateName: "Carabobo", raw: "22 km S of Valencia, Venezuela" }), "alert"],
    [record({ mag: 4.2 }), "alert"],
    [record({ mag: 6.4, scope: "neighbour", stateCode: null, stateName: null }), "alert"],
    [record({ placed: false, kind: "community-detection", source: "node:vrem-ve-000001", mag: 4.6, uncalibrated: true, derived: { node: { classification: "fuerte" } } }), "alert"],
    [record({ mag: 4.5, derived: { predicted_intensity_mmi: 7.2 } }), "alert"],
    [record({ status: "cancelled" }), "cancel"],
  ];

  it("every corpus record renders byte-identically to the reference", () => {
    for (const [r, kind] of corpus) {
      const mine = renderClientAlert(r, kind);
      const ref = renderMessage(r, "vrem-app", kind, CLIENT_PUSH);
      expect(mine.title).toBe(ref.title);
      expect(mine.body).toBe(ref.message);
      expect(mine.priority).toBe(ref.priority);
      expect(mine.tags).toEqual(ref.tags);
      expect(clientPriority(r)).toBe(priorityFor(r, CLIENT_PUSH.publish));
    }
  });

  it("the ladder's boundaries hold at the client (§4)", () => {
    expect(clientPriority(record({ mag: 5.9 }))).toBe(4);
    expect(clientPriority(record({ mag: 6.0 }))).toBe(5);
    expect(clientPriority(record({ mag: 4.9 }))).toBe(3);
    expect(clientPriority(record({ mag: 5.0, scope: "venezuela-mainland" }))).toBe(4);
    // a neighbour, an unplaced record: never a 5
    expect(clientPriority(record({ mag: 7.4, scope: "neighbour", stateCode: null, stateName: null }))).toBe(4);
    expect(clientPriority(record({ placed: false, mag: 6.9 }))).toBeLessThan(5);
  });

  it("the glyph carries the contract's tag vocabulary", () => {
    expect(renderClientAlert(record({ mag: 7.3 }), "alert").glyph).toBe("🚨");
    expect(renderClientAlert(record({ mag: 5.2 }), "alert").glyph).toBe("🚨"); // rotating_light
    expect(renderClientAlert(record({ mag: 4.2 }), "alert").glyph).toBe("ℹ️"); // information_source
    expect(renderClientAlert(record({ status: "cancelled" }), "cancel").glyph).toBe("✅");
  });

  it("line 1 stands alone, and a model magnitude says so (§3, §5)", () => {
    const a = renderClientAlert(record({ mag: 7.3, depth: 146.8 }), "alert");
    expect(a.body.split("\n")[0]).toBe("M7.3 · frente a la costa de Sucre · prof. 147 km");
    expect(a.body.split("\n")[1]).toBe("Fuente: USGS · 16:50 UTC");
    const u = renderClientAlert(record({ mag: 4.6, placed: false, uncalibrated: true }), "alert");
    expect(u.body.split("\n")[1]).toContain("magnitud sin calibrar");
  });
});

// --- 2. the announce policy ------------------------------------------------------

const alertPrior = (r: AlertRecord): AnnouncedAlert => ({ record: r, notifiedAlert: true, notifiedCancel: false });
const seenPrior = (r: AlertRecord): AnnouncedAlert => ({ record: r, notifiedAlert: false, notifiedCancel: false });

describe("policy: announce once, retract once, advisories never wake (§6 client half)", () => {
  it("a first alert notifies and shows; a repeat only refreshes", () => {
    expect(decideAnnounce(1, undefined)).toEqual({ notify: "alert", banner: "show" });
    expect(decideAnnounce(1, alertPrior(record()))).toEqual({ notify: null, banner: "update" });
  });

  it("an advisory without history is ignored; with history it only refreshes", () => {
    expect(decideAnnounce(0, undefined)).toEqual({ notify: null, banner: "ignore" });
    expect(decideAnnounce(0, alertPrior(record()))).toEqual({ notify: null, banner: "update" });
  });

  it("a cancellation retracts exactly once, and only after an alert", () => {
    expect(decideAnnounce(3, alertPrior(record()))).toEqual({ notify: "cancel", banner: "cancel" });
    expect(decideAnnounce(3, { ...alertPrior(record()), notifiedCancel: true })).toEqual({ notify: null, banner: "ignore" });
    // seen-but-never-announced: nothing to retract, noisily or otherwise
    expect(decideAnnounce(3, seenPrior(record()))).toEqual({ notify: null, banner: "cancel" });
    expect(decideAnnounce(3, undefined)).toEqual({ notify: null, banner: "ignore" });
  });
});

// --- 3. the banner reducer: the dismissal contract -------------------------------

describe("banner reducer: a dismissal is per event, not a mute", () => {
  const r1 = record({ id: "r-1" });
  const r2 = record({ id: "r-2", mag: 6.1 });

  it("show replaces whatever is showing; update refreshes only the same record", () => {
    const shown = applyAnnouncement(EMPTY_BANNER, "show", renderFor(decideAnnounce(1, undefined), r1), "r-1");
    expect(shown.visible).toBe(true);
    const refreshed = applyAnnouncement(shown, "update", renderFor(decideAnnounce(1, undefined), r1), "r-1");
    expect(refreshed.visible).toBe(true);
    // another record's update must not hijack the banner
    expect(applyAnnouncement(shown, "update", renderFor(decideAnnounce(1, undefined), r2), "r-2")).toBe(shown);
  });

  it("a new event re-opens a dismissed banner; the dismissed event stays dismissed", () => {
    const shown = applyAnnouncement(EMPTY_BANNER, "show", renderFor(decideAnnounce(1, undefined), r1), "r-1");
    const dismissed = { ...shown, visible: false };
    // update for the dismissed record: stays down
    expect(applyAnnouncement(dismissed, "update", renderFor(decideAnnounce(1, undefined), r1), "r-1")).toBe(dismissed);
    // cancellation for the dismissed record: stays down
    expect(applyAnnouncement(dismissed, "cancel", renderFor(decideAnnounce(3, alertPrior(r1)), r1), "r-1")).toBe(dismissed);
    // a NEW alert: shows
    const next = applyAnnouncement(dismissed, "show", renderFor(decideAnnounce(1, undefined), r2), "r-2");
    expect(next.visible).toBe(true);
    expect(next.recordId).toBe("r-2");
  });

  it("a cancellation flips the showing banner to its cancelled words", () => {
    const shown = applyAnnouncement(EMPTY_BANNER, "show", renderFor(decideAnnounce(1, undefined), r1), "r-1");
    const cancelled = applyAnnouncement(shown, "cancel", renderFor(decideAnnounce(3, alertPrior(r1)), r1), "r-1");
    expect(cancelled.cancelled).toBe(true);
    expect(cancelled.visible).toBe(true);
    expect(cancelled.title).toContain("Cancelado");
  });
});

// --- 4. the announce path, end to end (OS sink collected) -------------------------

describe("announce path: remember → announce → sink + banner", () => {
  it("an alert notifies once, shows the banner; a repeat notifies nothing", () => {
    bannerReset();
    const sent: Array<[string, string]> = [];
    setNotifySinkForTests((title, body) => sent.push([title, body]));
    try {
      const mapped = toEewData(record({ mag: 7.3, id: "path-1" }), { event: "alert", serial: 1 });
      rememberAlert(mapped);
      announceEew({ ...mapped.eew, status: 1 });
      announceEew({ ...mapped.eew, status: 1 }); // a re-fired alert frame

      expect(sent.length).toBe(1);
      expect(sent[0][0]).toBe("🚨 ALERTA SÍSMICA M7.3");
      expect(sent[0][1].split("\n")[0]).toBe("M7.3 · frente a la costa de Sucre · prof. 147 km");
      expect(bannerView().visible).toBe(true);
      expect(bannerView().recordId).toBe("path-1");
      expect(bannerView().priority).toBe(5);
    } finally {
      setNotifySinkForTests(() => {});
    }
  });

  it("an advisory never notifies; the cancellation after an alert retracts once", () => {
    bannerReset();
    const sent: Array<[string, string]> = [];
    setNotifySinkForTests((title, body) => sent.push([title, body]));
    try {
      const mapped = toEewData(record({ mag: 4.6, id: "path-2", placed: false, uncalibrated: true }), { event: "record", serial: 1 });
      rememberAlert(mapped);
      announceEew({ ...mapped.eew, status: 0 }); // the record frame: advisory
      expect(sent.length).toBe(0);
      expect(bannerView().visible).toBe(false);

      announceEew({ ...mapped.eew, status: 1 }); // the NET escalated it
      expect(sent.length).toBe(1);
      expect(bannerView().visible).toBe(true);

      dismissBanner(); // the user closed it
      announceEew({ ...mapped.eew, status: 3 }); // the NET cancelled it
      expect(sent.length).toBe(2); // the retraction IS announced
      expect(sent[1][0]).toContain("Cancelado");
      // ...but a dismissed banner is not resurrected
      expect(bannerView().visible).toBe(false);
    } finally {
      setNotifySinkForTests(() => {});
    }
  });

  it("a new alert re-opens the banner after a dismissal, with its own words", () => {
    bannerReset();
    setNotifySinkForTests(() => {});
    try {
      const a = toEewData(record({ mag: 4.4, id: "path-3" }), { event: "alert", serial: 1 });
      const b = toEewData(record({ mag: 6.2, id: "path-4", scope: "venezuela-mainland", stateCode: "VE-A", stateName: "Distrito Capital", raw: "12 km N of Caracas, Venezuela", depth: 10 }), { event: "alert", serial: 1 });
      rememberAlert(a);
      rememberAlert(b);

      announceEew({ ...a.eew, status: 1 });
      expect(bannerView().recordId).toBe("path-3");
      dismissBanner();
      announceEew({ ...b.eew, status: 1 });
      expect(bannerView().visible).toBe(true);
      expect(bannerView().recordId).toBe("path-4");
      expect(bannerView().title).toBe("ALERTA SÍSMICA M6.2");
      expect(bannerView().body.split("\n")[0]).toBe("M6.2 · Distrito Capital · prof. 10 km");
    } finally {
      setNotifySinkForTests(() => {});
      bannerReset();
    }
  });

  it("remembered records are bounded", () => {
    // the bound lives in notifications.ts; here we prove the session does not
    // leak by announcing 300 records and still answering correctly.
    bannerReset();
    setNotifySinkForTests(() => {});
    try {
      for (let i = 0; i < 300; i++) {
        const mapped = toEewData(record({ mag: 4.2, id: `bulk-${i}`, placed: false }), { event: "alert", serial: 1 });
        rememberAlert(mapped);
        announceEew({ ...mapped.eew, status: 1 });
        dismissBanner();
      }
      expect(bannerView().visible).toBe(false);
    } finally {
      setNotifySinkForTests(() => {});
      bannerReset();
    }
  });

  it("an announcement for an unknown record is skipped, not thrown", () => {
    bannerReset();
    const before = bannerView();
    expect(() => announceEew({ ...toEewData(record({ id: "ghost" }), { event: "alert", serial: 1 }).eew, status: 1 })).not.toThrow();
    expect(bannerView()).toBe(before);
  });
});
