/** VREM-NET entry point.
 *
 * One server through which all data flows (decision D1): one poller per
 * enabled upstream, records normalised into the O1 shape, fan-out over SSE.
 * Clients never touch an upstream directly.
 *
 * Usage:
 *   bun run net/start            — poll the registry's enabled sources
 *   bun run src/index.ts --replay <geojson> — replay a saved feed once, then
 *                                  serve. The seed of the Phase 4 replay
 *                                  catalog: same code path, fixed input.
 */

import { detectionEvent } from "./detect.ts";
import { FeltIngest } from "./felt.ts";
import { PushPublisher } from "../push/publisher.ts";
import { Geography } from "./geo.ts";
import { SourceHealth } from "./health.ts";
import { normaliseFeature } from "./normalise.ts";
import { NodeIngest } from "./node.ts";
import { attachP2P, p2pBootLine, type P2PRelay } from "../p2p/attach.ts";
import { Poller } from "./poller.ts";
import { WaveformProber } from "./prober.ts";
import { enabledSources, iso, loadConfig, reloadIfChanged, type LoadedConfig } from "./registry.ts";
import { RecordStore } from "./store.ts";
import type { AlertRecord, EventFeature, NodeDescriptor, SourceHealthView, StreamEvent } from "./types.ts";

const PORT = Number(process.env["VREM_NET_PORT"] ?? 8787);
const NODE_REGISTRY_PATH = process.env["VREM_NODES_PATH"] ?? "config/nodes.json";
const bootedAt = new Date();

const cfg = await loadConfig();
const geo = await Geography.load(cfg.region);
const store = new RecordStore(cfg.region);
const healths = new Map<string, SourceHealth>();

// Phone push (docs/push.md): the NET is the only ntfy publisher — D1 on the
// way out. Floors are the region's own alert thresholds, reused not re-derived.
const push = new PushPublisher({
  minAlertM: cfg.region.thresholds.min_magnitude_alert,
  neighbourAlertM: cfg.region.thresholds.min_magnitude_alert_neighbour,
});

const subscribers = new Set<(evt: StreamEvent) => void>();
const alertSubscribers = new Set<(evt: StreamEvent) => void>();
let p2p: P2PRelay | null = null; // the P2P relay mesh (docs/p2p-relay.md); null = configured off

// Community sensor nodes → the NET (docs/node-transport.md). A node is not an
// upstream: it creates no per-client path to anything, and D1 is unchanged.
// Zero registered nodes is the honest default — config/nodes.json is data, and
// until it exists every frame lands in `unregistered` quarantine, which is
// retained with full provenance but never reaches the record store.
const nodes = new NodeIngest(await loadNodeRegistry(), {
  geo,
  onRecords: (rows) => {
    for (const row of rows) {
      const outcome = store.ingest(row.record);
      broadcast({ type: "record", data: outcome.record, meta: { action: outcome.action, origin: "node" } });
      // A node record goes through mayTrigger unchanged. Its role comes from the
      // registry — default `verify` — so it cannot ground an alert whatever its
      // frame contains.
      if (!outcome.ageSuppressed && mayTrigger(outcome.record, (id) => healths.get(id)?.current === "live" && !id.startsWith("node:"))) {
        const evt: StreamEvent = { type: "alert", data: outcome.record };
        broadcast(evt);
        for (const send of alertSubscribers) {
          try {
            send(evt);
          } catch {
            alertSubscribers.delete(send);
          }
        }
        push.onAlert(outcome.record);
      }

      // Phase-2 exit (docs/phase2-exit.md): the same record, named for the
      // consumers of a LOCAL detection. Delta-only — see net/src/detect.ts.
      const det = detectionEvent(outcome.record, { origin: "node", age_suppressed: outcome.ageSuppressed });
      if (det) broadcast(det);
    }
  },
  onHealthChange: () => broadcastNodeHealth(),
});
// Felt reports — "¿Lo sentiste?" (Phase 3, docs/felt-reports.md). A person is
// the cheapest sensor. A report is an observation, never an alert: it is
// broadcast under its own named event and never reaches mayTrigger, so no
// report, and no flood of reports, can manufacture an alert.
const felt = await FeltIngest.load({
  region: cfg.region,
  geo,
  onReports: (rows) => {
    for (const row of rows) broadcast(felt.feltEvent(row));
  },
});

/** config/nodes.json — data, not code, exactly as config/sources.json is (O2).
 * Absent or unreadable is zero registered nodes, not a boot failure: a missing
 * file must never take the NET down (health-model.md: degraded, not dead). */
async function loadNodeRegistry(): Promise<NodeDescriptor[]> {
  try {
    const parsed = (await Bun.file(NODE_REGISTRY_PATH).json()) as { nodes?: NodeDescriptor[] };
    return parsed.nodes ?? [];
  } catch {
    console.log(`${iso(new Date())} no node registry at ${NODE_REGISTRY_PATH} — every node frame lands in unregistered quarantine`);
    return [];
  }
}

function broadcastNodeHealth(): void {
  const views = nodes.views();
  if (views.length) broadcast({ type: "health", data: views as unknown as SourceHealthView[] });
}

function broadcast(evt: StreamEvent): void {
  if (evt.type === "record" && !evt.meta?.["snapshot"]) p2p?.publish(evt.data as AlertRecord);
  for (const send of subscribers) {
    try {
      send(evt);
    } catch {
      subscribers.delete(send);
    }
  }
}

function makeContext(source: (typeof cfg.registry.sources)[number]) {
  return () => ({
    source,
    region: cfg.region,
    geo,
    // The freshness a datum carries is the source's state at retrieval.
    // Defensive before the first poll registers a health entry: a datum then
    // is replay/history, and the store's age guard handles it.
    freshness: healths.get(source.source_id)?.freshnessForRecord(Date.now()) ?? "stale",
    retrievedAt: new Date(),
  });
}

function startPollers(): void {
  for (const source of enabledSources(cfg)) {
    if (source.kind !== "event-catalogue") {
      // Waveform INGEST arrives with Phase 2 (SeedLink/slagg sidecar per D4).
      // Health, however, is measurable today: the prober asks the source's
      // dataselect endpoint bracketing questions per docs/health-model.md.
      const h = new SourceHealth(source.source_id, source.freshness.stale_after_s, source.freshness.offline_after_s);
      healths.set(source.source_id, h);
      new WaveformProber(source, h).start();
      console.log(`${iso(new Date())} [${source.source_id}] waveform prober started (ingest itself is Phase 2)`);
      continue;
    }
    const h = new SourceHealth(source.source_id, source.freshness.stale_after_s, source.freshness.offline_after_s);
    healths.set(source.source_id, h);
    const poller = new Poller(
      source,
      h,
      makeContext(source),
      store,
      {
        onRecords: (rows) => {
          for (const row of rows) {
            broadcast({ type: "record", data: row.record, meta: { action: row.action } });
            if (!row.ageSuppressed && mayTrigger(row.record, (id) => healths.get(id)?.current === "live")) {
              const evt: StreamEvent = { type: "alert", data: row.record };
              broadcast(evt);
              for (const send of alertSubscribers) {
                try {
                  send(evt);
                } catch {
                  alertSubscribers.delete(send);
                }
              }
              push.onAlert(row.record);
            }
          }
        },
      },
      async () => {
        const next = await reloadIfChanged(cfg);
        if (next !== cfg) Object.assign(cfg, next);
      },
    );
    poller.start();
    console.log(`${iso(new Date())} [${source.source_id}] poller started (every ${source.poll.interval_s}s, role ${source.role})`);
  }
}

/** Trigger policy (build order B3): only anchor/confirm sources at `live` may
 * ground an alert — verify sources (R1818's ~1 h) never trigger, whatever
 * their state, and a placeholder never does. Roles come from the registry;
 * this function is the only gate. Pure so the policy is testable without a
 * running NET. */
export function mayTrigger(record: AlertRecord, isLive: (sourceId: string) => boolean): boolean {
  return record.sources.some((s) => (s.role === "anchor" || s.role === "confirm") && isLive(s.source_id));
}

function healthViews(now: number): SourceHealthView[] {
  return cfg.registry.sources.map((s) => {
    const h = healths.get(s.source_id);
    return h
      ? h.view(now, s.name, s.role, s.enabled)
      : { source_id: s.source_id, name: s.name, role: s.role, enabled: s.enabled, state: "connecting" as const, newest_datum_age_s: null, consecutive_failures: 0, last_success_at_utc: null };
  });
}

const server = Bun.serve({
  port: PORT,
  async fetch(req): Promise<Response> {
    const url = new URL(req.url);
    const now = Date.now();
    if (url.pathname === "/stream") {
      let controller!: ReadableStreamDefaultController<Uint8Array>;
      const enc = new TextEncoder();
      const stream = new ReadableStream({
        start(c) {
          controller = c;
          const send = (evt: StreamEvent) =>
            controller.enqueue(enc.encode(`event: ${evt.type}\ndata: ${JSON.stringify(evt)}\n\n`));
          subscribers.add(send);
          // Snapshot on connect: what the NET holds right now, then health.
          for (const r of store.all().slice(0, 50)) send({ type: "record", data: r, meta: { snapshot: true } });
          send({ type: "health", data: healthViews(now) });
        },
        cancel() {
          for (const send of subscribers) {
            // Match by identity is not possible through the closure; the
            // broadcast loop prunes throwers, so nothing to do here.
          }
        },
      });
      return new Response(stream, {
        headers: {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
          connection: "keep-alive",
        },
      });
    }
    if (url.pathname === "/alerts") {
      let mySend: ((evt: StreamEvent) => void) | null = null;
      const enc = new TextEncoder();
      const stream = new ReadableStream({
        start(c) {
          mySend = (evt: StreamEvent) => c.enqueue(enc.encode(`event: ${evt.type}
data: ${JSON.stringify(evt)}

`));
          alertSubscribers.add(mySend);
          mySend({ type: "health", data: healthViews(now) });
        },
        cancel() {
          if (mySend) alertSubscribers.delete(mySend);
        },
      });
      return new Response(stream, {
        headers: { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" },
      });
    }
    if (url.pathname === "/health") {
      return Response.json({ booted_at: iso(bootedAt), sources: healthViews(now) });
    }
    if (url.pathname === "/ingest/node" && req.method === "POST") {
      return handleNodeIngest(req, now);
    }
    if (url.pathname === "/node/health") {
      return Response.json({ nodes: nodes.views(now), outages: nodes.outages(0, now) });
    }
    if (url.pathname === "/node/observations") {
      const node_id = url.searchParams.get("node_id");
      if (!node_id) return new Response("node_id required", { status: 400 });
      return Response.json({
        node_id,
        // `unknown` is the only honest answer when there is no data. There is
        // no "no shaking" — a silent node has stopped reporting, which says
        // nothing at all about the ground (node-transport.md §4).
        coverage: nodes.coverage(node_id, now - 3_600_000, now, now),
        observations: nodes.observations(node_id, Number(url.searchParams.get("limit") ?? 200)),
      });
    }
    if (url.pathname === "/felt" && req.method === "POST") {
      return felt.handlePost(req, now);
    }
    if (url.pathname === "/felt/aggregate") {
      return felt.handleAggregate(url, now);
    }
    if (url.pathname === "/push/health") {
      return Response.json(push.views(now));
    }
    if (url.pathname === "/records") {
      return Response.json({ records: store.all().slice(0, Number(url.searchParams.get("limit") ?? 50)) });
    }
    if (url.pathname === "/") {
      return Response.json({
        name: "VREM-NET",
        registry_version: cfg.registry.registry_version,
        region: cfg.region.name,
        endpoints: [
          "/stream (SSE: record|alert|health)",
          "/alerts (SSE: alert only)",
          "/records",
          "/health",
          "POST /ingest/node (community sensor node frames — docs/node-transport.md)",
          "/node/health",
          "/node/observations?node_id=",
          "POST /felt (felt reports — docs/felt-reports.md)",
          "/felt/aggregate (per-municipio decayed aggregates)",
          "/push/health (phone push — docs/push.md)",
        ],
        rule: "N clients must never become N upstream requests (D1)",
      });
    }
    return new Response("not found", { status: 404 });
  },
});

// --- P2P relay mesh (docs/p2p-relay.md). Off unless configured: with no
// config/p2p.json and no VREM_P2P_SEEDS the NET constructs no relay and
// behaves exactly as before — direct SSE fan-out, no sockets. Configured, it
// gossips every locally broadcast record (see broadcast()) and feeds mesh
// arrivals through the same store + trigger policy as every other path.
try {
  p2p = await attachP2P({
    store,
    broadcast,
    mayTrigger,
    isLive: (id) => healths.get(id)?.current === "live" && !id.startsWith("node:"),
    onAlert: (evt) => {
      for (const send of alertSubscribers) {
        try {
          send(evt);
        } catch {
          alertSubscribers.delete(send);
        }
      }
    },
  });
  console.log(p2pBootLine(p2p));
} catch {
  console.log(`${iso(new Date())} p2p config unreadable — relay stays off (degrade path unchanged)`);
}

/** One POST from a sensor node. Every refusal carries a machine-readable
 * `reason` the node can act on — see docs/node-transport.md §8. A node cannot
 * act on "400 Bad Request"; it can act on `live-frame-too-old`. */
async function handleNodeIngest(req: Request, now: number): Promise<Response> {
  const auth = req.headers.get("authorization");
  const token = auth?.startsWith("Bearer ") ? auth.slice(7) : null;
  let bodyBytes = 0;
  let parsed: unknown;
  try {
    const text = await req.text();
    bodyBytes = new TextEncoder().encode(text).byteLength;
    parsed = JSON.parse(text);
  } catch {
    return Response.json({ status: 400, reason: "malformed-frame", detail: "body is not JSON" }, { status: 400 });
  }
  const out = nodes.ingest(bodyBytes, parsed, token, now);
  if (out.status === 200) {
    return Response.json({
      status: 200,
      duplicate: out.duplicate ?? false,
      node_id: out.outcome?.node_id,
      trust: out.outcome?.trust,
      delivery: out.outcome?.delivery,
      observations_accepted: out.outcome?.observations_accepted ?? 0,
      // The NET's clock, echoed so the node can measure its own drift against
      // the one clock that counts.
      received_at_utc: iso(new Date(now)),
    });
  }
  return Response.json(
    { status: out.status, reason: out.reason, detail: out.detail, received_at_utc: iso(new Date(now)) },
    { status: out.status, headers: out.retry_after_s ? { "retry-after": String(out.retry_after_s) } : {} },
  );
}

// Health ticks even without successful polls: staleness is a property of the
// clock as much as of the source.
//
// The interval is a seam for the same reason VREM_NODE_SILENT_AFTER_S is: the
// silence test needs to observe a tick WITHOUT waiting out the production
// cadence. Production keeps 30 s — five missed posts of slack against a 60 s
// node — and nothing else in the NET keys off it.
const HEALTH_INTERVAL_MS = Number(process.env["VREM_HEALTH_INTERVAL_MS"] ?? 30_000);
setInterval(() => {
  const now = Date.now();
  for (const h of healths.values()) h.tick(now);
  // Nodes too: a node that stops sending must be noticed WITHOUT waiting for it
  // to send again. That is the whole of the silence-is-not-absence rule — the
  // NET has to know a node went quiet in order to say "unknown", never "quiet".
  nodes.tick(now);
  broadcast({ type: "health", data: healthViews(now) });
  broadcastNodeHealth();
}, HEALTH_INTERVAL_MS);

// --- replay mode: one saved feed through the exact live path, then serve ---
const replayIdx = process.argv.indexOf("--replay");
if (replayIdx !== -1) {
  const file = process.argv[replayIdx + 1];
  if (!file) {
    console.error("--replay needs a geojson file");
    process.exit(1);
  }
  const feed = (await Bun.file(file).json()) as { features: EventFeature[] };
  const source = cfg.registry.sources.find((s) => s.source_id === "usgs")!;
  const ctx = { ...makeContext(source)(), freshness: "live" as const, retrievedAt: new Date() };
  let n = 0;
  for (const f of feed.features) {
    const { record } = normaliseFeature(f, ctx);
    if (!record) continue;
    const outcome = store.ingest(record);
    broadcast({ type: "record", data: outcome.record, meta: { replay: true } });
    if (mayTrigger(outcome.record, () => true)) broadcast({ type: "alert", data: outcome.record });
    push.onAlert(outcome.record);
    n += 1;
  }
  console.log(`replayed ${n} records from ${file}`);
}

console.log(`${iso(new Date())} VREM-NET listening on :${PORT} — ${enabledSources(cfg).length} pollers, ${store.all().length} records held`);
startPollers();

process.on("SIGINT", () => {
  console.log(`${iso(new Date())} shutting down`);
  server.stop(true);
  process.exit(0);
});

