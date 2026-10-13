/** One poller per upstream — never one per client (decision D1).
 *
 * Validator revalidation (decision D1, the companion posture): ETag when the
 * upstream offers one, Last-Modified/If-Modified-Since when it does not
 * (verified live: USGS all_hour sends Last-Modified, no ETag). A 304 costs
 * them nothing and costs us no payload.
 *
 * Latency is decomposed, never averaged (legacy computeLatency pattern):
 * transit (source->NET, headers in), hold (parse + normalise), sample age
 * (the datum's own lag). "The source is slow" and "we are slow" are different
 * problems. */

import type { EventFeature } from "./types.ts";
import { normaliseFeature, type NormaliseContext } from "./normalise.ts";
import { iso, type SourceDescriptor } from "./types.ts";
import type { SourceHealth } from "./health.ts";
import type { RecordStore } from "./store.ts";

export interface PollHandlers {
  onRecords(records: { record: import("./types.ts").AlertRecord; ageSuppressed: boolean; action: string }[]): void;
}

export class Poller {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private stopped = false;
  private etag: string | null = null;
  private lastModified: string | null = null;
  private failures = 0;
  readonly health: SourceHealth;

  constructor(
    readonly source: SourceDescriptor,
    health: SourceHealth,
    private makeContext: () => NormaliseContext,
    private store: RecordStore,
    private handlers: PollHandlers,
    private onRegionRefresh: () => Promise<void>,
  ) {
    this.health = health;
  }

  start(now = Date.now()): void {
    this.schedule(now, 0);
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
  }

  private schedule(_now: number, delayMs: number): void {
    if (this.stopped) return;
    // A fresh clock at fire time: log timestamps must reflect when work ran.
    this.timer = setTimeout(() => void this.cycle(Date.now()), delayMs);
  }

  private intervalMs(): number {
    return this.source.poll.interval_s * 1000;
  }

  private backoffCapMs(): number {
    return (this.source.poll.backoff_max_s ?? 900) * 1000;
  }

  async cycle(now = Date.now()): Promise<void> {
    try {
      await this.onRegionRefresh();
      await this.pollOnce(now);
      const next = this.intervalMs();
      this.schedule(now, next);
    } catch (err) {
      this.failures += 1;
      const backoff = Math.min(this.intervalMs() * 2 ** Math.min(this.failures, 6), this.backoffCapMs());
      this.health.onPollFailure(now, String(err));
      this.schedule(now, backoff);
    }
  }

  private async pollOnce(now: number): Promise<void> {
    const t0 = Date.now();
    const url = substituteTemplates(this.pickEndpoint(), now);
    const headers: Record<string, string> = {};
    if (this.etag) headers["If-None-Match"] = this.etag;
    if (this.lastModified) headers["If-Modified-Since"] = this.lastModified;

    const res = await fetch(url, {
      headers,
      signal: AbortSignal.timeout((this.source.poll.timeout_s ?? 30) * 1000),
    });
    const transitMs = Date.now() - t0;

    if (res.status === 304) {
      // Validator says nothing changed. The source answered; hold the line.
      this.etag = res.headers.get("etag") ?? this.etag;
      this.lastModified = res.headers.get("last-modified") ?? this.lastModified;
      this.health.onPollSuccess(Date.now(), 0, {
        transit_ms: transitMs,
        hold_ms: 0,
        sample_age_ms: null,
      });
      this.failures = 0;
      return;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    this.etag = res.headers.get("etag");
    this.lastModified = res.headers.get("last-modified");

    // 204 or an empty body: the source answered and there is nothing new in
    // the window. That is a healthy poll, not a failure (EMSC's rolling
    // window answers 204 whenever the region is quiet).
    let features: EventFeature[] = [];
    if (res.status !== 204) {
      const body = (await res.json().catch(() => ({}))) as { features?: EventFeature[] } | null;
      features = body?.features ?? [];
    }
    const ctx = this.makeContext();
    const holdStart = Date.now();
    const out: { record: import("./types.ts").AlertRecord; ageSuppressed: boolean; action: string }[] = [];
    let newestDatumAt = 0;
    for (const f of features) {
      const { record, skipped } = normaliseFeature(f, ctx);
      if (!record) continue; // outside / below threshold / not an earthquake: counted by the feed, not the NET
      const outcome = this.store.ingest(record, now);
      if (outcome.action === "unchanged") continue;
      out.push({ record: outcome.record, ageSuppressed: outcome.ageSuppressed, action: outcome.action });
      newestDatumAt = Math.max(newestDatumAt, Date.parse(record.event.origin_time_utc));
    }
    const holdMs = Date.now() - holdStart;
    const sampleAgeMs = newestDatumAt ? now - newestDatumAt : null;

    this.health.onPollSuccess(Date.now(), newestDatumAt || now, {
      transit_ms: transitMs,
      hold_ms: holdMs,
      sample_age_ms: sampleAgeMs,
    });
    this.failures = 0;
    if (out.length) this.handlers.onRecords(out);
  }

  /** Primary first, fallback when no primary endpoint exists. Failover across
   * tiers on repeated failure is health-model.md work (phase 2 of the spine);
   * v1 picks deterministically and says so. */
  private pickEndpoint(): string {
    const eps = this.source.endpoints.filter((e) => e.purpose === "events");
    return (eps.find((e) => e.tier === "primary") ?? eps[0])?.url ?? "";
  }
}

/** Data-driven URL templates — the registry, not code, decides the window
 * (decision O2: adding or retuning a source is a data edit). */
export function substituteTemplates(url: string, now: number): string {
  const isoAt = (offsetS: number) => new Date(now - offsetS * 1000).toISOString().replace(/\.\d{3}Z$/, "");
  return url
    .replace("{window_start_iso}", isoAt(600))
    .replace("{probe_start_iso}", isoAt(120))
    .replace("{probe_end_iso}", isoAt(0));
}

export { iso };
