/**
 * The felt-report adapter — the NET's "¿Lo sentiste?" contract
 * (`docs/felt-reports.md`, `schemas/felt-report.schema.json`) mapped onto the
 * fork's shapes. PURE: no DOM, no map, no transport — the network calls live
 * in `features/felt/felt.ts`, exactly as the record mapping is pure in
 * `vrem/record.ts` while the SSE lives in `features/data/dataHttp.ts`.
 *
 * THREE BOUNDARIES INHERITED FROM THE CONTRACT
 * --------------------------------------------
 * 1. **A report is an observation, never an alert.** Nothing here touches the
 *    EEW pipeline; a `felt` frame rides the stream as its own named event and
 *    the only thing it may move is the overlay and its own counter.
 * 2. **The overlay displays the NET's aggregate; it does not aggregate.**
 *    `GET /felt/aggregate` is the one method (pure and deterministic in
 *    `net/src/felt-aggregate.ts`, imported here for the band table and
 *    constants — the same drift-protection pattern as `vrem/types.ts`). A
 *    client that re-aggregated locally would be a second method that could
 *    disagree with the first, and would double-count the moment the stream
 *    echoed a report the aggregate already knows. Fetch, display, refetch.
 * 3. **Privacy, shown at the moment of consent.** The NET coarsens the
 *    location to the municipio centroid and drops the precise coordinates
 *    before storing anything; the panel says so before it sends. A
 *    location-less report is a first-class path — it counts in the totals and
 *    appears nowhere on the map — and this port never fabricates a position
 *    to get one.
 *
 * STRINGS: `es-VE` first, `en-US` second, in the same `[es, en]` pair form the
 * removed scratch web client used. The fork has no i18n layer yet
 * (`docs/pc-i18n.md`: the sweep is its own step), so this table is
 * lane-local by design and mechanical to merge into it later; the parity
 * rules are enforced by `test/felt.test.ts` with the same rigour the gate
 * applies to any published pair.
 */

import { FELT_BANDS, FELT_BAND_MMI, FELT_WINDOW_S } from "../../../../../../net/src/felt-aggregate";
import type { FeltAggregate, FeltBand } from "../../../../../../net/src/felt-aggregate";

/** The shared vocabulary, re-exported from the NET's aggregation module — the
 *  one place the band table and the constants live, so the client cannot
 *  drift from the method. */
export type { FeltAggregate, FeltBand, FeltReportLike } from "../../../../../../net/src/felt-aggregate";

/**
 * The accepted view the NET broadcasts on `event: felt` and returns from
 * POST /felt — mirrored here rather than imported from `net/src/felt.ts`,
 * because that server module imports node/Bun-typed code whose inclusion in
 * this package's `tsc` would fail the fork's clean typecheck for a type. The
 * live drift pin is everything the overlay actually consumes: `felt-aggregate`
 * (imported above, pure) and the frame parser below, which checks the fields
 * it dereferences. If the NET's view grows a field this client needs, the
 * parser and this interface move together, and the NET's own suite holds the
 * rest.
 */
export interface FeltStreamReport {
  schema_version: 1;
  nonce: string;
  client_id: string;
  intensity: FeltBand;
  place: {
    scope_class: string;
    state_code: string | null;
    state_name_es: string | null;
    municipio: string | null;
    latitude: number | null;
    longitude: number | null;
    nearest_km: number | null;
  } | null;
  felt_at_utc: string;
  received_at_utc: string;
  event_record_id: string | null;
  comment: string | null;
  provenance: { kind: "measured"; source_ref: string };
}

/** Band presentation — lightness rises with the band, every hue reads on the
 *  basemap, and the band's NAME always travels beside its colour (the product
 *  rule: colour never travels alone). Nothing computes from these. */
export const FELT_BAND_COLOR: Readonly<Record<FeltBand, string>> = {
  "not-felt": "#8fa3bd",
  weak: "#4f8ef7",
  light: "#38b26f",
  moderate: "#e6c229",
  strong: "#e07b29",
  severe: "#d43d3d",
};

// --- strings: [es-VE, en-US], the pair order the product decision fixes -----

type Entry = readonly [es: string, en: string];

export const FELT_DICT = {
  "felt.button": ["¿Lo sentiste?", "Did you feel it?"],
  "felt.open": ["Reportar cómo lo sentiste", "Report how you felt it"],
  "felt.close": ["Cerrar", "Close"],
  "felt.bandQuestion": ["¿Qué tan fuerte lo sentiste?", "How strongly did you feel it?"],
  "felt.band.not-felt": ["No se sintió (I)", "Not felt (I)"],
  "felt.band.weak": ["Débil (II–III)", "Weak (II–III)"],
  "felt.band.light": ["Leve (IV–V)", "Light (IV–V)"],
  "felt.band.moderate": ["Moderado (VI–VII)", "Moderate (VI–VII)"],
  "felt.band.strong": ["Fuerte (VIII–IX)", "Strong (VIII–IX)"],
  "felt.band.severe": ["Severo (X–XII)", "Severe (X–XII)"],
  "felt.locate": ["Usar mi ubicación", "Use my location"],
  "felt.locating": ["Ubicando…", "Locating…"],
  "felt.locateDenied": ["Permiso denegado; el reporte va sin ubicación.", "Permission denied; the report goes without a location."],
  "felt.locateFailed": ["No se pudo obtener la ubicación; el reporte va sin ella.", "The location could not be obtained; the report goes without it."],
  "felt.location.set": [
    "Se usará tu ubicación: solo se publicará tu municipio, nunca el punto exacto.",
    "Your location will be used: only your municipality is published, never the exact spot.",
  ],
  "felt.location.none": [
    "Sin ubicación: el reporte cuenta, pero no aparece en el mapa.",
    "No location: the report counts, but does not appear on the map.",
  ],
  "felt.event.linked": ["Se asociará al evento en pantalla.", "It will be linked to the event on screen."],
  "felt.event.none": ["Sin evento asociado.", "No associated event."],
  "felt.comment": ["Comentario (opcional)", "Comment (optional)"],
  "felt.commentCount": ["{n} de 280", "{n} of 280"],
  "felt.send": ["Enviar reporte", "Send report"],
  "felt.sending": ["Enviando…", "Sending…"],
  "felt.thanks": ["Gracias. Tu reporte quedó registrado.", "Thanks. Your report is recorded."],
  "felt.duplicate": ["Ya teníamos un reporte con ese identificador.", "We already had a report with that identifier."],
  "felt.rateLimited": [
    "Demasiados reportes seguidos. Espera un momento e intenta de nuevo.",
    "Too many reports in a row. Wait a moment and try again.",
  ],
  "felt.refused": ["No se pudo aceptar el reporte: {reason}", "The report could not be accepted: {reason}"],
  "felt.offline": [
    "No se pudo enviar: revisa tu conexión con VREM-NET.",
    "It could not be sent: check your connection to VREM-NET.",
  ],
  "felt.overlayTitle": ["Personas que lo sintieron", "People who felt it"],
  "felt.overlayNone": ["Sin reportes en la ventana ({h} h).", "No reports in the window ({h} h)."],
  "felt.overlayTotals": ["{n} reportes · {m} municipios", "{n} reports · {m} municipalities"],
  "felt.overlayMedian": ["mediana {band}", "median {band}"],
  "felt.overlayPrivacy": [
    "Cada punto es el centro de un municipio, nunca la casa de quien reporta.",
    "Every dot is a municipality centre, never the reporter's home.",
  ],
} as const satisfies Record<string, Entry>;

export type FeltKey = keyof typeof FELT_DICT;

export type FeltLocale = "es-VE" | "en-US";

/** The app's own language is `es-VE`; `en-US` is the switch someone presses.
 *  Read from `<html lang>` when it says `en-US`, else `es-VE` — never sniffed
 *  from anything wider. */
export function feltLocale(lang: string | undefined | null): FeltLocale {
  return lang === "en-US" ? "en-US" : "es-VE";
}

/** Same resolution semantics an i18n layer would give: the locale's side,
 *  `{name}` placeholders substituted, a missing placeholder left visible
 *  rather than blanked. */
export function makeFeltTranslator(locale: FeltLocale): (key: FeltKey, vars?: Record<string, string | number>) => string {
  const index = locale === "es-VE" ? 0 : 1;
  return (key, vars) => {
    const entry = (FELT_DICT as Record<string, readonly [string, string]>)[key];
    if (!entry) return key;
    const text = entry[index] ?? entry[1];
    if (!vars) return text;
    return text.replace(/\{(\w+)\}/g, (whole, name: string) => (name in vars ? String(vars[name]) : whole));
  };
}

export function feltBandLabelKey(band: FeltBand): FeltKey {
  return `felt.band.${band}` as FeltKey;
}

// --- the stream frame ---------------------------------------------------------

/**
 * One `event: felt` payload → the accepted view, or `null` when it is not
 * one. `null` means "not ours" — the connection keeps its frames after it.
 * The check is deliberately shallow (the fields the overlay needs, present
 * and sane): re-validating the whole view here would be a second copy of the
 * NET's schema, the defect class `vrem/types.ts` exists to prevent.
 */
export function parseFeltFrame(data: string): FeltStreamReport | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const env = parsed as { type?: unknown; data?: unknown };
  if (env.type !== "felt" || typeof env.data !== "object" || env.data === null) return null;
  const d = env.data as Partial<FeltStreamReport>;
  if (typeof d.nonce !== "string" || d.nonce.length === 0) return null;
  if (!FELT_BANDS.includes(d.intensity as FeltBand)) return null;
  if (typeof d.felt_at_utc !== "string" || !Number.isFinite(Date.parse(d.felt_at_utc))) return null;
  return env.data as FeltStreamReport;
}

// --- the submission -------------------------------------------------------------

export interface FeltSubmitInput {
  band: FeltBand;
  /** The stable per-install identity (`feltClientId`). Required by the schema. */
  clientId: string;
  /** When the report is filed — sent as `felt_at_utc`, the submission instant
   *  (the form does not ask for remembered times: recall is a fabrication
   *  with an error bar larger than the aggregation decay). */
  now: number;
  /** Explicitly opted-in geolocation, if the user pressed the button and the
   *  platform exposes one. Sent once; the NET publishes only the municipio. */
  location?: { latitude: number; longitude: number } | null;
  /** The record id of the event currently on screen, if any. */
  eventId?: string | null;
  comment?: string | null;
  /** Injectable for tests; defaults to a fresh uuid. */
  nonce?: string;
}

/** The POST body, exactly as schemas/felt-report.schema.json holds it. */
export function buildFeltSubmission(input: FeltSubmitInput): Record<string, unknown> {
  if (!FELT_BANDS.includes(input.band)) {
    // A programmer error must be loud, not a report with a made-up band.
    throw new Error(`unknown felt band: ${String(input.band)}`);
  }
  const body: Record<string, unknown> = {
    schema_version: 1,
    nonce: input.nonce ?? crypto.randomUUID(),
    client_id: input.clientId,
    felt_at_utc: new Date(input.now).toISOString(),
    intensity: input.band,
  };
  const loc = input.location;
  if (loc && Number.isFinite(loc.latitude) && Number.isFinite(loc.longitude)) {
    body["location"] = { latitude: loc.latitude, longitude: loc.longitude };
  }
  if (input.eventId) body["event_record_id"] = input.eventId;
  const comment = input.comment?.trim();
  if (comment) body["comment"] = comment.slice(0, 280);
  return body;
}

/** The stable, random per-install identity. Not an account: a uuid that makes
 *  one install's reports correlate for the rate limiter and for audit
 *  (docs/felt-reports.md §4), and carries nothing else. */
export function feltClientId(
  store: { getItem(k: string): string | null; setItem(k: string, v: string): void },
  random: () => string,
): string {
  try {
    const saved = store.getItem("vrem.felt.client.v1");
    if (saved) return saved;
  } catch {
    /* unavailable storage */
  }
  const fresh = random();
  try {
    store.setItem("vrem.felt.client.v1", fresh);
  } catch {
    /* unavailable storage: a fresh id per run, honestly */
  }
  return fresh;
}

export type FeltSendOutcome =
  | { kind: "accepted"; report: FeltStreamReport }
  | { kind: "duplicate" }
  | { kind: "rate-limited" }
  | { kind: "refused"; reason: string | null }
  | { kind: "offline"; reason: string };

/** One response, classified once. The panel renders from `kind`; the reasons
 *  travel as the NET's machine-readable vocabulary (docs/felt-reports.md §6). */
export function interpretFeltResponse(status: number, body: unknown): FeltSendOutcome {
  const b = (body ?? {}) as { duplicate?: boolean; report?: FeltStreamReport; reason?: string };
  if (status === 200) {
    if (b.duplicate) return { kind: "duplicate" };
    if (b.report && typeof b.report.nonce === "string") return { kind: "accepted", report: b.report };
    return { kind: "refused", reason: null };
  }
  if (status === 429) return { kind: "rate-limited" };
  return { kind: "refused", reason: b.reason ?? `HTTP ${status}` };
}

// --- the overlay ----------------------------------------------------------------

/** The overlay's features: one point per municipio, at the PUBLIC centroid
 *  the NET already publishes. This module could not draw a reporter's
 *  coordinates if it wanted to — nothing carries them (docs/felt-reports.md
 *  §3). Colour and count travel as properties; the layer paints from them. */
export function feltOverlayFeatures(aggregate: FeltAggregate): GeoJSON.Feature[] {
  return aggregate.municipios.map((m) => ({
    type: "Feature",
    properties: {
      key: m.key,
      state: m.state,
      municipio: m.municipio,
      count: m.count,
      weight: m.weight,
      median_band: m.median_band,
      color: FELT_BAND_COLOR[m.median_band],
      label: `${m.municipio} · ${m.count}`,
    },
    geometry: { type: "Point", coordinates: [m.longitude, m.latitude] },
  }));
}

/** The default aggregate window this client asks for — the NET's own constant,
 *  so the client cannot drift from the method's stated default. */
export const FELT_CLIENT_WINDOW_S = FELT_WINDOW_S;

/** The band→MMI table, re-exported for the panel's labels and the tests that
 *  pin the enum to the schema (one table, restated nowhere). */
export { FELT_BANDS, FELT_BAND_MMI };
