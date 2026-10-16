/** Felt reports — `POST /felt`, `GET /felt/aggregate`, `felt` frames on /stream.
 *
 *  "The cheapest sensor is a person" (Phase 3). A report is an OBSERVATION of
 *  the ground, never an alert: it never reaches the record store, never
 *  reaches `mayTrigger`, and structurally cannot manufacture one. The full
 *  contract — record, privacy stance, abuse stance, aggregation method — is
 *  settled in docs/felt-reports.md; this module is that document, enforced.
 *
 *  The two rules doing the real work, inherited from node ingest:
 *
 *    1. **Arrival time is the NET's clock.** `felt_at_utc` is the reporter's
 *       claim; it is bounded (future = malformed, ancient = out of retention)
 *       and never becomes `received_at_utc`.
 *    2. **The NET never fabricates.** A report's location is coarsened to the
 *       municipio centroid and the precise coordinates are dropped before
 *       anything is stored or broadcast — the privacy stance is a data-flow
 *       property, not a promise (docs/felt-reports.md §3).
 *
 *  Identity is weak and stated so: `client_id` is self-claimed, the IP comes
 *  from `x-forwarded-for` when a proxy provides it. The caps bound the damage
 *  a single identity can do; they do not stop a distributed flood, and the
 *  doc says so rather than pretending (§4).
 */

import { join } from "node:path";
import { NodeRateLimiter } from "./buffering.ts";
import { greatCircleKm, type Geography } from "./geo.ts";
import {
  aggregateFelt,
  FELT_BANDS,
  FELT_MIN_WINDOW_S,
  FELT_WINDOW_S,
  type FeltBand,
  type FeltReportLike,
} from "./felt-aggregate.ts";
import { iso, type RegionConfig, type ScopeClass, type StreamEvent } from "./types.ts";

const ROOT = join(import.meta.dir, "..", "..");

/** Wire caps, docs/felt-reports.md §4 — the schema tells the client, the NET
 *  enforces independently, because a client that respects its own limits is a
 *  client nobody has tested. */
export const FELT_LIMITS = {
  maxBodyBytes: 4 * 1024,
  /** A claim more than this far in the future is malformed, not clamped. */
  maxFutureMs: 5 * 60_000,
  /** The retention window; a report older than this is refused (422), not
   *  silently aged out. */
  maxAgeMs: 86_400_000,
  /** Per-client_id bucket: burst 4, sustained 1 per 300 s — one person, one
   *  quake, retries included. */
  clientBurst: 4,
  clientSustainedPerMs: 1 / 300_000,
  /** Per-IP bucket: burst 20, sustained 1 per 30 s — a NAT'd household. */
  ipBurst: 20,
  ipSustainedPerMs: 1 / 30_000,
  /** Nonce memory for dedupe, FIFO. */
  dedupeCapacity: 10_000,
  /** Retention of accepted reports, for aggregates and the stream. */
  retentionMs: 86_400_000,
  commentMax: 280,
} as const;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Every refusal, with the status the client should see
 *  (docs/felt-reports.md §6 — a node-transport §8 rule: a client can act on a
 *  reason; it cannot act on "400 Bad Request"). */
export type FeltRejectReason =
  | "report-too-large"
  | "malformed-report"
  | "invalid-report"
  | "felt-at-in-future"
  | "outside-region"
  | "felt-too-old"
  | "rate-limited";

export type FeltRejectStatus = 400 | 413 | 422 | 429;

const STATUS_FOR: Record<FeltRejectReason, FeltRejectStatus> = {
  "report-too-large": 413,
  "malformed-report": 400,
  "invalid-report": 400,
  "felt-at-in-future": 400,
  "outside-region": 422,
  "felt-too-old": 422,
  "rate-limited": 429,
};

export interface FeltView {
  schema_version: 1;
  nonce: string;
  client_id: string;
  intensity: FeltBand;
  /** null = the reporter sent no location. municipio null = no centroid
   *  within the fallback (open sea, far margin). The coordinates here are the
   *  municipio's PUBLIC centroid — the reporter's never survive this far. */
  place: {
    scope_class: ScopeClass;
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
  /** A human observation, stamped like any other measured value
   *  (schemas/provenance.schema.json). */
  provenance: { kind: "measured"; source_ref: string };
}

export interface FeltIngestResult {
  status: 200 | FeltRejectStatus;
  reason?: FeltRejectReason;
  detail?: string;
  /** A duplicate is a SUCCESS the client moves past, not retries. */
  duplicate?: boolean;
  report?: FeltView;
  /** Set on 429 so the client knows how long to wait. */
  retry_after_s?: number;
}

/** The submission, as the schema holds it — the enforced twin of
 *  schemas/felt-report.schema.json (the schema is normative; this is where
 *  the NET actually checks). */
export interface FeltSubmission {
  nonce: string;
  client_id: string;
  felt_at_utc: string;
  intensity: FeltBand;
  location?: { latitude: number; longitude: number };
  event_record_id?: string;
  comment?: string;
}

/**
 * Validate one parsed body against the schema's shape. Returns the submission
 * or the reason + the field that failed, so a client can act on it.
 */
export function validateReport(body: unknown): { ok: true; submission: FeltSubmission } | { ok: false; reason: FeltRejectReason; detail: string } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { ok: false, reason: "invalid-report", detail: "body must be an object" };
  }
  const b = body as Record<string, unknown>;
  // additionalProperties: false, enforced — an unknown field is a version
  // mismatch masquerading as a valid report (data-model.md: bump, never bend).
  const allowed = new Set(["schema_version", "nonce", "client_id", "felt_at_utc", "intensity", "location", "event_record_id", "comment"]);
  for (const key of Object.keys(b)) {
    if (!allowed.has(key)) return { ok: false, reason: "invalid-report", detail: `unknown field: ${key}` };
  }
  if (b["schema_version"] !== 1) {
    return { ok: false, reason: "invalid-report", detail: "schema_version must be 1" };
  }
  for (const key of ["nonce", "client_id"] as const) {
    const v = b[key];
    if (typeof v !== "string" || !UUID_RE.test(v)) {
      return { ok: false, reason: "invalid-report", detail: `${key} must be a uuid` };
    }
  }
  const intensity = b["intensity"];
  if (typeof intensity !== "string" || !FELT_BANDS.includes(intensity as FeltBand)) {
    return { ok: false, reason: "invalid-report", detail: `intensity must be one of: ${FELT_BANDS.join(", ")}` };
  }
  const feltAt = b["felt_at_utc"];
  if (typeof feltAt !== "string" || !Number.isFinite(Date.parse(feltAt))) {
    return { ok: false, reason: "invalid-report", detail: "felt_at_utc must be an ISO 8601 instant" };
  }
  let location: { latitude: number; longitude: number } | undefined;
  if (b["location"] !== undefined) {
    const loc = b["location"];
    if (typeof loc !== "object" || loc === null || Array.isArray(loc)) {
      return { ok: false, reason: "invalid-report", detail: "location must be {latitude, longitude}" };
    }
    const l = loc as Record<string, unknown>;
    const lat = l["latitude"];
    const lon = l["longitude"];
    if (Object.keys(l).length !== 2 || typeof lat !== "number" || !Number.isFinite(lat) || lat < -90 || lat > 90 ||
        typeof lon !== "number" || !Number.isFinite(lon) || lon < -180 || lon > 180) {
      return { ok: false, reason: "invalid-report", detail: "location must be exactly {latitude, longitude} in range" };
    }
    location = { latitude: lat, longitude: lon };
  }
  let event_record_id: string | undefined;
  if (b["event_record_id"] !== undefined) {
    const v = b["event_record_id"];
    if (typeof v !== "string" || !UUID_RE.test(v)) {
      return { ok: false, reason: "invalid-report", detail: "event_record_id must be a uuid" };
    }
    event_record_id = v;
  }
  let comment: string | undefined;
  if (b["comment"] !== undefined) {
    const v = b["comment"];
    if (typeof v !== "string" || v.length < 1 || v.length > FELT_LIMITS.commentMax) {
      return { ok: false, reason: "invalid-report", detail: `comment must be 1..${FELT_LIMITS.commentMax} characters` };
    }
    comment = v;
  }
  return {
    ok: true,
    submission: {
      nonce: b["nonce"] as string,
      client_id: b["client_id"] as string,
      felt_at_utc: feltAt as string,
      intensity: intensity as FeltBand,
      location,
      event_record_id,
      comment,
    },
  };
}

interface MunicipioPoint {
  state: string;
  municipio: string;
  key: string;
  lat: number;
  lon: number;
}

export interface FeltIngestDeps {
  region: RegionConfig;
  geo?: Geography;
  /** Accepted reports, for the NET to broadcast on /stream. */
  onReports?: (rows: FeltView[]) => void;
}

/**
 * The felt endpoint. One instance per VREM-NET. Construct through `load()` —
 * it reads the municipio table (data/ve-region.json, the same geography O3
 * adopted) so the coarsening uses the public dataset and nothing else.
 */
export class FeltIngest {
  private readonly places: MunicipioPoint[] = [];
  private readonly clientLimiter = new NodeRateLimiter(FELT_LIMITS.clientSustainedPerMs, FELT_LIMITS.clientBurst);
  private readonly ipLimiter = new NodeRateLimiter(FELT_LIMITS.ipSustainedPerMs, FELT_LIMITS.ipBurst);
  private readonly seenNonces = new Set<string>();
  private nonceOrder: string[] = [];
  private rows: Array<{ view: FeltView; feltMs: number }> = [];

  private constructor(
    private readonly region: RegionConfig,
    private readonly deps: FeltIngestDeps,
  ) {}

  static async load(deps: FeltIngestDeps): Promise<FeltIngest> {
    const felt = new FeltIngest(deps.region, deps);
    const table = (await Bun.file(join(ROOT, "data", deps.region.place_naming.municipios)).json()) as Record<
      string,
      Record<string, { lat: number; lon: number }>
    >;
    for (const [state, municipios] of Object.entries(table)) {
      for (const [municipio, p] of Object.entries(municipios)) {
        felt.places.push({ state, municipio, key: `${state}/${municipio}`, lat: p.lat, lon: p.lon });
      }
    }
    return felt;
  }

  /** One POST, already parsed. `ip` is the x-forwarded-for head when a proxy
   *  provides it, else the shared "unknown" bucket (docs/felt-reports.md §4). */
  ingest(bodyBytes: number, body: unknown, ip: string, now = Date.now()): FeltIngestResult {
    if (bodyBytes > FELT_LIMITS.maxBodyBytes) {
      return reject("report-too-large", `${bodyBytes} bytes > ${FELT_LIMITS.maxBodyBytes}`);
    }
    const parsed = validateReport(body);
    if (!parsed.ok) return reject(parsed.reason, parsed.detail);
    const sub = parsed.submission;

    // Dedupe BEFORE the limiter — a deliberate divergence from the node order,
    // stated in docs/felt-reports.md §4.3: a retried POST is answered from
    // memory and never costs the client a token.
    if (this.seenNonces.has(sub.nonce)) {
      return { status: 200, duplicate: true };
    }

    const waitS = (perMs: number): number => Math.ceil(1 / perMs / 1000);
    if (this.clientLimiter.take(sub.client_id, now) < 0) {
      return { status: 429, reason: "rate-limited", detail: "too many reports from this client", retry_after_s: waitS(FELT_LIMITS.clientSustainedPerMs) };
    }
    if (this.ipLimiter.take(ip, now) < 0) {
      return { status: 429, reason: "rate-limited", detail: "too many reports from this address", retry_after_s: waitS(FELT_LIMITS.ipSustainedPerMs) };
    }

    const feltMs = Date.parse(sub.felt_at_utc);
    if (feltMs - now > FELT_LIMITS.maxFutureMs) {
      return reject("felt-at-in-future", `felt_at_utc is ${Math.round((feltMs - now) / 1000)}s ahead of the NET's clock`);
    }
    if (now - feltMs > FELT_LIMITS.maxAgeMs) {
      return reject("felt-too-old", "older than the 24 h retention window");
    }

    const place = this.resolvePlace(sub.location?.latitude, sub.location?.longitude);
    if (place === "outside") {
      return reject("outside-region", "location is outside the region bbox");
    }

    const view: FeltView = {
      schema_version: 1,
      nonce: sub.nonce,
      client_id: sub.client_id,
      intensity: sub.intensity,
      place,
      felt_at_utc: sub.felt_at_utc,
      received_at_utc: iso(new Date(now)),
      event_record_id: sub.event_record_id ?? null,
      comment: sub.comment ?? null,
      provenance: { kind: "measured", source_ref: `felt:${sub.client_id}` },
    };

    this.rememberNonce(sub.nonce);
    this.rows.push({ view, feltMs });
    this.deps.onReports?.([view]);
    return { status: 200, duplicate: false, report: view };
  }

  /** Accepted reports inside the retention window, oldest-newest arbitrary —
   *  aggregation sorts, so this order carries no meaning. */
  reports(now = Date.now()): FeltReportLike[] {
    this.prune(now);
    return this.rows.map((r) => r.view);
  }

  /** The §5 aggregate. Deterministic given the reports and `now`.
   *
   * The views are mapped onto `FeltReportLike` here — and only here — because
   * the published place carries the contract's §6 fields (no `key`, no
   * `state`), while the aggregation buckets BY key. Deriving the key from the
   * published fields, at the boundary, is what keeps six reports in three
   * municipios from collapsing into the first report's bucket: the wire shape
   * stays the contract's, and the aggregation still gets the identity it
   * buckets by. */
  aggregate(now = Date.now(), windowS: number = FELT_WINDOW_S): ReturnType<typeof aggregateFelt> {
    const clamped = Math.min(86_400, Math.max(FELT_MIN_WINDOW_S, Math.round(windowS)));
    return aggregateFelt(
      this.reports(now).map((view) => ({
        nonce: view.nonce,
        intensity: view.intensity,
        felt_at_utc: view.felt_at_utc,
        place:
          view.place && view.place.municipio && view.place.latitude !== null && view.place.longitude !== null
            ? {
                key: `${view.place.state_name_es ?? ""}/${view.place.municipio}`,
                state: view.place.state_name_es ?? "",
                municipio: view.place.municipio,
                latitude: view.place.latitude,
                longitude: view.place.longitude,
              }
            : null,
      })),
      now,
      clamped,
    );
  }

  /** The HTTP handler. Malformed JSON is refused before anything else: a
   *  flood of garbage costs a parse, never correctness. */
  async handlePost(req: Request, now = Date.now()): Promise<Response> {
    const text = await req.text();
    const bodyBytes = new TextEncoder().encode(text).byteLength;
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return this.refusal("malformed-report", "body is not JSON", now);
    }
    const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
    const out = this.ingest(bodyBytes, parsed, ip, now);
    if (out.status === 200) {
      return Response.json({
        status: 200,
        duplicate: out.duplicate ?? false,
        report: out.report,
        received_at_utc: iso(new Date(now)),
      });
    }
    return this.refusal(out.reason ?? "invalid-report", out.detail, now, out.retry_after_s);
  }

  /** `GET /felt/aggregate?window_s=` — the docs/felt-reports.md §5 aggregate. */
  handleAggregate(url: URL, now = Date.now()): Response {
    const raw = url.searchParams.get("window_s");
    const windowS = raw === null ? FELT_WINDOW_S : Number(raw);
    const window = Number.isFinite(windowS) ? windowS : FELT_WINDOW_S;
    return Response.json(this.aggregate(now, window));
  }

  /** The stream envelope. `type: "felt"` is a NEW named SSE event: named-event
   *  dispatch means existing clients (record|alert|health) never see it, which
   *  is why felt traffic is not smuggled through the record envelope. The cast
   *  is the seam where net/src/types.ts (outside this lane's write scope)
   *  would grow a `FeltStreamEvent` member; the schema stays normative. */
  feltEvent(view: FeltView): StreamEvent {
    return { type: "felt", data: view } as unknown as StreamEvent;
  }

  /** Nearest municipio centroid within the fallback — or "outside" the bbox,
   *  or null beyond the fallback. The precise coordinates enter here and do
   *  not leave: only the centroid and the rounded distance do (§3). */
  private resolvePlace(lat: number | undefined, lon: number | undefined): "outside" | FeltView["place"] {
    if (lat === undefined || lon === undefined) return null;
    const [west, south, east, north] = this.region.bbox;
    if (lon < west || lon > east || lat < south || lat > north) return "outside";

    const scope = this.deps.geo?.classify(lat, lon);
    let best: { place: MunicipioPoint; km: number } | null = null;
    for (const p of this.places) {
      const km = greatCircleKm(lat, lon, p.lat, p.lon);
      if (best === null || km < best.km) best = { place: p, km };
    }
    const fallbackKm = this.region.place_naming.nearest_fallback_km;
    if (best === null || best.km > fallbackKm) {
      return {
        scope_class: scope?.scope_class ?? "outside",
        state_code: scope?.state_code ?? null,
        state_name_es: scope?.state_name_es ?? null,
        municipio: null,
        latitude: null,
        longitude: null,
        nearest_km: null,
      };
    }
    return {
      scope_class: scope?.scope_class ?? "venezuela-mainland",
      // The municipio's own state names the place when the classifier has
      // none (a Trinidad report coarsens to the Venezuelan municipio it sits
      // nearest); the ISO code is carried only where the classifier is sure.
      state_code: scope?.state_code ?? null,
      state_name_es: best.place.state,
      municipio: best.place.municipio,
      latitude: best.place.lat,
      longitude: best.place.lon,
      nearest_km: Math.round(best.km),
    };
  }

  private rememberNonce(nonce: string): void {
    this.seenNonces.add(nonce);
    this.nonceOrder.push(nonce);
    while (this.nonceOrder.length > FELT_LIMITS.dedupeCapacity) {
      const evicted = this.nonceOrder.shift();
      if (evicted !== undefined) this.seenNonces.delete(evicted);
    }
  }

  private prune(now: number): void {
    const cutoff = now - FELT_LIMITS.retentionMs;
    if (this.rows.length && this.rows[0].feltMs < cutoff) {
      this.rows = this.rows.filter((r) => r.feltMs >= cutoff);
    }
  }

  private refusal(reason: FeltRejectReason, detail: string, now: number, retry_after_s?: number): Response {
    return Response.json(
      { status: STATUS_FOR[reason], reason, detail, received_at_utc: iso(new Date(now)) },
      { status: STATUS_FOR[reason], headers: retry_after_s ? { "retry-after": String(retry_after_s) } : {} },
    );
  }
}

function reject(reason: FeltRejectReason, detail: string): FeltIngestResult {
  return { status: STATUS_FOR[reason], reason, detail };
}

