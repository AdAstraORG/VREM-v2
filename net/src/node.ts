/** Node ingest — `POST /ingest/node`.
 *
 * One POST, one JSON frame, one ack. Chosen over a WebSocket and over the Layer
 * 4 relay in docs/node-transport.md §1: after decimation a node speaks once a
 * minute, so a socket buys nothing and costs reconnect logic we would have to
 * write twice. The relay loses decisively — making the P2P mesh carry sensor
 * ingest would give the NET N paths in, which is the second backbone
 * legacy-fit.md §2.2 exists to prevent, and a relay cannot stamp an honest
 * arrival time.
 *
 * The nine steps are node-transport.md §7, in order, and every one of them can
 * refuse. Two rules do the real work:
 *
 *   1. **Arrival time is the NET's clock.** `sent_at_utc` and `window.*_utc` are
 *      the node's claims; they are bounded, never trusted, and never allowed to
 *      become `retrieved_at_utc`. A phone three minutes fast cannot forge an
 *      arrival time.
 *   2. **The NET never fabricates.** A detection becomes an O1 record with
 *      `kind: "community-detection"`, the node's registry role (default
 *      `verify`), `m_uncalibrated`, and a `model` provenance stamp. The NET does
 *      not detect, does not model, and does not infer an absence of shaking from
 *      an absence of data.
 *
 * Clients still never touch an upstream. A node posting here is not an upstream
 * and opens no per-client path to anything: D1 stands unchanged. */

import type { Geography } from "./geo.ts";
import {
  FrameIdempotency,
  NodeBuffer,
  NodeClockMonitor,
  NodeHealthLog,
  NodeRateLimiter,
  type DeliveryOutcome,
} from "./buffering.ts";
import { iso, type AlertRecord, type NodeDescriptor, type NodeDetection, type NodeFrame, type NodeHealthView, type NodeObservation } from "./types.ts";

/** Wire caps, node-transport.md §6. The node is told these in the schema; the
 * NET enforces them independently, because a client that respects its own limits
 * is a client nobody has tested. */
export const NODE_LIMITS = {
  maxBodyBytes: 256 * 1024,
  maxObservations: 1200,
  maxDetections: 32,
  /** A live frame's window end must be within this of NET arrival. Past it, a
   *  "live" claim is malformed, not stale.
   *
   *  120 s, and the relationship to `clockSuspectAfterMs` below is load-bearing:
   *  the REJECT band must sit strictly OUTSIDE the advisory band, or the
   *  advisory band can never fire. An earlier draft had 10 s here and 30 s
   *  suspect — so a node was refused before it could ever be measured, and
   *  "suspect" was decoration. The bound also has to admit the transport's own
   *  cadence: a node posts a window ending at its last sample, up to a full
   *  post-interval before the post itself arrives. */
  maxClockSkewMs: 120_000,
  /** A backfill may reach back this far; longer is a retention question the
   * registry answers, not a guess this endpoint makes. */
  maxBackfillMs: 86_400_000,
  /** Beyond this the clock is suspect: data still accepted, offset published. */
  clockSuspectAfterMs: 30_000,
  /** How far a claimed position may sit from the registered one. */
  maxSiteDriftKm: 50,
  /** A node silent this long is `stale`, and its coverage reads `unknown`.
   *  Five minutes against a 60 s post interval is four missed posts of slack. */
  silentAfterS: 300,
} as const;

/** The one limit a deployment may retune without editing code: a node on a slow
 * or expensive link posts less often, and holding it `stale` because it saved its
 * own bandwidth would be the health model punishing honesty. Same spirit as
 * O2's per-source thresholds being data. Read once, at module load. */
export const NODE_SILENT_AFTER_S = Number(process.env["VREM_NODE_SILENT_AFTER_S"] ?? NODE_LIMITS.silentAfterS);

/** Every refusal, with the status the node should see (node-transport.md §8).
 * A node can act on a reason; it cannot act on "400 Bad Request". */
export type RejectReason =
  | "malformed-frame"
  | "consent-missing"
  | "window-out-of-bounds"
  | "live-frame-too-old"
  | "too-many-observations"
  | "revoked"
  | "frame-too-large"
  | "rate-limited"
  | "site-out-of-region";

export type RejectStatus = 400 | 403 | 413 | 422 | 429;

const STATUS_FOR: Record<RejectReason, RejectStatus> = {
  "malformed-frame": 400,
  "consent-missing": 400,
  "window-out-of-bounds": 400,
  "live-frame-too-old": 400,
  "too-many-observations": 400,
  revoked: 403,
  "frame-too-large": 413,
  "rate-limited": 429,
  "site-out-of-region": 422,
};

export interface NodeIngestResult {
  status: 200 | RejectStatus;
  reason?: RejectReason;
  detail?: string;
  /** `duplicate` is a SUCCESS the node must move past, not retry. */
  duplicate?: boolean;
  outcome?: DeliveryOutcome;
  detections_converted?: number;
  /** Set on 429 so the node knows how long to wait. */
  retry_after_s?: number;
}

export interface NodeIngestDeps {
  geo?: Geography;
  /** Where a detection's O1 record goes. Optional: a node may send
   * observations with no detector, and the NET must not need a store to hold
   * them. */
  onRecords?: (rows: { record: AlertRecord; ageSuppressed: boolean }[]) => void;
  onHealthChange?: (node_id: string) => void;
}

interface NodeRuntime {
  readonly node_id: string;
  trust: NodeDescriptor["trust"] | "unregistered";
  role: NodeDescriptor["role"];
  descriptor?: NodeDescriptor;
  frames: number;
  observations: number;
  /** Newest window end the NET has seen from a LIVE frame. Backfill never moves
   * it — that is the whole of the silence-is-not-absence discipline. */
  newestLiveDatumMs: number;
  lastFrameAtMs: number;
  state: "connecting" | "live" | "stale" | "offline";
}

/** The node ingest endpoint. One instance per VREM-NET. */
export class NodeIngest {
  readonly buffer = new NodeBuffer();
  readonly healthLog = new NodeHealthLog();
  readonly clocks = new NodeClockMonitor();
  private readonly idempotency = new FrameIdempotency();
  private readonly limiter = new NodeRateLimiter();
  private runtimes = new Map<string, NodeRuntime>();
  /** Registry snapshot. Hot-reloaded by mtime like config/sources.json (O2). */
  private registry: NodeDescriptor[];

  constructor(
    registry: NodeDescriptor[] = [],
    private readonly deps: NodeIngestDeps = {},
  ) {
    this.registry = registry;
  }

  setRegistry(nodes: NodeDescriptor[]): void {
    this.registry = nodes;
  }

  /** Reload without a restart. Returns true when the set actually changed. */
  reloadRegistry(nodes: NodeDescriptor[]): boolean {
    const changed = JSON.stringify(nodes) !== JSON.stringify(this.registry);
    this.registry = nodes;
    return changed;
  }

  /** One POST. `bodyBytes` is the raw length, checked before any parsing. */
  ingest(bodyBytes: number, body: unknown, token: string | null, now = Date.now()): NodeIngestResult {
    if (bodyBytes > NODE_LIMITS.maxBodyBytes) {
      return reject("frame-too-large", `${bodyBytes} bytes > ${NODE_LIMITS.maxBodyBytes}`);
    }

    const parsed = validateFrame(body);
    if ("reason" in parsed) return reject(parsed.reason, parsed.detail);
    const frame = parsed.frame;
    const node_id = frame.node.node_id;

    const rt = this.runtimeFor(node_id);
    const descriptor = this.registry.find((n) => n.node_id === node_id);

    // Authentication. An unknown id is `unregistered` quarantine, NOT a
    // rejection: the frame is still worth keeping with its arrival time and its
    // claims, so that when the node registers, its history exists and an auditor
    // can check the registration did not invent the past.
    if (descriptor && descriptor.trust === "revoked") {
      this.healthLog.append(now, node_id, "revoked", "registration withdrawn");
      return reject("revoked", node_id);
    }
    if (!descriptor) rt.trust = "unregistered";
    else {
      rt.trust = descriptor.trust;
      rt.role = descriptor.role;
      rt.descriptor = descriptor;
      if (!authMatches(token, descriptor)) {
        // Registered but wrong token: treat as unregistered rather than
        // revealing that the id exists.
        rt.trust = "unregistered";
      }
    }
    if (rt.trust === "revoked") return reject("revoked", node_id);

    // Rate limit last among the cheap checks: a flood costs bytes, never a
    // parse, and never correctness.
    if (this.limiter.take(node_id, now) <= 0) {
      this.healthLog.append(now, node_id, "rejected", "rate-limited");
      return { status: 429, reason: "rate-limited", retry_after_s: 30 };
    }

    // Consent: the NET does not accept shaking data from a device whose owner
    // has not said yes. There is no default-grant path in the schema.
    if (frame.node.consent?.granted !== true) {
      this.healthLog.append(now, node_id, "rejected", "consent-missing");
      return reject("consent-missing", node_id);
    }

    // Site. A node in Caracas cannot upload a frame claiming Caracas from
    // another continent.
    const siteCheck = this.checkSite(frame, rt.descriptor, frame.node.site.latitude, frame.node.site.longitude);
    if (!siteCheck.ok) {
      this.healthLog.append(now, node_id, "rejected", siteCheck.detail);
      return reject(siteCheck.reason, siteCheck.detail);
    }

    const endMs = Date.parse(frame.window.end_utc);
    const startMs = Date.parse(frame.window.start_utc);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs > endMs) {
      return reject("window-out-of-bounds", "window is not a forward interval");
    }
    if (frame.delivery === "live" && Math.abs(endMs - now) > NODE_LIMITS.maxClockSkewMs) {
      // A "live" frame whose end is more than the skew bound from arrival is
      // malformed, not stale. Rejected, not clamped: a clamp would launder a
      // wrong clock into a plausible timestamp.
      this.healthLog.append(now, node_id, "rejected", "live-frame-too-old");
      return reject("live-frame-too-old", `window end ${Math.round((endMs - now) / 1000)}s from arrival`);
    }
    if (now - endMs > NODE_LIMITS.maxBackfillMs) {
      this.healthLog.append(now, node_id, "rejected", "window-out-of-bounds");
      return reject("window-out-of-bounds", "older than the 24 h retention window");
    }
    if (frame.observations.length > NODE_LIMITS.maxObservations) {
      return reject("too-many-observations", `${frame.observations.length} > ${NODE_LIMITS.maxObservations}`);
    }
    if ((frame.detections?.length ?? 0) > NODE_LIMITS.maxDetections) {
      return reject("malformed-frame", "too many detections");
    }
    // **A node may never self-declare a calibrated magnitude.** `uncalibrated:
    // false` is only honoured when the registry records a `calibration` whose
    // status is `calibrated`, which is a human act with a name attached — never
    // the NET deciding a number looked convincing, and never the node asserting
    // it. Absence of the object, or a `refused` status, is not calibrated.
    const registryCalibrated = descriptor?.calibration?.status === "calibrated";
    const claimsCalibrated = (frame.detections ?? []).some((d) => d.magnitude && d.magnitude.uncalibrated === false);
    if (claimsCalibrated && !registryCalibrated) {
      this.healthLog.append(now, node_id, "rejected", "uncalibrated self-declaration refused");
      return reject("malformed-frame", "node may not self-declare a calibrated magnitude");
    }

    // Idempotency. Checked after validation so a garbage frame cannot burn a
    // node's key space, and before any state change so a duplicate is inert.
    if (!this.idempotency.admit(node_id, frame.frame_id)) {
      return { status: 200, duplicate: true };
    }

    // --- past this line the frame is accepted ---------------------------------
    // Drift is measured from LIVE frames only. For a backfill frame
    // `window.end - arrival` is dominated by how old the data is, not by the
    // node's clock — counting it would make a node that dutifully uploads an
    // hour of history look like one whose clock is an hour wrong.
    if (frame.delivery === "live") this.clocks.observe(node_id, endMs - now);
    const dropped = this.buffer.append(node_id, frame.observations);
    rt.frames += 1;
    rt.observations += frame.observations.length;
    rt.lastFrameAtMs = now;
    this.markState(rt, now, endMs, frame.delivery);

    const outcome: DeliveryOutcome = {
      node_id,
      trust: rt.trust,
      delivery: frame.delivery,
      observations_accepted: frame.observations.length,
      // Backfill fills the verification record and nothing else — it must never
      // make a dead node look alive.
      counts_toward_current: frame.delivery === "live",
      dropped_over_limit: dropped,
    };

    const converted = this.convertDetections(frame, rt, now, this.clocks.estimateMs(node_id));
    return { status: 200, outcome, detections_converted: converted };
  }

  /** Detections become O1 records with `kind: "community-detection"` — the
   * kind that O1's schema already reserves for exactly this ("Phase 2 local
   * detection"), so nothing new is invented.
   *
   * A `verify`-role node cannot ground an alert: `mayTrigger` reads roles from
   * the registry and the role NEVER comes from the payload. A forged frame
   * therefore cannot produce an alert at any trust tier short of a human having
   * written `role: confirm` into the registry. */
  private convertDetections(frame: NodeFrame, rt: NodeRuntime, now: number, clockOffsetMs: number | null): number {
    const detections = frame.detections ?? [];
    if (!detections.length) return 0;
    if (rt.trust === "unregistered") return 0; // quarantine: kept, never authoritative
    if (!this.deps.onRecords) return 0;

    const rows: { record: AlertRecord; ageSuppressed: boolean }[] = [];
    for (const d of detections) {
      const record = detectionToRecord(d, frame, rt, now, clockOffsetMs);
      if (record) rows.push({ record, ageSuppressed: frame.delivery !== "live" });
    }
    if (rows.length) this.deps.onRecords(rows);
    return rows.length;
  }

  private checkSite(
    frame: NodeFrame,
    descriptor: NodeDescriptor | undefined,
    lat: number,
    lon: number,
  ): { ok: true } | { ok: false; reason: RejectReason; detail: string } {
    const scope = this.deps.geo?.classify(lat, lon);
    // Outside the region bbox, and the node is unregistered with no registry
    // position to check against: we cannot place it, so we do not pretend to.
    if (!scope) return { ok: true };
    if (scope.scope_class === "outside") {
      return { ok: false, reason: "site-out-of-region", detail: `${lat},${lon} is outside the region` };
    }
    if (descriptor) {
      const drift = greatCircleKm(lat, lon, descriptor.latitude, descriptor.longitude);
      if (drift > NODE_LIMITS.maxSiteDriftKm) {
        return { ok: false, reason: "site-out-of-region", detail: `site drifted ${Math.round(drift)} km from registration` };
      }
    }
    return { ok: true };
  }

  private runtimeFor(node_id: string): NodeRuntime {
    let rt = this.runtimes.get(node_id);
    if (!rt) {
      rt = {
        node_id,
        trust: "unregistered",
        role: "verify",
        frames: 0,
        observations: 0,
        newestLiveDatumMs: 0,
        lastFrameAtMs: 0,
        state: "connecting",
      };
      this.runtimes.set(node_id, rt);
    }
    return rt;
  }

  /** The O2 state machine, applied to a node. A frame is data received, so it
   * counts as a success even carrying zero observations: a clean answer is not a
   * failure (failover.py's rule, and the health model's fine print #1).
   *
   * A BACKFILL frame does not refresh liveness. Only a live frame's window end
   * moves the freshness clock — otherwise a node uploading hours of history
   * would read as delivering right now, which is the precise lie §4 forbids. */
  private markState(rt: NodeRuntime, now: number, endMs: number, delivery: NodeFrame["delivery"]): void {
    if (delivery === "live") {
      rt.newestLiveDatumMs = Math.max(rt.newestLiveDatumMs, endMs);
    }
    this.evaluate(rt, now);
  }

  /** Re-derive a node's state from the clock alone. Called on every arrival AND
   * on every health tick, because a node that never comes back is exactly the
   * case that must be noticed — waiting for the next frame to notice a dead node
   * would mean a node that has gone silent forever never is (health-model.md:
   * "a source can go stale without any poll failing"). */
  evaluate(rt: NodeRuntime, now: number): void {
    if (rt.frames === 0) return; // never spoke: `connecting`, and nothing to say
    // Age is measured from the newest LIVE datum only. A node uploading hours of
    // history must not read as delivering right now: that is precisely the lie
    // the silence-is-not-absence rule exists to prevent.
    const reference = rt.newestLiveDatumMs || rt.lastFrameAtMs;
    const ageS = (now - reference) / 1000;
    const next: NodeRuntime["state"] =
      rt.state === "connecting" ? "live" : ageS <= NODE_SILENT_AFTER_S ? "live" : "stale";
    if (next !== rt.state) this.transition(rt, now, next);
  }

  /** Walk every node against the clock. Wire this to the health interval: a node
   * that stops sending must be visible without anyone having to poke it. */
  tick(now = Date.now()): void {
    for (const rt of this.runtimes.values()) this.evaluate(rt, now);
  }

  private transition(rt: NodeRuntime, now: number, next: NodeRuntime["state"]): void {
    const prev = rt.state;
    rt.state = next;
    // Append-only, with a timestamp: this is the audit trail, not a log line.
    this.healthLog.append(now, rt.node_id, next, `${prev} -> ${next}`);
    console.log(`${iso(new Date(now))} [node ${rt.node_id}] health: ${prev} -> ${next}`);
    this.deps.onHealthChange?.(rt.node_id);
  }

  views(now = Date.now()): NodeHealthView[] {
    return [...this.runtimes.entries()].map(([node_id, rt]) => ({
      node_id,
      trust: rt.trust,
      role: rt.role,
      state: rt.state,
      clock_offset_estimate_ms: this.clocks.estimateMs(node_id),
      clock_verdict: this.clocks.verdict(node_id),
      frames_accepted: rt.frames,
      observations_accepted: rt.observations,
      open_outage: this.healthLog.outages(0, now).some((s) => s.node_id === node_id && s.open),
      last_frame_at_utc: rt.lastFrameAtMs ? iso(new Date(rt.lastFrameAtMs)) : null,
      // N13: the coverage layer needs somewhere to draw the node. Coordinates
      // come from the registry descriptor and from nowhere else — an
      // unregistered (or token-failed) node has no descriptor and therefore
      // no position, because an unverified claim does not get placed.
      latitude: rt.descriptor?.latitude ?? null,
      longitude: rt.descriptor?.longitude ?? null,
    }));
  }

  view(node_id: string, now = Date.now()): NodeHealthView | undefined {
    return this.views(now).find((v) => v.node_id === node_id);
  }

  coverage(node_id: string, from_ms: number, to_ms: number, now = Date.now()) {
    return this.buffer.coverage(node_id, from_ms, to_ms, NODE_SILENT_AFTER_S * 1000, now);
  }

  outages(since_ms = 0, now = Date.now()) {
    return this.healthLog.outages(since_ms, now);
  }

  observations(node_id: string, limit = 200): NodeObservation[] {
    return this.buffer.recent(node_id, limit);
  }
}

// --- validation ----------------------------------------------------------------

type Validated = { frame: NodeFrame } | { reason: RejectReason; detail: string };

/** Structural validation against the schema's rules, by hand.
 *
 * The NET has zero npm dependencies by policy (net/README.md), and the schemas
 * are the normative contract rather than something we can `import`. So the
 * rules that matter are written out here, and a schema/validator disagreement is
 * a bug to be fixed in whichever of the two is wrong — the same rule
 * types.ts states: *when a schema and a type disagree, the schema wins*.
 *
 * Unknown properties are REFUSED, not ignored. `additionalProperties: false` is
 * load-bearing here: it is what stops a node from smuggling a field the NET
 * does not understand into a structure the NET does act on. */
export function validateFrame(body: unknown): Validated {
  if (!isObj(body)) return bad("malformed-frame", "body is not an object");
  if (body["schema_version"] !== 1) return bad("malformed-frame", "schema_version must be 1");
  if (typeof body["frame_id"] !== "string" || !body["frame_id"]) return bad("malformed-frame", "frame_id required");
  if (typeof body["sent_at_utc"] !== "string") return bad("malformed-frame", "sent_at_utc required");

  const node = body["node"];
  if (!isObj(node)) return bad("malformed-frame", "node required");
  if (typeof node["node_id"] !== "string" || !/^[a-z0-9][a-z0-9-]{2,63}$/.test(node["node_id"]))
    return bad("malformed-frame", "node.node_id missing or malformed");
  if (!isObj(node["software"]) || typeof node["software"]["version"] !== "string")
    return bad("malformed-frame", "node.software required");
  if (!isObj(node["hardware"]) || !Array.isArray(node["hardware"]["sensors"]) || !node["hardware"]["sensors"].length)
    return bad("malformed-frame", "node.hardware.sensors required");
  const site = node["site"];
  if (!isObj(site) || !isFiniteNumber(site["latitude"]) || !isFiniteNumber(site["longitude"]))
    return bad("malformed-frame", "node.site position required");
  if (site["latitude"] < -90 || site["latitude"] > 90 || site["longitude"] < -180 || site["longitude"] > 180)
    return bad("malformed-frame", "node.site out of range");
  // consent is validated separately so a missing grant reads as
  // `consent-missing` — the reason the owner can act on — not as malformed.
  if (!isObj(node["consent"])) return { reason: "consent-missing", detail: "node.consent required" };

  const clock = body["clock"];
  if (!isObj(clock) || !["sntp", "https-date", "manual", "none"].includes(String(clock["source"])))
    return bad("malformed-frame", "clock.source required");
  if (typeof clock["synced"] !== "boolean" || !Number.isFinite(clock["offset_estimate_ms"]) || !Number.isFinite(clock["uptime_s"]))
    return bad("malformed-frame", "clock fields required");

  if (body["delivery"] !== "live" && body["delivery"] !== "backfill")
    return bad("malformed-frame", "delivery must be live or backfill");

  const win = body["window"];
  if (!isObj(win) || typeof win["start_utc"] !== "string" || typeof win["end_utc"] !== "string")
    return bad("malformed-frame", "window.start_utc/end_utc required");

  const obs = body["observations"];
  if (!Array.isArray(obs) || obs.length === 0) return bad("malformed-frame", "observations[] required, min 1");
  for (const o of obs) {
    if (!isObj(o)) return bad("malformed-frame", "observation is not an object");
    if (typeof o["t_utc"] !== "string") return bad("malformed-frame", "observation.t_utc required");
    if (!isFiniteNumber(o["peak_g"]) || o["peak_g"] < 0) return bad("malformed-frame", "observation.peak_g required");
    if (!Number.isInteger(o["samples"]) || (o["samples"] as number) < 1) return bad("malformed-frame", "observation.samples required");
    if (o["pga_g"] !== undefined && !isFiniteNumber(o["pga_g"])) return bad("malformed-frame", "observation.pga_g not a number");
    if (o["snr"] !== undefined && !isFiniteNumber(o["snr"])) return bad("malformed-frame", "observation.snr not a number");
    if (!hasKeys(o, ["t_utc", "peak_g", "samples", "provenance", "pga_g", "snr", "sensor"]))
      return bad("malformed-frame", "observation carries an unknown property");
    const prov = o["provenance"];
    if (!isObj(prov) || !["measured", "source", "model"].includes(String(prov["kind"])))
      return bad("malformed-frame", "observation.provenance required");
    // measured data must name the instrument. An unstamped number has no path
    // through this endpoint.
    if (prov["kind"] === "measured" && prov["source_ref"] !== node["node_id"])
      return bad("malformed-frame", "measured observation must carry source_ref = node_id");
    if (prov["kind"] === "model" && typeof prov["model_ref"] !== "string")
      return bad("malformed-frame", "model observation must carry model_ref");
  }

  if (body["detections"] !== undefined) {
    if (!Array.isArray(body["detections"])) return bad("malformed-frame", "detections must be an array");
    for (const d of body["detections"]) {
      if (!isObj(d)) return bad("malformed-frame", "detection is not an object");
      if (typeof d["detection_id"] !== "string" || !d["detection_id"]) return bad("malformed-frame", "detection_id required");
      if (typeof d["origin_time_utc"] !== "string") return bad("malformed-frame", "detection.origin_time_utc required");
      if (!["onsite-eew-single-station", "shake-filter", "operator"].includes(String(d["method"])))
        return bad("malformed-frame", "detection.method required");
      if (!["leve", "moderado", "fuerte", "no-evidence"].includes(String(d["classification"])))
        return bad("malformed-frame", "detection.classification required");
      if (!hasKeys(d, ["detection_id", "origin_time_utc", "method", "classification", "provenance", "magnitude", "p_snr", "tau_c_s"]))
        return bad("malformed-frame", "detection carries an unknown property");
      const prov = d["provenance"];
      if (!isObj(prov) || !["measured", "source", "model"].includes(String(prov["kind"])))
        return bad("malformed-frame", "detection.provenance required");
      const mag = d["magnitude"];
      if (mag !== undefined) {
        if (!isObj(mag) || !isFiniteNumber(mag["value"])) return bad("malformed-frame", "detection.magnitude.value required");
        // The honest default must be STATED, not omitted. Whether `false` is
        // actually permitted is not a shape question — it is a registry
        // question, checked in ingest() where the registry is in hand.
        if (typeof mag["uncalibrated"] !== "boolean")
          return bad("malformed-frame", "detection.magnitude.uncalibrated is required — the honest default must be stated");
        if (!isObj(mag["provenance"]) || !["measured", "source", "model"].includes(String(mag["provenance"]["kind"])))
          return bad("malformed-frame", "detection.magnitude.provenance required");
        if (mag["provenance"]["kind"] === "model" && typeof mag["provenance"]["model_ref"] !== "string")
          return bad("malformed-frame", "a magnitude needs model_ref — a number with no model name is not auditable");
      }
    }
  }

  const h = body["health"];
  if (h !== undefined) {
    if (!isObj(h)) return bad("malformed-frame", "health must be an object");
    if (!hasKeys(h, ["battery_pct", "charging", "storage_free_mb", "buffered_observations", "last_upload_utc"]))
      return bad("malformed-frame", "health carries an unknown property");
    for (const k of ["battery_pct", "storage_free_mb", "buffered_observations"]) {
      if (h[k] !== undefined && !isFiniteNumber(h[k])) return bad("malformed-frame", `health.${k} not a number`);
    }
    if (h["charging"] !== undefined && typeof h["charging"] !== "boolean")
      return bad("malformed-frame", "health.charging not a boolean");
  }

  if (!hasKeys(body, ["schema_version", "frame_id", "sent_at_utc", "node", "clock", "delivery", "window", "observations", "detections", "health"]))
    return bad("malformed-frame", "frame carries an unknown property");

  return { frame: body as unknown as NodeFrame };
}

// --- record conversion ---------------------------------------------------------

/** A node detection → an O1 `AlertRecord`.
 *
 * Everything here is a stamp, not a judgement. The magnitude is the node's
 * number, marked `m_uncalibrated` and carrying a `model` provenance stamp, so it
 * can never be mistaken for an authority's. `retrieved_at_utc` is the NET's
 * arrival, never the node's `sent_at_utc`. The role comes from the registry and
 * `mayTrigger` therefore applies unchanged: a `verify` node cannot ground an
 * alert whatever its frame says. */
export function detectionToRecord(
  d: NodeDetection,
  frame: NodeFrame,
  rt: NodeRuntime,
  now: number,
  clockOffsetMs: number | null = null,
): AlertRecord | null {
  const originMs = Date.parse(d.origin_time_utc);
  if (!Number.isFinite(originMs)) return null;
  const site = frame.node.site;
  const magnitudeValue = d.magnitude?.value ?? 0;
  const calibrated = rt.descriptor?.calibration?.status === "calibrated" && d.magnitude?.uncalibrated === false;

  const record: AlertRecord = {
    schema_version: 2,
    record_id: crypto.randomUUID(),
    kind: "community-detection",
    status: "provisional",
    event: {
      origin_time_utc: new Date(originMs).toISOString(),
      location: {
        latitude: site.latitude,
        longitude: site.longitude,
        // A single-station EEW picker does not know the depth. It is fixed, not
        // measured, and it says so — the same rule USGS' 10 km default obeys.
        depth_km: 10,
        depth_constrained: true,
      },
      magnitude: {
        value: magnitudeValue,
        // The METHOD, honestly named: a single-station tau-c pick. That this
        // estimate is uncalibrated is not the type's job any more (D5) — the
        // provenance stamp states it, and the registry is the only voice that
        // may flip it.
        type: "tau-c",
        provenance: {
          kind: "model",
          model_ref: d.magnitude?.provenance?.model_ref ?? `${d.method}@1`,
          calibrated,
          age_ms: Math.max(0, now - originMs),
        },
      },
    },
    sources: [
      {
        source_id: `node:${frame.node.node_id}`,
        source_event_id: d.detection_id,
        // The NET's clock. Not sent_at_utc, not the node's window.
        retrieved_at_utc: new Date(now).toISOString(),
        freshness: rt.state === "connecting" ? "stale" : rt.state,
        role: rt.role,
      },
    ],
    derived: {
      node: {
        node_id: frame.node.node_id,
        trust: rt.trust,
        method: d.method,
        classification: d.classification,
        delivery: frame.delivery,
        hardware: frame.node.hardware.model,
        placement: site.placement,
        // NET-measured, alongside the node's own claim. Both are kept: the
        // disagreement between them is the useful diagnostic when a volunteer
        // changes phones.
        clock_offset_estimate_ms: clockOffsetMs,
        node_reported_clock_offset_ms: frame.clock.offset_estimate_ms,
        clock_verdict: clockOffsetMs !== null && Math.abs(clockOffsetMs) > NODE_LIMITS.clockSuspectAfterMs ? "suspect" : "ok",
      },
      node_magnitude: {
        value: magnitudeValue,
        // The node's own frame stamp, kept verbatim. Whether the published
        // magnitude is calibrated is NOT restated here: one flag, one place —
        // event.magnitude.provenance.calibrated (D5).
        provenance:
          d.magnitude?.provenance ?? {
            kind: "model",
            model_ref: `${d.method}@1`,
            age_ms: Math.max(0, now - originMs),
          },
      },
    },
    issued_at_utc: new Date(now).toISOString(),
  };
  return record;
}

// --- helpers -------------------------------------------------------------------

function reject(reason: RejectReason, detail: string): NodeIngestResult {
  return { status: STATUS_FOR[reason], reason, detail };
}
function bad(reason: RejectReason, detail: string): Validated {
  return { reason, detail };
}
function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
/** Narrows to `number`, which `Number.isFinite` alone does not — and refuses
 * NaN, Infinity and a numeric string alike. A coordinate is a number or it is
 * not a coordinate. */
function isFiniteNumber(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}
function hasKeys(obj: Record<string, unknown>, allowed: string[]): boolean {
  return Object.keys(obj).every((k) => allowed.includes(k));
}

/** Constant-time-ish comparison of the presented bearer token's sha256 against
 * the registry entry. The registry stores a hash; the NET never keeps a token. */
export function authMatches(token: string | null, descriptor: NodeDescriptor): boolean {
  if (!token) return false;
  return sha256Hex(token) === descriptor.token_sha256;
}

export function sha256Hex(input: string): string {
  return new Bun.CryptoHasher("sha256").update(input).digest("hex");
}

const EARTH_R = 6371.008;
function greatCircleKm(latA: number, lonA: number, latB: number, lonB: number): number {
  const d2r = Math.PI / 180;
  const la = latA * d2r;
  const lb = latB * d2r;
  const dlon = (lonB - lonA) * d2r;
  return Math.acos(Math.sin(la) * Math.sin(lb) + Math.cos(la) * Math.cos(lb) * Math.cos(dlon)) * EARTH_R;
}
