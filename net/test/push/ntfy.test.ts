/** The publish contract's decision layer, asserted without a network.
 *
 * docs/push.md §4: the ladder is a pure function "so a safety threshold is
 * assertable" — these are those assertions. The boundaries matter more than
 * the middles: 5 means "wake everyone", and only that; a neighbour or an
 * unplaced record must never earn it, whatever its magnitude.
 */

import { describe, expect, it } from "bun:test";

import {
  headline,
  nationalTopic,
  priorityFor,
  renderMessage,
  sanitizeTopic,
  shouldPublish,
  stateTopic,
  TOPIC_MAX,
  topicsFor,
  type LedgerEntry,
  type PushConfig,
  type PushThresholds,
} from "../../push/ntfy.ts";
import type { AlertRecord, RecordKind, RecordStatus, ScopeClass } from "../../src/types.ts";

const THRESHOLDS: PushThresholds = { minAlertM: 4.0, neighbourAlertM: 6.0 };

const BASE: PushConfig = {
  registry_version: 1,
  publisher_id: "push-test",
  enabled: true,
  endpoints: [],
  topics: { prefix: "vrem-ve-test", national: "national", state_prefix: "state" },
  publish: { min_interval_s: 60, strong_m: 5.0, max_m: 6.0, click_url: "", max_ledger: 500 },
  health: { offline_after_failures: 3 },
};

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
    depth: 10,
    placed: true,
    ...over,
  };
  return {
    schema_version: 3,
    record_id: `r-${++seq}`,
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

describe("priority ladder: 5 means wake everyone, and only that (§4)", () => {
  it("Venezuela offshore/mainland climb 3 -> 4 -> 5 with magnitude", () => {
    expect(priorityFor(record({ mag: 4.0 }), BASE.publish)).toBe(3);
    expect(priorityFor(record({ mag: 4.9 }), BASE.publish)).toBe(3);
    expect(priorityFor(record({ mag: 5.0, scope: "venezuela-mainland" }), BASE.publish)).toBe(4);
    expect(priorityFor(record({ mag: 5.9 }), BASE.publish)).toBe(4);
    expect(priorityFor(record({ mag: 6.0 }), BASE.publish)).toBe(5);
    expect(priorityFor(record({ mag: 7.3, scope: "venezuela-mainland" }), BASE.publish)).toBe(5);
  });

  it("a neighbour event passes the bar as 4 and never reaches 5", () => {
    expect(priorityFor(record({ mag: 6.0, scope: "neighbour", stateCode: null, stateName: null }), BASE.publish)).toBe(4);
    expect(priorityFor(record({ mag: 7.4, scope: "neighbour", stateCode: null, stateName: null }), BASE.publish)).toBe(4);
  });

  it("an unplaced community record is capped at 4, escalations included", () => {
    const unplaced = { placed: false, kind: "community-detection" as RecordKind, source: "node:vrem-ve-000001" };
    expect(priorityFor(record({ ...unplaced, mag: 5.5 }), BASE.publish)).toBe(3);
    expect(priorityFor(record({ ...unplaced, mag: 6.9 }), BASE.publish)).toBe(3); // floor passed, scope unknown
    expect(
      priorityFor(record({ ...unplaced, mag: 4.1, derived: { node: { classification: "fuerte" } } }), BASE.publish),
    ).toBe(4);
    expect(
      priorityFor(record({ ...unplaced, mag: 4.1, derived: { predicted_intensity_mmi: 8 } }), BASE.publish),
    ).toBe(4);
    expect(
      priorityFor(
        record({ ...unplaced, mag: 4.1, derived: { node: { classification: "fuerte" }, predicted_intensity_mmi: 8 } }),
        BASE.publish,
      ),
    ).toBe(4);
  });

  it("escalations are +1 each, and they can earn a Venezuelan event its 5", () => {
    expect(priorityFor(record({ mag: 4.5, derived: { node: { classification: "fuerte" } } }), BASE.publish)).toBe(4);
    expect(priorityFor(record({ mag: 5.2, derived: { node: { classification: "fuerte" } } }), BASE.publish)).toBe(5);
    expect(priorityFor(record({ mag: 4.5, derived: { predicted_intensity_mmi: 7 } }), BASE.publish)).toBe(4);
    expect(priorityFor(record({ mag: 4.5, derived: { predicted_intensity_mmi: 6.9 } }), BASE.publish)).toBe(3);
  });
});

describe("shouldPublish: floors, scope veto, one push per record (§6)", () => {
  it("the magnitude floor is inclusive and scope-aware", () => {
    expect(shouldPublish(record({ mag: 4.0 }), undefined, THRESHOLDS)).toBe("alert");
    expect(shouldPublish(record({ mag: 3.9 }), undefined, THRESHOLDS)).toBeNull();
    expect(shouldPublish(record({ mag: 6.0, scope: "neighbour", stateCode: null, stateName: null }), undefined, THRESHOLDS)).toBe("alert");
    expect(shouldPublish(record({ mag: 5.9, scope: "neighbour", stateCode: null, stateName: null }), undefined, THRESHOLDS)).toBeNull();
  });

  it("outside is never published, whatever the magnitude", () => {
    expect(shouldPublish(record({ mag: 7.5, scope: "outside", stateCode: null, stateName: null, raw: "Paris, France" }), undefined, THRESHOLDS)).toBeNull();
  });

  it("a no-evidence community detection (magnitude 0) is worth no wake-up", () => {
    const unplaced = { placed: false, kind: "community-detection" as RecordKind, source: "node:vrem-ve-000001", mag: 0 };
    expect(shouldPublish(record(unplaced), undefined, THRESHOLDS)).toBeNull();
    expect(shouldPublish(record({ ...unplaced, mag: 4.2 }), undefined, THRESHOLDS)).toBe("alert");
  });

  it("a non-finite magnitude publishes nothing rather than NaN on the wire", () => {
    expect(shouldPublish(record({ mag: Number.NaN }), undefined, THRESHOLDS)).toBeNull();
  });

  it("the ledger rule: first alert publishes, revisions do not, cancels only retract", () => {
    const r = record({ mag: 5.2 });
    const prior: LedgerEntry = { kind: "alert", at: 0 };
    expect(shouldPublish(r, undefined, THRESHOLDS)).toBe("alert");
    expect(shouldPublish(r, prior, THRESHOLDS)).toBeNull();
    expect(shouldPublish(record({ status: "cancelled" }), prior, THRESHOLDS)).toBe("cancel");
    expect(shouldPublish(record({ status: "cancelled" }), undefined, THRESHOLDS)).toBeNull();
    expect(shouldPublish(record({ status: "cancelled" }), { kind: "cancel", at: 0 }, THRESHOLDS)).toBeNull();
  });
});

describe("topics: at most two, national always, state only when placed (§2)", () => {
  it("an offshore Venezuelan event reaches national + its state", () => {
    expect(topicsFor(record({ stateCode: "VE-R" }), BASE.topics)).toEqual([
      "vrem-ve-test-national",
      "vrem-ve-test-state-r",
    ]);
  });

  it("unplaced and neighbour events are national-only", () => {
    expect(topicsFor(record({ placed: false }), BASE.topics)).toEqual(["vrem-ve-test-national"]);
    expect(topicsFor(record({ scope: "neighbour", stateCode: null, stateName: null }), BASE.topics)).toEqual([
      "vrem-ve-test-national",
    ]);
  });

  it("the state code is lowercased with the VE- dropped", () => {
    expect(stateTopic(BASE.topics, "VE-O")).toBe("vrem-ve-test-state-o");
  });

  it("a config typo degrades to an ugly topic name, never a 400", () => {
    expect(sanitizeTopic("vrem ve!dev")).toBe("vrem-ve-dev");
    expect(sanitizeTopic("p".repeat(80)).length).toBe(TOPIC_MAX);
    expect(nationalTopic({ prefix: "mi despliegue", national: "national", state_prefix: "state" })).toBe(
      "mi-despliegue-national",
    );
  });
});

describe("renderMessage: the wire shape (§3) and the es-VE grammar (§5)", () => {
  it("the first line stands alone, and the body names its source in UTC", () => {
    const msg = renderMessage(record({ mag: 4.5, depth: 146.82 }), "t", "alert", BASE);
    expect(msg.title).toBe("Sismo M4.5");
    expect(msg.message.split("\n")[0]).toBe("M4.5 · frente a la costa de Sucre · prof. 147 km");
    expect(msg.message.split("\n")[1]).toBe("Fuente: USGS · 16:50 UTC");
    expect(msg.priority).toBe(3);
    expect(msg.tags).toEqual(["information_source"]);
    expect("click" in msg).toBe(false);
  });

  it("mainland, raw-place and no-place headlines (line 1 grammar)", () => {
    expect(headline(record({ scope: "venezuela-mainland", stateCode: "VE-R", stateName: "Sucre" }))).toBe(
      "M5.2 · Sucre · prof. 10 km",
    );
    expect(headline(record({ scope: "neighbour", stateCode: null, stateName: null }))).toBe(
      "M5.2 · 43 km NNE of Carupano, Venezuela · prof. 10 km",
    );
    expect(headline(record({ placed: false }))).toBe("M5.2 · prof. 10 km");
  });

  it("an offshore event with no state name falls back to the source place, not silence", () => {
    expect(headline(record({ stateName: null }))).toBe("M5.2 · 43 km NNE of Carupano, Venezuela · prof. 10 km");
  });

  it("a model magnitude is announced as one, on the wire (§5)", () => {
    const msg = renderMessage(record({ uncalibrated: true }), "t", "alert", BASE);
    expect(msg.message.split("\n")[1]).toBe("Fuente: USGS · 16:50 UTC · magnitud sin calibrar");
  });

  it("community sources get their label, unknown ids pass through verbatim", () => {
    const node = renderMessage(record({ source: "node:vrem-ve-000001" }), "t", "alert", BASE);
    expect(node.message).toContain("Fuente: sensor comunitario · 16:50 UTC");
    const unknown = renderMessage(record({ source: "zzz-new-agency" }), "t", "alert", BASE);
    expect(unknown.message).toContain("Fuente: zzz-new-agency ·");
  });

  it("priority 5 is the ALERTA push, with the siren vocabulary and the strong advice", () => {
    const msg = renderMessage(record({ mag: 7.3, depth: 146.82 }), "t", "alert", BASE);
    expect(msg.title).toBe("ALERTA SÍSMICA M7.3");
    expect(msg.priority).toBe(5);
    expect(msg.tags).toEqual(["siren", "rotating_light"]);
    expect(msg.message).toContain("Sacudida FUERTE posible en tu zona. Agáchate, cúbrete y sujétate");
  });

  it("priority 4 carries the moderate advice and its own tag", () => {
    const msg = renderMessage(record({ mag: 5.4 }), "t", "alert", BASE);
    expect(msg.title).toBe("Sismo M5.4");
    expect(msg.priority).toBe(4);
    expect(msg.tags).toEqual(["rotating_light"]);
    expect(msg.message).toContain("Sacudida moderada posible.");
  });

  it("a cancellation retracts in es-VE at priority 2", () => {
    const msg = renderMessage(record({ status: "cancelled" }), "t", "cancel", BASE);
    expect(msg.title).toBe("Cancelado M5.2");
    expect(msg.priority).toBe(2);
    expect(msg.tags).toEqual(["white_check_mark"]);
    expect(msg.message.split("\n")[0]).toBe("M5.2 · frente a la costa de Sucre · prof. 10 km");
    expect(msg.message).toContain("Cancelada por la fuente (USGS). No se espera sacudida de este evento.");
  });

  it("the click deep link appears only when configured", () => {
    const withClick = renderMessage(record(), "t", "alert", {
      ...BASE,
      publish: { ...BASE.publish, click_url: "https://vrem.ve/mapa" },
    });
    expect(withClick.click).toBe("https://vrem.ve/mapa");
    expect("click" in renderMessage(record(), "t", "alert", BASE)).toBe(false);
  });
});
