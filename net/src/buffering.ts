/** Node ingest support — buffering, outage reconstruction, clock monitoring.
 *
 * Rebuilt from `vrem_ingest/store.py`, not ported (legacy-fit.md §2.2: *move +
 * rethink*). Three things survive from it and three do not:
 *
 *   survives — a bounded per-node buffer with oldest-first eviction and the
 *              eviction COUNTED, never silently truncated;
 *            `outages()` reconstructing contiguous silent spans from an
 *              append-only health log;
 *            backfill tagged as backfill rather than passed off as live.
 *
 *   rebuilt  — spans come from node-transport vocabulary and transitions only
 *              (no `time.time()` buried in a query method), and an open span
 *              says `open: true` instead of leaving an `end: null` for the
 *              caller to remember;
 *   dropped  — the separate raw database. The NET is not an archive: a citizen's
 *              full-rate waveform stays on the citizen's own disk
 *              (node-transport.md §6).
 *
 * The rule this whole module exists to enforce: **silence carries no information
 * about the ground.** `NodeCoverage` has no "quiet" member, so the wrong answer
 * is unrepresentable rather than merely discouraged. A node that stops reporting
 * has stopped reporting — it may be in a tunnel, out of battery, or asleep — and
 * that is a health event, never an absence of shaking. */

import { iso, type NodeCoverage, type NodeDelivery, type NodeObservation, type NodeTrust } from "./types.ts";

/** Append-only health log — the shape store.py got right. Every transition is
 * appended with a timestamp and spans are reconstructed on demand, so the raw
 * material for Phase 4's audit trail is there: an outsider must be able to ask
 * "when exactly did node X go quiet?" and get an answer. */
export interface NodeHealthEvent {
  t_ms: number;
  node_id: string;
  state: string;
  detail: string;
}

export interface NodeOutageSpan {
  node_id: string;
  start_utc: string;
  /** null only while the span is open — and then `open` says so explicitly. */
  end_utc: string | null;
  duration_s: number;
  open: boolean;
  detail: string;
}

/** States that count as "the node was not delivering". `live`/`stale`/`offline`
 * are the O2 vocabulary a node shares with every other source. */
const NOT_DELIVERING = new Set(["stale", "offline", "revoked", "rejected"]);

export class NodeHealthLog {
  private events: NodeHealthEvent[] = [];

  constructor(private readonly retainDays = 30) {}

  append(t_ms: number, node_id: string, state: string, detail = ""): void {
    this.events.push({ t_ms, node_id, state, detail });
    const cutoff = t_ms - this.retainDays * 86_400_000;
    // Bounded by age, the way store.py's health_events index is.
    while (this.events.length && this.events[0].t_ms < cutoff) this.events.shift();
  }

  recent(limit = 100): NodeHealthEvent[] {
    return this.events.slice(-limit);
  }

  /** Contiguous non-delivering spans per node — the "who was silent" report.
   *
   * Pure and time-parameterised: the caller says what "now" is. store.py's
   * version called `time.time()` internally, which makes the report untestable
   * and its `end: null` indistinguishable from a bug. */
  outages(since_ms = 0, now_ms = Date.now()): NodeOutageSpan[] {
    const ordered = [...this.events].sort((a, b) => a.t_ms - b.t_ms);
    const out: NodeOutageSpan[] = [];
    // One open span PER NODE, not one open span overall. store.py keeps a single
    // `open_span` dict, so two nodes going quiet interleaved splits one node's
    // silence into several spans and merges another's — the report is per node
    // and has to be tracked per node.
    const open = new Map<string, { t_ms: number; detail: string }>();
    for (const e of ordered) {
      if (e.t_ms < since_ms) continue;
      const current = open.get(e.node_id);
      if (NOT_DELIVERING.has(e.state)) {
        if (current) current.detail = e.detail; // same node, still bad: one span
        else open.set(e.node_id, { t_ms: e.t_ms, detail: e.detail });
      } else if (current) {
        out.push(spanFrom(e.node_id, current, e.t_ms, now_ms));
        open.delete(e.node_id);
      }
    }
    for (const [node_id, span] of open) out.push(spanFrom(node_id, span, null, now_ms));
    // Stable order: by start, then by node, so two reports of the same window
    // are comparable rather than merely both present.
    return out.sort((a, b) => a.start_utc.localeCompare(b.start_utc) || a.node_id.localeCompare(b.node_id));
  }
}

function spanFrom(node_id: string, open: { t_ms: number; detail: string }, end_ms: number | null, now_ms: number): NodeOutageSpan {
  const end = end_ms ?? now_ms;
  return {
    node_id,
    start_utc: iso(new Date(open.t_ms)),
    end_utc: end_ms === null ? null : iso(new Date(end_ms)),
    duration_s: Math.round((end - open.t_ms) / 100) / 10,
    open: end_ms === null,
    detail: open.detail,
  };
}

/** Bounded per-node observation buffer. Oldest-first eviction, and the eviction
 * is COUNTED — a buffer that silently drops data is a buffer that lies about
 * what it holds. Mirrors store.py's downsampled-samples table, minus the raw
 * sibling database. */
export class NodeBuffer {
  private byNode = new Map<string, NodeObservation[]>();
  private evicted = new Map<string, number>();

  constructor(private readonly maxPerNode = 3600) {}

  /** Returns how many observations were dropped to make room. */
  append(node_id: string, rows: NodeObservation[]): number {
    const list = this.byNode.get(node_id) ?? [];
    list.push(...rows);
    list.sort((a, b) => Date.parse(a.t_utc) - Date.parse(b.t_utc));
    let dropped = 0;
    while (list.length > this.maxPerNode) {
      list.shift();
      dropped += 1;
    }
    this.byNode.set(node_id, list);
    if (dropped) this.evicted.set(node_id, (this.evicted.get(node_id) ?? 0) + dropped);
    return dropped;
  }

  count(node_id: string): number {
    return this.byNode.get(node_id)?.length ?? 0;
  }

  evictedCount(node_id: string): number {
    return this.evicted.get(node_id) ?? 0;
  }

  recent(node_id: string, limit = 200): NodeObservation[] {
    return (this.byNode.get(node_id) ?? []).slice(-limit);
  }

  /** What the NET knows about this node's coverage of a window.
   *
   * The whole point: the answer is measurements or `unknown`, and there is no
   * branch anywhere that answers "no shaking". `silent` is the honest reading of
   * a node that has gone quiet, and it means *we do not know*, not *all calm*. */
  coverage(node_id: string, from_ms: number, to_ms: number, silentAfterMs: number, now_ms = Date.now()): NodeCoverage {
    const list = this.byNode.get(node_id);
    if (!list || list.length === 0) return { coverage: "unknown", reason: "no-data-yet" };
    const newest = Date.parse(list[list.length - 1].t_utc);
    // Silence dominates. A node we have stopped hearing from is the more urgent
    // fact, whichever window was asked about — and reporting "out of window"
    // about a node that has not spoken in an hour would understate it.
    if (now_ms - newest > silentAfterMs) return { coverage: "unknown", reason: "silent" };
    const inWindow = list.filter((o) => {
      const t = Date.parse(o.t_utc);
      return t >= from_ms && t <= to_ms;
    });
    if (!inWindow.length) return { coverage: "unknown", reason: "out-of-window" };
    const peak = inWindow.reduce<number | null>((acc, o) => (acc === null || o.peak_g > acc ? o.peak_g : acc), null);
    return {
      coverage: "measured",
      samples: inWindow.reduce((n, o) => n + o.samples, 0),
      peak_g: peak,
      window: { start_utc: iso(new Date(from_ms)), end_utc: iso(new Date(to_ms)) },
    };
  }
}

/** Clock monitoring. The NET measures drift itself and never takes the node's
 * word for it: `offset = window.end - arrival`, median over recent frames so one
 * NTP correction mid-quake cannot move the estimate.
 *
 * The asymmetry is deliberate (node-transport.md §5): drift degrades trust
 * incrementally and visibly, but it never silently rewrites history and it never
 * discards real shaking observations. A wrong timestamp is a smaller sin than a
 * thrown-away earthquake. */
export class NodeClockMonitor {
  private offsets = new Map<string, number[]>();

  constructor(
    private readonly window = 20,
    /** Beyond this the clock is `suspect`. 30 s: generous to a phone, tight
     * enough that a timezone change or a wrong manual setting shows up. */
    private readonly suspectAfterMs = 30_000,
  ) {}

  /** Record a measured offset: `window.end - NET arrival`.
   *
   * Only LIVE frames measure drift. For a backfill frame the same expression is
   * dominated by how old the data is rather than by the node's clock — folding
   * those in would make a node dutifully uploading an hour of history look like
   * a node whose clock is an hour wrong. */
  observe(node_id: string, offsetMs: number): void {
    const list = this.offsets.get(node_id) ?? [];
    list.push(Math.round(offsetMs));
    while (list.length > this.window) list.shift();
    this.offsets.set(node_id, list);
  }

  estimateMs(node_id: string): number | null {
    const list = this.offsets.get(node_id);
    if (!list || !list.length) return null;
    const sorted = [...list].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
  }

  verdict(node_id: string): "ok" | "suspect" {
    const est = this.estimateMs(node_id);
    if (est === null) return "ok"; // no evidence of drift is not evidence of drift
    return Math.abs(est) > this.suspectAfterMs ? "suspect" : "ok";
  }
}

/** Idempotency: the last N frame ids seen per node. This is what makes "buffer
 * locally, upload on reconnect, retry forever" safe — a POST retried after a
 * timeout the NET actually processed counts once, and the node is told so. */
export class FrameIdempotency {
  private seen = new Map<string, Set<string>>();

  constructor(private readonly keepPerNode = 64) {}

  /** True when this frame_id is new. False means it was already accepted. */
  admit(node_id: string, frame_id: string): boolean {
    const set = this.seen.get(node_id) ?? new Set<string>();
    if (set.has(frame_id)) return false;
    set.add(frame_id);
    // Insertion order is arrival order; the oldest key goes first.
    if (set.size > this.keepPerNode) set.delete(set.values().next().value as string);
    this.seen.set(node_id, set);
    return true;
  }
}

/** Token bucket, one per node. Sustained 1 frame / 30 s with a burst of 5: a
 * node posting once a minute never touches it, and a node spamming at 1 Hz is
 * limited after its burst. Same "we hammer no one" rule as the poller's capped
 * backoff — an ingest endpoint is still someone else's bandwidth. */
export class NodeRateLimiter {
  private tokens = new Map<string, { count: number; refilledAt: number }>();

  constructor(
    private readonly sustainedPerMs = 1 / 30_000,
    private readonly burst = 5,
  ) {}

  /** Spend `cost` tokens. Returns the tokens REMAINING on success, or **-1** on
   * refusal.
   *
   * -1 rather than 0 deliberately: 0 is a legitimate successful result (the last
   * token of the burst, spent), and conflating it with refusal would make a
   * burst of N behave like a burst of N-1 — and would leave a node stuck at
   * zero until it waited twice as long as the refill rate implies. */
  take(node_id: string, now_ms: number, cost = 1): number {
    const state = this.tokens.get(node_id);
    if (!state) {
      const remaining = Math.max(0, this.burst - cost);
      this.tokens.set(node_id, { count: remaining, refilledAt: now_ms });
      return this.burst >= cost ? remaining : -1;
    }
    const available = Math.min(this.burst, state.count + (now_ms - state.refilledAt) * this.sustainedPerMs);
    if (available < cost) {
      // Refused. Zero the balance but keep refilling from THIS moment, so the
      // wait a node is told to make is measured from the refusal, not from the
      // last successful call.
      this.tokens.set(node_id, { count: 0, refilledAt: now_ms });
      return -1;
    }
    const remaining = available - cost;
    this.tokens.set(node_id, { count: remaining, refilledAt: now_ms });
    return remaining;
  }
}

/** Which tier of trust a node's data landed in, and what it was allowed to do.
 * Quarantine is retention with no authority — the frame is kept, with its
 * arrival time and its claims, but it never reaches the record store. */
export interface DeliveryOutcome {
  node_id: string;
  trust: NodeTrust;
  delivery: NodeDelivery;
  observations_accepted: number;
  /** Backfill fills the verification record and nothing else: it must never
   * make a dead node look alive, so it contributes to no live coverage. */
  counts_toward_current: boolean;
  dropped_over_limit: number;
}
