/** Stream tests — the two things that make a live client quietly wrong:
 *  duplicating records across a reconnect, and calling a quiet feed stale. */

import { describe, expect, test } from "bun:test";
import {
  STREAM_EVENT_TYPES,
  Stream,
  asHealth,
  asNodeHealth,
  asRecord,
  backoffDelay,
  parseFrame,
  resolveState,
  type EventSourceLike,
  type Frame,
  type Scheduler,
  type StreamStatusDetail,
} from "./stream";

function detail(over: Partial<StreamStatusDetail> = {}): StreamStatusDetail {
  return {
    lastFrameAt: null,
    attempts: 0,
    lastError: null,
    waiting: false,
    everConnected: false,
    isReconnect: false,
    ...over,
  };
}

const NOW = 1_000_000_000;
const OPTS = { liveAfterMs: 45_000, offlineAfterMs: 180_000 };

function record(id: string, mag = 5.0): unknown {
  return {
    schema_version: 3,
    record_id: id,
    kind: "authoritative-event",
    status: "provisional",
    event: {
      origin_time_utc: "2026-10-13T12:00:00.000Z",
      location: { latitude: 10.5, longitude: -63.5, depth_km: 30 },
      magnitude: { value: mag, type: "mww", uncalibrated: false, raw: [] },
      place: { scope_class: "venezuela-offshore" },
    },
    sources: [
      { source_id: "usgs", source_event_id: id, retrieved_at_utc: "2026-10-13T12:00:05.000Z", freshness: "live", role: "anchor" },
    ],
    derived: {},
    issued_at_utc: "2026-10-13T12:00:05.000Z",
  };
}

function envelope(type: string, data: unknown, meta?: Record<string, unknown>): string {
  return JSON.stringify({ type, data, meta });
}

describe("parseFrame", () => {
  test("reads the NET's envelope including meta.snapshot", () => {
    const frame = parseFrame(envelope("record", record("a"), { snapshot: true }));
    expect(frame).not.toBeNull();
    expect(frame!.type).toBe("record");
    expect(frame!.meta).toEqual({ snapshot: true });
  });

  test("rejects malformed payloads instead of half-building a record", () => {
    expect(parseFrame("not json")).toBeNull();
    expect(parseFrame("[]")).toBeNull();
    expect(parseFrame(JSON.stringify({ type: "nonsense", data: {} }))).toBeNull();
    expect(parseFrame(JSON.stringify({ type: "record" }))).toBeNull();
  });
});

describe("frame narrowing", () => {
  test("accepts a well-formed record", () => {
    const r = asRecord({ type: "record", data: record("a") });
    expect(r?.record_id).toBe("a");
  });

  test("rejects a record missing a number it would otherwise draw", () => {
    // A record with no magnitude, or no coordinates, would render as a marker
    // with "M NaN" on it. That is the failure mode this guard exists for.
    const bad = record("a") as Record<string, any>;
    delete bad.event.magnitude;
    expect(asRecord({ type: "record", data: bad })).toBeNull();

    const noLoc = record("b") as Record<string, any>;
    noLoc.event.location.longitude = undefined;
    expect(asRecord({ type: "record", data: noLoc })).toBeNull();

    const noDepth = record("c") as Record<string, any>;
    noDepth.event.location.depth_km = "deep";
    expect(asRecord({ type: "record", data: noDepth })).toBeNull();
  });

  test("rejects a health frame that is not an array of views", () => {
    expect(asHealth({ type: "health", data: [] })).toEqual([]);
    expect(asHealth({ type: "health", data: {} })).toBeNull();
    expect(asHealth({ type: "health", data: [{ nope: 1 }] })).toBeNull();
    expect(asHealth({ type: "record", data: [] })).toBeNull();
  });
});

describe("resolveState", () => {
  test("connecting before anything has arrived", () => {
    expect(resolveState(detail(), NOW, { ...OPTS, attemptsExhausted: false })).toBe("connecting");
  });

  test("live while frames keep arriving", () => {
    expect(resolveState(detail({ lastFrameAt: NOW - 1_000 }), NOW, { ...OPTS, attemptsExhausted: false })).toBe("live");
  });

  test("stale after one missed health tick, offline after six", () => {
    // The NET healths every 30 s. 45 s of silence is one missed tick; 180 s is
    // six, and past that VREM stops counting on the data.
    expect(resolveState(detail({ lastFrameAt: NOW - 60_000 }), NOW, { ...OPTS, attemptsExhausted: false })).toBe("stale");
    expect(resolveState(detail({ lastFrameAt: NOW - 200_000 }), NOW, { ...OPTS, attemptsExhausted: false })).toBe("offline");
  });

  test("a quiet but connected feed is never called offline", () => {
    // Regression guard: a day with no earthquakes produces no record frames.
    // Judging staleness on records alone would turn a healthy feed red within
    // a minute of boot.
    expect(resolveState(detail({ lastFrameAt: NOW - 20_000 }), NOW, { ...OPTS, attemptsExhausted: false })).toBe("live");
  });

  test("reconnecting while holding data is stale, not offline", () => {
    expect(resolveState(detail({ lastFrameAt: NOW - 5_000, waiting: true, attempts: 2 }), NOW, { ...OPTS, attemptsExhausted: false })).toBe("stale");
  });

  test("state is monotone in silence", () => {
    let previous = "live";
    for (const age of [0, 10_000, 50_000, 100_000, 200_000, 400_000]) {
      const state = resolveState(detail({ lastFrameAt: NOW - age }), NOW, { ...OPTS, attemptsExhausted: false });
      if (previous === "live") expect(state === "live" || state === "stale" || state === "offline").toBe(true);
      if (previous === "stale") expect(["stale", "offline"]).toContain(state);
      if (previous === "offline") expect(state).toBe("offline");
      previous = state;
    }
  });

  test("never connected plus exhausted attempts is offline", () => {
    expect(resolveState(detail({ attempts: 8 }), NOW, { ...OPTS, attemptsExhausted: true })).toBe("offline");
  });
});

describe("backoff", () => {
  test("grows exponentially up to the ceiling", () => {
    expect(backoffDelay(1, 1000, 30_000, () => 1)).toBe(1000);
    expect(backoffDelay(2, 1000, 30_000, () => 1)).toBe(2000);
    expect(backoffDelay(3, 1000, 30_000, () => 1)).toBe(4000);
    expect(backoffDelay(20, 1000, 30_000, () => 1)).toBe(30_000);
  });

  test("applies full jitter so reconnecting clients do not synchronise", () => {
    expect(backoffDelay(4, 1000, 30_000, () => 0)).toBe(0);
    expect(backoffDelay(4, 1000, 30_000, () => 0.5)).toBe(4000);
  });
});

// --- a fake EventSource, so reconnect is exercised end to end ------------

/** Models the SSE quirk that actually bit this client: the NET sends *named*
 *  events, and a named event is dispatched only to listeners registered for
 *  that name. `onmessage` receives nothing. `deliver` reproduces that rule so
 *  a regression to `onmessage` fails the test rather than the product. */
class FakeSource implements EventSourceLike {
  private listeners = new Map<string, Array<(ev: MessageEvent) => void>>();
  onerror: ((ev: unknown) => void) | null = null;
  readyState = 1;
  closed = false;
  constructor(readonly url: string) {}
  addEventListener(type: string, listener: (ev: MessageEvent) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }
  /** Emit one frame under an explicit event name. */
  deliver(type: string, data: string): void {
    for (const l of this.listeners.get(type) ?? []) {
      l({ data } as MessageEvent);
    }
  }
  listenerCount(type: string): number {
    return (this.listeners.get(type) ?? []).length;
  }
  close(): void {
    this.closed = true;
    this.readyState = 2;
  }
}

/** Fire a frame the way VREM-NET does: a named event, then the envelope as
 *  JSON with the same `type` inside it. The two always agree on the wire
 *  (`net/src/index.ts` writes both from one `StreamEvent`), which is why the
 *  fixture models them together rather than as independent knobs. */
function recordFrame(id: string, meta?: Record<string, unknown>, type = "record"): string {
  return envelope(type, record(id), meta);
}

class FakeClock implements Scheduler {
  private id = 0;
  private pending = new Map<number, () => void>();
  private at = new Map<number, number>();
  now = 0;

  setTimeout(fn: () => void, ms: number): number {
    const id = ++this.id;
    this.pending.set(id, fn);
    this.at.set(id, this.now + ms);
    return id;
  }
  clearTimeout(id: number): void {
    this.pending.delete(id);
    this.at.delete(id);
  }
  advance(ms: number): void {
    this.now += ms;
    for (const [id, at] of [...this.at.entries()]) {
      if (at <= this.now) {
        const fn = this.pending.get(id);
        this.pending.delete(id);
        this.at.delete(id);
        fn?.();
      }
    }
  }
  pendingCount(): number {
    return this.pending.size;
  }
}

describe("Stream lifecycle", () => {
  test("delivers frames and goes live", () => {
    const clock = new FakeClock();
    const created: FakeSource[] = [];
    const frames: Frame[] = [];
    const states: string[] = [];
    const stream = new Stream({
      scheduler: clock,
      eventSourceFactory: (url) => {
        const s = new FakeSource(url);
        created.push(s);
        return s;
      },
      onFrame: (f) => frames.push(f),
      onStatus: (s) => states.push(s),
    });
    stream.start();
    expect(created).toHaveLength(1);
    created[0].deliver("record", recordFrame("a", { snapshot: true }));
    expect(frames).toHaveLength(1);
    expect(frames[0].type).toBe("record");
    expect(states).toContain("live");
    stream.stop();
  });

  test("listens to every event name VREM-NET emits, not just `message`", () => {
    // The regression guard for the bug this client shipped with: built on
    // `onmessage`, it received nothing at all, because the NET writes named
    // events (`event: record`) and a named event never reaches `onmessage`.
    const clock = new FakeClock();
    const created: FakeSource[] = [];
    const frames: Frame[] = [];
    const stream = new Stream({
      scheduler: clock,
      eventSourceFactory: (url) => {
        const s = new FakeSource(url);
        created.push(s);
        return s;
      },
      onFrame: (f) => frames.push(f),
    });
    stream.start();
    for (const name of STREAM_EVENT_TYPES) {
      expect(created[0].listenerCount(name), `no listener for "${name}"`).toBeGreaterThan(0);
    }
    created[0].deliver("record", recordFrame("r1"));
    created[0].deliver("alert", recordFrame("r2", undefined, "alert"));
    created[0].deliver("health", envelope("health", []));
    expect(frames.map((f) => f.type)).toEqual(["record", "alert", "health"]);
    stream.stop();
  });

  test("closes and recreates the socket with backoff on error", () => {
    const clock = new FakeClock();
    const created: FakeSource[] = [];
    const stream = new Stream({
      scheduler: clock,
      backoffBaseMs: 1000,
      backoffMaxMs: 30_000,
      eventSourceFactory: (url) => {
        const s = new FakeSource(url);
        created.push(s);
        return s;
      },
    });
    stream.start();
    created[0].onerror?.({});
    expect(created[0].closed).toBe(true);
    // Full jitter means the delay is anywhere in [0, backoffMax], so the test
    // advances the full ceiling rather than guessing.
    clock.advance(30_000);
    expect(created.length).toBeGreaterThanOrEqual(2);
    stream.stop();
  });

  test("stays up when the network is genuinely down (one attempt per backoff)", () => {
    // Decision D1: N clients must never become N upstream requests. A dead
    // NET must not be hammered by every open tab in the country, so a socket
    // that errors the instant it is installed must be retried on the backoff
    // schedule and not in a tight loop.
    const clock = new FakeClock();
    const opened: FakeSource[] = [];
    const stream = new Stream({
      scheduler: clock,
      backoffBaseMs: 1000,
      backoffMaxMs: 30_000,
      eventSourceFactory: (url) => {
        const s = new FakeSource(url);
        opened.push(s);
        return s;
      },
    });
    // The failure is armed on the clock rather than fired synchronously:
    // `Stream` installs its handler after the factory returns, so a
    // synchronous error inside the factory would be delivered to `null` and
    // never seen — which is exactly the shape of a connection refused.
    const failOpen = () => {
      clock.setTimeout(() => opened[opened.length - 1]?.onerror?.({}), 0);
    };
    stream.start();
    failOpen();
    clock.advance(0);
    failOpen();
    clock.advance(300_000);
    for (let i = 0; i < 20; i += 1) {
      failOpen();
      clock.advance(30_000);
    }
    // Backoff ceilings at 30 s, so this is bounded in the low tens. A tight
    // retry loop would be thousands.
    expect(opened.length).toBeGreaterThan(1);
    expect(opened.length).toBeLessThanOrEqual(30);
    stream.stop();
  });

  test("marks a reconnection so the boot probe can run", () => {
    const clock = new FakeClock();
    const created: FakeSource[] = [];
    const reconnects: boolean[] = [];
    const stream = new Stream({
      scheduler: clock,
      eventSourceFactory: (url) => {
        const s = new FakeSource(url);
        created.push(s);
        return s;
      },
      onStatus: (_s, d) => {
        if (d.isReconnect) reconnects.push(true);
      },
    });
    stream.start();
    created[0].deliver("health", envelope("health", []));
    created[0].onerror?.({});
    clock.advance(30_000);
    expect(reconnects.length).toBeGreaterThan(0);
    stream.stop();
  });

  test("retryNow bypasses the backoff", () => {
    const clock = new FakeClock();
    const created: FakeSource[] = [];
    const stream = new Stream({
      scheduler: clock,
      backoffBaseMs: 30_000,
      eventSourceFactory: (url) => {
        const s = new FakeSource(url);
        created.push(s);
        return s;
      },
    });
    stream.start();
    created[0].onerror?.({});
    expect(created).toHaveLength(1);
    stream.retryNow();
    expect(created).toHaveLength(2);
    stream.stop();
  });

  test("a successful frame clears the retry state", () => {
    const clock = new FakeClock();
    const created: FakeSource[] = [];
    let last: ReturnType<Stream["status"]> | null = null;
    const stream = new Stream({
      scheduler: clock,
      eventSourceFactory: (url) => {
        const s = new FakeSource(url);
        created.push(s);
        return s;
      },
      onStatus: (_s, d) => {
        last = { state: "live", detail: d };
      },
    });
    stream.start();
    created[0].onerror?.({});
    clock.advance(30_000);
    const reopened = created[created.length - 1];
    reopened.deliver("health", envelope("health", []));
    expect(last!.detail.attempts).toBe(0);
    expect(last!.detail.waiting).toBe(false);
    stream.stop();
  });
});

describe("asNodeHealth (N13)", () => {
  test("a node-health frame narrows to the node views", () => {
    const frame = {
      type: "health" as const,
      data: [{ node_id: "vrem-ve-000001", state: "live", trust: "observed", role: "verify" }],
    };
    expect(asNodeHealth(frame)).toEqual(frame.data);
  });

  test("a source-health frame is not a node frame — asHealth owns it", () => {
    const frame = {
      type: "health" as const,
      data: [{ source_id: "usgs", state: "live" }],
    };
    expect(asNodeHealth(frame)).toBeNull();
  });

  test("empty and non-health frames are refused", () => {
    expect(asNodeHealth({ type: "health", data: [] })).toBeNull();
    expect(asNodeHealth({ type: "record", data: {} })).toBeNull();
  });
});