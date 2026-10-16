/** The publisher against a local fake ntfy (Bun.serve, port 0).
 *
 * The proofs the brief demands, as named tests:
 *   - publish shape            → "one record becomes one POST per topic…"
 *   - priority mapping         → "priority 5 is the wake-everyone push"
 *   - rate limiting            → "the per-topic min interval suppresses…"
 *   - fallback on failure      → "the fallback carries the load…"
 *   - health degradation       → "health degrades offline…recovers"
 *
 * Every await goes through `deliverAlert` (the awaitable seam) so the tests
 * are deterministic without sleeps — except the timeout proof, which needs
 * the clock: a 50 ms budget against a 300 ms server.
 */

import { afterAll, describe, expect, it } from "bun:test";
import { join } from "node:path";

import type { NtfyMessage, PushConfig, PushThresholds } from "../../push/ntfy.ts";
import { loadPushConfig, PushPublisher } from "../../push/publisher.ts";
import type { AlertRecord, RecordKind, RecordStatus, ScopeClass } from "../../src/types.ts";

const THRESHOLDS: PushThresholds = { minAlertM: 4.0, neighbourAlertM: 6.0 };

// --- the fake ntfy -----------------------------------------------------------

interface Captured {
  auth: string | null;
  body: NtfyMessage;
}

function fakeNtfy(handler?: (body: NtfyMessage, n: number) => Response | Promise<Response>) {
  const seen: Captured[] = [];
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const body = JSON.parse(await req.text()) as NtfyMessage;
      seen.push({ auth: req.headers.get("authorization"), body });
      if (handler) return await handler(body, seen.length);
      return Response.json({ id: `m${seen.length}`, time: Date.now(), expires: Date.now() + 3_600_000, topic: body.topic });
    },
  });
  return {
    seen,
    url: `http://127.0.0.1:${server.port}`,
    stop: () => server.stop(true),
  };
}

function config(primary: { url: string; token?: string; timeout_s?: number }, over: Partial<PushConfig> = {}): PushConfig {
  return {
    registry_version: 1,
    publisher_id: "push-test",
    enabled: true,
    endpoints: [{ tier: "primary", url: primary.url, token: primary.token, enabled: true, timeout_s: primary.timeout_s ?? 2 }],
    topics: { prefix: "vrem-ve-test", national: "national", state_prefix: "state" },
    publish: { min_interval_s: 60, strong_m: 5.0, max_m: 6.0, click_url: "", max_ledger: 500 },
    health: { offline_after_failures: 3 },
    ...over,
  };
}

// --- a record factory (Carúpano-shaped, small) --------------------------------

let seq = 0;

function record(
  over: {
    mag?: number;
    scope?: ScopeClass;
    stateCode?: string | null;
    stateName?: string | null;
    status?: RecordStatus;
    kind?: RecordKind;
    uncalibrated?: boolean;
    source?: string;
    derived?: Record<string, unknown>;
    id?: string;
    placed?: boolean;
  } = {},
): AlertRecord {
  const o = {
    mag: 5.2,
    scope: "venezuela-offshore" as ScopeClass,
    stateCode: "VE-R" as string | null,
    stateName: "Sucre" as string | null,
    status: "confirmed" as RecordStatus,
    kind: "authoritative-event" as RecordKind,
    uncalibrated: false,
    source: "usgs",
    derived: {} as Record<string, unknown>,
    id: null as string | null,
    placed: true,
    ...over,
  };
  return {
    schema_version: 3,
    record_id: o.id ?? `r-${++seq}`,
    kind: o.kind,
    status: o.status,
    event: {
      origin_time_utc: "2026-10-13T16:50:00Z",
      location: { latitude: 10.5, longitude: -62.9, depth_km: 10 },
      magnitude: {
        value: o.mag,
        type: "mww",
        uncalibrated: o.uncalibrated,
        provenance: { kind: "source", source_ref: `${o.source}:x` },
      },
      ...(o.placed
        ? {
            place: {
              raw: "43 km NNE of Carupano, Venezuela",
              scope_class: o.scope,
              state_code: o.stateCode ?? undefined,
              state_name_es: o.stateName ?? undefined,
            },
          }
        : {}),
    },
    sources: [
      { source_id: o.source, source_event_id: "x", retrieved_at_utc: "2026-10-13T16:51:00Z", freshness: "live", role: "anchor" },
    ],
    derived: o.derived,
    issued_at_utc: "2026-10-13T16:51:00Z",
  } as AlertRecord;
}

afterAll(() => {
  // nothing to clean globally; per-test servers stop in their own test
});

// --- the proofs ----------------------------------------------------------------

describe("publish shape: one record becomes one POST per topic, per the contract", () => {
  it("POSTs the §3 fields to the endpoint root, national + state", async () => {
    const ntfy = fakeNtfy();
    try {
      const pub = new PushPublisher(THRESHOLDS, config({ url: ntfy.url }));
      await pub.deliverAlert(record({ mag: 5.2 }));

      expect(ntfy.seen.length).toBe(2);
      const topics = ntfy.seen.map((s) => s.body.topic).sort();
      expect(topics).toEqual(["vrem-ve-test-national", "vrem-ve-test-state-r"]);
      for (const s of ntfy.seen) {
        expect(s.body.title).toBe("Sismo M5.2");
        expect(s.body.message.split("\n")[0]).toBe("M5.2 · frente a la costa de Sucre · prof. 10 km");
        expect(s.body.priority).toBe(4); // M5.2 is at/above strong_m: the moderate-advice push
        expect(s.body.tags).toEqual(["rotating_light"]);
        expect(s.auth).toBeNull();
      }
      const v = pub.views();
      expect(v.enabled).toBe(true);
      expect(v.endpoints[0].state).toBe("live");
      expect(v.endpoints[0].delivered).toBe(2);
      expect(v.endpoints[0].last_delivery_id).toBe("m2");
      expect(v.ledger_size).toBe(1);
      const national = v.topics.find((t) => t.topic === "vrem-ve-test-national")!;
      expect(national.published).toBe(1);
      expect(national.last_published_at_utc).not.toBeNull();
    } finally {
      ntfy.stop();
    }
  });

  it("an endpoint token travels as a Bearer header", async () => {
    const ntfy = fakeNtfy();
    try {
      const pub = new PushPublisher(THRESHOLDS, config({ url: ntfy.url, token: "s3cret" }));
      await pub.deliverAlert(record({ placed: false }));
      expect(ntfy.seen[0].auth).toBe("Bearer s3cret");
    } finally {
      ntfy.stop();
    }
  });

  it("the click deep link rides the body when configured", async () => {
    const ntfy = fakeNtfy();
    try {
      const pub = new PushPublisher(
        THRESHOLDS,
        config({ url: ntfy.url }, { publish: { min_interval_s: 60, strong_m: 5, max_m: 6, click_url: "https://vrem.ve/mapa", max_ledger: 500 } }),
      );
      await pub.deliverAlert(record({ placed: false }));
      expect(ntfy.seen[0].body.click).toBe("https://vrem.ve/mapa");
    } finally {
      ntfy.stop();
    }
  });

  it("a config-typo prefix still produces valid topic names on the wire", async () => {
    const ntfy = fakeNtfy();
    try {
      const pub = new PushPublisher(
        THRESHOLDS,
        config({ url: ntfy.url }, { topics: { prefix: "vrem ve!test", national: "national", state_prefix: "state" } }),
      );
      await pub.deliverAlert(record({ placed: false }));
      expect(ntfy.seen[0].body.topic).toBe("vrem-ve-test-national");
    } finally {
      ntfy.stop();
    }
  });
});

describe("priority mapping, end to end (§4)", () => {
  it("priority 5 is the wake-everyone push, on both topics", async () => {
    const ntfy = fakeNtfy();
    try {
      const pub = new PushPublisher(THRESHOLDS, config({ url: ntfy.url }));
      await pub.deliverAlert(record({ mag: 7.3 }));
      for (const s of ntfy.seen) {
        expect(s.body.priority).toBe(5);
        expect(s.body.title).toBe("ALERTA SÍSMICA M7.3");
        expect(s.body.tags).toEqual(["siren", "rotating_light"]);
      }
    } finally {
      ntfy.stop();
    }
  });

  it("an unplaced community record stays at 3, names its sensor, and publishes national-only", async () => {
    const ntfy = fakeNtfy();
    try {
      const pub = new PushPublisher(THRESHOLDS, config({ url: ntfy.url }));
      await pub.deliverAlert(
        record({ placed: false, kind: "community-detection", source: "node:vrem-ve-000001", mag: 4.2, uncalibrated: true }),
      );
      expect(ntfy.seen.length).toBe(1);
      expect(ntfy.seen[0].body.topic).toBe("vrem-ve-test-national");
      expect(ntfy.seen[0].body.priority).toBe(3);
      expect(ntfy.seen[0].body.message).toContain("Fuente: sensor comunitario · 16:50 UTC · magnitud sin calibrar");
    } finally {
      ntfy.stop();
    }
  });

  it("below the region floor nothing is POSTed at all", async () => {
    const ntfy = fakeNtfy();
    try {
      const pub = new PushPublisher(THRESHOLDS, config({ url: ntfy.url }));
      await pub.deliverAlert(record({ mag: 3.9 }));
      expect(ntfy.seen.length).toBe(0);
      expect(pub.views().ledger_size).toBe(0);
    } finally {
      ntfy.stop();
    }
  });
});

describe("one push per quake (§6 rule 2)", () => {
  it("the same record never pushes twice; a cancellation retracts exactly once", async () => {
    const ntfy = fakeNtfy();
    try {
      const pub = new PushPublisher(THRESHOLDS, config({ url: ntfy.url }));
      const r = record({ mag: 5.2 });
      await pub.deliverAlert(r);
      await pub.deliverAlert(r); // revision/merge re-fire
      expect(ntfy.seen.length).toBe(2);

      // (a) a cancellation that was never preceded by a push: silence
      await pub.deliverAlert(record({ mag: 5.2, status: "cancelled", id: "never-pushed" }));
      expect(ntfy.seen.length).toBe(2);

      // (b) the real retraction: priority 2, once
      const cancelled: AlertRecord = { ...r, status: "cancelled" };
      await pub.deliverAlert(cancelled);
      expect(ntfy.seen.length).toBe(4);
      expect(ntfy.seen[2].body.priority).toBe(2);
      expect(ntfy.seen[2].body.title).toBe("Cancelado M5.2");
      expect(ntfy.seen[2].body.message).toContain("Cancelada por la fuente (USGS)");

      // (c) a third update of the cancelled record: still nothing new
      await pub.deliverAlert(cancelled);
      expect(ntfy.seen.length).toBe(4);
      expect(pub.views().ledger_size).toBe(1);
    } finally {
      ntfy.stop();
    }
  });
});

describe("per-topic min interval (§6 rule 3)", () => {
  it("suppresses lower-or-equal priority, never priority 5", async () => {
    const ntfy = fakeNtfy();
    try {
      const pub = new PushPublisher(THRESHOLDS, config({ url: ntfy.url })); // min_interval_s: 60
      await pub.deliverAlert(record({ mag: 5.2 })); // both topics, priority 3
      expect(ntfy.seen.length).toBe(2);

      await pub.deliverAlert(record({ mag: 5.1 })); // same topics within the interval
      expect(ntfy.seen.length).toBe(2);
      const national = pub.views().topics.find((t) => t.topic === "vrem-ve-test-national")!;
      expect(national.suppressed).toBe(1);
      expect(national.published).toBe(1);

      await pub.deliverAlert(record({ mag: 7.5 })); // priority 5 is NEVER suppressed
      expect(ntfy.seen.length).toBe(4);
      expect(ntfy.seen.slice(2).every((s) => s.body.priority === 5)).toBe(true);
    } finally {
      ntfy.stop();
    }
  });

  it("a cancellation is never suppressed — retracting a false alarm always gets through", async () => {
    const ntfy = fakeNtfy();
    try {
      const pub = new PushPublisher(THRESHOLDS, config({ url: ntfy.url })); // min_interval_s: 60
      const r = record({ mag: 5.2 });
      await pub.deliverAlert(r);
      expect(ntfy.seen.length).toBe(2);
      const cancelled: AlertRecord = { ...r, status: "cancelled" };
      await pub.deliverAlert(cancelled); // seconds later: priority 2, still delivered
      expect(ntfy.seen.length).toBe(4);
      expect(ntfy.seen.slice(2).every((s) => s.body.priority === 2)).toBe(true);
    } finally {
      ntfy.stop();
    }
  });

  it("a failed delivery does not arm the interval — retries stay possible", async () => {
    let fail = true;
    const ntfy = fakeNtfy(() => (fail ? new Response("no", { status: 500 }) : Response.json({ id: "x", time: 1, expires: 2, topic: "t" })));
    try {
      const pub = new PushPublisher(THRESHOLDS, config({ url: ntfy.url }));
      await pub.deliverAlert(record({ mag: 5.2 }));
      await pub.deliverAlert(record({ mag: 5.1 })); // would be suppressed if failures armed the interval
      expect(ntfy.seen.length).toBe(4); // 2 topics × 2 records, all attempted
      fail = false;
      await pub.deliverAlert(record({ mag: 5.3 }));
      expect(ntfy.seen.length).toBe(6);
    } finally {
      ntfy.stop();
    }
  });
});

describe("fallback on primary failure (§7 tiers)", () => {
  it("the fallback carries the load, and both healths tell the truth", async () => {
    const primary = fakeNtfy(() => new Response("no", { status: 500 }));
    const fallback = fakeNtfy();
    try {
      const pub = new PushPublisher(
        THRESHOLDS,
        config({ url: primary.url }, {
          endpoints: [
            { tier: "primary", url: primary.url, enabled: true, timeout_s: 2 },
            { tier: "fallback", url: fallback.url, enabled: true, timeout_s: 2 },
          ],
        }),
      );
      await pub.deliverAlert(record({ mag: 5.2 }));
      expect(primary.seen.length).toBe(2);
      expect(fallback.seen.length).toBe(2);
      const v = pub.views();
      expect(v.endpoints[0].state).toBe("offline"); // never delivered → offline from the first failure
      expect(v.endpoints[0].failed).toBe(2);
      expect(v.endpoints[1].state).toBe("live");
      expect(v.endpoints[1].delivered).toBe(2);
      expect(v.ledger_size).toBe(1); // the fallback's success is a push
    } finally {
      primary.stop();
      fallback.stop();
    }
  });

  it("a disabled fallback is a counted failure, never a crash", async () => {
    const primary = fakeNtfy(() => new Response("no", { status: 500 }));
    try {
      const pub = new PushPublisher(
        THRESHOLDS,
        config({ url: primary.url }, {
          endpoints: [
            { tier: "primary", url: primary.url, enabled: true, timeout_s: 2 },
            { tier: "fallback", url: "http://127.0.0.1:9", enabled: false, timeout_s: 2 },
          ],
        }),
      );
      await pub.deliverAlert(record({ placed: false })); // must not throw
      const v = pub.views();
      expect(v.endpoints[0].delivered).toBe(0);
      expect(v.endpoints[0].failed).toBe(1);
      expect(v.ledger_size).toBe(0); // failure is not remembered as pushed
    } finally {
      primary.stop();
    }
  });
});

describe("health degradation and recovery (§7)", () => {
  it("degrades offline after repeated failures, recovers on the next success", async () => {
    let ok = false;
    const ntfy = fakeNtfy(() => (ok ? Response.json({ id: "m-ok", time: 1, expires: 2, topic: "t" }) : new Response("no", { status: 503 })));
    try {
      const pub = new PushPublisher(
        THRESHOLDS,
        config({ url: ntfy.url }, { publish: { min_interval_s: 0, strong_m: 5, max_m: 6, click_url: "", max_ledger: 500 } }),
      );
      await pub.deliverAlert(record({ placed: false, id: "a" }));
      expect(pub.views().endpoints[0].state).toBe("offline"); // never-delivered publisher: first failure is final
      ok = true;
      await pub.deliverAlert(record({ placed: false, id: "b" }));
      const v = pub.views();
      expect(v.endpoints[0].state).toBe("live");
      expect(v.endpoints[0].consecutive_failures).toBe(0);
      expect(v.endpoints[0].delivered).toBe(1);
      expect(v.endpoints[0].last_delivery_id).toBe("m-ok");
      expect(v.ledger_size).toBe(1); // only the successful one
    } finally {
      ntfy.stop();
    }
  });

  it("a hung endpoint hits its timeout budget and is counted as a failure", async () => {
    const ntfy = fakeNtfy(
      () => new Promise<Response>((resolve) => setTimeout(() => resolve(Response.json({ id: "late", time: 1, expires: 2, topic: "t" })), 300)),
    );
    try {
      const pub = new PushPublisher(THRESHOLDS, config({ url: ntfy.url, timeout_s: 0.05 }));
      await pub.deliverAlert(record({ placed: false }));
      const v = pub.views();
      expect(v.endpoints[0].delivered).toBe(0);
      expect(v.endpoints[0].failed).toBe(1);
      expect(v.endpoints[0].state).toBe("offline");
    } finally {
      ntfy.stop();
    }
  });

  it("fire-and-forget: onAlert never throws, synchronously or as an unhandled rejection", async () => {
    const dead = fakeNtfy();
    const port = new URL(dead.url).port;
    dead.stop(); // the endpoint is gone: every POST now refuses at the socket
    const pub = new PushPublisher(
      THRESHOLDS,
      config({ url: `http://127.0.0.1:${port}` }, { endpoints: [{ tier: "primary", url: `http://127.0.0.1:${port}`, enabled: true, timeout_s: 1 }] }),
    );
    pub.onAlert(record({ placed: false, id: "into-the-void" })); // must not throw now
    await new Promise((r) => setTimeout(r, 50)); // ...nor surface as an unhandled rejection here
    const v = pub.views();
    expect(v.endpoints[0].failed).toBe(1);
    expect(v.endpoints[0].delivered).toBe(0);
  });
});

describe("the shipped config and the disabled shape (§8)", () => {
  it("config/push.json parses, primary enabled, public fallback disabled by default", async () => {
    const { config: cfg } = await loadPushConfig(join(import.meta.dir, "..", "..", "..", "config", "push.json"));
    expect(cfg.enabled).toBe(true);
    expect(cfg.endpoints.length).toBe(2);
    expect(cfg.endpoints[0].tier).toBe("primary");
    expect(cfg.endpoints[0].enabled).toBe(true);
    expect(cfg.endpoints[1].tier).toBe("fallback");
    expect(cfg.endpoints[1].enabled).toBe(false); // the public instance ships off
    expect(cfg.endpoints[1].url).not.toMatch(/\/$/); // trailing slash normalised
  });

  it("a missing config file means disabled, not dead", async () => {
    const { config: cfg } = await loadPushConfig("Z:/definitely/not/here/push.json");
    expect(cfg.enabled).toBe(false);
    const ntfy = fakeNtfy();
    try {
      const pub = new PushPublisher(THRESHOLDS, cfg); // the disabled shape, injected
      await pub.deliverAlert(record({ mag: 7.3 })); // even an M7 publishes nothing
      expect(ntfy.seen.length).toBe(0);
      expect(pub.views().enabled).toBe(false);
    } finally {
      ntfy.stop();
    }
  });

  it("the ledger stays bounded", async () => {
    const ntfy = fakeNtfy();
    try {
      const pub = new PushPublisher(
        THRESHOLDS,
        config({ url: ntfy.url }, { publish: { min_interval_s: 0, strong_m: 5, max_m: 6, click_url: "", max_ledger: 3 } }),
      );
      for (let i = 0; i < 5; i++) await pub.deliverAlert(record({ mag: 4.2, placed: false, id: `p-${i}` }));
      expect(pub.views().ledger_size).toBe(3);
    } finally {
      ntfy.stop();
    }
  });
});
