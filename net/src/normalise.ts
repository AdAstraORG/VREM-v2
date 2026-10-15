/** Normalisation — decision O3's rules, and the only place that knows the
 * source dialects. Everything becomes the O1 alert record or it does not
 * enter the NET at all.
 *
 * Dialects:
 *   usgs — properties: mag, magType, time (epoch ms), place, status, type;
 *          coordinates in geometry ([lon, lat, depth]).
 *   emsc — properties: mag, magtype, time (ISO string), lat, lon, depth,
 *          flynn_region, unid. (Their GeoJSON rides fdsnws `format=json` —
 *          the old standing_order geojson endpoint is gone, verified live.)
 *
 * Magnitude precedence (scoping-normalisation.md): moment types first, then
 * generic M, Ms, mb, ml, md. We publish one value and keep them all raw;
 * never an average, never a silent conversion. */

import type { Geography } from "./geo.ts";
import type { RegionConfig, SourceDescriptor, AlertRecord, EventFeature, DatumFreshness } from "./types.ts";

const MAGNITUDE_PRECEDENCE = ["mww", "mwc", "mwb", "mwr", "m", "M", "ms", "mb", "ml", "md"];

export function magnitudeRank(type: string | undefined): number {
  if (!type) return MAGNITUDE_PRECEDENCE.length;
  const i = MAGNITUDE_PRECEDENCE.indexOf(type.toLowerCase());
  return i === -1 ? MAGNITUDE_PRECEDENCE.length : i;
}

export interface NormaliseContext {
  source: SourceDescriptor;
  region: RegionConfig;
  geo: Geography;
  freshness: DatumFreshness;
  retrievedAt: Date;
}

export interface NormaliseResult {
  record?: AlertRecord;
  skipped: "outside" | "below-threshold" | "not-earthquake" | "incomplete" | null;
}

export function normaliseFeature(feature: EventFeature, ctx: NormaliseContext): NormaliseResult {
  const dialect = detectDialect(feature);
  const raw = dialect === "usgs" ? usgsFields(feature) : emscFields(feature);
  if (!raw) return { skipped: "incomplete" };
  if (raw.evtype && raw.evtype !== "earthquake" && raw.evtype !== "ke") return { skipped: "not-earthquake" };

  const scope = ctx.geo.classify(raw.lat, raw.lon);
  if (scope.scope_class === "outside") return { skipped: "outside" };

  const minKeep = ctx.region.thresholds.min_magnitude_keep;
  const minForClass =
    scope.scope_class === "neighbour" ? ctx.region.thresholds.min_magnitude_alert_neighbour : minKeep;
  if (!Number.isFinite(raw.mag) || raw.mag < minForClass) return { skipped: "below-threshold" };

  // USGS' 10 km convention is a fixed default, not a measurement. Flag it as
  // such rather than letting it masquerade (data-model.md, depth rule).
  const depthConstrained = dialect === "usgs" && raw.depth === 10.0;

  const record: AlertRecord = {
    schema_version: 3,
    record_id: crypto.randomUUID(),
    kind: "authoritative-event",
    status: raw.status,
    event: {
      origin_time_utc: new Date(raw.timeMs).toISOString(),
      location: {
        latitude: raw.lat,
        longitude: raw.lon,
        depth_km: Math.min(800, Math.max(0, raw.depth)),
        depth_constrained: depthConstrained,
      },
      magnitude: {
        value: raw.mag,
        type: raw.magType,
        uncalibrated: false,
        provenance: {
          kind: "source",
          source_ref: `${ctx.source.source_id}:${raw.eventId}`,
        },
        raw: [{ source_id: ctx.source.source_id, value: raw.mag, type: raw.magType }],
      },
      place: {
        raw: raw.placeRaw,
        scope_class: scope.scope_class,
        state_code: scope.state_code,
        state_name_es: scope.state_name_es,
        nearest_state_km: scope.nearest_state_km,
      },
    },
    sources: [
      {
        source_id: ctx.source.source_id,
        source_event_id: raw.eventId,
        retrieved_at_utc: ctx.retrievedAt.toISOString(),
        freshness: ctx.freshness,
        role: ctx.source.role,
      },
    ],
    derived: {},
    issued_at_utc: ctx.retrievedAt.toISOString(),
  };
  return { record, skipped: null };
}

export function detectDialect(feature: EventFeature): "usgs" | "emsc" | "unknown" {
  const p = feature.properties ?? {};
  if ("magType" in p) return "usgs";
  if ("magtype" in p) return "emsc";
  return "unknown";
}

type RawFields = {
  eventId: string;
  lat: number;
  lon: number;
  depth: number;
  mag: number;
  magType: string;
  timeMs: number;
  placeRaw: string;
  status: AlertRecord["status"];
  evtype?: string;
};

function usgsFields(f: EventFeature): RawFields | null {
  const p = f.properties ?? {};
  const coords = f.geometry?.coordinates ?? [];
  const mag = num(p["mag"]);
  const lat = num(coords[1]);
  const lon = num(coords[0]);
  const depth = num(coords[2]) ?? 0;
  const timeMs = num(p["time"]);
  if (mag === null || lat === null || lon === null || timeMs === null) return null;
  const status = p["status"];
  return {
    eventId: String(f.id ?? p["code"] ?? `${lat},${lon},${timeMs}`),
    lat,
    lon,
    depth,
    mag,
    magType: String(p["magType"] ?? "m"),
    timeMs,
    placeRaw: String(p["place"] ?? ""),
    status:
      status === "reviewed" ? "confirmed" : status === "deleted" ? "cancelled" : "provisional",
    evtype: p["type"] ? String(p["type"]) : undefined,
  };
}

function emscFields(f: EventFeature): RawFields | null {
  const p = f.properties ?? {};
  const mag = num(p["mag"]);
  const lat = num(p["lat"]);
  const lon = num(p["lon"]);
  const timeStr = p["time"];
  if (mag === null || lat === null || lon === null || typeof timeStr !== "string") return null;
  const timeMs = Date.parse(timeStr);
  if (!Number.isFinite(timeMs)) return null;
  const depth = num(p["depth"]) ?? 0;
  return {
    eventId: String(f.id ?? p["unid"] ?? `${lat},${lon},${timeMs}`),
    lat,
    lon,
    depth,
    mag,
    magType: String(p["magtype"] ?? "m"),
    timeMs,
    placeRaw: String(p["flynn_region"] ?? p["place"] ?? ""),
    // EMSC's RTS records are automatic arrivals; treat as provisional.
    status: "provisional",
    evtype: p["evtype"] ? String(p["evtype"]) : undefined,
  };
}

function num(v: unknown): number | null {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
}

