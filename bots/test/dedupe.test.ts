import { describe, expect, test } from "bun:test";

import { DedupeSet } from "../src/dedupe.ts";

describe("DedupeSet (docs/chat-bot.md §5)", () => {
  test("first sight returns undefined; second sight returns the prior shape", () => {
    const seen = new DedupeSet();
    const first = { status: "provisional", magnitude: 5.2, depth_km: 20 };
    expect(seen.see("r1", first)).toBeUndefined();
    expect(seen.see("r1", { ...first, status: "confirmed" })).toEqual(first);
  });

  test("peek observes without marking seen — a record frame must not steal an id", () => {
    const seen = new DedupeSet();
    expect(seen.peek("r1")).toBeUndefined();
    expect(seen.size).toBe(0);
    seen.see("r1", { status: "provisional", magnitude: 5, depth_km: 10 });
    expect(seen.peek("r1")?.status).toBe("provisional");
    expect(seen.size).toBe(1);
  });

  test("bounded LRU: the oldest id falls off and may announce again", () => {
    const seen = new DedupeSet(2);
    const shape = { status: "provisional", magnitude: 5, depth_km: 10 };
    seen.see("a", shape);
    seen.see("b", shape);
    seen.see("c", shape); // evicts "a"
    expect(seen.peek("b")).toBeDefined();
    expect(seen.peek("c")).toBeDefined();
    expect(seen.peek("a")).toBeUndefined();
  });
});