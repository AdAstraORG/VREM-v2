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
  /** The `observed` → `trusted` corroboration contract (N11,
   *  docs/node-transport.md §3). Data, not constants, the same as
   *  `correlation`. Optional: a region file without it falls back to
   *  `DEFAULT_CORROBORATION` in corroborate.ts, so an older config still
   *  loads — degraded, not dead. */
  corroboration?: {
    max_reference_km: number;
    pre_s: number;
    post_s: number;
    transient_floor_multiple: number;
    energy_tolerance_dex: number;
    min_events: number;
    min_window_h: number;
    note?: string;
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

/** O1's record kinds. The schema has carried all three since it was written —
 * "Phase 1 only produces authoritative-event. The other kinds exist now so Phase 2
 * (local detection) and Phase 3 (felt reports) do not have to reshape the
 * record" — so this was a `type` narrower than its schema, i.e. exactly the
 * drift types.ts warns about. `community-detection` is what a sensor node's own
 * detector produces (docs/node-transport.md §7); `felt-report` is Phase 3. */
export type RecordKind = "authoritative-event" | "community-detection" | "felt-report";

export interface AlertRecord {
  schema_version: 3;
  record_id: string;
  kind: RecordKind;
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
      /** v3 (N12): the calibration status is visible without drilling into the
       * provenance stamp. true = NOT fitted against local reference instruments.
       * false = authoritative source, or community magnitude calibrated offline.
       * REQUIRED — silence must never read as trust. */
      uncalibrated: boolean;
      /** v2 (D5): every magnitude states where it came from. Authoritative:
       * kind "source". A picker magnitude: kind "model" with `calibrated`
       * stated — never left to be inferred from the type string. */
      provenance: Provenance;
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

// --- community sensor nodes → VREM-NET (docs/node-transport.md) ------------
// Additive only. A node frame carries OBSERVATIONS, not an alert: it asserts
// "these are the numbers my instrument produced over this window", never "this
// earthquake happened". The frame's norm is schemas/node-frame.schema.json.

/** The provenance stamp, verbatim from schemas/provenance.schema.json. Mirrored
 * here so the compiler catches drift — same rule as the rest of this file. */
export interface Provenance {
  kind: "measured" | "source" | "model";
  source_ref?: string;
  model_ref?: string;
  /** v2 (D5): REQUIRED to state on model stamps — the honest default (false)
   * must be written down to be visible. True is a calibration claim only the
   * registry can make for a node, never the node itself. */
  calibrated?: boolean;
  age_ms?: number;
}

export type NodeDelivery = "live" | "backfill";

export type NodeClockSource = "sntp" | "https-date" | "manual" | "none";

/** What the NET believes about a node's clock. The NET measures this itself
 * (median offset over recent frames) and never takes it from the node — a phone
 * three minutes fast must not be able to forge an arrival time. */
export type NodeClockVerdict = "ok" | "suspect";

/** Unregistered = no registry entry. It is quarantine: retained with full
 * provenance, never in the record store, never alerting. Revoked = 403. */
export type NodeTrust = "unregistered" | "observed" | "trusted" | "revoked";

export interface NodeConsent {
  granted: true;
  scope: "sensing";
  granted_at_utc: string;
  policy_version: number;
}

export interface NodeObservation {
  t_utc: string;
  pga_g?: number;
  peak_g: number;
  snr?: number;
  sensor?: "linear_acceleration" | "accelerometer" | "geophone";
  /** Full-rate samples behind this summary. Makes "we decimated" auditable. */
  samples: number;
  /** Required, and required to be kind=measured with source_ref = node_id. */
  provenance: Provenance;
}

export interface NodeDetection {
  detection_id: string;
  origin_time_utc: string;
  method: "onsite-eew-single-station" | "shake-filter" | "operator";
  classification: "leve" | "moderado" | "fuerte" | "no-evidence";
  magnitude?: {
    value: number;
    /** Almost always true. Flipped false only by a human registry edit
     * recording an offline calibration — never by the NET. */
    uncalibrated: boolean;
    provenance: Provenance;
  };
  p_snr?: number;
  tau_c_s?: number;
  provenance: Provenance;
}

/** One POSTed document: a batch of decimated observations plus whatever the
 * node's own health and clock think about themselves. */
export interface NodeFrame {
  schema_version: 1;
  /** Idempotency key. A retried POST answers 409 duplicate and counts once. */
  frame_id: string;
  /** ADVISORY ONLY. Arrival is stamped by the NET's clock, always. */
  sent_at_utc: string;
  node: {
    node_id: string;
    software: { name: string; version: string };
    hardware: { model: string; sensors: string[] };
    site: {
      latitude: number;
      longitude: number;
      elevation_m?: number;
      placement: "floor" | "table" | "shelf" | "wall" | "ground" | "unknown";
      label?: string;
    };
    consent: NodeConsent;
  };
  clock: {
    source: NodeClockSource;
    synced: boolean;
    /** The node's own guess. Diagnostic; the NET's measurement is authoritative. */
    offset_estimate_ms: number;
    /** Monotonic, and therefore immune to a clock change. */
    uptime_s: number;
  };
  delivery: NodeDelivery;
  window: { start_utc: string; end_utc: string };
  observations: NodeObservation[];
  detections?: NodeDetection[];
  health?: {
    battery_pct?: number;
    charging?: boolean;
    storage_free_mb?: number;
    buffered_observations?: number;
    last_upload_utc?: string;
  };
}

/** One recorded offline calibration, as a human transcribed it from
 * `node/noise/calibrate.py` into the registry. `$defs/calibrationRecord` in the
 * frame schema is the normative twin. ABSENCE of the object is "not measured
 * yet"; `refused` is "measured and unusable" — the distinction `calibrated:
 * false` could not carry. Replaces the bare `calibrated` boolean (schema gap
 * items 2–7): a boolean asserted "calibrated" with no evidence attached. */
export interface NodeCalibration {
  status: "calibrated" | "refused";
  measured_at_utc: string;
  /** A human act with a name attached — same rule as `registered_by`. */
  measured_by: string;
  confidence: "none" | "low" | "medium" | "high";
  /** DEVICE properties — expire when the hardware changes. */
  device?: {
    accel_gain: number;
    accel_gain_spread_frac?: number;
    gyro_state?: string;
    gyro_floor_dps?: number;
  };
  /** SITE properties — expire when the phone moves, which is why they are
   * not in `device`. */
  site?: {
    noise_floor_mg: number;
    site_floor_band?: string;
  };
  /** The attitude the gain was measured at. A gain measured at one attitude
   * is unproven at any other; a near-zero spread is a single-attitude proof
   * and the protocol caps confidence at `low` for exactly that reason. */
  attitude?: {
    reference_g: [number, number, number];
    orientation_spread_deg: number;
  };
  /** A static gain is sufficient at any instant and does not stay sufficient:
   * the residual it leaves IS the drift since the fit. */
  expiry?: {
    drift_mg_per_day?: number;
    recalibrate_after_days?: number;
  };
  /** The protocol's refusal reasons, verbatim, each prefixed with its stable
   *  D6 code ("code: message"). Required when `refused` and FORBIDDEN when
   *  `calibrated` (D6: the record's status and its reason lists must never
   *  contradict each other). */
  refused?: string[];
  /** The reasons that QUALIFY a usable calibration without invalidating it
   *  (D6): the gain stands, its scope is stated. May appear on EITHER status,
   *  and carried in the same "code: message" form as `refused[]`.
   *
   *  This field is the N21 addition. It existed in the schema, the Python
   *  reference, the Kotlin port and the golden vectors, and in no consumer --
   *  so a caveat was measured, serialised, and then dropped at the type
   *  boundary. A consumer reading only `status` could not tell a clean
   *  calibration from one whose expiry was never measurable. */
  caveats?: string[];
  notes?: string;
}

/** One entry in the node registry — config/nodes.json, which is data, not code,
 * exactly as config/sources.json is under O2. `$defs/nodeDescriptor` in the
 * frame schema is the normative twin of this interface. */
export interface NodeDescriptor {
  node_id: string;
  token_sha256: string;
  trust: Exclude<NodeTrust, "unregistered">;
  role: SourceRole;
  latitude: number;
  longitude: number;
  elevation_m?: number;
  registered_at_utc: string;
  registered_by?: string;
  calibration?: NodeCalibration;
  notes?: string;
}

export interface NodeRegistry {
  registry_version: 1;
  nodes: NodeDescriptor[];
}

/** What the NET knows about a node's coverage of a window.
 *
 *  There is no "quiet" member, and that omission is the discipline. A node that
 *  has gone quiet has stopped reporting — in a tunnel, out of battery, asleep.
 *  That is a HEALTH event, not evidence of calm ground, so the type surface
 *  makes "no shaking happened" unrepresentable. Consumers get measurements or
 *  `unknown`, and `unknown` is the only honest reading of silence. */
export type NodeCoverage =
  | {
      coverage: "measured";
      samples: number;
      peak_g: number | null;
      window: { start_utc: string; end_utc: string };
    }
  | {
      coverage: "unknown";
      reason: "no-data-yet" | "silent" | "out-of-window";
    };

/** One node's health, in the O2 state machine's vocabulary — a node's health
 * IS a source's health, and reuses the same thresholds (node-transport.md 4). */
export interface NodeHealthView {
  node_id: string;
  trust: NodeTrust;
  role: SourceRole;
  state: HealthState;
  /** Median of window.end - arrival over recent frames. NET-measured. */
  clock_offset_estimate_ms: number | null;
  clock_verdict: NodeClockVerdict;
  frames_accepted: number;
  observations_accepted: number;
  /** An open outage span has no end yet — it is still happening. */
  open_outage: boolean;
  last_frame_at_utc: string | null;
  /** Registered position — public by design (node-transport.md 2: nothing
   *  finer than the node's own published position). Null for an unregistered
   *  node: an unverified claim gets no map placement, not even a guess. */
  latitude: number | null;
  longitude: number | null;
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
  /** "detection" (Phase 2, net/src/detect.ts): a locally-detected event as a
   * first-class frame — the O1 community-detection record itself, not a new
   * shape. A client that never registered for the name is not even woken by
   * it (SSE dispatches named events only to their listeners). */
  type: "record" | "alert" | "health" | "detection";
  data: AlertRecord | SourceHealthView | SourceHealthView[];
  meta?: { [k: string]: unknown };
}
/** ISO 8601 UTC — the only timestamp format the NET speaks (decision O3). */
export function iso(d: Date): string {
  return d.toISOString();
}
