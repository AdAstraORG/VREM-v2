/** Felt client tests — the string table's parity, the submission builder, the
 *  response classifier, the overlay geometry, and the stream attach.
 *
 *  The parity test below is the same rigour `i18n.test.ts` applies to the main
 *  dictionary, applied to `FELT_DICT`: this module carries its own table only
 *  because `i18n.ts` is outside the lane's write scope (felt.ts header), and a
 *  weaker rule here would be a hole the gate cannot see.
 */

import { describe, expect, test } from "bun:test";
import {
  attachFeltStream,
  buildSubmission,
  feltBandLabelKey,
  feltClientId,
  FELT_BAND_COLOR,
  FELT_DICT,
  feltOverlayGeo,
  interpretResponse,
  makeFeltTranslator,
  parseFeltFrame,
  type FeltEventSourceLike,
} from "./felt";
import { FELT_BANDS } from "../../net/src/felt-aggregate";
import { aggregateFelt } from "../../net/src/felt-aggregate";

describe("felt string table", () => {
  test("every key is a genuinely two-sided pair, non-empty", () => {
    for (const [key, entry] of Object.entries(FELT_DICT)) {
      const [es, en] = entry;
      expect(typeof es, `${key} es-VE`).toBe("string");
      expect(typeof en, `${key} en-US`).toBe("string");
      expect(es.trim().length, `${key} es-VE is empty`).toBeGreaterThan(0);
      expect(en.trim().length, `${key} en-US is empty`).toBeGreaterThan(0);
      expect(es === en, `${key} is a copy, not a translation`).toBe(false);
    }
  });

  test("es-VE is the primary side of the translator", () => {
    expect(makeFeltTranslator("es-VE")("felt.button")).toBe("¿Lo sentiste?");
    expect(makeFeltTranslator("en-US")("felt.button")).toBe("Did you feel it?");
  });

  test("placeholders substitute, and a missing one stays visible", () => {
    const t = makeFeltTranslator("es-VE");
    expect(t("felt.overlayTotals", { n: 3, m: 2 })).toBe("3 reportes · 2 municipios");
    expect(t("felt.overlayTotals")).toContain("{n}");
    expect(t("felt.overlayTotals", { m: 2 })).toContain("{n}");
  });

  test("every band has a label key and a distinct colour", () => {
    const colors = new Set<string>();
    for (const band of FELT_BANDS) {
      const key = feltBandLabelKey(band);
      expect(key in FELT_DICT, `missing label for ${band}`).toBe(true);
      const color = FELT_BAND_COLOR[band];
      expect(color).toMatch(/^#[0-9a-f]{6}$/);
      colors.add(color);
    }
    expect(colors.size).toBe(FELT_BANDS.length);
  });
});

describe("buildSubmission", () => {
  const base = {
    band: "light" as const,
    clientId: "11111111-1111-4111-8111-111111111111",
    now: Date.parse("2026-10-13T19:00:00Z"),
    nonce: "22222222-2222-4222-8222-222222222222",
  };

  test("the schema's required five, with the submission instant", () => {
    const body = buildSubmission(base) as Record<string, unknown>;
    expect(body["schema_version"]).toBe(1);
    expect(body["nonce"]).toBe(base.nonce);
    expect(body["client_id"]).toBe(base.clientId);
    expect(body["felt_at_utc"]).toBe("2026-10-13T19:00:00.000Z");
    expect(body["intensity"]).toBe("light");
    expect("location" in body).toBe(false);
    expect("comment" in body).toBe(false);
    expect("event_record_id" in body).toBe(false);
  });

  test("location rides only with a finite point; the event only when selected", () => {
    const withPoint = buildSubmission({ ...base, point: { latitude: 10.5, longitude: -66.9 }, eventId: "33333333-3333-4333-8333-333333333333" }) as Record<string, unknown>;
    expect(withPoint["location"]).toEqual({ latitude: 10.5, longitude: -66.9 });
    expect(withPoint["event_record_id"]).toBe("33333333-3333-4333-8333-333333333333");
    const badPoint = buildSubmission({ ...base, point: { latitude: Number.NaN, longitude: -66.9 } }) as Record<string, unknown>;
    expect("location" in badPoint).toBe(false);
  });

  test("the comment is trimmed, capped at 280, omitted when empty", () => {
    const trimmed = buildSubmission({ ...base, comment: "  se sintió fuerte  " }) as Record<string, unknown>;
    expect(trimmed["comment"]).toBe("se sintió fuerte");
    const capped = buildSubmission({ ...base, comment: "x".repeat(400) }) as Record<string, unknown>;
    expect((capped["comment"] as string).length).toBe(280);
    const blank = buildSubmission({ ...base, comment: "   " }) as Record<string, unknown>;
    expect("comment" in blank).toBe(false);
  });

  test("an unknown band is a loud programmer error, not a report", () => {
    expect(() => buildSubmission({ ...base, band: "apocalyptic" as never })).toThrow();
  });
});

describe("feltClientId", () => {
  test("persists one id and reuses it", () => {
    const saved = new Map<string, string>();
    const store = { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => void saved.set(k, v) };
    let n = 0;
    const random = (): string => `id-${(n += 1)}`;
    const first = feltClientId(store, random);
    const second = feltClientId(store, random);
    expect(first).toBe(second);
    expect(n).toBe(1);
  });

  test("a store that throws never breaks the control", () => {
    const boom = { getItem: (): string => { throw new Error("private mode"); }, setItem: (): void => { throw new Error("private mode"); } };
    expect(feltClientId(boom, () => "fresh")).toBe("fresh");
  });
});

describe("interpretResponse", () => {
  test("200 + report is accepted; 200 + duplicate is a duplicate", () => {
    const report = { nonce: "n", intensity: "light" as const, felt_at_utc: "2026-10-13T19:00:00Z" };
    expect(interpretResponse(200, { status: 200, duplicate: false, report })).toEqual({ kind: "accepted", report });
    expect(interpretResponse(200, { status: 200, duplicate: true })).toEqual({ kind: "duplicate" });
  });

  test("the NET's refusal reasons survive; 429 is its own kind; junk is refused", () => {
    expect(interpretResponse(422, { reason: "outside-region" })).toEqual({ kind: "refused", reason: "outside-region" });
    expect(interpretResponse(429, { reason: "rate-limited" })).toEqual({ kind: "rate-limited" });
    expect(interpretResponse(200, { hello: "world" }).kind).toBe("refused");
    expect(interpretResponse(500, null)).toEqual({ kind: "refused", reason: "HTTP 500" });
  });
});

describe("feltOverlayGeo", () => {
  test("one point per municipio, at the PUBLIC centroid, coloured by median band", () => {
    const now = Date.parse("2026-10-13T19:00:00Z");
    const place = (key: string, municipio: string): { key: string; state: "S"; municipio: string; latitude: number; longitude: number } => ({
      key, state: "S", municipio, latitude: 10, longitude: -66,
    });
    const agg = aggregateFelt(
      [
        { nonce: "a", intensity: "light", felt_at_utc: new Date(now - 60_000).toISOString(), place: place("S/A", "A") },
        { nonce: "b", intensity: "severe", felt_at_utc: new Date(now - 60_000).toISOString(), place: place("S/A", "A") },
        { nonce: "c", intensity: "weak", felt_at_utc: new Date(now - 120_000).toISOString(), place: place("S/B", "B") },
      ],
      now,
    );
    const geo = feltOverlayGeo(agg);
    expect(geo.type).toBe("FeatureCollection");
    expect(geo.features).toHaveLength(2);
    const a = geo.features.find((f) => f.properties.municipio === "A")!;
    expect(a.geometry.coordinates).toEqual([-66, 10]);
    expect(a.properties.count).toBe(2);
    // Median of light+severe with equal weight resolves DOWNWARD (contract §5).
    expect(a.properties.median_band).toBe("light");
    expect(a.properties.color).toBe(FELT_BAND_COLOR["light"]);
  });
});

// --- the stream attach ----------------------------------------------------------

class FakeSource implements FeltEventSourceLike {
  listeners = new Map<string, Array<(ev: { data?: unknown }) => void>>();
  addEventListener(type: string, listener: (ev: { data?: unknown }) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }
  emit(type: string, data: unknown): void {
    for (const l of this.listeners.get(type) ?? []) l({ data });
  }
}

describe("attachFeltStream", () => {
  test("attaches once per socket, parses valid frames, drops junk, survives reconnects", () => {
    const pending: Array<() => void> = [];
    const sched = {
      setTimeout: (fn: () => void): number => (pending.push(fn), pending.length),
      clearTimeout: (): void => {},
    };
    let socket: FakeSource | null = null;
    const felt: unknown[] = [];
    const handle = attachFeltStream({ getSocket: () => socket, onFelt: (v) => felt.push(v), scheduler: sched });

    // No socket yet: nothing attached, polling scheduled.
    expect(pending).toHaveLength(1);
    pending.shift()!();

    socket = new FakeSource();
    pending.shift()!(); // next poll attaches
    expect(socket.listeners.get("felt")?.length).toBe(1);

    const good = JSON.stringify({
      type: "felt",
      data: { nonce: "n1", intensity: "moderate", felt_at_utc: "2026-10-13T19:00:00Z", place: null },
    });
    socket.emit("felt", good);
    expect(felt).toHaveLength(1);

    socket.emit("felt", "{not json");
    socket.emit("felt", JSON.stringify({ type: "record", data: {} }));
    socket.emit("felt", JSON.stringify({ type: "felt", data: { nonce: "", intensity: "light", felt_at_utc: "x" } }));
    expect(felt).toHaveLength(1);

    // Reconnect: a NEW socket gets its own listener; the old object is dropped.
    socket = new FakeSource();
    pending.shift()!();
    expect(socket.listeners.get("felt")?.length).toBe(1);

    handle.stop();
  });

  test("parseFeltFrame demands the fields the refresh needs", () => {
    const ok = parseFeltFrame(JSON.stringify({ type: "felt", data: { nonce: "n", intensity: "weak", felt_at_utc: "2026-10-13T19:00:00Z" } }));
    expect(ok?.intensity).toBe("weak");
    expect(parseFeltFrame("junk")).toBeNull();
    expect(parseFeltFrame(42)).toBeNull();
    expect(parseFeltFrame(JSON.stringify({ type: "alert", data: { nonce: "n" } }))).toBeNull();
    expect(parseFeltFrame(JSON.stringify({ type: "felt", data: { nonce: "n", intensity: "huge", felt_at_utc: "x" } }))).toBeNull();
  });
});
