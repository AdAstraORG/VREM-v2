// Ported from legacy/src/js/index/core/report.js, REBOUND by the Venezuela
// lane: the list is VREM-NET's `/records`, not the CWA's report API.
//
// The data layer upstream polled (`api.core.exptech.dev /api/v2/eq/report`)
// answered Taiwan's town-level intensity reports — a shape VREM's records do
// not have and a country they do not cover. VREM's own records already reach
// this client over `/stream`; this module polls the same store (`GET
// /records`) so the panel is filled even on a cold start, and shows each
// record the way the NET published it: magnitude, depth, origin time, and
// the Spanish state name from the scoping decision.
//
// DELIBERATELY DISPLAY-ONLY. The upstream list detected "new report" and
// released announcements; in VREM that is the alert pipeline's job, and it
// already runs on `/stream`: only records that pass the NET's trigger policy
// arrive as alerts and announce themselves. A record that does not ground an
// alert must not announce by the back door, so this module emits nothing but
// `ReportListUpdate`. The replay button died with the CWA list too: HTTP
// replay has no source (see dataHttp.getData) and a report row that starts a
// replay of nothing is not a feature.

import { openUrl as openExternal } from "@tauri-apps/plugin-opener";

import { idleMap } from "@/lib/config";
import { REPORT_LIMIT, HTTP_TIMEOUT, SHOW_REPORT } from "@/lib/constants";
import { events } from "@/lib/events";
import { setFeatures } from "@/lib/mapSource";
import { http } from "@/lib/http";
import { createLogger } from "@/lib/logger";
import { mark } from "@/lib/perf";
import { eventHoldsMap, variable } from "@/lib/variable";
import type { AlertRecord } from "@/vrem/types";
import type { ReportListItem } from "@/lib/types";
import { inTauri } from "@/lib/env";
import { netUrl } from "@/vrem/net";

import { isAutoFocusLocked, updateMapBounds } from "@/features/focus/focus";

let mapInitialized = false;
let polling = false;

const log = createLogger("report");

const REPORT_CACHE_KEY = "cache.report"; // 上次的報告列表，供冷啟動秒開

/**
 * How the list is kept current: a poll on boot and then every minute. The
 * records themselves arrive live over `/stream` — this poll exists for the
 * panel (a snapshot on cold boot, and a self-heal for any frame missed while
 * detached), not for freshness: nothing here can beat the stream, and the
 * NET's own answer is the whole store snapshot, capped like the stream's.
 */
const REFRESH_MS = 60_000;

/**
 * One VREM record → the row the panel renders.
 *
 * `int` stays 0 on purpose: the badge reads "no observed intensity", and that
 * is the truth — a VREM record carries no town-level observations. The
 * featured card's "intensidad máxima observada" label above a dash states an
 * absence; inventing a model number to fill it would put a prediction under
 * an observation's label. `loc` is the scoping decision's Spanish state name,
 * falling back to the source's own place string. `sourceUrl` points at the
 * event's own page at whichever authority published it — a node detection has
 * none, and its row simply has no button.
 *
 * Pure, and exported for the tests that pin the mapping.
 */
export function recordToReportItem(record: AlertRecord): ReportListItem {
  return {
    id: record.record_id,
    lat: record.event.location.latitude,
    lon: record.event.location.longitude,
    depth: Math.round(record.event.location.depth_km),
    loc:
      record.event.place?.state_name_es ??
      record.event.place?.raw ??
      `📍 ${record.event.location.latitude.toFixed(2)}, ${record.event.location.longitude.toFixed(2)}`,
    mag: record.event.magnitude.value,
    time: Date.parse(record.event.origin_time_utc),
    int: 0,
    sourceUrl: sourceUrlOf(record),
    replayable: false,
  };
}

/** The event's page at the authority that published it, if it has one. */
function sourceUrlOf(record: AlertRecord): string | undefined {
  for (const s of record.sources) {
    if (s.source_id === "usgs") {
      return `https://earthquake.usgs.gov/earthquakes/eventpage/${s.source_event_id}`;
    }
    if (s.source_id === "emsc") {
      return `https://www.emsc-csem.org/Earthquake/earthquake.php?id=${s.source_event_id}`;
    }
  }
  return undefined;
}

async function fetchRecords(): Promise<AlertRecord[] | null> {
  const body = await http.json<{ records?: AlertRecord[] }>(netUrl(`/records?limit=${REPORT_LIMIT}`), {
    timeout: HTTP_TIMEOUT.REPORT,
    store: false,
  });
  return body?.records ?? null;
}

function reportList(): ReportListItem[] {
  return variable.data.report as ReportListItem[];
}

function initializeMapLayers() {
  const map = variable.map;
  if (!map || map.getSource("report-markers-geojson")) return;

  map.addSource("report-markers-geojson", {
    type: "geojson",
    data: { type: "FeatureCollection", features: [] },
  });

  map.addLayer({
    id: "report-markers",
    type: "symbol",
    source: "report-markers-geojson",
    filter: ["!=", ["get", "i"], 0],
    layout: {
      "symbol-sort-key": ["get", "i"],
      "symbol-z-order": "source",
      "icon-image": [
        "match",
        ["get", "i"],
        1, "intensity-1",
        2, "intensity-2",
        3, "intensity-3",
        4, "intensity-4",
        5, "intensity-5",
        6, "intensity-6",
        7, "intensity-7",
        8, "intensity-8",
        9, "intensity-9",
        "cross",
      ],
      "icon-size": ["interpolate", ["linear"], ["zoom"], 5, 0.2, 10, 0.6],
      "icon-allow-overlap": true,
      "icon-ignore-placement": true,
    },
  });

  map.addLayer({
    id: "report-markers-cross",
    type: "symbol",
    source: "report-markers-geojson",
    filter: ["==", ["get", "i"], 0],
    layout: {
      "symbol-sort-key": ["get", "i"],
      "symbol-z-order": "source",
      "icon-image": "cross",
      "icon-size": ["interpolate", ["linear"], ["zoom"], 5, 0.01, 10, 0.09],
      "icon-allow-overlap": true,
      "icon-ignore-placement": true,
    },
  });
}

/** The report object currently drawn. The same object every RTS frame is not redrawn. */
let plottedReport: ReportListItem | null = null;
/** Camera position the report was last fitted to. Empty while a fit is still moving. */
let fittedAt = "";

function cameraKey(): string {
  const map = variable.map;
  if (!map) return "";
  const c = map.getCenter();
  return `${map.getZoom().toFixed(4)}|${c.lng.toFixed(4)}|${c.lat.toFixed(4)}`;
}

/** Fit the report, unless the camera is already there or already on its way. */
function fitReport(): void {
  const map = variable.map;
  if (!map || map.isMoving()) return;
  const key = cameraKey();
  if (key === fittedAt) return;
  updateMapBounds(variable.cache.bounds.report as never);
  fittedAt = map.isMoving() ? "" : cameraKey();
}

/** The report markers were cleared; the next showReportPoint must draw them again. */
export function forgetReportPoint(): void {
  plottedReport = null;
  fittedAt = "";
}

/** A report is the one currently drawn. Used to skip clearing an empty source. */
export function reportPointShown(): boolean {
  return plottedReport !== null;
}

/** Plot a record's epicentre. VREM records carry no town-level intensities —
 *  the town loop below is kept from the upstream shape and honestly draws
 *  nothing — so this is the epicentre cross, and the camera fit to it. */
export function showReportPoint(data: ReportListItem | null): void {
  if (!data || !variable.map) return;
  const map = variable.map;

  // Idle calls this on every station frame with the same report. The points
  // are already on the map; fitting again is a no-op once the camera is there
  // (see fitBounds), and rebuilding the features only to throw them away is not.
  if (data === plottedReport) {
    if (!isAutoFocusLocked()) fitReport();
    return;
  }

  const features: GeoJSON.Feature[] = [];
  variable.cache.bounds.report = [];

  for (const city of Object.keys(data.list ?? {})) {
    const towns = data.list![city].town;
    for (const town of Object.keys(towns)) {
      const info = towns[town];
      variable.cache.bounds.report.push({ lon: info.lon, lat: info.lat } as never);
      features.push({
        type: "Feature",
        geometry: { type: "Point", coordinates: [info.lon, info.lat] },
        properties: { i: info.int },
      });
    }
  }

  features.push({
    type: "Feature",
    geometry: { type: "Point", coordinates: [data.lon, data.lat] },
    properties: { i: 0 },
  });

  plottedReport = data;
  fittedAt = "";
  fitReport();
  setFeatures(map, "report-markers-geojson", features);
}

async function refresh() {
  const records = await fetchRecords();
  if (!records?.length) return;

  const list = records.map(recordToReportItem);
  // 首次載入用 info；之後的更新降為 debug，避免洗版日誌檔。
  if (list.length !== reportList().length) {
    if (reportList().length) log.debug(`報告列表更新：${list.length} 筆`);
    else log.info(`報告列表首次載入：${list.length} 筆`);
  }
  mark("report-loaded");

  variable.data.report = list as never[];
  // 立即通知面板刷新，讓列表一載入就顯示。
  events.emit("ReportListUpdate");
  // 寫入快取，供下次冷啟動秒開。
  try {
    localStorage.setItem(REPORT_CACHE_KEY, JSON.stringify(list));
  } catch {
    /* 配額滿等情況忽略 */
  }

  // Seed the idle map with the newest record's point, the way the legacy list
  // seeded its newest report: cache.last_report stays, so switching the idle
  // map back to reports has something to draw.
  const newest = list[0];
  if (SHOW_REPORT && newest) {
    variable.cache.last_report = newest;
    if (idleMap() === "report" || eventHoldsMap()) showReportPoint(newest);
  }
}

/** Open the event's own page at the authority that published it. A record
 *  with no source page (a node detection) has no button to get here. */
export function openReportUrl(item: ReportListItem): void {
  if (!item.sourceUrl) return;
  if (inTauri) void openExternal(item.sourceUrl);
  else window.open(item.sourceUrl, "_blank", "noopener,noreferrer");
}

export function getReports(): ReportListItem[] {
  return reportList();
}

/** Wire up report layers + polling. */
export function initReport(): void {
  // 冷啟動先用上次快取立即顯示列表（fetch 完成會覆蓋為最新），避免等網路。
  try {
    const cached = localStorage.getItem(REPORT_CACHE_KEY);
    if (cached && !variable.data.report.length) {
      const list = JSON.parse(cached) as ReportListItem[];
      if (Array.isArray(list) && list.length) {
        variable.data.report = list as never[];
        events.emit("ReportListUpdate");
      }
    }
  } catch {
    /* 壞快取忽略 */
  }

  // The report LIST is independent of the map — poll immediately so the panel
  // populates even if the basemap is slow to load. showReportPoint() safely
  // no-ops until variable.map exists, and the epicentre map layers are added
  // when MapLoad fires.
  if (!polling) {
    polling = true;
    void refresh();
    setInterval(() => void refresh(), REFRESH_MS);
  }
  events.on("MapLoad", () => {
    if (mapInitialized) return;
    mapInitialized = true;
    initializeMapLayers();
  });
}
