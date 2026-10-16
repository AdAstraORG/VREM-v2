/** The wiring: DOM in, stream and map out, plus the four things this screen
 *  must never get wrong.
 *
 *  1. **Staleness is impossible to miss.** The state badge is a full-width bar
 *     that changes its whole appearance — not a dot that turns amber — and the
 *     bar always prints the age of the freshest datum it holds. `data-feed` on
 *     `<body>` also dims and desaturates every marker, so a disconnected
 *     client cannot be mistaken for a quiet one.
 *  2. **Provenance is on every value.** Every row carries a chip
 *     (`measured` / `source` / `model`); modelled values are dashed, italic and
 *     show their model ref, so a prediction can never be read as a
 *     measurement.
 *  3. **`es-VE` first.** Set on `<html lang>`, and `en-US` is reached only by
 *     pressing the switch.
 *  4. **Absence is stated.** No records, no sources, no viewer point, no
 *     derived data, a failed geolocation — each is a line of text, never an
 *     empty panel. `PRODUCT.md`: "hacer visibles los errores y la ausencia de
 *     datos".
 */

import { mountFelt } from "./felt";
import { wireVoice, type VoiceHandle } from "./audio/wire";
import { frontsGeo } from "./fronts";
import { MapView, type GeoCollection, type MapViewOptions } from "./map";
import { DEFAULT_TIERS, mmiDescription, mmiRoman } from "../../physics/mmi";
import { CLASS_STYLE, classifyMmi, legendRows } from "./intensity";
import {
  clearRecords,
  derivedEntries,
  detectBootChange,
  emptyState,
  freshestRecordAgeS,
  orderedRecords,
  predictAt,
  publishSocket,
  recordFreshness,
  setHealth,
  setNodes,
  orderedNodes,
  summariseSources,
  upsertRecord,
  type ClientState,
  type Provenance,
} from "./model";
import { Stream, asHealth, asNodeHealth, asRecord, type Frame } from "./stream";
import {
  FALLBACK,
  PRIMARY,
  formatAge,
  formatNumber,
  formatTime,
  makeTranslator,
  type LocaleOf,
  type MessageKey,
  type Translator,
} from "./i18n";
import type { AlertRecord, Point } from "./types";

declare global {
  interface Window {
    /** The live MapLibre instance, published for tests and for console
     *  inspection. Nothing in the app reads it. See `map.ts` `onReady`. */
    __vremMap?: unknown;
  }
}

// --- tiny DOM helpers --------------------------------------------------

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => {
  const node = document.getElementById(id);
  if (!node) throw new Error(`missing element #${id}`);
  return node as T;
};

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string> = {},
  ...children: Array<Node | string>
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") node.className = v;
    else node.setAttribute(k, v);
  }
  for (const child of children) {
    node.append(typeof child === "string" ? document.createTextNode(child) : child);
  }
  return node;
}

function p(cls: string, ...children: Array<Node | string>): HTMLElement {
  return el("p", { class: cls }, ...children);
}

// --- mutable application state -----------------------------------------

const LOCALE_KEY = "vrem.web.locale.v1";
const POINT_KEY = "vrem.web.point.v1";

function readLocale(): LocaleOf {
  try {
    const saved = localStorage.getItem(LOCALE_KEY);
    if (saved === "es-VE" || saved === FALLBACK) return saved;
  } catch {
    /* private mode */
  }
  // `es-VE` unconditionally, not sniffed from `navigator.language`: the app's
  // own language is `es-VE`, and a phone set to English in Caracas must still
  // be handed Spanish first. `en-US` is a switch someone presses.
  return PRIMARY;
}

function readPoint(): Point | null {
  try {
    const raw = localStorage.getItem(POINT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Point;
    return Number.isFinite(parsed.latitude) && Number.isFinite(parsed.longitude) ? parsed : null;
  } catch {
    return null;
  }
}

function writePoint(point: Point | null): void {
  try {
    if (point) localStorage.setItem(POINT_KEY, JSON.stringify(point));
    else localStorage.removeItem(POINT_KEY);
  } catch {
    /* ignore */
  }
}

let locale: LocaleOf = readLocale();
let t: Translator = makeTranslator(locale);
let state: ClientState = emptyState();
let viewerPoint: Point | null = readPoint();
let selectedId: string | null = null;
let feedState: "connecting" | "live" | "stale" | "offline" = "connecting";
let lastFrameAt: number | null = null;
let reconnectAttempts = 0;
let notices: string[] = [];
let picking = false;
let mapView: MapView | null = null;
let stream: Stream | null = null;
let voice: VoiceHandle | null = null;

// --- provenance chips ---------------------------------------------------

const PROV_KEY: Record<Provenance["kind"], MessageKey> = {
  measured: "prov.kind.measured",
  source: "prov.kind.source",
  model: "prov.kind.model",
};

function provTag(prov: Provenance): HTMLElement {
  const chip = el("span", { class: `prov prov--${prov.kind}` });
  if (prov.note) chip.title = prov.note;
  chip.append(el("span", { class: "prov__kind" }, t(PROV_KEY[prov.kind])));
  chip.append(el("code", { class: "prov__ref" }, prov.ref));
  return chip;
}

interface RowOptions {
  prov?: Provenance;
  note?: string | null;
  wide?: boolean;
}

function row(label: string, value: string, opts: RowOptions = {}): HTMLElement {
  const r = el("div", { class: `row${opts.wide ? " row--wide" : ""}` });
  r.append(el("span", { class: "row__k" }, label));
  const v = el("span", { class: "row__v" });
  v.append(el("span", { class: "mono" }, value));
  if (opts.prov) v.append(provTag(opts.prov));
  if (opts.note) v.append(el("span", { class: "row__note" }, opts.note));
  r.append(v);
  return r;
}

// --- status bar ---------------------------------------------------------

function renderStatus(): void {
  const now = Date.now();
  document.body.dataset["feed"] = feedState;
  document.documentElement.lang = locale;

  const badge = $("feed-badge");
  badge.textContent = t(`feed.state.${feedState}` as MessageKey);
  badge.className = `feed-badge feed-badge--${feedState}`;

  // Printed in every state. "How old is the freshest thing I hold" is the
  // number a reader needs, and it must never be missing from the screen.
  const freshest = freshestRecordAgeS(state, now);
  // The label above already says "most recent event"; this is the age itself,
  // and it is printed in every state including `offline`. A person deciding
  // whether to trust the map needs the number, not a heading.
  $("feed-age").textContent =
    freshest === null ? t("feed.freshestNone") : formatAge(freshest, t);

  const frameAge = lastFrameAt === null ? null : Math.floor((now - lastFrameAt) / 1000);
  const frameText =
    frameAge === null ? t("time.never") : formatAge(frameAge, t);
  $("feed-frame").textContent = t("feed.lastFrame", { age: frameText });

  // The one sentence that tells a reader what this screen is and is not
  // showing. Written unconditionally, then specialised per state — a reader
  // arriving at a stale screen must not have to infer the caveat from a badge.
  const note = $("feed-note");
  if (feedState === "offline") {
    note.textContent = t("feed.offlineWarn", { age: frameText });
  } else if (feedState === "stale") {
    note.textContent = t("feed.staleWarn");
  } else if (feedState === "connecting") {
    note.textContent = t("feed.connectingNote");
  } else if (reconnectAttempts > 0) {
    note.textContent = t("feed.retryNote", { n: reconnectAttempts });
  } else {
    note.textContent = "";
  }

  $("feed-retry").hidden = reconnectAttempts === 0 && feedState === "live";
  $("feed-count").textContent = t("feed.recordCount", { n: state.records.size });

  const { degraded, impairedCount } = summariseSources(state);
  const degradedBox = $("feed-degraded");
  degradedBox.hidden = !degraded;
  if (degraded) {
    $("feed-degraded-title").textContent = t("feed.degraded");
    $("feed-degraded-detail").textContent = t("feed.degradedDetail");
    degradedBox.dataset["impaired"] = String(impairedCount);
  }

  const box = $("notices");
  box.textContent = "";
  for (const n of notices) box.append(p("notice", n));
  box.hidden = notices.length === 0;
}

// --- node coverage (N13) ------------------------------------------------

/** Node health states -> the i18n keys. Explicit, not templated: a state
 *  whose label goes missing must be a compile error, never a silent
 *  `undefined` on a volunteer's screen. */
const NODE_STATE_KEY: Record<string, MessageKey> = {
  connecting: "nodes.state.connecting",
  live: "nodes.state.live",
  stale: "nodes.state.stale",
  offline: "nodes.state.offline",
};

// --- per-source health --------------------------------------------------


// --- node coverage table -------------------------------------------------

function renderNodes(): void {
  const box = $("nodes-body");
  box.textContent = "";
  const views = orderedNodes(state);
  if (views.length === 0) {
    box.append(p("muted", t("nodes.none")));
    return;
  }
  const table = el("table", { class: "src-table" });
  const head = el("tr");
  for (const label of [t("nodes.title"), t("nodes.trust"), t("nodes.state"), t("nodes.lastAge")]) {
    head.append(el("th", {}, label));
  }
  const cols = el("colgroup");
  for (let i = 0; i < 4; i += 1) cols.append(el("col"));
  table.append(cols);
  table.append(el("thead", {}, head));

  const body = el("tbody");
  const now = Date.now();
  for (const v of views) {
    const tr = el("tr", { class: `src src--${v.state}` });
    const name = el("td");
    name.append(el("span", { class: "src__name" }, v.node_id));
    if (v.open_outage) {
      name.append(el("span", { class: "tag tag--warn" }, t("nodes.outage")));
    }
    tr.append(name);

    tr.append(el("td", {}, `${v.trust} · ${t("nodes.role")}: ${v.role}`));

    tr.append(el("td", {}, t(NODE_STATE_KEY[v.state] ?? "nodes.state.connecting")));

    const last = el("td", {});
    if (v.last_frame_at_utc) {
      const ageS = Math.max(0, Math.round((now - Date.parse(v.last_frame_at_utc)) / 1000));
      last.append(
        el("span", {},
          `${t("nodes.lastAge", { n: ageS })} · ${t("nodes.frames", { n: v.frames_accepted })}`),
      );
    } else {
      last.append(el("span", { class: "muted" }, t("nodes.never")));
    }
    tr.append(last);
    body.append(tr);
  }
  table.append(body);
  box.append(table);
}

function renderSources(): void {
  const box = $("sources-body");
  box.textContent = "";
  const { sources } = summariseSources(state);
  if (sources.length === 0) {
    box.append(p("muted", t("sources.ageNone")));
    return;
  }
  const table = el("table", { class: "src-table" });
  const head = el("tr");
  for (const label of [t("sources.title"), t("sources.role"), t("sources.age"), t("feed.state.live")]) {
    head.append(el("th", {}, label));
  }
  // <colgroup> so the fixed table layout in app.css has something to fix the
  // columns against. Without it `table-layout: fixed` distributes width evenly
  // and the source name — the column that has to be readable — gets the same
  // space as "0".
  const cols = el("colgroup");
  for (let i = 0; i < 4; i += 1) cols.append(el("col"));
  table.append(cols);
  table.append(el("thead", {}, head));

  const body = el("tbody");
  for (const s of sources) {
    const v = s.view;
    const tr = el("tr", {
      class: `src src--${v.state}${v.enabled ? "" : " src--disabled"}${s.mayGround ? " src--grounds" : ""}`,
    });

    const name = el("td");
    name.append(el("span", { class: "src__name" }, v.name));
    if (!v.enabled) name.append(el("span", { class: "tag tag--off" }, t("sources.disabled")));
    if (v.consecutive_failures > 0) {
      name.append(
        el("span", { class: "tag tag--warn" }, t("sources.failures", { n: v.consecutive_failures })),
      );
    }
    if (v.latency) {
      const key: MessageKey =
        v.latency.sample_age_ms === null ? "sources.latencySampleNull" : "sources.latency";
      name.append(
        el(
          "span",
          { class: "src__lat mono" },
          t(key, { transit: v.latency.transit_ms, hold: v.latency.hold_ms }),
        ),
      );
    }
    tr.append(name);

    const role = el("td");
    role.append(el("span", { class: `role role--${v.role}` }, t(`sources.role.${v.role}` as MessageKey)));
    role.append(el("span", { class: "src__rolenote" }, t(`sources.roleNote.${v.role}` as MessageKey)));
    tr.append(role);

    tr.append(
      el(
        "td",
        { class: "mono" },
        v.newest_datum_age_s === null
          ? t("sources.ageNone")
          : t("sources.age", { age: formatAge(v.newest_datum_age_s, t) }),
      ),
    );
    tr.append(
      el(
        "td",
        { class: "mono src__state" },
        t(`sources.state.${v.state}` as MessageKey),
      ),
    );
    body.append(tr);
  }
  table.append(body);
  box.append(table);
}

// --- event list ---------------------------------------------------------

function placeLabel(record: AlertRecord): string {
  const place = record.event.place;
  if (!place) return t("detail.epicentre");
  if (place.state_name_es) return `${place.state_name_es}`;
  return place.raw || t("detail.epicentre");
}

/**
 * A record's own intensity — the peak of the modelled field for that event,
 * which is at the epicentre. This is what colours the map marker and the list
 * row, and it does **not** depend on whether the viewer has set a location.
 *
 * That matters: intensity colour gated behind "have you given me your
 * position yet?" would mean the map shows five grey crosses and no information
 * at all until someone opts in. The per-viewer intensity is a *separate*
 * question and it lives in the detail panel, where it belongs.
 */
function eventIntensity(record: AlertRecord): PredictedIntensity | null {
  const { latitude, longitude } = record.event.location;
  return predictAt(record, { latitude, longitude });
}

function markerInputs(record: AlertRecord): {
  cls: keyof typeof CLASS_STYLE;
  mmi: number | null;
} {
  const at = eventIntensity(record);
  const cancelled = record.status === "cancelled";
  const cls = at
    ? classifyMmi(at.mmi, { cancelled, computable: true })
    : classifyMmi(Number.NaN, { cancelled, computable: false });
  return { cls, mmi: at ? at.mmi : null };
}

function renderList(): void {
  const now = Date.now();
  const box = $("events-body");
  box.textContent = "";
  const records = orderedRecords(state);
  if (records.length === 0) {
    box.append(p("muted", t("events.empty")));
    return;
  }
  for (const record of records) {
    const { cls, mmi } = markerInputs(record);
    const style = CLASS_STYLE[cls];
    const freshness = recordFreshness(record);

    const btn = el("button", {
      type: "button",
      class:
        `rowitem rowitem--${cls}` +
        `${record.record_id === selectedId ? " rowitem--sel" : ""}` +
        `${freshness !== "live" ? ` rowitem--fresh-${freshness}` : ""}`,
    });
    btn.style.setProperty("--ev-stroke", style.stroke);
    btn.style.setProperty("--ev-fill", style.fill);

    const swatch = el("span", { class: "rowitem__shape" });
    swatch.setAttribute("data-shape", style.shape);
    btn.append(swatch);

    const main = el("span", { class: "rowitem__main" });
    main.append(el("span", { class: "rowitem__mag mono" }, `M ${record.event.magnitude.value.toFixed(1)}`));
    main.append(el("span", { class: "rowitem__where" }, placeLabel(record)));
    main.append(
      el(
        "span",
        { class: "rowitem__meta mono" },
        `${formatAge((now - Date.parse(record.event.origin_time_utc)) / 1000, t)} · ` +
          `${t(`detail.status.${record.status}` as MessageKey)} · ` +
          `${t(`fresh.${freshness}` as MessageKey)}`,
      ),
    );
    btn.append(main);

    // Colour, shape and numeral together — never colour alone. The numeral is
    // the event's own peak intensity, which is a property of the earthquake
    // and not of whether a viewer point happens to be set.
    btn.append(
      el(
        "span",
        { class: "rowitem__mmi mono", title: t("detail.mmiMax") },
        mmi && mmi > 0 ? `MMI ${mmiRoman(mmi)}` : t("intensity.band.unknown"),
      ),
    );
    btn.addEventListener("click", () => select(record.record_id, true));
    box.append(btn);
  }
}

// --- event detail -------------------------------------------------------

function renderDetail(): void {
  const box = $("detail-body");
  box.textContent = "";
  const record = selectedId ? state.records.get(selectedId) : undefined;
  if (!record) {
    box.append(p("muted", t("events.select")));
    return;
  }
  const src = record.sources?.[0]?.source_id ?? "—";
  const cancelled = record.status === "cancelled";
  const atEpicentre = eventIntensity(record);

  // --- what the authority published ------------------------------------
  const facts = el("section", { class: "panel" });
  facts.append(el("h3", {}, t("detail.heading")));
  facts.append(
    row(t("detail.magnitude"), `M ${formatNumber(record.event.magnitude.value, locale, 1)}`, {
      prov: { kind: "source", ref: src, note: t("detail.measuredCaveat") },
      note: t("detail.magnitudeType", { type: record.event.magnitude.type }),
    }),
  );
  const depthConstrained = record.event.location.depth_constrained === true;
  facts.append(
    row(
      t("detail.depth"),
      `${formatNumber(record.event.location.depth_km, locale, 1)} km`,
      {
        // A 10 km depth from USGS is the source's fixed default, not a
        // measurement — so it is stamped `model`, not `source`. See
        // `net/src/normalise.ts`, which flags it for exactly this reason.
        prov: depthConstrained
          ? { kind: "model", ref: "origen:default-10km", note: t("detail.depthIsDefault") }
          : { kind: "source", ref: src },
        note: depthConstrained ? t("detail.depthIsDefault") : null,
      },
    ),
  );
  facts.append(
    row(t("detail.originTime"), formatTime(record.event.origin_time_utc, locale, t), {
      prov: { kind: "source", ref: src },
      wide: true,
    }),
  );
  const place = record.event.place;
  facts.append(
    row(t("detail.place"), place?.raw || t("detail.placeUnknown"), {
      prov: place?.raw ? { kind: "source", ref: src } : { kind: "model", ref: "sin-nombre" },
      note:
        [
          place ? t(`detail.scope.${place.scope_class}` as MessageKey) : null,
          // `nearest_state_km: 0` means the epicentre falls *inside* that
          // state, not that a state is zero kilometres away. Saying "nearest
          // state 0 km: Monagas" would read as a bug in the geocoder.
          place?.state_name_es
            ? place.nearest_state_km != null && place.nearest_state_km > 0
              ? t("detail.nearestState", {
                  km: formatNumber(place.nearest_state_km, locale, 1),
                  name: place.state_name_es,
                })
              : t("detail.inState", { name: place.state_name_es })
            : null,
        ]
          .filter(Boolean)
          .join(" · ") || null,
    }),
  );
  facts.append(
    row(
      t("detail.epicentre"),
      `${formatNumber(record.event.location.latitude, locale, 3)}, ${formatNumber(record.event.location.longitude, locale, 3)}`,
      {
        prov: { kind: "source", ref: src },
        note:
          record.event.location.epicentre_uncertainty_km != null
            ? t("detail.uncertainty", { km: record.event.location.epicentre_uncertainty_km })
            : null,
      },
    ),
  );
  facts.append(
    row(t("detail.statusLabel"), t(`detail.status.${record.status}` as MessageKey), {
      note: cancelled ? t("detail.statusNote.cancelled") : null,
    }),
  );
  box.append(facts);

  // --- what VREM computed, quarantined and stamped ------------------------
  // Two panels, not one, because they answer different questions:
  //   * this event's own peak intensity — a property of the earthquake;
  //   * the intensity at the viewer's point — a property of the reader's house.
  // The second is only available once a point is set, and the first must not
  // depend on that, or the map shows no intensity until someone opts in.
  const modelled = el("section", { class: "panel panel--model" });
  modelled.append(el("h3", {}, t("detail.maxIntensityTitle")));
  if (atEpicentre) {
    modelled.append(
      row(t("detail.mmiMax"), `${atEpicentre.roman} — ${atEpicentre.description}`, {
        prov: atEpicentre.provenance,
        note: atEpicentre.nothingFelt ? t("detail.notFeltAnywhere") : null,
        wide: true,
      }),
    );
    modelled.append(
      row(t("detail.pga"), `${formatNumber(atEpicentre.pga, locale, 2)} gal`, {
        prov: atEpicentre.provenance,
        note: atEpicentre.usedPgvBranch ? t("detail.pgvBranch") : null,
      }),
    );
  } else {
    modelled.append(p("muted", t("intensity.band.unknown")));
  }
  modelled.append(p("caveat", t("detail.modelCaveat")));
  box.append(modelled);

  const viewerPanel = el("section", { class: "panel panel--model" });
  viewerPanel.append(el("h3", {}, t("detail.viewerTitle")));
  const pred = viewerIntensity(record);
  if (!viewerPoint) {
    viewerPanel.append(p("muted", t("detail.viewerUnset")));
  } else {
    viewerPanel.append(
      p(
        "muted mono",
        t("detail.viewerPoint", {
          lat: formatNumber(viewerPoint.latitude, locale, 4),
          lon: formatNumber(viewerPoint.longitude, locale, 4),
        }),
      ),
    );
    if (!pred) {
      viewerPanel.append(p("muted", t("intensity.band.unknown")));
    } else {
      viewerPanel.append(
        row(t("detail.mmiAtViewer"), `${pred.roman} — ${pred.description}`, {
          prov: pred.provenance,
          note: pred.nothingFelt ? t("detail.notFeltHere") : null,
          wide: true,
        }),
      );
      viewerPanel.append(
        row(t("detail.epicentralDist"), `${formatNumber(pred.epicentralKm, locale, 0)} km`, {
          prov: pred.provenance,
        }),
      );
      viewerPanel.append(
        row(t("detail.hypocentralDist"), `${formatNumber(pred.hypocentralKm, locale, 0)} km`, {
          prov: pred.provenance,
        }),
      );
    }
  }
  box.append(viewerPanel);

  // --- provenance, in full ----------------------------------------------
  const prov = el("section", { class: "panel" });
  prov.append(el("h3", {}, t("detail.sourcesTitle")));
  const list = el("ul", { class: "srclist" });
  for (const s of record.sources) {
    list.append(
      el(
        "li",
        { class: `srclist__item srclist__item--${s.freshness}` },
        el("span", { class: "srclist__id mono" }, s.source_id),
        el("span", { class: `role role--${s.role}` }, t(`sources.role.${s.role}` as MessageKey)),
        el("span", { class: `srclist__fresh` }, t(`fresh.${s.freshness}` as MessageKey)),
        el("span", { class: "srclist__id mono" }, s.source_event_id),
        el(
          "span",
          { class: "muted mono" },
          t("detail.retrievedAt", { when: formatTime(s.retrieved_at_utc, locale, t) }),
        ),
      ),
    );
  }
  prov.append(list);
  if (record.correlation?.time_spread_s != null) {
    prov.append(
      p("muted", t("detail.correlated", { n: record.sources.length, s: record.correlation.time_spread_s })),
    );
  }

  const raw = record.event.magnitude.raw ?? [];
  if (raw.length > 1) {
    prov.append(el("h4", {}, t("detail.magnitudeRaw")));
    prov.append(p("muted", t("detail.magnitudeRawNote")));
    const raws = el("ul", { class: "srclist" });
    for (const r of raw) {
      raws.append(
        el(
          "li",
          { class: "srclist__item" },
          el("span", { class: "srclist__id mono" }, r.source_id),
          el("span", { class: "mono" }, `M ${r.value} ${r.type}`),
          provTag({ kind: "source", ref: r.source_id }),
        ),
      );
    }
    prov.append(raws);
  }

  prov.append(el("h4", {}, t("detail.derivedTitle")));
  const derived = derivedEntries(record);
  if (derived.length === 0) {
    // The NET writes `derived: {}` for everything today
    // (`net/src/normalise.ts`), so this is the *normal* case, not an error —
    // and it is stated rather than left blank, because a blank panel reads as
    // "nothing here" when the truth is "nothing has been derived, and here is
    // the one number that was".
    prov.append(p("muted", t("detail.derivedEmpty")));
  } else {
    for (const d of derived) prov.append(row(d.name, JSON.stringify(d.value), { prov: d.provenance }));
  }
  box.append(prov);
}

// --- legend -------------------------------------------------------------



function renderLegend(): void {
  const box = $("legend-body");
  box.textContent = "";

  const ul = el("ul", { class: "legend" });
  for (const entry of legendRows()) {
    const style = CLASS_STYLE[entry.cls];
    const li = el("li", { class: `legend__row legend__row--${entry.cls}` });
    li.style.setProperty("--ev-stroke", style.stroke);
    li.style.setProperty("--ev-fill", style.fill);
    const swatch = el("span", { class: "legend__swatch" });
    swatch.setAttribute("data-shape", style.shape);
    li.append(swatch);
    li.append(el("span", { class: "legend__roman mono" }, entry.roman));
    li.append(el("span", { class: "legend__band" }, t(entry.bandKey)));
    if (entry.description) li.append(el("span", { class: "legend__desc" }, entry.description));
    ul.append(li);
  }
  box.append(ul);
  box.append(p("muted", t("intensity.legendNote")));
  box.append(
    p(
      "muted",
      t("intensity.tierSoftFrom", {
        roman: mmiRoman(DEFAULT_TIERS.softMmi),
        roman2: mmiRoman(DEFAULT_TIERS.alertMmi),
      }),
    ),
  );

  const bands = el("ul", { class: "legend__bands" });
  for (const level of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]) {
    bands.append(el("li", { class: "mono" }, `${mmiRoman(level)} — ${mmiDescription(level)}`));
  }
  box.append(
    el(
      "details",
      { class: "legend__more" },
      el("summary", {}, t("intensity.legend")),
      bands,
    ),
  );
  box.append(p("muted", t("intensity.descriptionLocale")));

  const fresh = el("ul", { class: "legend legend--fresh" });
  for (const f of ["live", "stale", "offline"] as const) {
    fresh.append(
      el("li", { class: `legend__row legend__row--fresh-${f}` }, t(`fresh.${f}` as MessageKey)),
    );
  }
  fresh.append(el("li", { class: "legend__row legend__row--history" }, t("fresh.history")));
  box.append(fresh);

  // The wavefront layer, with the one caveat that makes it readable: the
  // rings are model arrivals (iasp91 average), not measured ones.
  box.append(el("h4", {}, t("front.title")));
  const frontsUl = el("ul", { class: "legend" });
  const frontRows: Array<[MessageKey, string, string]> = [
    ["front.p", "#4f8ef7", "line"],
    ["front.s", "#e05252", "line"],
    ["front.shake", "#8fa3bd", "area"],
  ];
  for (const [key, color, shape] of frontRows) {
    const li = el("li", { class: "legend__row" });
    const sw = el("span", { class: `legend__swatch front-swatch front-swatch--${shape}` });
    sw.style.background = color;
    li.append(sw);
    li.append(el("span", { class: "legend__band" }, t(key as MessageKey)));
    frontsUl.append(li);
  }
  box.append(frontsUl);
  box.append(p("muted", t("front.caveat")));

  box.append(el("h4", {}, t("base.title")));
  box.append(p("muted", t("base.source")));
  box.append(p("muted", t("base.offline")));
  box.append(p("muted", t("base.precision")));
}

// --- orchestration ------------------------------------------------------

function paintMap(): void {
  mapView?.render({
    records: orderedRecords(state),
    selectedId,
    viewerPoint,
    now: Date.now(),
    markerClass: (record) => markerInputs(record).cls,
    markerMmi: (record) => markerInputs(record).mmi,
  });
  paintFronts();
}

/** Wavefront rings (P blue, S red) and the predicted felt area, for every
 *  event young enough. The radii come from the shared physics via
 *  `fronts.ts`; painted at 1 Hz from the interval below, which is honest at
 *  any zoom (the P front moves ~8 km per second) and cheap enough for a
 *  phone that has to keep listening after an earthquake. */
function paintFronts(): void {
  mapView?.renderFronts(frontsGeo(orderedRecords(state), Date.now()));
}

/** Live predicted intensity at the viewer's point, for the detail panel.
 *  Null when no point is set or the event has no usable magnitude. */
function viewerIntensity(record: AlertRecord): PredictedIntensity | null {
  return viewerPoint ? predictAt(record, viewerPoint) : null;
}

function renderAll(): void {
  renderStatus();
  renderSources();
  renderNodes();
  renderList();
  renderDetail();
  paintMap();
}

function select(id: string | null, focus: boolean): void {
  selectedId = id;
  renderList();
  renderDetail();
  paintMap();
  const record = id ? state.records.get(id) : undefined;
  if (record && focus) mapView?.focus(record);
}

function addNotice(text: string): void {
  if (notices.includes(text)) return;
  notices = [...notices, text];
  renderStatus();
}

function onFrame(frame: Frame): void {
  if (frame.type === "health") {
    const health = asHealth(frame);
    if (health) {
      setHealth(state, health);
      renderSources();
      renderNodes();
      renderStatus();
    } else {
      const nodeViews = asNodeHealth(frame);
      if (nodeViews) {
        setNodes(state, nodeViews);
        renderNodes();
        mapView?.setNodeMarkers(orderedNodes(state));
      }
    }
    return;
  }
  const record = asRecord(frame);
  if (!record) return;
  upsertRecord(state, record, Date.now());
  voice?.onRecord(record);
  if (record.status === "cancelled") {
    // A cancellation is propagated, never silently dropped. Deleting what we
    // once said is how a system quietly lies (`docs/data-model.md`).
    //
    // The notice names the event, not the record: `record_id` is a uuid and
    // tells an operator nothing. Selecting the cancelled event is what makes
    // the notice actionable, because the detail panel is where the reason is.
    addNotice(t("feed.cancelledNotice", { where: placeLabel(record) }));
  }
  renderStatus();
  renderList();
  paintMap();
}

/**
 * Probe `GET /health` for `booted_at`.
 *
 * Gap in the NET's data, worked around rather than hidden: nothing on the
 * stream identifies the server instance. After a NET restart, `/stream` re-sends
 * a snapshot of a store that was wiped at boot, and without this check the
 * screen would draw the previous boot's earthquakes beside the new ones under a
 * green "en vivo" badge. `GET /health` does carry `booted_at`, so the client
 * probes it whenever it (re)connects. Reported in the README as a NET-side gap:
 * the stream should carry its own instance id.
 */
async function probeBoot(): Promise<void> {
  try {
    const res = await fetch("/health", { cache: "no-store" });
    if (!res.ok) return;
    const body = (await res.json()) as { booted_at?: string };
    if (!body.booted_at) return;
    if (detectBootChange(state, body.booted_at) === "restarted") {
      clearRecords(state);
      addNotice(t("feed.bootChanged"));
      renderAll();
    }
  } catch {
    // The stream's own state is the authority on liveness. A failed probe is
    // not a failure of the client and must not raise a banner.
  }
}

async function loadGeo(file: string): Promise<GeoCollection | null> {
  try {
    const res = await fetch(`/data/${file}`, { cache: "force-cache" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()) as GeoCollection;
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    addNotice(t("err.geodataFail", { file, reason }));
    return null;
  }
}

/** Static chrome that is written once at boot and must be rewritten on every
 *  language switch. Kept in one function so a label cannot be left in the
 *  previous language — the failure this catches is "the badge switched but the
 *  tagline did not", which reads as a half-finished translation. */
function renderChrome(): void {
  $("app-name").textContent = t("app.name");
  $("app-tagline").textContent = t("app.tagline");
  $("lang-label").textContent = t("app.langLabel");
  $("feed-age-label").textContent = t("feed.freshestLabel");
  $("feed-frame-label").textContent = t("feed.frameLabel");
  $("feed-count-label").textContent = t("feed.countLabel");
  $("ctl-pick").textContent = t("ctl.pickHint");
  $("ctl-clear-point").textContent = t("ctl.clearPoint");
  $("ctl-fit").textContent = t("ctl.reset");
  $("ctl-legend").textContent = t("ctl.legend");
  $("ctl-legend-close").textContent = t("ctl.close");
  $("feed-retry").textContent = t("feed.retryNow");
  $("pick-hint").textContent = t("ctl.pickOn");
  $("detail-h").textContent = t("detail.headingLabel");
  $("sources-h").textContent = t("sources.title");
  $("events-h").textContent = t("events.title");
  $("legend-h").textContent = t("ctl.legend");
}

function setLocale(next: LocaleOf): void {
  locale = next;
  t = makeTranslator(next);
  voice?.onLocaleChange();
  try {
    localStorage.setItem(LOCALE_KEY, next);
  } catch {
    /* ignore */
  }
  document.documentElement.lang = next;
  $("lang-es").setAttribute("aria-pressed", String(next === PRIMARY));
  $("lang-en").setAttribute("aria-pressed", String(next === FALLBACK));
  $("lang-label").textContent = t("app.showingLang", { locale: next });
  renderChrome();
  renderLegend();
  renderAll();
  mapView?.setLocale(next, t);
}

function setPicking(on: boolean): void {
  picking = on;
  $("ctl-pick").setAttribute("aria-pressed", String(on));
  $("pick-hint").hidden = !on;
  mapView?.setPicking(on);
}

function setViewerPoint(point: Point | null): void {
  viewerPoint = point;
  voice?.onPointChange();
  writePoint(point);
  $("ctl-clear-point").hidden = point === null;
  renderAll();
}

function pickAt(point: Point): void {
  setViewerPoint(point);
  setPicking(false);
}

function wireControls(): void {
  $("lang-es").addEventListener("click", () => setLocale(PRIMARY));
  $("lang-en").addEventListener("click", () => setLocale(FALLBACK));

  $("feed-retry").addEventListener("click", () => {
    reconnectAttempts = 0;
    stream?.retryNow();
    void probeBoot();
  });

  $("ctl-pick").addEventListener("click", () => setPicking(!picking));
  $("ctl-clear-point").addEventListener("click", () => setViewerPoint(null));

  const locate = $<HTMLButtonElement>("ctl-locate");
  locate.addEventListener("click", () => {
    if (typeof navigator === "undefined" || !("geolocation" in navigator)) {
      addNotice(t("ctl.locateUnavailable"));
      return;
    }
    locate.disabled = true;
    locate.textContent = t("ctl.locating");
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        locate.disabled = false;
        locate.textContent = t("ctl.locate");
        setViewerPoint({ latitude: pos.coords.latitude, longitude: pos.coords.longitude });
        addNotice(t("ctl.locateSet"));
      },
      (err) => {
        locate.disabled = false;
        locate.textContent = t("ctl.locate");
        addNotice(t(err.code === err.PERMISSION_DENIED ? "ctl.locateDenied" : "ctl.locateUnsupported"));
      },
      { timeout: 10_000, maximumAge: 60_000 },
    );
  });

  $("ctl-fit").addEventListener("click", () => {
    const records = orderedRecords(state);
    if (records.length === 0 || !mapView) return;
    const lons = records.map((r) => r.event.location.longitude);
    const lats = records.map((r) => r.event.location.latitude);
    mapView.fitRecords([
      [Math.min(...lons), Math.min(...lats)],
      [Math.max(...lons), Math.max(...lats)],
    ]);
  });

  $("ctl-legend").addEventListener("click", () => {
    const panel = $("legend-panel");
    panel.hidden = !panel.hidden;
    $("ctl-legend").setAttribute("aria-expanded", String(!panel.hidden));
  });
  $("ctl-legend-close").addEventListener("click", () => {
    $("legend-panel").hidden = true;
    $("ctl-legend").setAttribute("aria-expanded", "false");
  });

  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" && picking) setPicking(false);
    if (ev.key === "l" && !ev.metaKey && !ev.ctrlKey && ev.target === document.body) {
      const panel = $("legend-panel");
      panel.hidden = !panel.hidden;
    }
  });
}

/**
 * A boot that throws must not leave a blank page with a green-ish status bar.
 * Everything below is individually guarded, and the failure itself becomes a
 * visible notice: a client that cannot render says why, rather than showing an
 * empty map that reads as "nothing is happening right now".
 */
async function boot(): Promise<void> {
  try {
    await bootInner();
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    console.error("[vrem] boot failed", e);
    try {
      $("notices").hidden = false;
      $("notices").append(p("notice", `${t("err.title")}: ${reason}`));
    } catch {
      /* even the notice box is missing; nothing left to do */
    }
  }
}

async function bootInner(): Promise<void> {
  document.documentElement.lang = locale;
  $("ctl-clear-point").hidden = viewerPoint === null;
  $("pick-hint").hidden = true;
  renderChrome();
  renderLegend();
  wireControls();
  voice = wireVoice({
    getPoint: () => viewerPoint,
    getLocale: () => locale,
    getRecords: () => orderedRecords(state),
    onNotice: addNotice,
  });
  setLocale(locale);

  // Geography first, then the map. The map is constructed once, with real
  // geometry, rather than twice with a placeholder — a MapLibre instance
  // cannot be re-pointed at a different style without throwing away its
  // camera, and a screen that opens on an empty rectangle for a second is a
  // screen that reads as broken.
  const [world, states, municipios] = await Promise.all([
    loadGeo("world.json"),
    loadGeo("ve-states.json"),
    loadGeo("ve-municipios.json"),
  ]);
  if (!world || !states) {
    addNotice(t("err.mapFail", { reason: t("err.geodataFail", { file: "ve-states.json", reason: "—" }).split(":")[0] }));
    renderStatus();
  }

  const mapOpts: MapViewOptions = {
    container: $("map"),
    world: world ?? { features: [] },
    states: states ?? { features: [] },
    municipios: municipios ?? { features: [] },
    t,
    locale,
    onPickPoint: pickAt,
    onSelect: (id) => select(id, false),
    onReady: (map) => {
      // Exposed for the same reason as the socket: a camera question ("is the
      // region actually in view?", "where is that event?") is worth being able
      // to ask from a console or a test without guessing.
      window.__vremMap = map;
    },
  };
  mapView = new MapView(mapOpts);

  // Exposed deliberately, and only this: a socket handle is the single thing a
  // test harness (or an operator's own browser console) needs to simulate a
  // dropped link without stopping the server. Nothing in the app reads it, so
  // it cannot become a back door.
  stream = new Stream({
    onFrame,
    onSocket: publishSocket,
    onStatus: (s, detail) => {
      feedState = s;
      lastFrameAt = detail.lastFrameAt;
      reconnectAttempts = detail.attempts;
      renderStatus();
      // Reconnecting is the one moment the server instance can have changed.
      if (detail.isReconnect) void probeBoot();
    },
    onError: (m) => addNotice(`${t("err.title")}: ${m}`),
  });
  stream.start();
  void probeBoot();

  renderAll();

  // Felt reports (Phase 3, docs/felt-reports.md): the "¿Lo sentiste?" control,
  // its submissions, and the per-municipio overlay on this same map. felt.ts
  // owns its DOM and its strings; the language switch reaches it through
  // <html lang>, and the socket is the one the Stream opened.
  mountFelt({
    map: mapView.map,
    getSocket: () => (window.__vremSources?.[0] as unknown as import("./felt").FeltEventSourceLike | null) ?? null,
    getViewerPoint: () => viewerPoint,
    getSelectedEvent: () => selectedId,
  });
  // The Stream's own watchdog re-evaluates time-derived state; this one
  // refreshes the age readouts, which change every second whether or not a
  // frame arrives. Ten seconds is often enough for a person and not enough
  // battery to matter on a phone that has to keep listening after an
  // earthquake; `Stream`'s 1 s watchdog already guarantees the *state* is
  // never stale even between these.
  setInterval(renderStatus, 1_000);
  setInterval(paintFronts, 1_000);
  setInterval(() => {
    renderList();
    renderDetail();
    paintMap();
  }, 30_000);
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", () => void boot());
} else {
  void boot();
}