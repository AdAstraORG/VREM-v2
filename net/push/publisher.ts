/** The push publisher — the one writer that turns gated alerts into ntfy
 * messages (docs/push.md). D1 holds on the way out too: the NET publishes,
 * phones subscribe; no client ever touches an upstream or the broker.
 *
 * Failure discipline (docs/push.md §7): `onAlert` is fire-and-forget; every
 * POST is timeout-bounded; every failure is counted and logged. A dead ntfy
 * degrades the publisher's health — never the pollers, the store, or the
 * SSE fan-out. Degraded, not dead.
 *
 * The config is data (O2): config/push.json is re-checked on every alert by
 * mtime — the same hot-reload discipline as config/sources.json, driven by
 * the events that need it rather than by a timer. A missing or unreadable
 * file means *publisher disabled*, not a boot failure.
 */

import { join } from "node:path";

import { PublisherHealth, type EndpointHealthView } from "./health.ts";
import {
  renderMessage,
  shouldPublish,
  topicsFor,
  type LedgerEntry,
  type NtfyMessage,
  type PublishKind,
  type PushConfig,
  type PushThresholds,
} from "./ntfy.ts";
import { iso, type AlertRecord } from "../src/types.ts";

const CONFIG_PATH = join(import.meta.dir, "..", "..", "config", "push.json");

/** `AbortSignal.timeout` with a fractional-seconds seam: tests prove the
 * timeout path with a 50 ms budget against a 300 ms server. */
const Timeout = {
  signal(timeoutS: number | undefined): AbortSignal {
    const s = timeoutS && timeoutS > 0 ? timeoutS : 10;
    return AbortSignal.timeout(s * 1000);
  },
};

export const DEFAULT_PUBLISHER_ID = "vrem-push";

/** The disabled shape a missing or unreadable config file produces — the
 * same move as a missing config/nodes.json meaning zero registered nodes:
 * degraded, not dead. */
export function disabledConfig(): PushConfig {
  return {
    registry_version: 1,
    publisher_id: DEFAULT_PUBLISHER_ID,
    enabled: false,
    endpoints: [],
    topics: { prefix: DEFAULT_PUBLISHER_ID, national: "national", state_prefix: "state" },
    publish: { min_interval_s: 60, strong_m: 5, max_m: 6, click_url: "", max_ledger: 500 },
    health: { offline_after_failures: 3 },
  };
}

export interface LoadedPushConfig {
  config: PushConfig;
  mtimeMs: number;
}

function normalize(cfg: PushConfig): PushConfig {
  for (const ep of cfg.endpoints ?? []) ep.url = ep.url.replace(/\/+$/, "");
  return cfg;
}

/** Load config/push.json. Absent or unreadable ⇒ disabled publisher, logged
 * once (a repeated reload attempt on a missing file stays silent — the
 * reload path returns the previous config on any error). */
export async function loadPushConfig(path = CONFIG_PATH): Promise<LoadedPushConfig> {
  try {
    const f = Bun.file(path);
    const config = normalize((await f.json()) as PushConfig);
    return { config, mtimeMs: (await f.stat()).mtimeMs };
  } catch (err) {
    console.log(`${iso(new Date())} no push registry at ${path} — phone push disabled (${err})`);
    return { config: disabledConfig(), mtimeMs: 0 };
  }
}

/** Re-read when the mtime moved. Any error keeps the previous config — a
 * half-written file must not take the publisher down. */
export async function reloadPushIfChanged(prev: LoadedPushConfig, path = CONFIG_PATH): Promise<LoadedPushConfig> {
  try {
    const mtimeMs = (await Bun.file(path).stat()).mtimeMs;
    if (mtimeMs === prev.mtimeMs) return prev;
    const next = await loadPushConfig(path);
    console.log(
      `${iso(new Date())} push config reloaded (publisher ${next.config.publisher_id}, enabled ${next.config.enabled})`,
    );
    return next;
  } catch {
    return prev;
  }
}

export interface TopicStatView {
  topic: string;
  published: number;
  suppressed: number;
  last_published_at_utc: string | null;
}

export interface PushHealthView {
  publisher_id: string;
  enabled: boolean;
  endpoints: EndpointHealthView[];
  topics: TopicStatView[];
  ledger_size: number;
}

interface TopicStat {
  published: number;
  suppressed: number;
  lastPublishedAt: number;
}

export class PushPublisher {
  private loaded: LoadedPushConfig | null;
  private readonly healths = new Map<string, PublisherHealth>();
  private readonly topicStats = new Map<string, TopicStat>();
  private readonly ledger = new Map<string, LedgerEntry>();

  /**
   * @param thresholds the region's own alert floors (min_magnitude_alert /
   *        min_magnitude_alert_neighbour) — region policy, wired in, never
   *        re-derived here (docs/push.md §4).
   * @param source a config object (tests, embedded callers) or a path to
   *        config/push.json (production default). A path is hot-reloaded on
   *        every alert; an object is used as-is.
   */
  constructor(
    private readonly thresholds: PushThresholds,
    private readonly source: PushConfig | string = CONFIG_PATH,
  ) {
    if (typeof source === "string") {
      this.loaded = null;
      void this.config(); // start the first load now, so /push/health is honest within milliseconds
    } else {
      this.loaded = { config: source, mtimeMs: 0 };
    }
  }

  /** Fire-and-forget (§7): the alert path never awaits a POST, and this
   * never throws — a push failure must degrade the publisher, never the
   * NET. */
  onAlert(record: AlertRecord): void {
    void this.deliverAlert(record).catch((err) => {
      console.error(`${iso(new Date())} [push] unexpected failure (NET unaffected): ${err}`);
    });
  }

  /** The awaitable form of onAlert — the seam tests use to be deterministic
   * about when a publish has finished (or failed) without sleeps. */
  async deliverAlert(record: AlertRecord): Promise<void> {
    const cfg = await this.config();
    if (!cfg.enabled) return;

    const kind = shouldPublish(record, this.ledger.get(record.record_id), this.thresholds);
    if (!kind) return;

    const now = Date.now();
    const minIntervalMs = Math.max(0, cfg.publish.min_interval_s) * 1000;
    const messages: NtfyMessage[] = [];
    for (const topic of topicsFor(record, cfg.topics)) {
      const msg = renderMessage(record, topic, kind, cfg, new Date(now));
      const stat = this.topicStats.get(topic) ?? { published: 0, suppressed: 0, lastPublishedAt: 0 };
      this.topicStats.set(topic, stat);
      // §6 rule 3: a topic that just carried a message suppresses
      // lower-or-equal ALERTS until the interval elapses. Two messages are
      // never suppressed: a priority-5 alert (an M6 is never silenced by an
      // M4.2 from thirty seconds ago) and a cancellation — retracting a
      // false alarm is the rarest, most important correction, and it must
      // always get through.
      if (stat.lastPublishedAt && now - stat.lastPublishedAt < minIntervalMs && msg.priority < 5 && kind !== "cancel") {
        stat.suppressed += 1;
        console.log(
          `${iso(new Date(now))} [push] topic ${topic} suppressed "${msg.title}" (min interval ${cfg.publish.min_interval_s}s)`,
        );
        continue;
      }
      messages.push(msg);
    }
    if (!messages.length) return;

    // The ledger remembers SUCCESS: a message that never left does not
    // count as pushed, so the next update or merge of the same record
    // retries it for free. No queue beyond that — a lost POST degrades to a
    // missed push for one record, never to a duplicate storm (docs/push.md §1).
    let pushed = false;
    for (const msg of messages) {
      if (await this.deliver(msg, cfg, now)) {
        pushed = true;
        const stat = this.topicStats.get(msg.topic)!;
        stat.published += 1;
        stat.lastPublishedAt = now;
      }
    }
    if (pushed) this.remember(record.record_id, kind, now, cfg.publish.max_ledger);
  }

  /** The whole picture, for GET /push/health. */
  views(now = Date.now()): PushHealthView {
    const cfg = this.loaded?.config;
    const enabled = cfg?.enabled ?? false;
    return {
      publisher_id: cfg?.publisher_id ?? DEFAULT_PUBLISHER_ID,
      enabled,
      endpoints: cfg
        ? cfg.endpoints.map((ep) => {
            const h = this.healths.get(ep.url);
            return h
              ? h.view(ep.enabled)
              : {
                  url: ep.url,
                  tier: ep.tier,
                  enabled: ep.enabled,
                  state: "connecting" as const,
                  consecutive_failures: 0,
                  delivered: 0,
                  failed: 0,
                  last_success_at_utc: null,
                  last_delivery_id: null,
                };
          })
        : [],
      topics: [...this.topicStats.entries()]
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([topic, s]) => ({
          topic,
          published: s.published,
          suppressed: s.suppressed,
          last_published_at_utc: s.lastPublishedAt ? iso(new Date(s.lastPublishedAt)) : null,
        })),
      ledger_size: this.ledger.size,
    };
  }

  // -- internals -------------------------------------------------------------

  private async config(): Promise<PushConfig> {
    if (typeof this.source !== "string") return this.source;
    if (this.loaded) this.loaded = await reloadPushIfChanged(this.loaded, this.source);
    else this.loaded = await loadPushConfig(this.source);
    return this.loaded.config;
  }

  /** One message through the endpoint tiers: primary first, then the
   * fallback if enabled. First acceptance wins; every attempt is counted on
   * the endpoint it touched. */
  private async deliver(msg: NtfyMessage, cfg: PushConfig, now: number): Promise<boolean> {
    for (const ep of cfg.endpoints) {
      if (!ep.enabled) continue;
      const h =
        this.healths.get(ep.url) ??
        new PublisherHealth(ep.url, ep.tier, Math.max(1, cfg.health.offline_after_failures));
      this.healths.set(ep.url, h);
      try {
        const headers: Record<string, string> = { "content-type": "application/json" };
        const token = (ep.token ?? "").trim();
        if (token) headers["authorization"] = `Bearer ${token}`;
        const res = await fetch(ep.url, {
          method: "POST",
          headers,
          body: JSON.stringify(msg),
          // Every POST is timeout-bounded (§7): a hung ntfy must not hang the
          // publisher.
          signal: Timeout.signal(ep.timeout_s),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const body = (await res.json().catch(() => null)) as { id?: string } | null;
        h.onDelivery(body?.id ?? null, now);
        console.log(
          `${iso(new Date(now))} [push] "${msg.title}" -> ${ep.url} ${msg.topic} (id ${body?.id ?? "n/a"}, priority ${msg.priority})`,
        );
        return true;
      } catch (err) {
        h.onFailure(now, String(err));
        console.error(`${iso(new Date(now))} [push] endpoint ${ep.url} failed (${err}); trying next tier`);
      }
    }
    console.error(`${iso(new Date(now))} [push] "${msg.title}" NOT delivered — no enabled endpoint accepted it`);
    return false;
  }

  private remember(record_id: string, kind: PublishKind, now: number, maxLedger: number): void {
    this.ledger.set(record_id, { kind, at: now });
    // Bounded (§6): a NET that runs for months must not grow the ledger
    // without bound. Maps keep insertion order, so the oldest entry is first.
    while (this.ledger.size > Math.max(1, maxLedger)) {
      const oldest = this.ledger.keys().next().value;
      if (oldest === undefined) break;
      this.ledger.delete(oldest);
    }
  }
}
