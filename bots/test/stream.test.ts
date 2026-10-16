import { describe, expect, test } from "bun:test";

import { backoffDelayMs, sseParser, StreamClient } from "../src/stream.ts";
import { FakeClock, sseResponse, streamFrame, tick } from "./helpers.ts";
import type { StreamState } from "../src/stream.ts";

describe("sseParser (the NET's wire format)", () => {
  test("parses an event+data frame in one chunk", () => {
    const out: { event: string; data: string }[] = [];
    const feed = sseParser((f) => out.push(f));
    feed(`event: alert\ndata: {"type":"alert"}\n\n`);
    expect(out).toEqual([{ event: "alert", data: '{"type":"alert"}' }]);
  });

  test("reassembles a frame split across chunks", () => {
    const out: { event: string; data: string }[] = [];
    const feed = sseParser((f) => out.push(f));
    feed("event: rec");
    feed("ord\ndata: {\"a\":1}");
    feed("\n\n");
    expect(out).toEqual([{ event: "record", data: '{"a":1}' }]);
  });

  test("handles CRLF and comment keep-alives", () => {
    const out: { event: string; data: string }[] = [];
    const feed = sseParser((f) => out.push(f));
    feed(`: ping\r\n\r\nevent: health\r\ndata: {}\r\n\r\n`);
    expect(out).toEqual([{ event: "health", data: "{}" }]);
  });

  test("multi-line data joins with newlines; missing event defaults to message", () => {
    const out: { event: string; data: string }[] = [];
    const feed = sseParser((f) => out.push(f));
    feed(`data: line1\ndata: line2\n\n`);
    expect(out).toEqual([{ event: "message", data: "line1\nline2" }]);
  });

  test("an incomplete trailing frame is not emitted", () => {
    const out: { event: string; data: string }[] = [];
    const feed = sseParser((f) => out.push(f));
    feed(`event: alert\ndata: {"half":`);
    expect(out).toHaveLength(0);
  });
});

describe("backoffDelayMs (docs/chat-bot.md §7)", () => {
  test("doubles from the base and honours the cap; jitter is additive", () => {
    expect(backoffDelayMs(1, 2000, 300_000, () => 0)).toBe(2000);
    expect(backoffDelayMs(2, 2000, 300_000, () => 0)).toBe(4000);
    expect(backoffDelayMs(3, 2000, 300_000, () => 0)).toBe(8000);
    expect(backoffDelayMs(9, 2000, 300_000, () => 0)).toBe(300_000);
    expect(backoffDelayMs(1, 2000, 300_000, () => 0.999)).toBe(2999);
  });
});

describe("StreamClient", () => {
  const opts = (clock: FakeClock, fetchFn: typeof fetch, extra: Record<string, unknown> = {}) => ({
    fetchFn,
    now: clock.now,
    sleep: clock.sleep,
    log: () => {},
    stallTimeoutMs: 90_000,
    backoffBaseMs: 100,
    backoffMaxMs: 1000,
    rand: () => 0,
    ...extra,
  });

  test("failure then success: backoff once, states connecting→lost→live", async () => {
    const clock = new FakeClock();
    const states: { state: StreamState; attempt: number }[] = [];
    const events: unknown[] = [];
    let calls = 0;
    const fetchFn = (() => {
      calls += 1;
      if (calls === 1) return Promise.reject(new Error("ECONNREFUSED"));
      return Promise.resolve(
        sseResponse([streamFrame("health", { type: "health", data: [] })], false),
      );
    }) as typeof fetch;
    const ac = new AbortController();
    const client = new StreamClient(
      "http://net.test/stream",
      {
        onEvent: (e) => events.push(e),
        onState: (state, d) => states.push({ state, attempt: d.attempt }),
      },
      opts(clock, fetchFn, { signal: ac.signal }),
    );
    const run = client.run();
    await tick(20);
    ac.abort();
    await run;
    expect(calls).toBe(2);
    expect(clock.delays).toEqual([100]); // base backoff, no jitter
    expect(states.map((s) => s.state)).toEqual(["connecting", "lost", "connecting", "live"]);
    expect(states.find((s) => s.state === "live")?.attempt).toBe(1);
    expect(events).toHaveLength(1);
  });

  test("a stall (open connection, no bytes) is a loss and reconnects", async () => {
    const clock = new FakeClock();
    const states: StreamState[] = [];
    let calls = 0;
    const fetchFn = (() => {
      calls += 1;
      // every connection delivers one frame and then goes silent; the first
      // silence costs a loss, the second connection's frame is the recovery
      return Promise.resolve(
        sseResponse([streamFrame("health", { type: "health", data: [] })], false),
      );
    }) as typeof fetch;
    const ac = new AbortController();
    const client = new StreamClient(
      "http://net.test/stream",
      { onEvent: () => {}, onState: (state) => states.push(state) },
      opts(clock, fetchFn, { stallTimeoutMs: 30, signal: ac.signal }),
    );
    const run = client.run();
    await tick(120); // let the real 30 ms watchdog fire and the reconnect land
    ac.abort();
    await run;
    expect(calls).toBeGreaterThanOrEqual(2);
    expect(states).toContain("lost");
    expect(states).toContain("live");
  });

  test("a clean close after frames is still a loss; attempts reset on delivered data", async () => {
    const clock = new FakeClock();
    const states: { state: StreamState; attempt: number }[] = [];
    let calls = 0;
    const fetchFn = (() => {
      calls += 1;
      if (calls === 1) {
        return Promise.resolve(sseResponse([streamFrame("record", { type: "record", data: {} })], true));
      }
      return Promise.resolve(sseResponse([], false));
    }) as typeof fetch;
    const ac = new AbortController();
    const client = new StreamClient(
      "http://net.test/stream",
      { onEvent: () => {}, onState: (state, d) => states.push({ state, attempt: d.attempt }) },
      opts(clock, fetchFn, { signal: ac.signal }),
    );
    const run = client.run();
    await tick(20);
    ac.abort();
    await run;
    expect(calls).toBe(2);
    expect(states[0]).toEqual({ state: "connecting", attempt: 0 });
    expect(states[1]).toEqual({ state: "lost", attempt: 1 });
    expect(clock.delays).toEqual([100]);
  });

  test("abort during the backoff sleep stops the loop cleanly", async () => {
    let calls = 0;
    const delays: number[] = [];
    const fetchFn = (() => {
      calls += 1;
      return Promise.reject(new Error("down"));
    }) as typeof fetch;
    const ac = new AbortController();
    const sleep = (ms: number) => {
      delays.push(ms);
      return new Promise<void>((r) => ac.signal.addEventListener("abort", () => r(), { once: true }));
    };
    const client = new StreamClient(
      "http://net.test/stream",
      { onEvent: () => {}, onState: () => {} },
      opts(new FakeClock(), fetchFn, { sleep, signal: ac.signal } as never),
    );
    const run = client.run();
    await tick(10);
    expect(calls).toBe(1);
    expect(delays).toEqual([100]);
    ac.abort();
    await run;
    expect(calls).toBe(1); // no further attempts once aborted
  });
});