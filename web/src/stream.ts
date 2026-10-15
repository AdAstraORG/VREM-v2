/** The `/stream` link, and the four states it can be in.
 *
 * WHAT THE NET ACTUALLY SENDS (`net/src/index.ts`)
 * -----------------------------------------------
 * On connect the server writes, in this order:
 *
 *     event: record   (up to 50 of them, each with meta.snapshot = true)
 *     event: health   (one frame, the whole source array)
 *     ...then deltas:  record | alert | health as things happen
 *
 * and it re-`health`s every 30 s whether or not anything happened. Two
 * consequences this module is built around:
 *
 *  1. **The snapshot is a cap, not a census.** It is `.slice(0, 50)` of a
 *     store that may hold more. It therefore cannot be used to *replace*
 *     local state — a reconnect that cleared on the snapshot would silently
 *     delete history. Snapshot frames are upserted like any other record, and
 *     keyed by `record_id`, which is what makes a record that arrives both in
 *     the snapshot and later as an `updated` delta land once, not twice.
 *  2. **Silence is not staleness.** A quiet day produces no `record` frames at
 *     all. Staleness is judged on the age of *any* frame, and the 30 s health
 *     tick is a frame. Judging on records alone would declare a healthy feed
 *     dead within a minute of boot — precisely the false alarm this project
 *     exists to avoid, pointed in the other direction.
 *
 * RECONNECT
 * ---------
 * `EventSource` reconnects on its own but gives no control over the delay and
 * stops permanently on an HTTP error. So the socket is closed and recreated
 * here, with exponential backoff, full jitter, and a ceiling. A stream that
 * fails fast must not become a request amplifier against the one server every
 * client shares (decision D1).
 *
 * A reconnect is also the only moment the client can notice that the NET
 * **restarted**, because nothing on the wire identifies the server instance —
 * see `detectBootChange()` and the gap report in the README. */

import type {
  NodeHealthView, AlertRecord, SourceHealthView, StreamEvent } from "./types";

/** One frame's worth of a health payload, plus the meta the NET rides on it. */
export interface Frame {
  type: "record" | "alert" | "health";
  data: unknown;
  meta?: { [k: string]: unknown };
}

/** Tunables, all named, all overridable so the tests can drive the clock.
 *
 * `LIVE_AFTER_MS` is 45 s against the NET's 30 s health tick: one missed tick
 * of slack, no more. Two missed ticks and the feed is honestly `stale`.
 * `OFFLINE_AFTER_MS` is 180 s — six ticks — because a mobile client on a bad
 * link loses far more than one tick at a time and `offline` is the state in
 * which VREM stops counting on the data entirely. */
export interface StreamOptions {
  /** Endpoint path, same-origin (the dev server proxies it). */
  url?: string;
  liveAfterMs?: number;
  offlineAfterMs?: number;
  backoffBaseMs?: number;
  backoffMaxMs?: number;
  /** The live socket, republished on every (re)connect and nulled on teardown.
   *  The hook a test harness uses to simulate a dropped link without stopping
   *  the server — the question this client's whole design exists to survive. */
  onSocket?: (source: EventSourceLike | null) => void;
  /** Called on every state change; `null` reason when nothing has gone wrong. */
  onStatus?: (status: StreamStatus, detail: StreamStatusDetail) => void;
  onFrame?: (frame: Frame) => void;
  onError?: (message: string) => void;
  /** Injected for tests; defaults to the platform EventSource. */
  eventSourceFactory?: (url: string) => EventSourceLike;
  /** Injected for tests; defaults to `setTimeout`. */
  scheduler?: Scheduler;
}

/**
 * The slice of `EventSource` this module uses.
 *
 * Note that it is `addEventListener`, not `onmessage`. The NET writes *named*
 * events — `event: record`, `event: alert`, `event: health`
 * (`net/src/index.ts`) — and per the SSE specification a named event is
 * dispatched only to listeners registered **for that name**. `onmessage` fires
 * for the default `message` event alone, so a client built on it receives
 * nothing at all from this server: no records, no health, and a permanently
 * `connecting` badge. Registering for the three names explicitly is the whole
 * difference between a working client and a blank one.
 */
export interface EventSourceLike {
  addEventListener(type: string, listener: (ev: MessageEvent) => void): void;
  onerror: ((ev: unknown) => void) | null;
  close(): void;
  readonly readyState: number;
}

/** The event names VREM-NET emits. Named, not derived from the payload. */
export const STREAM_EVENT_TYPES = ["record", "alert", "health"] as const;

export interface Scheduler {
  setTimeout(fn: () => void, ms: number): number;
  clearTimeout(id: number): void;
}

export interface StreamStatusDetail {
  /** Epoch ms of the last frame of any kind, or null if none has arrived. */
  lastFrameAt: number | null;
  attempts: number;
  lastError: string | null;
  /** True while a reconnect timer is pending. */
  waiting: boolean;
  /** True once the socket has delivered at least one frame in this session. */
  everConnected: boolean;
  /** True if this is a reconnection rather than the first attempt. */
  isReconnect: boolean;
}

declare global {
  interface Window {
    /**
     * The live socket, for tests and for an operator with a browser console.
     * The only capability the app hands out, and nothing in the app reads it,
     * so it cannot become a back door — only a way to ask "what happens if the
     * link drops right now?", which is the question this client's whole design
     * exists to answer.
     */
    __vremSources?: Array<{ close(): void }>;
  }
}

export interface StreamStatus {
  state: "connecting" | "live" | "stale" | "offline";
  detail: StreamStatusDetail;
}

export const DEFAULTS = {
  url: "/stream",
  liveAfterMs: 45_000,
  offlineAfterMs: 180_000,
  backoffBaseMs: 1_000,
  backoffMaxMs: 30_000,
};

/** The four states, resolved from how long ago anything last arrived.
 *
 * Monotone in age, on purpose: a client that can go `live → stale → live`
 * on a flaky link teaches people to ignore the badge, which is the badge's
 * only job. It only ever walks toward worse and back on genuine new data. */
export function resolveState(
  detail: StreamStatusDetail,
  now: number,
  opts: { liveAfterMs: number; offlineAfterMs: number; attemptsExhausted: boolean },
): StreamStatus["state"] {
  // `connecting` is decided before the age test, not after it. A client that
  // has never received a frame has no age at all, so testing the age first
  // would read "never" as "infinitely old" and show `offline` on a healthy
  // server the moment the page opened.
  if (detail.lastFrameAt === null) {
    return opts.attemptsExhausted ? "offline" : "connecting";
  }
  const age = now - detail.lastFrameAt;
  if (age > opts.offlineAfterMs) return "offline";
  // A pending reconnect means we are holding data we are not receiving. That
  // is `stale`, not `offline`: the data exists, it is just not current, and
  // the screen says so.
  if (detail.waiting || detail.attempts > 0) return "stale";
  if (age > opts.liveAfterMs) return "stale";
  return "live";
}

/** Full-jitter exponential backoff. The jitter is not decoration: every client
 *  of one shared NET that dropped at the same instant would otherwise return in
 *  lockstep, which is how a recovering server gets knocked over again. */
export function backoffDelay(
  attempt: number,
  baseMs: number,
  maxMs: number,
  random: () => number = Math.random,
): number {
  const exp = Math.min(maxMs, baseMs * 2 ** Math.max(0, attempt - 1));
  return Math.round(random() * exp);
}

export class Stream {
  private source: EventSourceLike | null = null;
  private timer: number | null = null;
  private tick: number | null = null;
  private opts: Required<
    Pick<StreamOptions, "url" | "liveAfterMs" | "offlineAfterMs" | "backoffBaseMs" | "backoffMaxMs">
  > &
    StreamOptions;
  private detail: StreamStatusDetail = {
    lastFrameAt: null,
    attempts: 0,
    lastError: null,
    waiting: false,
    everConnected: false,
    isReconnect: false,
  };
  private closed = false;
  private factory: (url: string) => EventSourceLike;
  private sched: Scheduler;

  constructor(options: StreamOptions = {}) {
    this.opts = {
      ...DEFAULTS,
      ...options,
      // Resolve the locale-tagged URL once; a relative /stream is same-origin
      // by construction, which is why the client needs no CORS grant.
      url: options.url ?? DEFAULTS.url,
    };
    this.factory =
      options.eventSourceFactory ?? ((url: string) => new EventSource(url) as unknown as EventSourceLike);
    this.sched = options.scheduler ?? {
      setTimeout: (fn, ms) => setTimeout(fn, ms) as unknown as number,
      clearTimeout: (id) => clearTimeout(id),
    };
  }

  start(): void {
    this.closed = false;
    this.open();
    // The watchdog only re-evaluates time-derived state; frames are events.
    // One tick a second is finer than any threshold here and cheap.
    this.tick = this.sched.setTimeout(function loop(this: Stream) {
      if (this.closed) return;
      this.emitStatus();
      this.tick = this.sched.setTimeout(loop.bind(this), 1_000);
    }.bind(this), 1_000);
  }

  /** Close and try again immediately, ignoring the backoff. The button in the
   *  status bar is wired to this: when someone is watching a red badge, waiting
   *  out a backoff is not helpful behaviour. */
  retryNow(): void {
    if (this.closed) return;
    this.cancelTimer();
    this.detail.attempts = 0;
    this.detail.waiting = false;
    this.teardown();
    this.open();
  }

  stop(): void {
    this.closed = true;
    this.cancelTimer();
    this.teardown();
    if (this.tick !== null) {
      this.sched.clearTimeout(this.tick);
      this.tick = null;
    }
  }

  status(now: number = Date.now()): StreamStatus {
    return {
      state: resolveState(this.detail, now, {
        liveAfterMs: this.opts.liveAfterMs,
        offlineAfterMs: this.opts.offlineAfterMs,
        attemptsExhausted: false,
      }),
      detail: { ...this.detail },
    };
  }

  // --- internals ---------------------------------------------------------

  private open(): void {
    if (this.closed) return;
    this.detail.isReconnect = this.detail.everConnected || this.detail.attempts > 0;
    let src: EventSourceLike;
    try {
      src = this.factory(this.opts.url);
    } catch (e) {
      this.scheduleRetry(e instanceof Error ? e.message : String(e));
      return;
    }
    this.source = src;
    this.opts.onSocket?.(src);
    for (const type of STREAM_EVENT_TYPES) {
      src.addEventListener(type, (ev: MessageEvent) => this.onFrame(ev));
    }
    // `message` as well: a frame without an `event:` line would arrive here.
    // The NET always names its frames, but listening for the default too costs
    // nothing and means an unnamed frame is not silently dropped.
    src.addEventListener("message", (ev: MessageEvent) => this.onFrame(ev));
    src.onerror = () => {
      if (this.closed) return;
      // EventSource fires `error` for both "connection dropped, will retry"
      // and "fatal HTTP error, will not retry". Recreating it ourselves covers
      // both and lets the backoff be ours, which is the point.
      this.teardown();
      this.scheduleRetry("conexión con /stream perdida");
    };
    this.emitStatus();
  }

  private onFrame(ev: MessageEvent): void {
    const parsed = parseFrame(typeof ev.data === "string" ? ev.data : String(ev.data));
    if (!parsed) {
      this.opts.onError?.(`marco ilegible recibido: ${truncate(String(ev.data), 120)}`);
      return;
    }
    this.detail.lastFrameAt = Date.now();
    this.detail.everConnected = true;
    this.detail.attempts = 0;
    this.detail.waiting = false;
    this.detail.lastError = null;
    this.cancelTimer();
    this.opts.onFrame?.(parsed);
    this.emitStatus();
  }

  private scheduleRetry(reason: string): void {
    this.detail.attempts += 1;
    this.detail.lastError = reason;
    const delay = backoffDelay(
      this.detail.attempts,
      this.opts.backoffBaseMs,
      this.opts.backoffMaxMs,
    );
    this.detail.waiting = true;
    this.timer = this.sched.setTimeout(() => {
      this.timer = null;
      this.detail.waiting = false;
      this.open();
    }, delay);
    this.emitStatus();
  }

  private cancelTimer(): void {
    if (this.timer !== null) {
      this.sched.clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private teardown(): void {
    if (this.source) {
      this.source.onerror = null;
      try {
        this.source.close();
      } catch {
        /* already closed */
      }
      this.source = null;
    }
    this.opts.onSocket?.(null);
  }

  private emitStatus(): void {
    this.opts.onStatus?.(this.status().state, { ...this.detail });
  }
}

function truncate(s: string, n: number): string {
  return s.length <= n ? s : `${s.slice(0, n)}…`;
}

/**
 * Parse one SSE `data:` payload.
 *
 * The NET sends `data: {"type":"record","data":{…},"meta":{…}}` — the whole
 * envelope as JSON on one line (`net/src/index.ts`). That is parsed here
 * rather than relying on `ev.lastEventId` or the `event:` name, because the
 * envelope is what carries `meta.snapshot`, and the snapshot flag is what
 * distinguishes a census from a delta.
 *
 * Returns null on anything unrecognisable. A malformed frame is reported and
 * dropped; it never becomes a partial record, because a partial record on a
 * screen like this is a plausible-looking lie.
 */
export function parseFrame(raw: string): Frame | null {
  let env: unknown;
  try {
    env = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof env !== "object" || env === null) return null;
  const e = env as Partial<StreamEvent>;
  if (e.type !== "record" && e.type !== "alert" && e.type !== "health") return null;
  if (!("data" in e)) return null;
  return { type: e.type, data: e.data, meta: e.meta };
}

/** Narrow a frame to a record, or null. Used by the store so a malformed
 *  payload can never become a map marker. */
export function asRecord(frame: Frame): AlertRecord | null {
  if (frame.type !== "record" && frame.type !== "alert") return null;
  const d = frame.data as Partial<AlertRecord> | null;
  if (!d || typeof d !== "object") return null;
  if (typeof d.record_id !== "string" || d.record_id.length === 0) return null;
  if (!d.event || typeof d.event !== "object") return null;
  const loc = d.event.location;
  if (!loc || !Number.isFinite(loc.latitude) || !Number.isFinite(loc.longitude)) return null;
  if (!Number.isFinite(d.event.magnitude?.value)) return null;
  if (!Number.isFinite(d.event.location.depth_km)) return null;
  if (typeof d.event.origin_time_utc !== "string") return null;
  return d as AlertRecord;
}

/** Narrow a frame to the NODE-health array (N13). The NET rides node views
 *  on the same `health` event type as source views; node entries carry
 *  `node_id` where source entries carry `source_id`, and `asHealth` runs
 *  first, so the unambiguous remainder is a node frame. Empty arrays are
 *  refused: the NET only broadcasts node health when it has nodes, so an
 *  empty frame is not a node frame — it is a source frame with no sources. */
export function asNodeHealth(frame: Frame): NodeHealthView[] | null {
  if (frame.type !== "health" || !Array.isArray(frame.data)) return null;
  if (frame.data.length === 0) return null;
  const list = frame.data as NodeHealthView[];
  return list.every(
    (n) =>
      typeof n?.node_id === "string" &&
      typeof n?.state === "string" &&
      typeof (n as { source_id?: unknown })?.source_id !== "string",
  )
    ? list
    : null;
}

/** Narrow a frame to the source-health array. */
export function asHealth(frame: Frame): SourceHealthView[] | null {
  if (frame.type !== "health" || !Array.isArray(frame.data)) return null;
  const list = frame.data as SourceHealthView[];
  return list.every((s) => typeof s?.source_id === "string" && typeof s?.state === "string")
    ? list
    : null;
}