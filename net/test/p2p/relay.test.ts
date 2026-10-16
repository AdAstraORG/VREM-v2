/** Relay transport tests -- docs/p2p-relay.md sections 4, 6 and 13.
 *
 * Everything here runs over real Bun sockets on OS-assigned ports, in one
 * process: the two-peer proof, the loop topology that must deliver exactly
 * once, TTL expiry, the no-peer degrade rule, and the tail/poll rung. The
 * doc's test plan (section 13) names them; these are those tests. */

import { afterAll, describe, expect, it } from "bun:test";

import { seenId } from "../../p2p/canonical.ts";
import { Relay } from "../../p2p/relay.ts";
import { attachP2P } from "../../p2p/attach.ts";
import { P2P_DEFAULTS, type DeliveryMeta, type P2PConfig, type P2PEnvelope } from "../../p2p/types.ts";
import type { AlertRecord, StreamEvent } from "../../src/types.ts";

const kept: Relay[] = [];
afterAll(() => {
  for (const r of kept) r.stop();
});

let made = 0;

function makeRecord(over: Record<string, unknown> = {}): AlertRecord {
  made += 1;
  const t = new Date(Date.now() - 60_000).toISOString();
  return {
    schema_version: 3,
    record_id: crypto.randomUUID(),
    kind: "authoritative-event",
    status: "provisional",
    event: {
      origin_time_utc: t,
      location: { latitude: 10.5, longitude: -66.9, depth_km: 10 },
      magnitude: {
        value: 5.2,
        type: "mb",
        uncalibrated: false,
        provenance: { kind: "source", source_ref: `usgs:test-${made}` },
      },
    },
    sources: [{ source_id: "usgs", source_event_id: `test-${made}`, retrieved_at_utc: t, freshness: "live", role: "anchor" }],
    derived: {},
    issued_at_utc: t,
    ...over,
  } as AlertRecord;
}

function makeEnvelope(record: AlertRecord, origin: string, ttl: number): P2PEnvelope {
  return { v: 1, origin, seq: 1, ttl, sent_at_utc: new Date().toISOString(), hash: seenId(record), record };
}

function mkcfg(over: Partial<P2PConfig> = {}): P2PConfig {
  return {
    origin: crypto.randomUUID(),
    listen: { enabled: true, port: 0 },
    advertise: null,
    seeds: [],
    maxPeers: 8,
    maxFrameBytes: P2P_DEFAULTS.maxFrameBytes,
    backlog: P2P_DEFAULTS.backlog,
    seen: { maxEntries: P2P_DEFAULTS.seenMaxEntries, windowMs: P2P_DEFAULTS.seenWindowMs },
    pollMs: P2P_DEFAULTS.pollMs,
    dialMs: { base: 20, max: 100 },
    ...over,
  };
}

type Delivery = { record: AlertRecord; meta: DeliveryMeta };

function collector() {
  const got: Delivery[] = [];
  return {
    got,
    deps: {
      onRecord: (record: AlertRecord, meta: DeliveryMeta) => {
        got.push({ record, meta });
      },
    },
  };
}

async function startRelay(over: Partial<P2PConfig> = {}): Promise<{ r: Relay; got: Delivery[] }> {
  const c = collector();
  const r = new Relay(mkcfg(over), c.deps);
  await r.start();
  kept.push(r);
  return { r, got: c.got };
}

function urlOf(r: Relay): string {
  if (r.port === null) throw new Error("relay is not listening");
  return `ws://127.0.0.1:${r.port}/p2p`;
}

async function waitFor(cond: () => boolean, ms = 5000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error("timed out waiting for the mesh");
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}

const settle = (ms = 150) => new Promise((resolve) => setTimeout(resolve, ms));

// --- section 13 test 1: two in-process peers -----------------------------------

describe("two in-process peers", () => {
  it("deliver exactly once, in both directions, over a dial-out connection", async () => {
    const a = await startRelay();
    const b = await startRelay();

    // B cannot rely on being reachable; it dials out, and gossip flows both
    // ways over that one socket (section 6).
    b.r.connect(urlOf(a.r));
    await waitFor(() => a.r.peerCount >= 1 && b.r.peerCount >= 1 && a.r.peerOrigins().every((o) => o !== null));

    const ra = makeRecord();
    a.r.publish(ra);
    await waitFor(() => b.got.length >= 1);
    expect(b.got.length).toBe(1);
    expect(b.got[0]!.record.record_id).toBe(ra.record_id);
    expect(b.got[0]!.meta.via).toBe("ws");
    expect(b.got[0]!.meta.peer).toBe(a.r.cfg.origin);

    const rb = makeRecord();
    b.r.publish(rb);
    await waitFor(() => a.got.length >= 1);
    expect(a.got.length).toBe(1);
    expect(a.got[0]!.record.record_id).toBe(rb.record_id);

    // The same bytes arriving from a third origin are a duplicate: dropped
    // before delivery and before forwarding (section 4).
    b.r.receive(makeEnvelope(ra, "third-party", 8), { peerOrigin: "third-party", via: "ws" });
    expect(b.got.length).toBe(1);
    expect(b.r.stats.droppedDuplicate).toBe(1);

    // Republishing the same record locally is inert too: the origin's own
    // seen-set already holds it.
    a.r.publish(ra);
    expect(a.r.stats.published).toBe(1);
    expect(b.got.length).toBe(1);
  });

  it("forward an accepted frame onward to a third peer", async () => {
    const a = await startRelay();
    const b = await startRelay();
    const c = await startRelay();
    b.r.connect(urlOf(a.r));
    c.r.connect(urlOf(b.r));
    await waitFor(() => a.r.peerCount >= 1 && b.r.peerCount >= 2);

    const rec = makeRecord();
    // Arrives at B from a peer that is not in this topology (the test seam).
    b.r.receive(makeEnvelope(rec, "peer-z", 8), { peerOrigin: "peer-z", via: "ws" });
    await waitFor(() => c.got.length >= 1);
    expect(c.got[0]!.record.record_id).toBe(rec.record_id);
    expect(c.got[0]!.meta.origin).toBe("peer-z");
  });
});

// --- section 13 test 2: the loop topology ----------------------------------------

describe("loop topology: A seeds B, B seeds C, C seeds A", () => {
  it("delivers the record exactly once everywhere and drops the homecoming", async () => {
    const a = await startRelay();
    const b = await startRelay();
    const c = await startRelay();
    a.r.setAdvertise(urlOf(a.r));
    b.r.setAdvertise(urlOf(b.r));
    c.r.setAdvertise(urlOf(c.r));
    a.r.connect(urlOf(b.r));
    b.r.connect(urlOf(c.r));
    c.r.connect(urlOf(a.r));
    // Peer exchange completes the mesh: every relay ends up with two or more
    // connections, which is what makes the loop real.
    await waitFor(() => a.r.peerCount >= 2 && b.r.peerCount >= 2 && c.r.peerCount >= 2);

    const rec = makeRecord();
    a.r.publish(rec);
    await waitFor(() => b.got.length >= 1 && c.got.length >= 1);
    await settle(); // let any straggler copies arrive; they must not deliver

    expect(b.got.length).toBe(1);
    expect(c.got.length).toBe(1);
    // The origin never re-delivers to itself: C's forward of A's own frame is
    // stopped by the own-origin check before the seen-set is consulted.
    expect(a.got.length).toBe(0);
    expect(a.r.stats.droppedLoop).toBeGreaterThanOrEqual(1);
    expect(a.r.stats.published).toBe(1);
    // And the mesh DID carry duplicates -- the seen-sets ate them all.
    expect(b.r.stats.droppedDuplicate + c.r.stats.droppedDuplicate).toBeGreaterThanOrEqual(1);
  });
});

// --- section 13 test 3: TTL expiry -------------------------------------------------

describe("hop TTL", () => {
  it("a frame entering at ttl 1 is delivered at the first hop and dies there", async () => {
    const a = await startRelay();
    const b = await startRelay();
    const c = await startRelay();
    a.r.connect(urlOf(b.r));
    b.r.connect(urlOf(c.r));
    await waitFor(() => b.r.peerCount >= 2);

    // A pure chain: no advertise set anywhere, so no exchange back-edges.
    const r1 = makeRecord();
    a.r.receive(makeEnvelope(r1, "peer-z", 1), { peerOrigin: "peer-z", via: "ws" });
    await waitFor(() => a.got.length >= 1);
    expect(a.got.length).toBe(1);
    await settle();
    expect(b.got.length).toBe(0);
    expect(c.got.length).toBe(0);
    expect(a.r.stats.droppedTtl).toBe(1);

    // One more hop of budget travels exactly one hop further.
    const r2 = makeRecord();
    a.r.receive(makeEnvelope(r2, "peer-z", 2), { peerOrigin: "peer-z", via: "ws" });
    await waitFor(() => b.got.length >= 1);
    expect(b.got.length).toBe(1);
    await settle();
    expect(c.got.length).toBe(0);
    expect(b.r.stats.droppedTtl).toBe(1);
  });
});

// --- section 13 test 4: no-peer degrade (section 9) ---------------------------------

describe("no-peer degrade", () => {
  it("opens nothing, delivers nothing, and publishing into it is a no-op", async () => {
    const { r, got } = await startRelay({ listen: { enabled: false, port: 0 } });
    expect(r.port).toBeNull();
    expect(r.peerCount).toBe(0);

    const rec = makeRecord();
    expect(() => r.publish(rec)).not.toThrow();
    expect(r.stats.published).toBe(1);
    // The origin does not deliver to itself: its NET already holds the record.
    expect(got.length).toBe(0);
    await settle();
    expect(got.length).toBe(0);
  });

  it("attachP2P with no config returns off, constructing no relay", async () => {
    const deps = { store: {} as never, broadcast: () => {}, mayTrigger: () => false, isLive: () => false, onAlert: () => {} };
    const relay = await attachP2P(deps, { VREM_P2P_PATH: "test/p2p/fixtures/no-such-config.json" });
    expect(relay).toBeNull();
  });
});

// --- section 13, the poll rung (section 6) -------------------------------------------

describe("the tail endpoint and the poll rung", () => {
  it("serves the log, and a peer that cannot hold a socket still receives through it", async () => {
    const a = await startRelay();
    const rec = makeRecord();
    a.r.publish(rec);

    const res = await fetch(`http://127.0.0.1:${a.r.port}/p2p/tail`);
    expect(res.ok).toBe(true);
    const body = (await res.json()) as { v: number; envelopes: P2PEnvelope[] };
    expect(body.v).toBe(1);
    expect(body.envelopes).toHaveLength(1);
    expect(body.envelopes[0]!.hash).toBe(seenId(rec));

    // The NAT'd relay: no listener, no socket -- it polls and feeds the
    // response through the identical receive path (section 6).
    const b = await startRelay({ listen: { enabled: false, port: 0 } });
    await b.r.pollOnce(urlOf(a.r));
    expect(b.got.length).toBe(1);
    expect(b.got[0]!.record.record_id).toBe(rec.record_id);
    expect(b.got[0]!.meta.via).toBe("poll");

    // A second poll is a seen-duplicate, not a second delivery.
    await b.r.pollOnce(urlOf(a.r));
    expect(b.got.length).toBe(1);
    expect(b.r.stats.droppedDuplicate).toBe(1);
  });
});

// --- section 8: garbage is dropped, never forwarded ------------------------------------

describe("corrupt and invalid frames", () => {
  it("are dropped before delivery and before forwarding", async () => {
    const a = await startRelay();
    const b = await startRelay();
    b.r.connect(urlOf(a.r));
    await waitFor(() => a.r.peerCount >= 1 && b.r.peerCount >= 1);

    // A valid frame from a foreign origin still forwards (control).
    const good = makeRecord();
    a.r.receive(makeEnvelope(good, "peer-z", 8), { peerOrigin: "peer-z", via: "ws" });
    await waitFor(() => b.got.length >= 1);

    // Tampered content: the recomputed hash no longer matches the declared one.
    const tampered = makeEnvelope(makeRecord(), "peer-z", 8);
    tampered.record.event.magnitude.value = 9.9;
    a.r.receive(tampered, { peerOrigin: "peer-z", via: "ws" });
    expect(a.r.stats.droppedBadHash).toBe(1);

    // Structurally invalid record (empty sources) with a correct hash.
    const invalid = makeRecord({ sources: [] });
    a.r.receive(makeEnvelope(invalid, "peer-z", 8), { peerOrigin: "peer-z", via: "ws" });
    expect(a.r.stats.droppedInvalid).toBe(1);

    // An over-cap frame never reaches validation.
    const big = await startRelay({ maxFrameBytes: 10 });
    big.r.receive(makeEnvelope(makeRecord(), "peer-z", 8), { peerOrigin: "peer-z", via: "ws" });
    expect(big.r.stats.droppedOversize).toBe(1);

    // An own-origin frame comes home and is dropped at the door (section 5).
    const ours = makeRecord();
    const home = makeEnvelope(ours, a.r.cfg.origin, 8);
    a.r.receive(home, { peerOrigin: "peer-z", via: "ws" });
    expect(a.r.stats.droppedLoop).toBe(1);

    await settle();
    expect(b.got.length).toBe(1); // nothing invalid was ever forwarded
  });

  it("close the connection of a peer that floods invalid frames", async () => {
    const a = await startRelay();
    // A raw socket, not another Relay: the flood rule must hold for any peer.
    const ws = new WebSocket(urlOf(a.r));
    await new Promise<void>((resolve) => {
      ws.onopen = () => resolve();
    });
    let closed = false;
    ws.onclose = () => {
      closed = true;
    };
    for (let i = 0; i < 40 && !closed; i++) {
      ws.send(JSON.stringify({ m: "junk" }));
      await settle(1);
    }
    await waitFor(() => closed, 2000);
    expect(closed).toBe(true);
    // Every junk frame was counted before the cut-off; the seen-set bounded
    // the work each one cost to one parse (section 8).
    expect(a.r.stats.droppedInvalid).toBeGreaterThanOrEqual(33);
  });
});

// --- section 5 and section 11: caps and the no-self-dial rule ----------------------------

describe("caps", () => {
  it("the peer cap refuses inbound connections past maxPeers", async () => {
    const hub = await startRelay({ maxPeers: 1 });
    const p1 = await startRelay();
    const p2 = await startRelay();
    p1.r.connect(urlOf(hub.r));
    await waitFor(() => hub.r.peerCount === 1);
    p2.r.connect(urlOf(hub.r));
    await settle();
    expect(hub.r.peerCount).toBe(1);
    expect(p2.r.peerCount).toBe(0);
  });

  it("a relay that dials itself is closed and cooled down", async () => {
    const a = await startRelay();
    a.r.setAdvertise(urlOf(a.r));
    a.r.connect(urlOf(a.r));
    await settle();
    expect(a.r.peerCount).toBe(0);
    a.r.connect(urlOf(a.r)); // cooled down: no second dial storm
    await settle();
    expect(a.r.peerCount).toBe(0);
  });
});

// --- the NET wiring: mesh arrivals ride the same store and trigger policy ---------------

describe("attachP2P: mesh ingest is NET ingest", () => {
  it("feeds records through the store, broadcasts, and alerts only via mayTrigger", async () => {
    const events: StreamEvent[] = [];
    const store = {
      ingest: (record: AlertRecord) => ({ action: "inserted" as const, record, ageSuppressed: false }),
    };
    const deps = {
      store: store as never,
      broadcast: (evt: StreamEvent) => events.push(evt),
      mayTrigger: (record: AlertRecord) => record.sources.some((s) => s.role === "anchor" || s.role === "confirm"),
      isLive: () => true,
      onAlert: () => {},
    };
    const relay = await attachP2P(deps, {
      VREM_P2P_PATH: "test/p2p/fixtures/no-such-config.json",
      VREM_P2P_SEEDS: "ws://127.0.0.1:1/p2p", // unreachable: the relay is up, the mesh is not
    });
    expect(relay).not.toBeNull();
    kept.push(relay!);

    const rec = makeRecord(); // anchor source: this NET's policy alerts
    relay!.receive(makeEnvelope(rec, "peer-x", 8));
    await waitFor(() => events.length >= 2);
    expect(events[0]!.type).toBe("record");
    expect((events[0]!.data as AlertRecord).record_id).toBe(rec.record_id);
    expect(events[1]!.type).toBe("alert");

    // The duplicate makes no new events: exactly-once reaches the SSE bus too.
    relay!.receive(makeEnvelope(rec, "peer-y", 8));
    expect(events.length).toBe(2);

    // A verify-only record arrives, is stored, but never alerts.
    const verifyOnly = makeRecord({ sources: [{ source_id: "am-r1818", source_event_id: "x", retrieved_at_utc: new Date().toISOString(), freshness: "live", role: "verify" }] });
    relay!.receive(makeEnvelope(verifyOnly, "peer-x", 8));
    await waitFor(() => events.length >= 3);
    expect(events.length).toBe(3);
    expect(events.every((e) => e.type === "record" || e.data === events[1]!.data)).toBe(true);
  });
});
