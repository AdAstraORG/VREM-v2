/** Structural revalidation of a relayed record -- docs/p2p-relay.md section 7.
 *
 * The mesh gives availability, not authenticity: a relay proves a record
 * arrived intact (the hash, section 3) and well-formed (here), never that it
 * is true. This file mirrors schemas/alert-record.schema.json and
 * schemas/provenance.schema.json field by field -- the same drift-protection
 * pattern net/src/types.ts uses -- plus the origin rules the NET already
 * applies to time (node-transport.md section 6): no older than the 24 h
 * retention bound, no more than 120 s in the future. A frame that fails here
 * is dropped, never clamped and never forwarded: a relay may not launder a
 * malformed record into the store.
 */

import { isObj } from "./canonical.ts";
import type { P2PEnvelope } from "./types.ts";
import type { AlertRecord } from "../src/types.ts";

export type Revalidated =
  | { ok: true; record: AlertRecord }
  | { ok: false; reason: string };

const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHA256_HEX = /^[0-9a-f]{64}$/;

const KINDS = ["authoritative-event", "community-detection", "felt-report"];
const STATUSES = ["provisional", "confirmed", "revised", "cancelled"];
const FRESHNESS = ["live", "stale", "offline"];
const ROLES = ["anchor", "confirm", "verify", "placeholder"];
const SCOPE_CLASSES = ["venezuela-mainland", "venezuela-offshore", "neighbour", "outside"];
const PROVENANCE_KINDS = ["measured", "source", "model"];

/** Origin rules, node-transport.md section 6: the retention bound for a
 * backfilled window, and the skew bound that makes a live frame malformed. */
export const P2P_MAX_RECORD_AGE_MS = 86_400_000;
export const P2P_MAX_FUTURE_MS = 120_000;

function bad(reason: string): Revalidated {
  return { ok: false, reason };
}

function str(v: unknown): v is string {
  return typeof v === "string";
}

function num(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function bool(v: unknown): v is boolean {
  return typeof v === "boolean";
}

/** ISO 8601 UTC only -- "the only timestamp format the NET speaks" (O3). */
function isoMs(v: unknown): number | null {
  if (!str(v) || !ISO_UTC.test(v)) return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : null;
}

/** Exact keys: every required one present, nothing outside required+optional.
 * additionalProperties:false is load-bearing -- it is what stops a frame
 * smuggling a field the NET does not understand into a structure the NET does
 * act on. */
function keys(o: Record<string, unknown>, required: string[], optional: string[]): string | null {
  for (const k of required) if (!(k in o)) return `missing ${k}`;
  for (const k of Object.keys(o)) if (!required.includes(k) && !optional.includes(k)) return `unknown property ${k}`;
  return null;
}

/** The provenance stamp, verbatim rules from schemas/provenance.schema.json:
 * a model stamp must state model_ref and calibrated; a source or measured
 * stamp must state source_ref. */
function provenance(v: unknown): string | null {
  if (!isObj(v)) return "not an object";
  const err = keys(v, ["kind"], ["source_ref", "model_ref", "calibrated", "age_ms"]);
  if (err) return err;
  if (!str(v.kind) || !PROVENANCE_KINDS.includes(v.kind)) return "kind is not a provenance kind";
  if (v.kind === "model" && (!str(v.model_ref) || !bool(v.calibrated))) return "a model stamp must state model_ref and calibrated";
  if ((v.kind === "source" || v.kind === "measured") && !str(v.source_ref)) return "a source/measured stamp must state source_ref";
  if ("age_ms" in v && (!num(v.age_ms) || v.age_ms < 0 || !Number.isInteger(v.age_ms))) return "age_ms must be a non-negative integer";
  return null;
}

export function revalidateRecord(value: unknown, now = Date.now()): Revalidated {
  if (!isObj(value)) return bad("record is not an object");
  let err = keys(
    value,
    ["schema_version", "record_id", "kind", "status", "event", "sources", "issued_at_utc"],
    ["correlation", "derived"],
  );
  if (err) return bad(err);
  if (value.schema_version !== 3) return bad("schema_version is not 3");
  if (!str(value.record_id) || !UUID.test(value.record_id)) return bad("record_id is not a uuid");
  if (!str(value.kind) || !KINDS.includes(value.kind)) return bad("kind is not a record kind");
  if (!str(value.status) || !STATUSES.includes(value.status)) return bad("status is not a record status");

  const ev = value.event;
  if (!isObj(ev)) return bad("event is not an object");
  err = keys(ev, ["origin_time_utc", "location", "magnitude"], ["place"]);
  if (err) return bad(`event: ${err}`);
  const originMs = isoMs(ev.origin_time_utc);
  if (originMs === null) return bad("event.origin_time_utc is not ISO 8601 UTC");
  if (now - originMs > P2P_MAX_RECORD_AGE_MS) return bad("event.origin_time_utc is older than the 24 h retention bound");

  const loc = ev.location;
  if (!isObj(loc)) return bad("event.location is not an object");
  err = keys(loc, ["latitude", "longitude", "depth_km"], ["epicentre_uncertainty_km", "depth_constrained"]);
  if (err) return bad(`event.location: ${err}`);
  if (!num(loc.latitude) || loc.latitude < -90 || loc.latitude > 90) return bad("event.location.latitude out of range");
  if (!num(loc.longitude) || loc.longitude < -180 || loc.longitude > 180) return bad("event.location.longitude out of range");
  if (!num(loc.depth_km) || loc.depth_km < 0 || loc.depth_km > 800) return bad("event.location.depth_km out of range");
  if ("epicentre_uncertainty_km" in loc && (!num(loc.epicentre_uncertainty_km) || (loc.epicentre_uncertainty_km as number) <= 0)) {
    return bad("event.location.epicentre_uncertainty_km must be a positive number");
  }
  if ("depth_constrained" in loc && !bool(loc.depth_constrained)) return bad("event.location.depth_constrained is not a boolean");

  const mag = ev.magnitude;
  if (!isObj(mag)) return bad("event.magnitude is not an object");
  err = keys(mag, ["value", "type", "uncalibrated", "provenance"], ["raw"]);
  if (err) return bad(`event.magnitude: ${err}`);
  if (!num(mag.value) || mag.value < -2 || mag.value > 12) return bad("event.magnitude.value out of range");
  if (!str(mag.type) || !mag.type) return bad("event.magnitude.type is empty");
  if (!bool(mag.uncalibrated)) return bad("event.magnitude.uncalibrated is not a boolean");
  const perr = provenance(mag.provenance);
  if (perr) return bad(`event.magnitude.provenance: ${perr}`);
  if ("raw" in mag) {
    if (!Array.isArray(mag.raw)) return bad("event.magnitude.raw is not an array");
    for (const r of mag.raw) {
      if (!isObj(r)) return bad("event.magnitude.raw entry is not an object");
      err = keys(r, ["source_id", "value", "type"], []);
      if (err) return bad(`event.magnitude.raw: ${err}`);
      if (!str(r.source_id) || !num(r.value) || !str(r.type)) return bad("event.magnitude.raw entry has a bad field type");
    }
  }

  if ("place" in ev) {
    const p = ev.place;
    if (!isObj(p)) return bad("event.place is not an object");
    err = keys(p, [], ["raw", "scope_class", "state_code", "state_name_es", "nearest_state_km"]);
    if (err) return bad(`event.place: ${err}`);
    if ("raw" in p && !str(p.raw)) return bad("event.place.raw is not a string");
    if ("scope_class" in p && (!str(p.scope_class) || !SCOPE_CLASSES.includes(p.scope_class))) return bad("event.place.scope_class is not a scope class");
    if ("state_code" in p && p.state_code !== null && !str(p.state_code)) return bad("event.place.state_code is not a string or null");
    if ("state_name_es" in p && p.state_name_es !== null && !str(p.state_name_es)) return bad("event.place.state_name_es is not a string or null");
    if ("nearest_state_km" in p && p.nearest_state_km !== null && !num(p.nearest_state_km)) return bad("event.place.nearest_state_km is not a number or null");
  }

  if (!Array.isArray(value.sources) || value.sources.length < 1) return bad("sources is empty");
  for (const s of value.sources) {
    if (!isObj(s)) return bad("source is not an object");
    err = keys(s, ["source_id", "source_event_id", "retrieved_at_utc", "freshness"], ["role"]);
    if (err) return bad(`source: ${err}`);
    if (!str(s.source_id) || !s.source_id) return bad("source.source_id is empty");
    if (!str(s.source_event_id) || !s.source_event_id) return bad("source.source_event_id is empty");
    if (isoMs(s.retrieved_at_utc) === null) return bad("source.retrieved_at_utc is not ISO 8601 UTC");
    if (!str(s.freshness) || !FRESHNESS.includes(s.freshness)) return bad("source.freshness is not a datum freshness");
    if ("role" in s && (!str(s.role) || !ROLES.includes(s.role))) return bad("source.role is not a source role");
  }

  if ("correlation" in value) {
    const c = value.correlation;
    if (!isObj(c)) return bad("correlation is not an object");
    err = keys(c, [], ["method", "time_spread_s", "notes"]);
    if (err) return bad(`correlation: ${err}`);
    if ("method" in c && !str(c.method)) return bad("correlation.method is not a string");
    if ("time_spread_s" in c && (!num(c.time_spread_s) || (c.time_spread_s as number) < 0)) return bad("correlation.time_spread_s must be a non-negative number");
    if ("notes" in c && !str(c.notes)) return bad("correlation.notes is not a string");
  }

  // The one free-form section of the record (schema additionalProperties:true)
  // -- but still an object, never a scalar or an array at the top level.
  if ("derived" in value && !isObj(value.derived)) return bad("derived is not an object");

  const issuedMs = isoMs(value.issued_at_utc);
  if (issuedMs === null) return bad("issued_at_utc is not ISO 8601 UTC");
  if (issuedMs - now > P2P_MAX_FUTURE_MS) return bad("issued_at_utc is more than 120 s in the future");

  return { ok: true, record: value as unknown as AlertRecord };
}

/** Envelope-level checks (section 2): the bookkeeping around the record, all
 * of it structural. The hash is checked against content by the relay (it must
 * recompute it anyway); here it only has to be shaped like a sha256 hex. */
export function checkEnvelopeShape(value: unknown): { ok: true; value: P2PEnvelope } | { ok: false; reason: string } {
  if (!isObj(value)) return { ok: false, reason: "envelope is not an object" };
  const err = keys(value, ["v", "origin", "seq", "ttl", "sent_at_utc", "hash", "record"], []);
  if (err) return { ok: false, reason: `envelope: ${err}` };
  if (value.v !== 1) return { ok: false, reason: "envelope.v is not 1" };
  if (!str(value.origin) || !value.origin) return { ok: false, reason: "envelope.origin is empty" };
  if (!num(value.seq) || !Number.isSafeInteger(value.seq) || value.seq < 1) return { ok: false, reason: "envelope.seq is not a positive integer" };
  if (!num(value.ttl) || !Number.isInteger(value.ttl) || value.ttl < 1 || value.ttl > 255) return { ok: false, reason: "envelope.ttl is not an integer in 1..255" };
  if (isoMs(value.sent_at_utc) === null) return { ok: false, reason: "envelope.sent_at_utc is not ISO 8601 UTC" };
  if (!str(value.hash) || !SHA256_HEX.test(value.hash)) return { ok: false, reason: "envelope.hash is not a sha256 hex digest" };
  return { ok: true, value: value as unknown as P2PEnvelope };
}
