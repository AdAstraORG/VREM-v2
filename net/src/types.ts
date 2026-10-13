/** Shared shapes — mirror the JSON Schemas under ../schemas/, which stay the
 * normative contract. These TS types exist so the compiler catches drift; when
 * a schema and a type disagree, the schema wins and the type is the bug. */

export type HealthState = "connecting" | "live" | "stale" | "offline";

/** The state a datum can carry. `connecting` never appears in a record: a
 * datum cannot exist before the first successful poll. */
export type DatumFreshness = "live" | "stale" | "offline";

export type SourceRole = "anchor" | "confirm" | "verify" | "placeholder";
export type SourceKind = "event-catalogue" | "waveform";

export interface EndpointConfig {
  purpose: "events" | "waveform";
  url: string;
  tier: "primary" | "fallback";
}

export interface SourceDescriptor {
  source_id: string;
  name: string;
  authority: string;
  kind: SourceKind;
  formats: string[];
  endpoints: EndpointConfig[];
  coverage: { bbox: number[]; note?: string };
  expected_latency_s: number;
  freshness: { stale_after_s: number; offline_after_s: number };
  role: SourceRole;
  poll: {
    interval_s: number;
    timeout_s?: number;
    backoff_max_s?: number;
    note?: string;
  };
  enabled: boolean;
}

export interface SourceRegistry {
  registry_version: 1;
  sources: SourceDescriptor[];
}

export interface RegionConfig {
  region_version: number;
  name: string;
  bbox: [number, number, number, number];
  thresholds: {
    min_magnitude_keep: number;
    min_magnitude_alert: number;
    min_magnitude_alert_neighbour: number;
  };
  correlation: {
    origin_time_window_s: number;
    epicentre_delta_deg: number;
    magnitude_delta: number;
    restart_freshness_guard_s: number;
  };
  place_naming: {
    adm1_polygons: string;
    municipios: string;
    adm2_polygons: string;
    coastline: string;
    nearest_fallback_km: number;
    locale_base: string;
  };
}

export type ScopeClass =
  | "venezuela-mainland"
  | "venezuela-offshore"
  | "neighbour"
  | "outside";

export interface SourceRef {
  source_id: string;
  source_event_id: string;
  retrieved_at_utc: string;
  freshness: DatumFreshness;
  role: SourceRole;
}

export type RecordStatus = "provisional" | "confirmed" | "revised" | "cancelled";

export interface AlertRecord {
  schema_version: 1;
  record_id: string;
  kind: "authoritative-event";
  status: RecordStatus;
  event: {
    origin_time_utc: string;
    location: {
      latitude: number;
      longitude: number;
      depth_km: number;
      epicentre_uncertainty_km?: number;
      depth_constrained?: boolean;
    };
    magnitude: {
      value: number;
      type: string;
      raw?: { source_id: string; value: number; type: string }[];
    };
    place?: {
      raw?: string;
      scope_class: ScopeClass;
      state_code?: string | null;
      state_name_es?: string | null;
      nearest_state_km?: number | null;
    };
  };
  sources: SourceRef[];
  correlation?: { method?: string; time_spread_s?: number; notes?: string };
  derived: Record<string, unknown>;
  issued_at_utc: string;
}

/** A GeoJSON event feature as the two catalogues publish them. The dialects
 * differ (USGS: epoch ms in properties, coords in geometry; EMSC: ISO strings
 * and lat/lon in properties) — normalise.ts is the only place that knows. */
export interface EventFeature {
  id: string;
  properties: Record<string, unknown>;
  geometry: { coordinates: number[] };
}

/** Health of one source, as O2's state machine holds it. */
export interface SourceHealthView {
  source_id: string;
  name: string;
  role: SourceRole;
  enabled: boolean;
  state: HealthState;
  newest_datum_age_s: number | null;
  consecutive_failures: number;
  last_success_at_utc: string | null;
  latency?: { transit_ms: number; hold_ms: number; sample_age_ms: number | null };
}

/** The SSE envelope. The record itself is strict (additionalProperties:false
 * in the schema); anything bookkeeping-shaped rides in meta. */
export interface StreamEvent {
  type: "record" | "alert" | "health";
  data: AlertRecord | SourceHealthView | SourceHealthView[];
  meta?: { [k: string]: unknown };
}

/** ISO 8601 UTC — the only timestamp format the NET speaks (decision O3). */
export function iso(d: Date): string {
  return d.toISOString();
}
