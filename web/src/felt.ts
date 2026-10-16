/** Felt reports on the client — the "¿Lo sentiste?" control, its submission,
 *  and the per-municipio overlay on the map.
 *
 *  WHAT THIS MODULE OWNS
 *  ---------------------
 *  Everything about felt reports that is not the map engine or the stream:
 *  the button in the control strip, the panel that collects a band, an
 *  optional comment and nothing else, the POST, and the overlay of the NET's
 *  per-municipio aggregate (docs/felt-reports.md §5) drawn as circles sized
 *  by count and coloured by median band.
 *
 *  TWO DELIBERATE BOUNDARIES
 *  -------------------------
 *  1. **The overlay displays the NET's aggregate; it does not aggregate.**
 *     `GET /felt/aggregate` is the one method (pure, deterministic, tested in
 *     the NET's suite and shared with this bundle via
 *     `net/src/felt-aggregate.ts` for the band table and constants). A client
 *     that re-aggregated locally would be a second method that could disagree
 *     with the first, and would double-count the moment the stream echoed a
 *     report the aggregate already knows. So: fetch, display, refetch on
 *     every `felt` frame and on a keepalive timer. One method, one answer.
 *  2. **Its own string table, in the same `[es, en]` pair form as
 *     `i18n.ts`.** `i18n.ts` is outside this lane's write scope; merging the
 *     tables later is mechanical. The parity rules are enforced here by
 *     felt.test.ts with the same rigour (every key a pair, both non-empty,
 *     genuinely different), so the gate's locale discipline holds either way.
 *
 *  PRIVACY, AS SHOWN
 *  -----------------
 *  The panel says, before sending, that only the municipio will be published
 *  — the stance is not just implemented at the NET (which drops the precise
 *  coordinates before storing anything), it is stated at the moment of
 *  consent. A location-less report is a first-class path: the panel says what
 *  it costs (no map point), and never fakes a location to get one.
 */

import {
  FELT_BANDS,
  FELT_BAND_MMI,
  FELT_WINDOW_S,
  type FeltAggregate,
  type FeltBand,
  type FeltReportLike,
} from "../../net/src/felt-aggregate";
import { PRIMARY, FALLBACK, type LocaleOf, type Translator } from "./i18n";
import type { Point } from "./types";

// --- strings: es-VE first, en-US second — same pair rule as i18n.ts ---------

type Entry = readonly [es: string, en: string];

export const FELT_DICT = {
  "felt.button": ["¿Lo sentiste?", "Did you feel it?"],
  "felt.title": ["Reportar cómo lo sentiste", "Report how you felt it"],
  "felt.close": ["Cerrar", "Close"],
  "felt.bandQuestion": ["¿Qué tan fuerte lo sentiste?", "How strongly did you feel it?"],
  "felt.band.not-felt": ["No se sintió (I)", "Not felt (I)"],
  "felt.band.weak": ["Débil (II–III)", "Weak (II–III)"],
  "felt.band.light": ["Leve (IV–V)", "Light (IV–V)"],
  "felt.band.moderate": ["Moderado (VI–VII)", "Moderate (VI–VII)"],
  "felt.band.strong": ["Fuerte (VIII–IX)", "Strong (VIII–IX)"],
  "felt.band.severe": ["Severo (X–XII)", "Severe (X–XII)"],
  "felt.location.usingPoint": [
    "Se usará tu punto de cálculo: solo se publicará tu municipio, nunca el punto exacto.",
    "Your computation point will be used: only your municipality is published, never the exact spot.",
  ],
  "felt.location.none": [
    "Sin ubicación: el reporte cuenta, pero no aparece en el mapa.",
    "No location: the report counts, but does not appear on the map.",
  ],
  "felt.event.linked": ["Se asociará al evento seleccionado.", "It will be linked to the selected event."],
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
  "felt.error": [
    "No se pudo enviar el reporte: {reason}. Revisa tu conexión.",
    "The report could not be sent: {reason}. Check your connection.",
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

/** Same resolution semantics as `makeTranslator` in i18n.ts: the locale's
 *  side, `{name}` placeholders substituted, an unknown placeholder left
 *  visible rather than blanked. */
export function makeFeltTranslator(locale: LocaleOf): (key: FeltKey, vars?: Record<string, string | number>) => string {
  const index = locale === PRIMARY ? 0 : 1;
  const fb = FALLBACK === PRIMARY ? 0 : 1;
  return (key, vars) => {
    const entry = (FELT_DICT as Record<string, readonly [string, string]>)[key];
    if (!entry) return key;
    const text = entry[index] ?? entry[fb];
    if (!vars) return text;
    return text.replace(/\{(\w+)\}/g, (whole, name: string) => (name in vars ? String(vars[name]) : whole));
  };
}

// --- band presentation -----------------------------------------------------

/** Presentation only — lightness rises with the band, every hue reads on the
 *  basemap, and the band's NAME always travels beside its colour (product
 *  rule: colour never travels alone). Nothing computes from these. */
export const FELT_BAND_COLOR: Readonly<Record<FeltBand, string>> = {
  "not-felt": "#8fa3bd",
  weak: "#4f8ef7",
  light: "#38b26f",
  moderate: "#e6c229",
  strong: "#e07b29",
  severe: "#d43d3d",
};

export function feltBandLabelKey(band: FeltBand): FeltKey {
  return `felt.band.${band}` as FeltKey;
}

// --- submission -------------------------------------------------------------

export interface BuildSubmissionInput {
  band: FeltBand;
  /** The stable per-browser identity (localStorage). Required by the schema. */
  clientId: string;
  /** When the report is filed — sent as `felt_at_utc`, the submission instant
   *  (docs/felt-reports.md §1: the form does not ask for remembered times). */
  now: number;
  /** The viewer's point, if any. Sent once; the NET publishes only the
   *  municipio. Absent = a location-less report, which is a first-class path. */
  point?: Point | null;
  /** The selected O1 record id, if the report is about a specific event. */
  eventId?: string | null;
  comment?: string | null;
  /** Injectable for tests; defaults to a fresh uuid. */
  nonce?: string;
}

/** The POST body, exactly as schemas/felt-report.schema.json holds it. */
export function buildSubmission(input: BuildSubmissionInput): Record<string, unknown> {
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
  if (input.point && Number.isFinite(input.point.latitude) && Number.isFinite(input.point.longitude)) {
    body["location"] = { latitude: input.point.latitude, longitude: input.point.longitude };
  }
  if (input.eventId) body["event_record_id"] = input.eventId;
  const comment = input.comment?.trim();
  if (comment) body["comment"] = comment.slice(0, 280);
  return body;
}

/** The stable, random per-browser identity. Not an account: a uuid that makes
 *  one browser's reports correlate for the rate limiter and for audit
 *  (docs/felt-reports.md §4), and carries nothing else. */
export function feltClientId(store: { getItem(k: string): string | null; setItem(k: string, v: string): void }, random: () => string): string {
  try {
    const saved = store.getItem("vrem.web.felt.client.v1");
    if (saved) return saved;
  } catch {
    /* private mode */
  }
  const fresh = random();
  try {
    store.setItem("vrem.web.felt.client.v1", fresh);
  } catch {
    /* private mode: a fresh id per visit, honestly */
  }
  return fresh;
}

export type FeltSendOutcome =
  | { kind: "accepted"; report: FeltReportLike }
  | { kind: "duplicate" }
  | { kind: "rate-limited" }
  | { kind: "refused"; reason: string | null }
  | { kind: "error"; reason: string };

/** One response, classified once. The UI renders from `kind`; the reasons
 *  travel as the NET's machine-readable vocabulary (docs/felt-reports.md §6). */
export function interpretResponse(status: number, body: unknown): FeltSendOutcome {
  const b = (body ?? {}) as { duplicate?: boolean; report?: FeltReportLike; reason?: string };
  if (status === 200) {
    if (b.duplicate) return { kind: "duplicate" };
    if (b.report && typeof b.report.nonce === "string") return { kind: "accepted", report: b.report };
    return { kind: "refused", reason: null };
  }
  if (status === 429) return { kind: "rate-limited" };
  return { kind: "refused", reason: b.reason ?? `HTTP ${status}` };
}

// --- overlay -----------------------------------------------------------------

export interface FeltOverlayFeature {
  type: "Feature";
  properties: {
    key: string;
    state: string;
    municipio: string;
    count: number;
    weight: number;
    median_band: FeltBand;
    color: string;
  };
  geometry: { type: "Point"; coordinates: [number, number] };
}

export interface FeltOverlayGeo {
  type: "FeatureCollection";
  features: FeltOverlayFeature[];
}

/** The NET's aggregate, as map features. One point per municipio — the
 *  PUBLIC centroid the NET already publishes; this module could not draw a
 *  reporter's coordinates if it wanted to, because nothing carries them. */
export function feltOverlayGeo(aggregate: FeltAggregate): FeltOverlayGeo {
  return {
    type: "FeatureCollection",
    features: aggregate.municipios.map((m) => ({
      type: "Feature",
      properties: {
        key: m.key,
        state: m.state,
        municipio: m.municipio,
        count: m.count,
        weight: m.weight,
        median_band: m.median_band,
        color: FELT_BAND_COLOR[m.median_band],
      },
      geometry: { type: "Point", coordinates: [m.longitude, m.latitude] },
    })),
  };
}

// --- the stream's felt frames -------------------------------------------------

/** The slice of EventSource this module needs. Structural, so a test can
 *  fake it and so the DOM lib is not a dependency of the tests. */
export interface FeltEventSourceLike {
  addEventListener(type: string, listener: (ev: { data?: unknown }) => void): void;
}

export interface Scheduler {
  setTimeout(fn: () => void, ms: number): number;
  clearTimeout(id: number): void;
}

const defaultScheduler: Scheduler = {
  setTimeout: (fn, ms) => setTimeout(fn, ms) as unknown as number,
  clearTimeout: (id) => clearTimeout(id),
};

export interface AttachFeltStreamOptions {
  /** Where the live socket is. The app's Stream publishes it to
   *  `window.__vremSources`; this module never opens its own. */
  getSocket: () => FeltEventSourceLike | null;
  /** Called per valid `felt` frame. */
  onFelt: (view: FeltReportLike) => void;
  pollMs?: number;
  scheduler?: Scheduler;
}

export interface FeltStreamHandle {
  stop(): void;
}

/**
 * Attach to the /stream socket's named `felt` event — a NAMED event the app's
 * own Stream never registers for, which is exactly why attaching here cannot
 * disturb the record/alert/health machinery (SSE named dispatch). Re-attaches
 * on reconnect: sockets come and go under the same getter.
 */
export function attachFeltStream(opts: AttachFeltStreamOptions): FeltStreamHandle {
  const sched = opts.scheduler ?? defaultScheduler;
  const pollMs = opts.pollMs ?? 1_000;
  let attached: FeltEventSourceLike | null = null;
  let timer: number | null = null;

  const listener = (ev: { data?: unknown }): void => {
    const view = parseFeltFrame(ev.data);
    if (view) opts.onFelt(view);
  };

  const poll = (): void => {
    const socket = opts.getSocket();
    if (socket && socket !== attached) {
      attached = socket;
      try {
        socket.addEventListener("felt", listener);
      } catch {
        attached = null;
      }
    }
    if (!socket) attached = null;
    timer = sched.setTimeout(poll, pollMs);
  };
  poll();

  return {
    stop(): void {
      if (timer !== null) sched.clearTimeout(timer);
      timer = null;
      attached = null;
    },
  };
}

/** A felt frame is trusted only after the fields the refresh needs are
 *  present and sane; anything else is dropped, never half-kept. */
export function parseFeltFrame(data: unknown): FeltReportLike | null {
  if (typeof data !== "string") return null;
  let env: unknown;
  try {
    env = JSON.parse(data);
  } catch {
    return null;
  }
  const e = (env ?? {}) as { type?: string; data?: FeltReportLike };
  if (e.type !== "felt" || typeof e.data !== "object" || e.data === null) return null;
  const d = e.data;
  if (typeof d.nonce !== "string" || d.nonce.length === 0) return null;
  if (!FELT_BANDS.includes(d.intensity)) return null;
  if (typeof d.felt_at_utc !== "string" || !Number.isFinite(Date.parse(d.felt_at_utc))) return null;
  return d;
}

// --- the control, the panel, and the overlay wiring ---------------------------

const FELT_SOURCE = "vrem-felt";
const FELT_LAYER = "vrem-felt-circles";
/** Aggregate refresh cadence. The stream's `felt` frames trigger an immediate
 *  refresh; this timer is the self-heal for anything missed while detached. */
const FELT_REFETCH_MS = 60_000;

const FELT_CSS = `
#vrem-felt-counts { position: absolute; left: 0.5rem; top: 0.5rem; z-index: 5;
  max-width: min(18rem, 60vw); padding: 0.45rem 0.6rem; font-size: 11px;
  background: var(--surface, #141b24); color: inherit; border: 1px solid var(--line-strong, #23486e); }
#vrem-felt-counts h4 { margin: 0 0 0.2rem; font-size: 11px; }
#vrem-felt-counts ul { margin: 0.2rem 0 0; padding: 0; list-style: none; }
#vrem-felt-counts li { display: flex; gap: 0.4rem; align-items: baseline; padding: 0.1rem 0; }
#vrem-felt-counts .dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; flex: none; }
#vrem-felt-counts .n { margin-left: auto; font-variant-numeric: tabular-nums; }
#vrem-felt-counts .note { margin: 0.3rem 0 0; opacity: 0.75; }
#vrem-felt-panel { position: absolute; left: 50%; top: 3rem; transform: translateX(-50%);
  z-index: 10; width: min(22rem, 92%); padding: 0.7rem 0.8rem;
  background: var(--surface, #141b24); color: inherit; border: 1px solid var(--line-strong, #23486e);
  box-shadow: 0 6px 24px rgba(0,0,0,0.45); }
#vrem-felt-panel h3 { margin: 0 0 0.4rem; font-size: 13px; display: flex; justify-content: space-between; align-items: center; }
#vrem-felt-panel .bands { display: flex; flex-wrap: wrap; gap: 0.3rem; margin: 0.3rem 0 0.5rem; }
#vrem-felt-panel .bands button { font-size: 11px; padding: 0.25rem 0.5rem; cursor: pointer; }
#vrem-felt-panel .bands button[aria-pressed="true"] { outline: 2px solid currentColor; }
#vrem-felt-panel textarea { width: 100%; box-sizing: border-box; font: inherit; min-height: 3.2rem; }
#vrem-felt-panel .meta { font-size: 11px; opacity: 0.85; margin: 0.2rem 0; }
#vrem-felt-panel .actions { display: flex; gap: 0.5rem; align-items: center; margin-top: 0.4rem; }
#vrem-felt-panel .status { font-size: 11px; margin: 0.3rem 0 0; min-height: 1em; }
`;

export interface FeltMountOptions {
  /** The app's map. The overlay adds its own source and one circle layer —
   *  the overlay precedent of fronts.ts, without touching map.ts (outside
   *  this lane's write scope): MapView publishes `map` readonly. */
  map: import("maplibre-gl").Map;
  getSocket: () => FeltEventSourceLike | null;
  getViewerPoint: () => Point | null;
  getSelectedEvent: () => string | null;
}

/**
 * Mount the "¿Lo sentiste?" control. Called once from `boot()` in main.ts;
 * everything below survives a language switch because every render reads the
 * CURRENT locale off `<html lang>`, which the app's own switch already
 * maintains.
 */
export function mountFelt(opts: FeltMountOptions): void {
  if (typeof document === "undefined") return;
  const mapwrap = document.querySelector(".mapwrap");
  const controls = document.querySelector(".controls");
  if (!mapwrap || !controls) return;

  if (!document.getElementById("vrem-felt-style")) {
    const styleEl = document.createElement("style");
    styleEl.id = "vrem-felt-style";
    styleEl.textContent = FELT_CSS;
    document.head.append(styleEl);
  }

  const t = (): ReturnType<typeof makeFeltTranslator> =>
    makeFeltTranslator(document.documentElement.lang === "en-US" ? "en-US" : "es-VE");

  let aggregate: FeltAggregate | null = null;
  let band: FeltBand | null = null;
  let submitting = false;

  // --- skeleton: built once, in order, before anything is wired -------------
  const button = document.createElement("button");
  button.type = "button";
  button.id = "vrem-felt-open";
  button.className = "btn btn--small";
  button.setAttribute("aria-haspopup", "dialog");
  button.setAttribute("aria-expanded", "false");

  const counts = document.createElement("div");
  counts.id = "vrem-felt-counts";
  const countsTitle = document.createElement("h4");
  const countsTotals = document.createElement("p");
  countsTotals.className = "totals";
  const countsList = document.createElement("ul");
  const countsNote = document.createElement("p");
  countsNote.className = "note";
  counts.append(countsTitle, countsTotals, countsList, countsNote);

  const panel = document.createElement("div");
  panel.id = "vrem-felt-panel";
  panel.setAttribute("role", "dialog");
  panel.hidden = true;
  const panelHead = document.createElement("h3");
  const panelTitle = document.createElement("span");
  const close = document.createElement("button");
  close.type = "button";
  close.id = "vrem-felt-close";
  close.className = "btn btn--small";
  panelHead.append(panelTitle, close);
  const bandq = document.createElement("p");
  bandq.className = "bandq";
  const bands = document.createElement("div");
  bands.className = "bands";
  const loc = document.createElement("p");
  loc.className = "loc meta";
  const ev = document.createElement("p");
  ev.className = "ev meta";
  const comment = document.createElement("textarea");
  comment.id = "vrem-felt-comment";
  comment.maxLength = 280;
  const commentCount = document.createElement("span");
  commentCount.className = "count";
  const commentWrap = document.createElement("label");
  commentWrap.append(comment, commentCount);
  const send = document.createElement("button");
  send.type = "button";
  send.id = "vrem-felt-send";
  send.className = "btn btn--small";
  const actions = document.createElement("div");
  actions.className = "actions";
  actions.append(send);
  const status = document.createElement("p");
  status.className = "status";
  panel.append(panelHead, bandq, bands, loc, ev, commentWrap, actions, status);

  mapwrap.append(counts, panel);
  controls.append(button);

  // --- rendering ------------------------------------------------------------
  const renderLocationLine = (): void => {
    const tr = t();
    loc.textContent = opts.getViewerPoint() ? tr("felt.location.usingPoint") : tr("felt.location.none");
  };

  const renderEventLine = (): void => {
    ev.textContent = opts.getSelectedEvent() ? t()("felt.event.linked") : t()("felt.event.none");
  };

  const renderBandButtons = (): void => {
    const tr = t();
    for (const btn of bands.querySelectorAll<HTMLButtonElement>("button")) {
      const b = btn.dataset["band"] as FeltBand;
      btn.textContent = tr(feltBandLabelKey(b));
      btn.setAttribute("aria-pressed", String(band === b));
    }
  };

  const renderCounts = (): void => {
    const tr = t();
    countsTitle.textContent = tr("felt.overlayTitle");
    countsNote.textContent = tr("felt.overlayPrivacy");
    countsList.textContent = "";
    if (!aggregate || aggregate.total_reports === 0) {
      countsTotals.textContent = tr("felt.overlayNone", { h: Math.round(FELT_WINDOW_S / 3600) });
    } else {
      countsTotals.textContent = tr("felt.overlayTotals", { n: aggregate.total_reports, m: aggregate.municipios.length });
      for (const m of aggregate.municipios.slice(0, 6)) {
        const li = document.createElement("li");
        const dot = document.createElement("span");
        dot.className = "dot";
        dot.style.background = FELT_BAND_COLOR[m.median_band];
        const label = document.createElement("span");
        label.textContent = `${m.municipio} (${m.state}) · ${tr("felt.overlayMedian", { band: tr(feltBandLabelKey(m.median_band)) })}`;
        const n = document.createElement("span");
        n.className = "n";
        n.textContent = String(m.count);
        li.append(dot, label, n);
        countsList.append(li);
      }
    }
  };

  const renderChrome = (): void => {
    const tr = t();
    button.textContent = tr("felt.button");
    panelTitle.textContent = tr("felt.title");
    close.textContent = tr("felt.close");
    bandq.textContent = tr("felt.bandQuestion");
    comment.setAttribute("aria-label", tr("felt.comment"));
    commentCount.textContent = tr("felt.commentCount", { n: comment.value.length });
    send.textContent = submitting ? tr("felt.sending") : tr("felt.send");
    send.disabled = submitting;
    renderBandButtons();
    renderLocationLine();
    renderEventLine();
    renderCounts();
  };

  const setStatus = (text: string): void => {
    status.textContent = text;
  };

  // --- the overlay ------------------------------------------------------------
  const emptyGeo = (): FeltOverlayGeo => ({ type: "FeatureCollection", features: [] });

  const paintOverlay = (): void => {
    const source = opts.map.getSource(FELT_SOURCE) as { setData(data: never): void } | undefined;
    source?.setData((aggregate ? feltOverlayGeo(aggregate) : emptyGeo()) as never);
  };

  const setupOverlay = (): void => {
    if (!opts.map.getSource(FELT_SOURCE)) {
      opts.map.addSource(FELT_SOURCE, { type: "geojson", data: emptyGeo() as never });
    }
    if (!opts.map.getLayer(FELT_LAYER)) {
      opts.map.addLayer({
        id: FELT_LAYER,
        type: "circle",
        source: FELT_SOURCE,
        paint: {
          // Colour by median band; the band's NAME also renders in the counts
          // panel beside it — colour never travels alone.
          "circle-color": [
            "match",
            ["get", "median_band"],
            ...FELT_BANDS.flatMap((b) => [b, FELT_BAND_COLOR[b]]),
            "#8fa3bd",
          ],
          "circle-radius": [
            "interpolate",
            ["linear"],
            ["coalesce", ["get", "count"], 0],
            1, 9,
            5, 16,
            20, 26,
            100, 36,
          ],
          "circle-opacity": 0.55,
          "circle-stroke-color": "#0b1017",
          "circle-stroke-width": 1.5,
        },
      });
    }
    paintOverlay();
  };

  const refetch = async (): Promise<void> => {
    try {
      const res = await fetch(`/felt/aggregate?window_s=${FELT_WINDOW_S}`, { cache: "no-store" });
      if (!res.ok) return; // the status bar already owns the link state
      aggregate = (await res.json()) as FeltAggregate;
      renderCounts();
      paintOverlay();
    } catch {
      /* the badge says "sin enlace"; the overlay keeps its last honest frame */
    }
  };

  // --- panel behaviour: wired to elements that now exist ----------------------
  const openPanel = (open: boolean): void => {
    panel.hidden = !open;
    button.setAttribute("aria-expanded", String(open));
    if (open) {
      renderLocationLine();
      renderEventLine();
      setStatus("");
    }
  };

  button.addEventListener("click", () => openPanel(panel.hidden));
  close.addEventListener("click", () => openPanel(false));
  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" && !panel.hidden) openPanel(false);
  });

  for (const b of FELT_BANDS) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.dataset["band"] = b;
    btn.setAttribute("aria-pressed", "false");
    btn.addEventListener("click", () => {
      band = b;
      renderBandButtons();
    });
    bands.append(btn);
  }

  comment.addEventListener("input", () => {
    commentCount.textContent = t()("felt.commentCount", { n: comment.value.length });
  });

  send.addEventListener("click", () => {
    if (submitting) return;
    const tr = t();
    if (band === null) {
      setStatus(tr("felt.bandQuestion"));
      return;
    }
    submitting = true;
    renderChrome();
    setStatus(tr("felt.sending"));
    const body = buildSubmission({
      band,
      clientId,
      now: Date.now(),
      point: opts.getViewerPoint(),
      eventId: opts.getSelectedEvent(),
      comment: comment.value,
    });
    void (async (): Promise<void> => {
      try {
        const res = await fetch("/felt", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        });
        const outcome = interpretResponse(res.status, await res.json().catch(() => null));
        switch (outcome.kind) {
          case "accepted":
            setStatus(tr("felt.thanks"));
            band = null;
            comment.value = "";
            void refetch();
            break;
          case "duplicate":
            setStatus(tr("felt.duplicate"));
            break;
          case "rate-limited":
            setStatus(tr("felt.rateLimited"));
            break;
          case "refused":
            setStatus(tr("felt.refused", { reason: outcome.reason ?? "—" }));
            break;
          case "error":
            setStatus(tr("felt.error", { reason: outcome.reason }));
            break;
        }
      } catch (e) {
        setStatus(tr("felt.error", { reason: e instanceof Error ? e.message : String(e) }));
      } finally {
        submitting = false;
        renderChrome();
      }
    })();
  });

  // --- identity, then boot ------------------------------------------------------
  const safeStore = {
    getItem: (k: string): string | null => {
      try {
        return window.localStorage.getItem(k);
      } catch {
        return null;
      }
    },
    setItem: (k: string, v: string): void => {
      try {
        window.localStorage.setItem(k, v);
      } catch {
        /* private mode: a fresh id per visit, honestly */
      }
    },
  };
  const clientId = feltClientId(safeStore, () => crypto.randomUUID());

  renderChrome();

  // The map may still be loading its style; either way the overlay comes up
  // once, and paintOverlay keeps it fed from then on.
  if (opts.map.isStyleLoaded()) setupOverlay();
  else opts.map.once("load", setupOverlay);

  void refetch();
  attachFeltStream({ getSocket: opts.getSocket, onFelt: () => void refetch() });
  setInterval(() => void refetch(), FELT_REFETCH_MS);

  // For tests and for an operator's console — the same courtesy as __vremMap.
  (window as unknown as { __vremFelt?: { refresh: () => Promise<void> } }).__vremFelt = { refresh: () => refetch() };
}
