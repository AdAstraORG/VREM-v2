/** Publisher endpoint health — the O2 state machine, publishing side.
 *
 *   connecting ── first accepted publish ──▶ live
 *        │                                     ▲
 *        │ first failure                       │ any accepted publish
 *        ▼                                     │
 *     offline ◀── offline_after_failures ──────┘
 *                consecutive failures
 *
 * Thresholds come from config/push.json (`health.offline_after_failures`),
 * never from here. Every transition is logged with a timestamp (O2 rule 7 —
 * the Phase 4 audit trail starts here).
 *
 * Two deliberate divergences from source health, stated (docs/push.md §7):
 *
 * - There is no `stale`. Staleness is a property of DATA; a publisher holds
 *   none. Connecting → live → offline is the whole machine.
 * - Silence never degrades a publisher. No alerts is normal operation, so
 *   the clean-idle rule (health-model.md rule 1) is the whole story here,
 *   not the exception — there is no tick, because there is nothing a quiet
 *   publisher could go stale AT.
 *
 * A delivery means the endpoint ACCEPTED the publish (2xx, `id` recorded
 * when the JSON response carried one). It honestly proves server
 * acceptance, not handset delivery — the app wave owns that question.
 */

import { iso } from "../src/types.ts";

export type PublisherState = "connecting" | "live" | "offline";

export interface EndpointHealthView {
  url: string;
  tier: "primary" | "fallback";
  enabled: boolean;
  state: PublisherState;
  consecutive_failures: number;
  delivered: number;
  failed: number;
  last_success_at_utc: string | null;
  last_delivery_id: string | null;
}

export class PublisherHealth {
  private state: PublisherState = "connecting";
  private consecutiveFailures = 0;
  private delivered = 0;
  private failed = 0;
  private lastSuccessAt = 0;
  private lastDeliveryId: string | null = null;

  constructor(
    readonly url: string,
    readonly tier: "primary" | "fallback",
    private readonly offlineAfterFailures: number,
  ) {}

  /** The endpoint accepted a publish. `id` is ntfy's message id when the
   * response carried one. */
  onDelivery(id: string | null, now: number): void {
    this.delivered += 1;
    this.consecutiveFailures = 0;
    this.lastSuccessAt = now;
    if (id) this.lastDeliveryId = id;
    this.transition("live", now, "publish accepted");
  }

  /** The endpoint refused, errored, or timed out. */
  onFailure(now: number, reason: string): void {
    this.failed += 1;
    this.consecutiveFailures += 1;
    // A publisher that has never delivered is offline from its first
    // failure: there is no `live` streak to protect.
    if (this.state === "connecting" || this.consecutiveFailures >= this.offlineAfterFailures) {
      this.transition("offline", now, reason);
    }
  }

  view(enabled: boolean): EndpointHealthView {
    return {
      url: this.url,
      tier: this.tier,
      enabled,
      state: this.state,
      consecutive_failures: this.consecutiveFailures,
      delivered: this.delivered,
      failed: this.failed,
      last_success_at_utc: this.lastSuccessAt ? iso(new Date(this.lastSuccessAt)) : null,
      last_delivery_id: this.lastDeliveryId,
    };
  }

  get current(): PublisherState {
    return this.state;
  }

  private transition(next: PublisherState, now: number, detail: string): void {
    if (next === this.state) return;
    console.log(
      `${iso(new Date(now))} [push] endpoint ${this.url} (${this.tier}) health: ${this.state} -> ${next} (${detail})`,
    );
    this.state = next;
  }
}
