import { describe, expect, test } from "bun:test";

import { DiscordWebhookSender } from "../src/sender-discord.ts";
import { FakeClock } from "./helpers.ts";

function jsonRes(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

interface Call {
  url: string;
  init: RequestInit;
}

function rig(deadlineMs: number) {
  const clock = new FakeClock();
  const calls: Call[] = [];
  const lines: string[] = [];
  const setResponses = (queue: Response[]) => {
    const fetchFn = ((_url: unknown, init: RequestInit) => {
      calls.push({ url: String(_url), init });
      const res = queue.shift();
      if (!res) return Promise.reject(new Error("no canned response"));
      return Promise.resolve(res);
    }) as unknown as typeof fetch;
    return fetchFn;
  };
  const send = (fetchFn: typeof fetch) =>
    new DiscordWebhookSender("https://webhook.test/hook/1", {
      username: "VREM",
      deadlineMs,
      fetchFn,
      now: clock.now,
      sleep: clock.sleep,
      log: (l) => lines.push(l),
      rand: () => 0,
    }).send({ kind: "alert", community_id: "c", text: "hello" });
  return { clock, calls, lines, setResponses, send };
}

describe("DiscordWebhookSender (docs/chat-bot.md §9)", () => {
  test("clean 2xx: exactly one request, correct body", async () => {
    const r = rig(1000);
    const fetchFn = r.setResponses([jsonRes(204, "")]);
    await r.send(fetchFn);
    expect(r.calls).toHaveLength(1);
    expect(r.calls[0].url).toBe("https://webhook.test/hook/1");
    const body = JSON.parse(String(r.calls[0].init.body));
    expect(body.content).toBe("hello");
    expect(body.username).toBe("VREM");
    expect(body.allowed_mentions).toEqual({ parse: [] });
  });

  test("429 honours the body's retry_after (seconds) and retries", async () => {
    const r = rig(60_000);
    const fetchFn = r.setResponses([jsonRes(429, { retry_after: 0.5 }), jsonRes(204, "")]);
    await r.send(fetchFn);
    expect(r.calls).toHaveLength(2);
    expect(r.clock.delays).toEqual([500]);
  });

  test("429 header (seconds) beats a smaller body value", async () => {
    const r = rig(60_000);
    const fetchFn = r.setResponses([
      jsonRes(429, { retry_after: 0.5 }, { "retry-after": "2" }),
      jsonRes(204, ""),
    ]);
    await r.send(fetchFn);
    expect(r.clock.delays).toEqual([2000]);
  });

  test("429 past the deadline drops the message", async () => {
    const r = rig(100);
    const fetchFn = r.setResponses([jsonRes(429, { retry_after: 5 })]);
    await r.send(fetchFn);
    expect(r.calls).toHaveLength(1);
    expect(r.lines.some((l) => l.includes("429 past deadline"))).toBe(true);
  });

  test("other 4xx is a misconfigured webhook: one request, no retry", async () => {
    const r = rig(60_000);
    const fetchFn = r.setResponses([jsonRes(404, { message: "Unknown Webhook" })]);
    await r.send(fetchFn);
    expect(r.calls).toHaveLength(1);
    expect(r.lines.some((l) => l.includes("404"))).toBe(true);
  });

  test("5xx backs off exponentially until the deadline, then drops honestly", async () => {
    const r = rig(1500);
    const queue: Response[] = [];
    const fetchFn = ((_url: unknown, init: RequestInit) => {
      r.calls.push({ url: String(_url), init });
      return Promise.resolve(jsonRes(503, "unavailable"));
    }) as unknown as typeof fetch;
    void queue;
    await r.send(fetchFn);
    expect(r.calls).toHaveLength(2); // 1 s -> t=1000; next 2 s would end at 3000 > 1500
    expect(r.clock.delays).toEqual([1000]);
    expect(r.lines.some((l) => l.includes("deadline"))).toBe(true);
  });

  test("network errors take the same backoff path", async () => {
    const clock = new FakeClock();
    const calls: number[] = [];
    const fetchFn = ((_url: unknown, _init: RequestInit) => {
      calls.push(1);
      return Promise.reject(new Error("ECONNREFUSED"));
    }) as unknown as typeof fetch;
    await new DiscordWebhookSender("https://webhook.test/hook/1", {
      deadlineMs: 500,
      fetchFn,
      now: clock.now,
      sleep: clock.sleep,
      log: () => {},
      rand: () => 0,
    }).send({ kind: "status", community_id: "c", text: "x" });
    expect(calls).toHaveLength(1); // 1 s delay would end past the 500 ms deadline
    expect(clock.delays).toHaveLength(0);
  });
});