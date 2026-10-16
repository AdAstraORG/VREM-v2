import { describe, expect, test } from "bun:test";

import { BotEngine } from "../src/engine.ts";
import { makeCommunity, makeConfig, makeRecord, RecordingSender, FakeClock, streamEvent, NOW } from "./helpers.ts";
import type { Community } from "../src/types.ts";

function rig(communities: Community[]) {
  const clock = new FakeClock();
  clock.t = NOW;
  const senders = new Map<string, RecordingSender>();
  for (const c of communities) senders.set(c.id, new RecordingSender());
  const lines: string[] = [];
  const engine = new BotEngine(makeConfig(communities), {
    senderFor: (c) => senders.get(c.id)!,
    now: clock.now,
    log: (l) => lines.push(l),
  });
  return { clock, senders, engine, lines };
}

const es = makeCommunity();

describe("dedupe across frames (docs/chat-bot.md §5)", () => {
  test("an alert posts once; the same-status redelivery does not", async () => {
    const { senders, engine } = rig([es]);
    const rec = makeRecord();
    await engine.handle(streamEvent("alert", rec));
    await engine.handle(streamEvent("alert", rec));
    expect(senders.get("carupano")!.texts("alert")).toHaveLength(1);
  });

  test("a record frame for an unknown id neither posts nor claims the id", async () => {
    const { senders, engine } = rig([es]);
    const rec = makeRecord();
    await engine.handle(streamEvent("record", rec));
    expect(senders.get("carupano")!.messages).toHaveLength(0);
    await engine.handle(streamEvent("alert", rec));
    expect(senders.get("carupano")!.texts("alert")).toHaveLength(1);
  });

  test("status change posts exactly one revision, whichever frame carries it first", async () => {
    const first = rig([es]);
    await first.engine.handle(streamEvent("alert", makeRecord()) as never);
    const updated = makeRecord({ status: "confirmed", mag: 5.4 });
    await first.engine.handle(streamEvent("record", updated));
    await first.engine.handle(streamEvent("alert", updated));
    const revisions = first.senders.get("carupano")!.texts("revision");
    expect(revisions).toHaveLength(1);
    expect(revisions[0]).toContain("M 5.2 → 5.4 (confirmado)");
  });

  test("cancellation rides a record frame and is never repeated", async () => {
    const { senders, engine } = rig([es]);
    await engine.handle(streamEvent("alert", makeRecord()) as never);
    await engine.handle(streamEvent("record", makeRecord({ status: "cancelled" })) as never);
    await engine.handle(streamEvent("record", makeRecord({ status: "cancelled" })) as never);
    const cancels = senders.get("carupano")!.texts("cancellation");
    expect(cancels).toHaveLength(1);
    expect(cancels[0]).toContain("No hay alerta vigente");
  });

  test("snapshot frames seed the set and never post (no re-crying wolf)", async () => {
    const { senders, engine } = rig([es]);
    const rec = makeRecord();
    await engine.handle(streamEvent("record", rec, { snapshot: true }));
    await engine.handle(streamEvent("alert", rec));
    expect(senders.get("carupano")!.messages).toHaveLength(0);
  });

  test("a first-sight cancelled record is not announced", async () => {
    const { senders, engine, lines } = rig([es]);
    await engine.handle(streamEvent("alert", makeRecord({ status: "cancelled" })) as never);
    expect(senders.get("carupano")!.messages).toHaveLength(0);
    expect(lines.some((l) => l.includes("arrived cancelled"))).toBe(true);
  });
});

describe("per-community gates (docs/chat-bot.md §6)", () => {
  test("below min_magnitude_post: skipped and NOT marked seen, so the stronger revision posts as a full alert", async () => {
    const { senders, engine } = rig([es]);
    await engine.handle(streamEvent("alert", makeRecord({ mag: 3.9 })) as never);
    expect(senders.get("carupano")!.messages).toHaveLength(0);
    await engine.handle(streamEvent("alert", makeRecord({ mag: 4.6, status: "confirmed" })) as never);
    const alerts = senders.get("carupano")!.texts("alert");
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toContain("Sismo M 4.6");
  });

  test("min_predicted_mmi_post gates on the predicted band at the community", async () => {
    const far = makeCommunity({
      id: "caracas",
      location: { latitude: 10.4806, longitude: -66.9036, state: "Distrito Capital", municipio: "Libertador" },
      thresholds: { ...es.thresholds, min_predicted_mmi_post: 3 },
    });
    const { senders, engine } = rig([far]);
    await engine.handle(streamEvent("alert", makeRecord({ mag: 5.2 })) as never);
    expect(senders.get("caracas")!.messages).toHaveLength(0);
    await engine.handle(streamEvent("alert", makeRecord({ mag: 7 })) as never);
    expect(senders.get("caracas")!.texts("alert")).toHaveLength(1);
  });

  test("min_interval_s throttles distinct events but never a revision", async () => {
    const { clock, senders, engine } = rig([es]);
    await engine.handle(streamEvent("alert", makeRecord({ id: "r1" })) as never);
    clock.t += 10_000;
    await engine.handle(streamEvent("alert", makeRecord({ id: "r2", mag: 5.9 })) as never);
    expect(senders.get("carupano")!.texts("alert")).toHaveLength(1); // throttled
    clock.t += 5_000;
    await engine.handle(streamEvent("record", makeRecord({ id: "r1", status: "confirmed" })) as never);
    expect(senders.get("carupano")!.texts("revision")).toHaveLength(1); // bypassed
  });

  test("quiet hours suppress weak alerts and keep strong ones", async () => {
    const { clock, senders, engine } = rig([es]);
    clock.t = Date.parse("2026-01-16T02:00:00.000Z"); // 22:00 local — quiet starts
    await engine.handle(streamEvent("alert", makeRecord({ id: "weak", mag: 4.6 })) as never);
    expect(senders.get("carupano")!.messages).toHaveLength(0);
    await engine.handle(streamEvent("alert", makeRecord({ id: "strong", mag: 5.5 })) as never);
    expect(senders.get("carupano")!.texts("alert")).toHaveLength(1);
    expect(senders.get("carupano")!.texts("alert")[0]).toContain("Sismo M 5.5");
  });

  test("a quiet-suppressed alert stays unseen: after quiet ends, the revision posts as a full alert", async () => {
    const { clock, senders, engine } = rig([es]);
    clock.t = Date.parse("2026-01-16T03:00:00.000Z"); // 23:00 local
    await engine.handle(streamEvent("alert", makeRecord({ mag: 4.6 })) as never);
    await engine.handle(streamEvent("record", makeRecord({ status: "confirmed" })) as never); // unseen: ignored
    expect(senders.get("carupano")!.messages).toHaveLength(0);
    clock.t = Date.parse("2026-01-16T11:00:00.000Z"); // 07:00 local — quiet is over
    await engine.handle(streamEvent("alert", makeRecord({ mag: 4.6, status: "confirmed" })) as never);
    const alerts = senders.get("carupano")!.texts("alert");
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toContain("confirmado");
  });

  test("quiet hours end exclusive: 06:00 local posts again", async () => {
    const { clock, senders, engine } = rig([es]);
    clock.t = Date.parse("2026-01-16T10:00:00.000Z"); // 06:00 local
    await engine.handle(streamEvent("alert", makeRecord({ mag: 4.6 })) as never);
    expect(senders.get("carupano")!.texts("alert")).toHaveLength(1);
  });

  test("communities decide independently: one gated, one posted", async () => {
    const strict = makeCommunity({ id: "strict", thresholds: { ...es.thresholds, min_magnitude_post: 6 } });
    const { senders, engine } = rig([es, strict]);
    await engine.handle(streamEvent("alert", makeRecord()) as never);
    expect(senders.get("carupano")!.texts("alert")).toHaveLength(1);
    expect(senders.get("strict")!.messages).toHaveLength(0);
  });

  test("disabled communities receive nothing", async () => {
    const off = makeCommunity({ id: "off", enabled: false });
    const { senders, engine } = rig([off]);
    await engine.handle(streamEvent("alert", makeRecord()) as never);
    expect(senders.get("off")!.messages).toHaveLength(0);
  });

  test("non-authoritative record kinds are ignored, as §11 states", async () => {
    const { senders, engine, lines } = rig([es]);
    await engine.handle(streamEvent("record", makeRecord({ kind: "felt-report" })) as never);
    await engine.handle(streamEvent("alert", makeRecord({ kind: "community-detection" })) as never);
    expect(senders.get("carupano")!.messages).toHaveLength(0);
    expect(lines.some((l) => l.includes('ignoring record kind "felt-report"'))).toBe(true);
  });
});

describe("recovery status line (docs/chat-bot.md §7)", () => {
  test("one line per enabled community, none when quiet", async () => {
    const quiet = makeCommunity({ id: "quiet" });
    const { clock, senders, engine } = rig([es, quiet]);
    clock.t = Date.parse("2026-01-16T02:00:00.000Z"); // 22:00 local for both
    await engine.notifyRecovery(240_000);
    expect(senders.get("carupano")!.messages).toHaveLength(0);
    expect(senders.get("quiet")!.messages).toHaveLength(0);
    clock.t = Date.parse("2026-01-16T12:00:00.000Z"); // 08:00 local
    await engine.notifyRecovery(240_000);
    expect(senders.get("carupano")!.texts("status")).toHaveLength(1);
    expect(senders.get("quiet")!.texts("status")).toHaveLength(1);
  });
});