/**
 * The felt adapter's contract (`@/vrem/felt`) — the fork-side twin of the
 * NET's `net/test/felt.test.ts` pins.
 *
 * What is guarded here, and why it cannot be got from a rename:
 *   - a `felt` frame parses, and junk never becomes a report (the overlay
 *     renders from the aggregate, but the frame's arrival is the refresh
 *     trigger — a malformed frame must not poison either);
 *   - the submission is exactly the schema's shape, and the privacy stance is
 *     a data-flow property (location only when opted in, comment trimmed and
 *     capped, `felt_at_utc` the submission instant);
 *   - the overlay features carry the PUBLIC centroid only;
 *   - the band enum is the NET's own table (one source, restated nowhere);
 *   - the string table keeps the gate's bilingual discipline: every key a
 *     genuinely two-sided `[es-VE, en-US]` pair.
 */

import { describe, expect, test } from "bun:test";

import {
  buildFeltSubmission,
  feltBandLabelKey,
  feltClientId,
  feltLocale,
  FELT_BAND_COLOR,
  FELT_BAND_MMI,
  FELT_BANDS,
  FELT_DICT,
  feltOverlayFeatures,
  interpretFeltResponse,
  makeFeltTranslator,
  parseFeltFrame,
  type FeltStreamReport,
} from "../src/vrem/felt";
import { aggregateFelt } from "../../../../../net/src/felt-aggregate";

// --- the frame -----------------------------------------------------------------

describe("parseFeltFrame", () => {
  const view: FeltStreamReport = {
    schema_version: 1,
    nonce: "0eccc25b-453c-48ac-b1dd-fce2c1f7f5a5",
    client_id: "ad629425-883b-44fc-8190-3bb1c4e82218",
    intensity: "light",
    place: {
      scope_class: "venezuela-mainland",
      state_code: "VE-A",
      state_name_es: "Distrito Capital",
      municipio: "Libertador",
      latitude: 10.465867,
      longitude: -66.995055,
      nearest_km: 6,
    },
    felt_at_utc: "2026-10-16T19:18:23.312Z",
    received_at_utc: "2026-10-16T19:18:23.319Z",
    event_record_id: null,
    comment: null,
    provenance: { kind: "measured", source_ref: "felt:ad629425-883b-44fc-8190-3bb1c4e82218" },
  };

  test("reads the NET's envelope", () => {
    expect(parseFeltFrame(JSON.stringify({ type: "felt", data: view }))?.nonce).toBe(view.nonce);
  });

  test("junk is never a report", () => {
    expect(parseFeltFrame("{not json")).toBeNull();
    expect(parseFeltFrame("")).toBeNull();
    expect(parseFeltFrame(JSON.stringify({ type: "record", data: view }))).toBeNull();
    expect(parseFeltFrame(JSON.stringify({ type: "felt", data: { nonce: "" } }))).toBeNull();
    expect(
      parseFeltFrame(JSON.stringify({ type: "felt", data: { ...view, intensity: "huge" } })),
    ).toBeNull();
    expect(
      parseFeltFrame(JSON.stringify({ type: "felt", data: { ...view, felt_at_utc: "yesterday" } })),
    ).toBeNull();
  });
});

// --- the submission --------------------------------------------------------------

describe("buildFeltSubmission", () => {
  const base = {
    band: "light" as const,
    clientId: "11111111-1111-4111-8111-111111111111",
    now: Date.parse("2026-10-16T19:00:00Z"),
    nonce: "22222222-2222-4222-8222-222222222222",
  };

  test("exactly the schema's required five, location only when opted in", () => {
    const body = buildFeltSubmission(base);
    expect(body).toEqual({
      schema_version: 1,
      nonce: base.nonce,
      client_id: base.clientId,
      felt_at_utc: "2026-10-16T19:00:00.000Z",
      intensity: "light",
    });
    const withLoc = buildFeltSubmission({ ...base, location: { latitude: 10.5, longitude: -66.9 } });
    expect(withLoc["location"]).toEqual({ latitude: 10.5, longitude: -66.9 });
    const badLoc = buildFeltSubmission({ ...base, location: { latitude: Number.NaN, longitude: -66.9 } });
    expect("location" in badLoc).toBe(false);
  });

  test("the event link rides only when an event is on screen", () => {
    const id = "33333333-3333-4333-8333-333333333333";
    expect(buildFeltSubmission({ ...base, eventId: id })["event_record_id"]).toBe(id);
    expect("event_record_id" in buildFeltSubmission({ ...base, eventId: null })).toBe(false);
  });

  test("the comment is trimmed, capped at 280, omitted when blank", () => {
    expect((buildFeltSubmission({ ...base, comment: "  se sintió fuerte  " })["comment"] as string).length).toBe(16);
    expect((buildFeltSubmission({ ...base, comment: "x".repeat(400) })["comment"] as string).length).toBe(280);
    expect("comment" in buildFeltSubmission({ ...base, comment: "   " })).toBe(false);
  });

  test("an unknown band is a loud programmer error", () => {
    expect(() => buildFeltSubmission({ ...base, band: "apocalyptic" as never })).toThrow();
  });
});

describe("feltClientId", () => {
  test("persists one id and reuses it; a throwing store never breaks the panel", () => {
    const saved = new Map<string, string>();
    const store = { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => void saved.set(k, v) };
    let n = 0;
    const random = (): string => `id-${(n += 1)}`;
    expect(feltClientId(store, random)).toBe(feltClientId(store, random));
    expect(n).toBe(1);
    const boom = {
      getItem: (): string => {
        throw new Error("unavailable");
      },
      setItem: (): void => {
        throw new Error("unavailable");
      },
    };
    expect(feltClientId(boom, () => "fresh")).toBe("fresh");
  });
});

describe("interpretFeltResponse", () => {
  const report = { nonce: "n", intensity: "light" as const, felt_at_utc: "2026-10-16T19:00:00Z" };
  test("the NET's vocabulary, classified once", () => {
    expect(interpretFeltResponse(200, { status: 200, duplicate: false, report })).toEqual({ kind: "accepted", report });
    expect(interpretFeltResponse(200, { status: 200, duplicate: true })).toEqual({ kind: "duplicate" });
    expect(interpretFeltResponse(429, { reason: "rate-limited" })).toEqual({ kind: "rate-limited" });
    expect(interpretFeltResponse(422, { reason: "outside-region" })).toEqual({ kind: "refused", reason: "outside-region" });
    expect(interpretFeltResponse(200, { hello: true }).kind).toBe("refused");
    expect(interpretFeltResponse(500, null)).toEqual({ kind: "refused", reason: "HTTP 500" });
  });
});

// --- the overlay -----------------------------------------------------------------

describe("feltOverlayFeatures", () => {
  test("one point per municipio, at the PUBLIC centroid, coloured by median band", () => {
    const now = Date.parse("2026-10-16T19:00:00Z");
    const place = (municipio: string): { key: string; state: string; municipio: string; latitude: number; longitude: number } => ({
      key: `S/${municipio}`,
      state: "S",
      municipio,
      latitude: 10,
      longitude: -66,
    });
    const agg = aggregateFelt(
      [
        { nonce: "a", intensity: "light", felt_at_utc: new Date(now - 60_000).toISOString(), place: place("A") },
        { nonce: "b", intensity: "severe", felt_at_utc: new Date(now - 60_000).toISOString(), place: place("A") },
        { nonce: "c", intensity: "weak", felt_at_utc: new Date(now - 120_000).toISOString(), place: place("B") },
      ],
      now,
    );
    const features = feltOverlayFeatures(agg);
    expect(features).toHaveLength(2);
    const a = features.find((f) => f.properties?.municipio === "A")!;
    // [lon, lat] — GeoJSON order — and the centroid, never a reporter.
    expect(a.geometry).toEqual({ type: "Point", coordinates: [-66, 10] });
    expect(a.properties?.count).toBe(2);
    // The weighted median of light+severe at equal weight resolves DOWNWARD.
    expect(a.properties?.median_band).toBe("light");
    expect(a.properties?.color).toBe(FELT_BAND_COLOR["light"]);
  });
});

// --- the bands and the strings -----------------------------------------------------

describe("bands and strings", () => {
  test("the band table is the NET's own, contiguous from I to XII", () => {
    expect(FELT_BANDS).toHaveLength(6);
    let expected = 1;
    for (const band of FELT_BANDS) {
      const [lo, hi] = FELT_BAND_MMI[band];
      expect(lo).toBe(expected);
      expect(hi).toBeGreaterThanOrEqual(lo);
      expected = hi + 1;
    }
    expect(expected).toBe(13);
  });

  test("every band has a label key, a distinct colour", () => {
    const colors = new Set<string>();
    for (const band of FELT_BANDS) {
      expect(feltBandLabelKey(band) in FELT_DICT).toBe(true);
      colors.add(FELT_BAND_COLOR[band]);
    }
    expect(colors.size).toBe(FELT_BANDS.length);
  });

  test("every string is a genuinely two-sided pair — the gate's locale discipline", () => {
    for (const [key, [es, en]] of Object.entries(FELT_DICT)) {
      expect(es.trim().length, `${key} es-VE empty`).toBeGreaterThan(0);
      expect(en.trim().length, `${key} en-US empty`).toBeGreaterThan(0);
      expect(es === en, `${key} is a copy, not a translation`).toBe(false);
    }
  });

  test("es-VE is primary; the locale is read, never sniffed wide", () => {
    expect(makeFeltTranslator("es-VE")("felt.button")).toBe("¿Lo sentiste?");
    expect(makeFeltTranslator("en-US")("felt.button")).toBe("Did you feel it?");
    expect(feltLocale("en-US")).toBe("en-US");
    expect(feltLocale("zh-Hant")).toBe("es-VE");
    expect(feltLocale(undefined)).toBe("es-VE");
    expect(makeFeltTranslator("es-VE")("felt.overlayTotals", { n: 3, m: 2 })).toBe("3 reportes · 2 municipios");
    expect(makeFeltTranslator("es-VE")("felt.overlayTotals")).toContain("{n}");
  });
});
