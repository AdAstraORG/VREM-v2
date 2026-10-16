/** SSE consumption over a plain fetch stream — a /stream CLIENT, never a
 * second poller (decision D1). docs/chat-bot.md §2 and §7.
 *
 * Health is judged on data received, never on connections made: the NET
 * emits a health frame every ~30 s even when nothing happens, so a byte
 * watchdog (stall_timeout_s, default 90 s = three missed ticks) is the
 * honest stall detector. Any loss — error, close, stall — backs off
 * exponentially with jitter and reports every transition with timestamps.
 */

import type { StreamEvent } from "../../net/src/types.ts";

export interface SseFrame {
  event: string;
  data: string;
}

/** Incremental SSE parser over string chunks. Handles CRLF, multi-line
 * data, comment lines, and frames split across chunks; an incomplete
 * trailing frame is dropped (the next connection re-syncs). */
export function sseParser(emit: (frame: SseFrame) => void): (chunk: string) => void {
  let buffer = "";
  let event = "";
  let data: string[] = [];
  const dispatch = () => {
    if (data.length === 0 && event === "") return;
    emit({ event: event || "message", data: data.join("\n") });
    event = "";
    data = [];
  };
  return (chunk) => {
    buffer += chunk;
    let idx: number;
    while ((idx = buffer.indexOf("\n")) !== -1) {
      let line = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 1);
      if (line.endsWith("\r")) line = line.slice(0, -1);
      if (line === "") {
        dispatch();
        continue;
      }
      if (line.startsWith(":")) continue; // comment / keep-alive
      const colon = line.indexOf(":");
      const field = colon === -1 ? line : line.slice(0, colon);
      let value = colon === -1 ? "" : line.slice(colon + 1);
      if (value.startsWith(" ")) value = value.slice(1);
      if (field === "event") event = value;
      else if (field === "data") data.push(value);
    }
  };
}

export type StreamState = "connecting" | "live" | "lost";

export interface StreamCallbacks {
  onEvent(evt: StreamEvent): void;
  onState(state: StreamState, detail: { attempt: number; outageMs: number }): void;
}

export interface StreamClientOptions {
  fetchFn?: typeof fetch;
  now(): number;
  sleep(ms: number): Promise<void>;
  log(line: string): void;
  signal?: AbortSignal;
  stallTimeoutMs: number;
  backoffBaseMs: number;
  backoffMaxMs: number;
  /** Injected for tests; production leaves Math.random. */
  rand?(): number;
}

/** Exponential backoff with a cap and jitter: base·2^(attempt-1), capped,
 * plus up to `jitterMs` — N community bots must not reconnect in a herd. */
export function backoffDelayMs(
  attempt: number,
  baseMs: number,
  maxMs: number,
  rand: () => number = Math.random,
  jitterMs = 1000,
): number {
  const n = Math.max(1, attempt);
  return Math.min(baseMs * 2 ** (n - 1), maxMs) + Math.floor(rand() * jitterMs);
}

export class StreamClient {
  constructor(
    private url: string,
    private cb: StreamCallbacks,
    private opts: StreamClientOptions,
  ) {}

  /** Runs until `signal` aborts. Every connection cycle reports its state;
   * a connection that delivered at least one frame resets the attempt
   * counter (the NET's health cadence makes a long-lived connection
   * self-evident). */
  async run(): Promise<void> {
    const fetchFn = this.opts.fetchFn ?? fetch;
    const rand = this.opts.rand ?? Math.random;
    let attempt = 0;
    let lostAtMs = 0;

    while (!this.opts.signal?.aborted) {
      const controller = new AbortController();
      // The outer signal must reach this connection's controller even when
      // the fetch is injected — otherwise nothing rejects a pending read.
      const onOuterAbort = () => controller.abort();
      this.opts.signal?.addEventListener("abort", onOuterAbort, { once: true });
      let raceReject: ((e: Error) => void) | undefined;
      const onAbort = () => raceReject?.(new Error("aborted"));
      controller.signal.addEventListener("abort", onAbort, { once: true });
      // The read must lose to abort/stall even when the fetch is injected and
      // the body would never end on its own.
      const abortedPromise = new Promise<never>((_, rej) => {
        raceReject = rej;
      });
      abortedPromise.catch(() => {}); // handled by the race below
      let stallTimer: ReturnType<typeof setTimeout> | undefined;
      let frames = 0;
      try {
        this.cb.onState("connecting", { attempt, outageMs: 0 });
        const res = await Promise.race([
          fetchFn(this.url, {
            headers: { accept: "text/event-stream" },
            signal: controller.signal,
          }),
          abortedPromise,
        ]);
        if (!res.ok || !res.body) throw new Error(`stream HTTP ${res.status}`);

        const armStall = () => {
          if (stallTimer) clearTimeout(stallTimer);
          stallTimer = setTimeout(() => controller.abort(), this.opts.stallTimeoutMs);
        };
        const feed = sseParser((frame) => {
          frames += 1;
          if (frames === 1 && attempt > 0) {
            const outageMs = lostAtMs > 0 ? this.opts.now() - lostAtMs : 0;
            this.cb.onState("live", { attempt, outageMs });
            lostAtMs = 0; // the outage is over; the next one must measure itself
          }
          try {
            this.cb.onEvent(JSON.parse(frame.data) as StreamEvent);
          } catch (e) {
            this.opts.log(`unparseable SSE frame ignored: ${(e as Error).message}`);
          }
        });

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        armStall();
        for (;;) {
          const { done, value } = await Promise.race([reader.read(), abortedPromise]);
          if (done) break;
          armStall();
          feed(decoder.decode(value, { stream: true }));
        }
        // The connection delivered; only its END is a loss.
        attempt = 0;
        throw new Error(frames === 0 ? "stream closed before any frame" : "stream ended");
      } catch (err) {
        if (stallTimer) clearTimeout(stallTimer);
        if (this.opts.signal?.aborted) return;
        attempt += 1;
        if (lostAtMs === 0) lostAtMs = this.opts.now();
        const detail = err instanceof Error ? err.message : String(err);
        this.cb.onState("lost", { attempt, outageMs: this.opts.now() - lostAtMs });
        this.opts.log(`stream lost (attempt ${attempt}): ${detail}; backing off`);
        await this.opts.sleep(backoffDelayMs(attempt, this.opts.backoffBaseMs, this.opts.backoffMaxMs, rand));
      } finally {
        this.opts.signal?.removeEventListener("abort", onOuterAbort);
        controller.signal.removeEventListener("abort", onAbort);
        if (stallTimer) clearTimeout(stallTimer);
      }
    }
  }
}