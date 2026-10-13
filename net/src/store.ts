/** The record store + cross-author dedup.
 *
 * Two distinct cases, both inherited from the legacy server.cjs pattern
 * (docs/legacy-plan.md LP-patterns) with thresholds now DATA
 * (data/region/venezuela.json -> correlation):
 *
 * 1. SAME source re-publishing an event id  -> UPDATE: replace the record,
 *    keep its record_id, let status carry the change (provisional -> confirmed,
 *    or cancelled). Agencies revise; the record must say so.
 * 2. A DIFFERENT source reporting the same quake within the correlation
 *    window (origin time, epicentre, magnitude) -> MERGE: one record, more
 *    sources[]. The anchor's published magnitude stays; the newcomer's value
 *    is kept verbatim in magnitude.raw[]. The same quake must never alert
 *    twice.
 *
 * The restart freshness guard: after a NET restart, the feed replays its
 * window; old events are ingested as records but flagged age-suppressed so
 * they never re-enter the alert stream. A reboot must not re-cry wolf. */

import type { AlertRecord, RegionConfig } from "./types.ts";

export interface IngestOutcome {
  action: "inserted" | "updated" | "merged" | "unchanged";
  record: AlertRecord;
  /** True when the record was first seen here but is older than the restart
   * guard — ride the stream as history, never as a fresh alert. */
  ageSuppressed: boolean;
}

const ROLE_PRIORITY: Record<string, number> = { anchor: 0, confirm: 1, verify: 2, placeholder: 3 };

export class RecordStore {
  private byId = new Map<string, AlertRecord>();
  /** (source_id, source_event_id) -> record_id, for the UPDATE path. */
  private bySourceEvent = new Map<string, string>();
  readonly bootedAt = Date.now();

  constructor(private region: RegionConfig) {}

  all(): AlertRecord[] {
    return [...this.byId.values()].sort(
      (a, b) => Date.parse(b.event.origin_time_utc) - Date.parse(a.event.origin_time_utc),
    );
  }

  get(record_id: string): AlertRecord | undefined {
    return this.byId.get(record_id);
  }

  ingest(record: AlertRecord, now = Date.now()): IngestOutcome {
    const existingId = this.bySourceEvent.get(key(record.sources[0].source_id, record.sources[0].source_event_id));
    if (existingId) {
      const existing = this.byId.get(existingId)!;
      const merged = this.applyUpdate(existing, record);
      const changed = JSON.stringify(existing) !== JSON.stringify(merged);
      this.byId.set(existingId, merged);
      return { action: changed ? "updated" : "unchanged", record: merged, ageSuppressed: this.isAgeSuppressed(merged, now) };
    }

    const correlated = this.findCorrelation(record);
    if (correlated) {
      const merged = this.applyMerge(correlated, record);
      this.byId.set(merged.record_id, merged);
      for (const s of merged.sources) this.bySourceEvent.set(key(s.source_id, s.source_event_id), merged.record_id);
      return { action: "merged", record: merged, ageSuppressed: this.isAgeSuppressed(correlated, now) };
    }

    this.byId.set(record.record_id, record);
    for (const s of record.sources) this.bySourceEvent.set(key(s.source_id, s.source_event_id), record.record_id);
    return { action: "inserted", record, ageSuppressed: this.isAgeSuppressed(record, now) };
  }

  private applyUpdate(existing: AlertRecord, update: AlertRecord): AlertRecord {
    // The newcomer carries the freshest data; keep the original record_id.
    const merged: AlertRecord = { ...update, record_id: existing.record_id, sources: update.sources };
    const knownRaw = new Map(merged.event.magnitude.raw?.map((r) => [r.source_id, r]));
    for (const r of existing.event.magnitude.raw ?? []) {
      if (!knownRaw.has(r.source_id)) merged.event.magnitude.raw?.push(r);
    }
    if (existing.status === "cancelled") {
      // A cancellation is not walked back by a later automatic republication.
      merged.status = "cancelled";
    }
    return merged;
  }

  private applyMerge(anchor: AlertRecord, newcomer: AlertRecord): AlertRecord {
    const merged: AlertRecord = structuredClone(anchor);
    merged.sources.push(...newcomer.sources);
    merged.event.magnitude.raw = merged.event.magnitude.raw ?? [];
    merged.event.magnitude.raw.push(...(newcomer.event.magnitude.raw ?? []));

    // Publish the best-precedence magnitude among what we now hold.
    const best = [...merged.event.magnitude.raw].sort(
      (a, b) => rank(a) - rank(b) || roleRank(a.source_id, merged) - roleRank(b.source_id, merged),
    )[0];
    if (best) {
      merged.event.magnitude.value = best.value;
      merged.event.magnitude.type = best.type;
    }
    if (newcomer.status === "cancelled") merged.status = "cancelled";
    merged.correlation = {
      method: "origin-time window + epicentre radius + magnitude band (region.json:correlation)",
      time_spread_s:
        Math.round(
          Math.abs(Date.parse(newcomer.event.origin_time_utc) - Date.parse(anchor.event.origin_time_utc)) / 100,
        ) / 10,
      notes: `${merged.sources.length} sources correlated`,
    };
    return merged;
  }

  private findCorrelation(record: AlertRecord): AlertRecord | null {
    const c = this.region.correlation;
    const t = Date.parse(record.event.origin_time_utc);
    for (const candidate of this.byId.values()) {
      const ct = Date.parse(candidate.event.origin_time_utc);
      if (Math.abs(ct - t) > c.origin_time_window_s * 1000) continue;
      const dLat = candidate.event.location.latitude - record.event.location.latitude;
      const dLon = candidate.event.location.longitude - record.event.location.longitude;
      if (Math.hypot(dLat, dLon) > c.epicentre_delta_deg) continue;
      if (Math.abs(candidate.event.magnitude.value - record.event.magnitude.value) > c.magnitude_delta) continue;
      return candidate;
    }
    return null;
  }

  private isAgeSuppressed(record: AlertRecord, now: number): boolean {
    const ageS = (now - Date.parse(record.event.origin_time_utc)) / 1000;
    return ageS > this.region.correlation.restart_freshness_guard_s;
  }
}

function key(sourceId: string, eventId: string): string {
  return `${source_id_key(sourceId)}\u0000${eventId}`;
}
function source_id_key(s: string): string {
  return s;
}
function rank(r: { type: string }): number {
  const order = ["mww", "mwc", "mwb", "mwr", "m", "ms", "mb", "ml", "md"];
  const i = order.indexOf(r.type.toLowerCase());
  return i === -1 ? order.length : i;
}
function roleRank(sourceId: string, record: AlertRecord): number {
  const s = record.sources.find((x) => x.source_id === sourceId);
  return ROLE_PRIORITY[s?.role ?? "placeholder"] ?? 9;
}
