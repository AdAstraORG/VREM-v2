import { describe, expect, test } from "bun:test";

import { formatAlert, formatCancellation, formatRevision, formatStatus, predict } from "../src/format.ts";
import type { Community } from "../src/types.ts";
import { makeCommunity, makeRecord, NOW, ORIGIN } from "./helpers.ts";

const es = makeCommunity();
const en = makeCommunity({ id: "en", locale: "en-US" });

describe("alert formatting", () => {
  test("es-VE full shape: headline, depth, distance, local time, status, age", () => {
    const rec = makeRecord();
    const text = formatAlert(rec, es, NOW, predict(rec, es, NOW));
    expect(text).toContain("🚨 Sismo M 5.2 — 26 km WSW of Carúpano, Venezuela (Sucre)");
    expect(text).toContain("prof. 20 km");
    expect(text).toContain("km de Bermúdez");
    expect(text).toContain("🕒 15:24 hora local · provisional · hace 12 s");
  });

  test("intensity band and S-wave countdown at alert tier, with instruction", () => {
    const rec = makeRecord({ mag: 7, origin: ORIGIN });
    const now = Date.parse("2026-01-15T19:24:15.170Z"); // 2 s after origin
    const pred = predict(rec, es, now);
    expect(pred.source).toBe("computed");
    expect(pred.mmi).toBe(7);
    const text = formatAlert(rec, es, now, pred);
    expect(text).toContain("MMI VII");
    expect(text).toContain("Daño leve en edificios");
    expect(text).toContain("Onda S en ~");
    expect(text).toContain("agáchate, cúbrete, agárrate");
  });

  test("S-wave already arrived says so instead of a fake number", () => {
    const rec = makeRecord({ mag: 7 });
    const pred = predict(rec, es, NOW); // 12 s elapsed, arrival ~10 s
    expect(pred.arrived).toBe(true);
    const text = formatAlert(rec, es, NOW, pred);
    expect(text).toContain("La onda S ya pasó en tu zona");
    expect(text).not.toContain("Onda S en ~");
  });

  test("soft-tier events show the band and countdown without the instruction", () => {
    const rec = makeRecord({ mag: 5.2, origin: ORIGIN });
    const now = Date.parse("2026-01-15T19:24:15.170Z"); // arrival not yet
    const pred = predict(rec, es, now);
    expect(pred.mmi).toBe(4);
    const text = formatAlert(rec, es, now, pred);
    expect(text).toContain("MMI IV");
    expect(text).toContain("Perceptible por muchos");
    expect(text).toContain("Onda S en ~");
    expect(text).not.toContain("agáchate");
  });

  test("en-US parity: same facts, English words", () => {
    const rec = makeRecord({ mag: 7 });
    const now = Date.parse("2026-01-15T19:24:15.170Z");
    const predEn = predict(rec, en, now);
    const predEs = predict(rec, es, now);
    const text = formatAlert(rec, en, now, predEn);
    expect(text).toContain("🚨 M 7.0 earthquake — 26 km WSW of Carúpano, Venezuela (Sucre)");
    expect(text).toContain("depth 20 km");
    expect(text).toContain("km from Bermúdez");
    expect(text).toContain("15:24 local time · provisional · 2 s ago");
    expect(text).toContain("MMI VII");
    expect(text).toContain("Light damage to buildings");
    expect(text).toContain("S-wave in ~");
    expect(text).toContain("drop, cover, hold on");
    expect(text).toContain("VREM operates in company of the official system (FUNVISIS)");
    // and the identical prediction physics for both locales
    expect(predEn.mmi).toBe(predEs.mmi);
  });

  test("depth_constrained is stated as the fixed convention it is", () => {
    const rec = makeRecord({ depthKm: 10, depthConstrained: true });
    expect(formatAlert(rec, es, NOW, predict(rec, es, NOW))).toContain("prof. 10 km (fija)");
    expect(formatAlert(rec, en, NOW, predict(rec, en, NOW))).toContain("depth 10 km (fixed)");
  });

  test("missing place falls back to coordinates, honestly labelled", () => {
    const rec = makeRecord({ placeRaw: "" }); // place present, raw empty
    const text = formatAlert(rec, es, NOW, predict(rec, es, NOW));
    expect(text).toContain("10.60, -63.49 — cerca de Sucre");
  });

  test("attribution lists every source and the companion sentence", () => {
    const rec = makeRecord({ extraSources: ["emsc"] });
    const text = formatAlert(rec, es, NOW, predict(rec, es, NOW));
    expect(text).toContain("🏛️ Fuentes: usgs + emsc · VREM en compañía del sistema oficial (FUNVISIS)");
  });
});

describe("prediction source (docs/chat-bot.md §4)", () => {
  const published = {
    ground_motion: {
      nearest_places: [
        { state: "Sucre", municipio: "Andrés Mata", epicentral_km: 18.3, predicted_mmi: 7, s_arrival_s: 8 },
        { state: "Sucre", municipio: "Bermúdez", epicentral_km: 21.5, predicted_mmi: 6, s_arrival_s: 30 },
      ],
    },
  };

  test("prefers the record's published entry for the community's municipio", () => {
    const rec = makeRecord({ derived: published });
    const pred = predict(rec, es, NOW); // 12 s elapsed
    expect(pred.source).toBe("published");
    expect(pred.mmi).toBe(6);
    expect(pred.distanceKm).toBe(21.5);
    expect(pred.sTravelSec).toBe(30);
    expect(pred.sRemainSec).toBe(18);
    expect(pred.arrived).toBe(false);
  });

  test("the published match is diacritic-insensitive", () => {
    const rec = makeRecord({ derived: published });
    const comm = makeCommunity({ location: { ...es.location, municipio: "Bermudez" } });
    expect(predict(rec, comm, NOW).source).toBe("published");
  });

  test("a non-matching published list falls back to the computed path", () => {
    const rec = makeRecord({ derived: published });
    const comm = makeCommunity({ location: { ...es.location, municipio: "Cumaná" } });
    const pred = predict(rec, comm, NOW);
    expect(pred.source).toBe("computed");
  });

  test("an unusable record degrades to unavailable; the alert drops its numeric lines", () => {
    const rec = makeRecord({ lat: Number.NaN });
    const pred = predict(rec, es, NOW);
    expect(pred.source).toBe("unavailable");
    const text = formatAlert(rec, es, NOW, pred);
    expect(text).toContain("Sismo M 5.2");
    expect(text).not.toContain("Intensidad prevista");
    expect(text).not.toContain("Onda S");
    expect(text).toContain("Fuentes: usgs");
  });
});

describe("revision, cancellation, status", () => {
  test("revision states old -> new and the new status", () => {
    const rec = makeRecord({ status: "confirmed", mag: 5.4 });
    const prior = { status: "provisional", magnitude: 5.2, depth_km: 19.9 };
    const text = formatRevision(rec, es, prior, predict(rec, es, NOW));
    expect(text).toContain("✔ Actualización — M 5.2 → 5.4 (confirmado) · prof. 20 km");
    expect(text).toContain("Intensidad prevista en Bermúdez");
  });

  test("revision en-US parity", () => {
    const rec = makeRecord({ status: "confirmed", mag: 5.4 });
    const prior = { status: "provisional", magnitude: 5.2, depth_km: 19.9 };
    expect(formatRevision(rec, en, prior, predict(rec, en, NOW))).toContain(
      "✔ Update — M 5.2 → 5.4 (confirmed) · depth 20 km",
    );
  });

  test("cancellation says plainly that there is no alert", () => {
    const rec = makeRecord({ status: "cancelled" });
    const prior = { status: "provisional", magnitude: 5.2, depth_km: 19.9 };
    expect(formatCancellation(rec, es, prior)).toContain(
      "⚠️ Cancelado — la fuente retiró el sismo M 5.2",
    );
    expect(formatCancellation(rec, es, prior)).toContain("No hay alerta vigente");
    expect(formatCancellation(rec, en, prior)).toContain("No alert is in effect");
  });

  test("status line: stated reason, admitted blind side, no invented numbers", () => {
    expect(formatStatus(240_000, es)).toBe(
      "🔌 Reconectado a VREM-NET tras 4 min sin datos. Durante la interrupción pudo haber eventos sin anunciar.",
    );
    expect(formatStatus(240_000, en)).toBe(
      "🔌 Reconnected to VREM-NET after 4 min without data. Events during the outage may not have been announced.",
    );
    expect(formatStatus(45_000, es)).toContain("tras 45 s sin datos");
  });
});