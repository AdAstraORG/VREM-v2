/**
 * Felt reports — the map driver and the transport for "¿Lo sentiste?"
 * (`docs/felt-reports.md`).
 *
 * DIVISION OF LABOUR, the fork's own pattern: the shapes and the parsing are
 * pure in `@/vrem/felt` (the adapter), the SSE frames arrive through
 * `features/data/dataHttp.ts` (which emits `FeltReport` on the bus), and this
 * module is the imperative half — the overlay layers on `variable.map`, the
 * aggregate fetch, and the POST.
 *
 * THE OVERLAY DISPLAYS THE NET'S AGGREGATE; IT DOES NOT AGGREGATE.
 * `GET /felt/aggregate` is the one method (deterministic, tested in the NET's
 * suite). A client that re-aggregated locally would be a second method that
 * could disagree with the first, and would double-count the moment the stream
 * echoed a report the aggregate already knows. So: fetch on MapLoad, refetch
 * on every `FeltReport` frame (debounced — a quake lands dozens at once) and
 * on a keepalive timer that self-heals anything missed while detached.
 *
 * A failed fetch keeps the last honest frame and says nothing further: the
 * TimeBar lights own the link state, and a quiet overlay is not a second,
 * arguing badge.
 */

import { HTTP_TIMEOUT } from "@/lib/constants";
import { events } from "@/lib/events";
import { http } from "@/lib/http";
import { createLogger } from "@/lib/logger";
import { setFeatures } from "@/lib/mapSource";
import { variable } from "@/lib/variable";
import {
  buildFeltSubmission,
  feltOverlayFeatures,
  FELT_BAND_COLOR,
  FELT_BANDS,
  FELT_CLIENT_WINDOW_S,
  interpretFeltResponse,
  type FeltAggregate,
  type FeltBand,
  type FeltSendOutcome,
  type FeltSubmitInput,
} from "@/vrem/felt";
import type { ExpressionSpecification } from "maplibre-gl";
import { netUrl } from "@/vrem/net";

const log = createLogger("felt");

const FELT_SOURCE = "vrem-felt";
const FELT_LAYER = "vrem-felt-circles";

/** Keepalive: self-heals frames missed while detached or during an attach
 *  race. The stream's `FeltReport` frames are the prompt path. */
const REFRESH_MS = 60_000;
/** A quake lands many reports in seconds; one refetch serves them all. */
const DEBOUNCE_MS = 2_000;

let initialized = false;
let layersAdded = false;
let aggregate: FeltAggregate | null = null;
let debounceTimer: ReturnType<typeof setTimeout> | null = null;

/** The NET's per-municipio aggregate, or null when it could not be reached.
 *  `null` is "keep whatever is on screen" — never "there are no reports". */
export async function fetchFeltAggregate(): Promise<FeltAggregate | null> {
  return http.json<FeltAggregate>(netUrl(`/felt/aggregate?window_s=${FELT_CLIENT_WINDOW_S}`), {
    timeout: HTTP_TIMEOUT.REPORT,
    store: false,
  });
}

function paint(): void {
  const map = variable.map;
  if (!map || !layersAdded) return;
  if (aggregate) setFeatures(map, FELT_SOURCE, feltOverlayFeatures(aggregate));
}

async function refresh(): Promise<void> {
  const next = await fetchFeltAggregate();
  if (!next) return;
  aggregate = next;
  paint();
}

function scheduleRefresh(): void {
  if (debounceTimer) return;
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    void refresh();
  }, DEBOUNCE_MS);
}

/** File one report. The outcome is classified once here (the adapter's
 *  `interpretFeltResponse`) so the panel renders kinds, not HTTP. */
export async function postFelt(input: FeltSubmitInput): Promise<FeltSendOutcome> {
  const body = JSON.stringify(buildFeltSubmission(input));
  try {
    const res = await http.request(netUrl("/felt"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      timeout: HTTP_TIMEOUT.REPORT,
      store: false,
    });
    const parsed = (await res.json().catch(() => null)) as unknown;
    return interpretFeltResponse(res.status, parsed);
  } catch (e) {
    log.warn(`POST /felt 失敗：${e instanceof Error ? e.message : String(e)}`);
    return { kind: "offline", reason: e instanceof Error ? e.message : String(e) };
  }
}

/** The overlay's own aggregate, for a debug read-out. */
export function feltAggregate(): FeltAggregate | null {
  return aggregate;
}

/** Register the overlay's layers and its subscriptions. Called once from
 *  `initFeatures()`, BEFORE the map emits `MapLoad`. */
export function initFelt(): void {
  if (initialized) return;
  initialized = true;

  events.on("MapLoad", () => {
    const map = variable.map;
    if (!map) return;
    map.addSource(FELT_SOURCE, {
      type: "geojson",
      data: { type: "FeatureCollection", features: [] },
    });
    map.addLayer({
      id: FELT_LAYER,
      type: "circle",
      source: FELT_SOURCE,
      paint: {
        // Colour by median band; the band's NAME also renders in the panel's
        // counts beside it — colour never travels alone. The expressions are
        // spelled out and then typed: maplibre's tuple types cannot infer
        // through a spread.
        "circle-color": [
          "match",
          ["get", "median_band"],
          ...FELT_BANDS.flatMap((b: FeltBand) => [b, FELT_BAND_COLOR[b]]),
          "#8fa3bd",
        ] as unknown as ExpressionSpecification,
        "circle-radius": [
          "interpolate",
          ["linear"],
          ["coalesce", ["get", "count"], 0],
          1, 9,
          5, 16,
          20, 26,
          100, 36,
        ] as unknown as ExpressionSpecification,
        "circle-opacity": 0.55,
        "circle-stroke-color": "#0b1017",
        "circle-stroke-width": 1.5,
      },
    });
    layersAdded = true;
    paint();
    void refresh();
  });

  events.on("FeltReport", scheduleRefresh);

  setInterval(() => {
    if (layersAdded) void refresh();
  }, REFRESH_MS);
}
