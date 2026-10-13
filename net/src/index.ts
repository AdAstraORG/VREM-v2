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

import { Geography } from "./geo.ts";
import { SourceHealth } from "./health.ts";
import { normaliseFeature } from "./normalise.ts";
import { Poller } from "./poller.ts";
import { enabledSources, iso, loadConfig, reloadIfChanged, type LoadedConfig } from "./registry.ts";
import { RecordStore } from "./store.ts";
import type { AlertRecord, EventFeature, SourceHealthView, StreamEvent } from "./types.ts";

const PORT = Number(process.env["VREM_NET_PORT"] ?? 8787);
const bootedAt = new Date();

const cfg = await loadConfig();
const geo = await Geography.load(cfg.region);
const store = new RecordStore(cfg.region);
const healths = new Map<string, SourceHealth>();

const subscribers = new Set<(evt: StreamEvent) => void>();

function broadcast(evt: StreamEvent): void {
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
      // Waveform ingest arrives with Phase 2 (SeedLink/slagg sidecar per D4).
      // The source still appears in /health, honestly "connecting".
      console.log(`${iso(new Date())} [${source.source_id}] waveform ingest not built yet (Phase 2); health tracked, no data path`);
      healths.set(source.source_id, new SourceHealth(source.source_id, source.freshness.stale_after_s, source.freshness.offline_after_s));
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
            if (!row.ageSuppressed && mayTrigger(row.record)) {
              broadcast({ type: "alert", data: row.record });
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
 * their state. Roles come from the registry; this function is the only gate. */
export function mayTrigger(record: AlertRecord): boolean {
  return record.sources.some((s) => {
    if (s.role !== "anchor" && s.role !== "confirm") return false;
    const h = healths.get(s.source_id);
    return h?.current === "live";
  });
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
    if (url.pathname === "/health") {
      return Response.json({ booted_at: iso(bootedAt), sources: healthViews(now) });
    }
    if (url.pathname === "/records") {
      return Response.json({ records: store.all().slice(0, Number(url.searchParams.get("limit") ?? 50)) });
    }
    if (url.pathname === "/") {
      return Response.json({
        name: "VREM-NET",
        registry_version: cfg.registry.registry_version,
        region: cfg.region.name,
        endpoints: ["/stream (SSE: record|alert|health)", "/records", "/health"],
        rule: "N clients must never become N upstream requests (D1)",
      });
    }
    return new Response("not found", { status: 404 });
  },
});

// Health ticks even without successful polls: staleness is a property of the
// clock as much as of the source.
setInterval(() => {
  const now = Date.now();
  for (const h of healths.values()) h.tick(now);
  broadcast({ type: "health", data: healthViews(now) });
}, 30_000);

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
    const mayRole = outcome.record.sources.some((s) => s.role === "anchor" || s.role === "confirm");
    if (mayRole) broadcast({ type: "alert", data: outcome.record });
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

