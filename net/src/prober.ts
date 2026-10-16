/** Waveform prober — the health half of waveform sources (decision O2).
 *
 * Phase 1 does not ingest waveforms (that is Phase 2's SeedLink/slagg
 * sidecar, decision D4). But a source whose health is a guess is not health.
 * The prober asks the source's HTTP dataselect endpoint two bracketing
 * questions per cycle:
 *
 *   tail — [now-120 s, now]:           any bytes → the source is real-time
 *                                      capable right now → live
 *   lag  — [now-latency-10 min, now-latency-5 min]: data there but not in
 *                                      the tail → flowing but lagging → stale
 *                                      (AM.R1818's honest state)
 *   neither — we looked as far back as the offline threshold implies and
 *                                      found nothing → offline
 *
 * The prober never produces records. verify-role sources cannot ground an
 * alert even when their tail is live — the trigger policy (mayTrigger) is the
 * only gate, and it reads roles from the registry. */

import { iso, type SourceDescriptor } from "./types.ts";
import type { SourceHealth } from "./health.ts";

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

/** The source's primary HTTP dataselect endpoint, or null when it has none
 * (FUNVISIS today). Shared with the corroborator so both callers resolve the
 * endpoint by the same rule. */
export function dataselectEndpoint(source: SourceDescriptor): string | null {
  const eps = source.endpoints.filter((e) => e.purpose === "waveform" && e.url.startsWith("http"));
  return (eps.find((e) => e.tier === "primary") ?? eps[0])?.url ?? null;
}

/** Fill a dataselect URL's probe tokens from ABSOLUTE times.
 *
 * Factored out of the prober so the corroborator (N11) can ask the reference
 * the SAME question the prober asks — "were there bytes in this bracket?" — and
 * an availability answer cannot drift between two callers wearing one name.
 * `windowStartMs` defaults to `fromMs`; the health prober passes its own
 * 10-minute anchor to keep its brackets byte-identical to before. */
export function fillDataselectUrl(url: string, fromMs: number, toMs: number, windowStartMs = fromMs): string {
  const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "");
  return url
    .replace("{probe_start_iso}", iso(fromMs))
    .replace("{probe_end_iso}", iso(toMs))
    .replace("{window_start_iso}", iso(windowStartMs));
}

/** One dataselect bracket query in ABSOLUTE time — the shared primitive.
 * Returns the byte count for a 200, and 0 for 204/404 (no data in the window is
 * a measurement, not a failure). Byte count tracks SAMPLE COUNT, not amplitude
 * (probes/r1818-dataselect-probe.json), so this answers availability and never
 * energy — which is exactly why the corroborator's energy axis is a port. */
export async function dataselectBytes(
  source: SourceDescriptor,
  fromMs: number,
  toMs: number,
  fetchImpl: FetchLike = fetch,
): Promise<number> {
  const url = dataselectEndpoint(source);
  if (!url) return 0;
  const res = await fetchImpl(fillDataselectUrl(url, fromMs, toMs), {
    signal: AbortSignal.timeout((source.poll.timeout_s ?? 30) * 1000),
  });
  if (res.status === 200) return (await res.arrayBuffer()).byteLength;
  return 0;
}

export class WaveformProber {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private stopped = false;
  private failures = 0;
  private readonly fetchImpl: FetchLike;

  constructor(
    readonly source: SourceDescriptor,
    private health: SourceHealth,
    fetchImpl: FetchLike = fetch,
  ) {
    this.fetchImpl = fetchImpl;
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
    this.timer = setTimeout(() => void this.cycle(Date.now()), delayMs);
  }

  async cycle(now = Date.now()): Promise<void> {
    try {
      await this.probeOnce(now);
      this.schedule(now, this.source.poll.interval_s * 1000);
    } catch (err) {
      this.failures += 1;
      const backoff = Math.min(
        this.source.poll.interval_s * 1000 * 2 ** Math.min(this.failures, 6),
        (this.source.poll.backoff_max_s ?? 900) * 1000,
      );
      this.health.onPollFailure(now, String(err));
      this.schedule(now, backoff);
    }
  }

  private httpDataselectUrl(): string | null {
    return dataselectEndpoint(this.source);
  }

  private async probeWindow(url: string, now: number, startAgeS: number, endAgeS: number): Promise<number> {
    // The prober fills its OWN tokens — substituteTemplates' probe defaults
    // (120s/0s) would silently turn every bracket into a tail probe.
    const filled = fillDataselectUrl(url, now - startAgeS * 1000, now - endAgeS * 1000, now - 600_000);
    const res = await this.fetchImpl(filled, {
      signal: AbortSignal.timeout((this.source.poll.timeout_s ?? 30) * 1000),
    });
    if (res.status === 200) return (await res.arrayBuffer()).byteLength;
    return 0; // 204/404: no data in the window — a measurement, not a failure
  }

  private async probeOnce(now: number): Promise<void> {
    const url = this.httpDataselectUrl();
    if (!url) {
      // Placeholder without endpoints (FUNVISIS): nothing to probe, honestly.
      this.health.onPollSuccess(now, 0);
      return;
    }
    const t0 = now;
    const wallStart = Date.now();
    const tailBytes = await this.probeWindow(url, now, 120, 0);
    let impliedNewest = tailBytes > 0 ? now : 0;

    if (tailBytes === 0) {
      // Publication is bursty at ~1 h latencies. Ask three lag brackets,
      // newest first, and stop at the first that answers: one burst gap must
      // not read as a dead source.
      for (let i = 0; i < 3 && impliedNewest === 0; i++) {
        const lo = this.source.expected_latency_s + 300 + i * 1500;
        const hi = lo + 1500;
        const bytes = await this.probeWindow(url, now, hi, lo);
        if (bytes > 0) impliedNewest = now - hi * 1000;
      }
    }
    if (impliedNewest === 0) {
      // Neither window answered: at least as old as the offline threshold
      // plus a margin — the honest reading of "we looked and found nothing"
      // (IU.SDV's days-long quiet reads exactly this way).
      impliedNewest = now - (this.source.freshness.offline_after_s + 600) * 1000;
    }
    // Wall clock + the caller's clock, reconciled: tests drive a synthetic
    // `now`, and only the real elapsed time rides on top of it instead of
    // mixing two epochs.
    const done = now + (Date.now() - wallStart);
    this.health.onPollSuccess(done, impliedNewest, {
      transit_ms: done - t0,
      hold_ms: 0,
      sample_age_ms: done - impliedNewest,
    });
    this.failures = 0;
  }
}
