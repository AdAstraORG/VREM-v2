/** The decision engine — docs/chat-bot.md §2–§7.
 *
 * Pure orchestration over the contract's gates: dedupe first, then the
 * per-community gates (thresholds, minimum interval, quiet hours), then the
 * narrow Sender. The engine never learns that Discord exists (§8), and no
 * test needs a network.
 *
 * Dedupe state is PER COMMUNITY, because the gates are: a record that was
 * below community A's threshold but above B's must be able to post to B and
 * stay unseen for A. Exactly-once per (record id, status) per community:
 * `alert` frames introduce a record and may post; `record` frames only carry
 * changes for records that were already introduced to that community.
 * A gated-out alert is NOT marked seen — a later, stronger revision arrives
 * as a fresh pair and posts as a full alert, exactly as §6 requires.
 * Snapshot frames seed the sets and never post — a restart must not re-cry
 * wolf (health-model.md rule 6, client side).
 */

import type { AlertRecord, StreamEvent } from "../../net/src/types.ts";
import { DedupeSet, type SeenRecord } from "./dedupe.ts";
import { formatAlert, formatCancellation, formatRevision, formatStatus, predict } from "./format.ts";
import { quietActive } from "./quiet.ts";
import type { BotConfig, Community, Sender } from "./types.ts";

export interface EngineDeps {
  senderFor(community: Community): Sender;
  now(): number;
  log(line: string): void;
}

const SEEN_CAPACITY = 1024;

export class BotEngine {
  private seenByCommunity = new Map<string, DedupeSet>();
  private lastAlertPostAt = new Map<string, number>();

  constructor(
    private cfg: BotConfig,
    private deps: EngineDeps,
  ) {}

  async handle(evt: StreamEvent): Promise<void> {
    if (evt.type === "health") return; // liveness only; the transport owns stalls
    const record = evt.data as AlertRecord | undefined;
    if (!record || typeof record !== "object" || !("event" in record)) return;
    if (record.kind !== "authoritative-event") {
      // docs/chat-bot.md §11: community-detection and felt-report records are
      // logged and ignored in this version, not silently reformatted.
      this.deps.log(`ignoring record kind "${record.kind}" (${record.record_id})`);
      return;
    }

    for (const community of this.cfg.communities) {
      if (!community.enabled) continue;
      const seen = this.seenOf(community.id);

      if ((evt.meta as { snapshot?: boolean } | undefined)?.snapshot === true) {
        seen.see(record.record_id, shapeOf(record));
        continue;
      }

      const prior = seen.peek(record.record_id);
      if (evt.type === "alert") {
        if (prior && prior.status === record.status) continue; // redelivery
        if (!prior) {
          if (await this.deliverAlert(community, record)) seen.see(record.record_id, shapeOf(record));
        } else {
          seen.see(record.record_id, shapeOf(record));
          await this.deliverUpdate(community, record, prior);
        }
        continue;
      }
      // evt.type === "record": only changes to records this community already
      // holds reach it — the alert frame owns first contact.
      if (!prior || prior.status === record.status) continue;
      seen.see(record.record_id, shapeOf(record));
      await this.deliverUpdate(community, record, prior);
    }
  }

  /** One status line per community per real outage, on reconnect (§7).
   * Quiet hours suppress it like any status line; it is never repeated. */
  async notifyRecovery(outageMs: number): Promise<void> {
    const now = this.deps.now();
    for (const community of this.cfg.communities) {
      if (!community.enabled) continue;
      if (quietActive(community, now)) {
        this.deps.log(
          `[${community.id}] reconnect status suppressed by quiet hours (outage ${Math.round(outageMs / 1000)} s)`,
        );
        continue;
      }
      await this.deps
        .senderFor(community)
        .send({ kind: "status", community_id: community.id, text: formatStatus(outageMs, community) });
    }
  }

  private seenOf(communityId: string): DedupeSet {
    let seen = this.seenByCommunity.get(communityId);
    if (!seen) {
      seen = new DedupeSet(SEEN_CAPACITY);
      this.seenByCommunity.set(communityId, seen);
    }
    return seen;
  }

  /** Runs the §6 gates and posts. Returns true when this community actually
   * sent — only then is the record marked seen. */
  private async deliverAlert(community: Community, record: AlertRecord): Promise<boolean> {
    const now = this.deps.now();
    const mag = record.event.magnitude.value;
    if (record.status === "cancelled") {
      // First sight of a record that is already withdrawn: it was never
      // announced here, so announcing its cancellation is noise.
      this.deps.log(`[${community.id}] record ${record.record_id} arrived cancelled; nothing was announced, skipping`);
      return false;
    }
    if (!Number.isFinite(mag) || mag < community.thresholds.min_magnitude_post) {
      this.deps.log(
        `[${community.id}] below min_magnitude_post (M ${mag} < ${community.thresholds.min_magnitude_post}): ${record.record_id}`,
      );
      return false;
    }
    const pred = predict(record, community, now);
    const minMmi = community.thresholds.min_predicted_mmi_post;
    if (minMmi > 0 && pred.mmi < minMmi) {
      this.deps.log(
        `[${community.id}] below min_predicted_mmi_post (MMI ${pred.mmi} < ${minMmi}): ${record.record_id}`,
      );
      return false;
    }
    const last = this.lastAlertPostAt.get(community.id);
    if (last !== undefined && now - last < community.thresholds.min_interval_s * 1000) {
      this.deps.log(
        `[${community.id}] min_interval_s throttle (${Math.round((now - last) / 1000)} s < ${community.thresholds.min_interval_s} s): ${record.record_id}`,
      );
      return false;
    }
    if (quietActive(community, now) && mag < community.quiet_hours.quiet_override_magnitude) {
      this.deps.log(
        `[${community.id}] quiet hours suppress M ${mag} (< override ${community.quiet_hours.quiet_override_magnitude}): ${record.record_id}`,
      );
      return false;
    }
    await this.deps
      .senderFor(community)
      .send({ kind: "alert", community_id: community.id, text: formatAlert(record, community, now, pred) });
    this.lastAlertPostAt.set(community.id, now);
    this.deps.log(`[${community.id}] alert posted: ${record.record_id} (M ${mag}, prediction ${pred.source})`);
    return true;
  }

  /** Revisions and cancellations bypass thresholds, the minimum interval and
   * quiet hours: correcting the public record is never throttled (§6). */
  private async deliverUpdate(community: Community, record: AlertRecord, prior: SeenRecord): Promise<void> {
    if (record.status === "cancelled") {
      await this.deps.senderFor(community).send({
        kind: "cancellation",
        community_id: community.id,
        text: formatCancellation(record, community, prior),
      });
      this.deps.log(`[${community.id}] cancellation posted: ${record.record_id}`);
      return;
    }
    const pred = predict(record, community, this.deps.now());
    await this.deps.senderFor(community).send({
      kind: "revision",
      community_id: community.id,
      text: formatRevision(record, community, prior, pred),
    });
    this.deps.log(`[${community.id}] revision posted: ${record.record_id} (${prior.status} -> ${record.status})`);
  }
}

function shapeOf(record: AlertRecord): SeenRecord {
  return {
    status: record.status,
    magnitude: record.event.magnitude.value,
    depth_km: record.event.location.depth_km,
  };
}