/** Per-source health — decision O2's state machine, server-side.
 *
 *   connecting ── first success ──▶ live ── datum older than stale_after_s ──▶ stale
 *                                    ▲                                        │
 *                                    └──────── fresh datum arrives ───────────┘
 *                                                                             ▼
 *                        datum older than offline_after_s, or failures lasting
 *                        longer than offline_after_s ──▶ offline
 *
 * Thresholds come from the source descriptor, never from here. Every
 * transition is logged with a timestamp — Phase 4's audit trail starts here.
 * Legacy patterns honoured: health is judged on data received, never on
 * connections made; a clean answer with no new data is not a failure. */

import { iso, type DatumFreshness, type HealthState, type SourceRole } from "./types.ts";

export class SourceHealth {
  readonly source_id: string;
  private stale_after_ms: number;
  private offline_after_ms: number;

  private state: HealthState = "connecting";
  private newestDatumAt = 0;
  private lastSuccessAt = 0;
  private consecutiveFailures = 0;
  private latency: { transit_ms: number; hold_ms: number; sample_age_ms: number | null } | undefined;

  constructor(source_id: string, stale_after_s: number, offline_after_s: number) {
    this.source_id = source_id;
    this.stale_after_ms = stale_after_s * 1000;
    this.offline_after_ms = offline_after_s * 1000;
  }

  /** A poll cycle completed: the source answered and we hold its newest datum
   * time (epoch ms; 0 when the answer carried no data — e.g. a 304). */
  onPollSuccess(now: number, newestDatumAt: number, latency?: { transit_ms: number; hold_ms: number; sample_age_ms: number | null }): void {
    this.consecutiveFailures = 0;
    this.lastSuccessAt = now;
    if (latency) this.latency = latency;
    // 0 means "the poll answered but carried no datum" — never overwrite.
    // An explicitly implied time (the prober's bracketing) registers even when
    // it is older than anything seen before: that is the point.
    if (newestDatumAt !== 0 && (this.newestDatumAt === 0 || newestDatumAt > this.newestDatumAt))
      this.newestDatumAt = newestDatumAt;
    const next = this.classify(now);
    this.transition(next, now);
  }

  /** The poll itself failed — the source did not answer. */
  onPollFailure(now: number, reason: string): void {
    this.consecutiveFailures += 1;
    const failedForMs = now - Math.max(this.lastSuccessAt, 0);
    const next =
      this.state === "connecting" || failedForMs > this.offline_after_ms
        ? "offline"
        : this.state;
    console.error(`${iso(new Date(now))} [${this.source_id}] poll failed (${reason}); failures=${this.consecutiveFailures}`);
    this.transition(next, now);
  }

  /** Re-evaluate purely from the clock — a source can go stale without any
   * poll failing. Called once per cycle regardless of poll outcome. */
  tick(now: number): void {
    if (this.state !== "connecting") this.transition(this.classify(now), now);
  }

  private classify(now: number): HealthState {
    if (this.newestDatumAt === 0) {
      // Nothing yet, but the source may still be answering (304s, empty feeds).
      return this.lastSuccessAt > 0 ? "stale" : "connecting";
    }
    const age = now - this.newestDatumAt;
    if (age <= this.stale_after_ms) return "live";
    if (age <= this.offline_after_ms) return "stale";
    return "offline";
  }

  private transition(next: HealthState, now: number): void {
    if (next === this.state) return;
    console.log(`${iso(new Date(now))} [${this.source_id}] health: ${this.state} -> ${next}`);
    this.state = next;
  }

  /** The freshness a datum taken now would carry. `connecting` is not
   * exportable — a datum cannot exist before the first successful poll. */
  freshnessForRecord(now: number): DatumFreshness {
    const s = this.state === "connecting" ? "stale" : this.state;
    return s as DatumFreshness;
  }

  get current(): HealthState {
    return this.state;
  }

  view(now: number, name: string, role: SourceRole, enabled: boolean) {
    return {
      source_id: this.source_id,
      name,
      role,
      enabled,
      state: this.state,
      newest_datum_age_s: this.newestDatumAt ? Math.round((now - this.newestDatumAt) / 1000) : null,
      consecutive_failures: this.consecutiveFailures,
      last_success_at_utc: this.lastSuccessAt ? iso(new Date(this.lastSuccessAt)) : null,
      latency: this.latency,
    };
  }
}
