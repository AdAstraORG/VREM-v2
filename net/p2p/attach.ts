/** NET wiring for the relay -- docs/p2p-relay.md sections 9-10.
 *
 * This is the only file that knows how a mesh record enters the NET: the same
 * store, the same trigger policy (`mayTrigger` + live healths), the same
 * broadcast bus as the poller and node paths. Nothing here opens a second
 * backbone -- mesh arrivals are ingest, not a new architecture.
 *
 * OFF unless configured (section 9): no config/p2p.json and no VREM_P2P_SEEDS
 * means `loadP2PConfig` returns null and the NET behaves exactly as it did
 * before this file existed. That is the tested default, on purpose.
 *
 * The config file is data, not code -- the same rule as config/sources.json
 * and config/nodes.json. The code lane deliberately does not commit one: an
 * absent file is the off state, and ops adds the file when a community relay
 * is stood up.
 */

import { normalizePeerUrl, Relay } from "./relay.ts";
import { P2P_DEFAULTS, type P2PConfig } from "./types.ts";
import { iso, type AlertRecord, type StreamEvent } from "../src/types.ts";
import type { RecordStore } from "../src/store.ts";

export type P2PRelay = Relay;

export interface P2PAttachDeps {
  store: RecordStore;
  broadcast: (evt: StreamEvent) => void;
  /** The NET's own trigger policy, passed in -- never reimplemented here. */
  mayTrigger: (record: AlertRecord, isLive: (sourceId: string) => boolean) => boolean;
  isLive: (sourceId: string) => boolean;
  /** The /alerts-only SSE set, which broadcast() deliberately does not feed. */
  onAlert: (evt: StreamEvent) => void;
}

type Env = Record<string, string | undefined>;

/** Config precedence: file first (VREM_P2P_PATH, default config/p2p.json),
 * then per-key env overrides. Null = off. */
export async function loadP2PConfig(env: Env = process.env): Promise<P2PConfig | null> {
  let file: Record<string, unknown> = {};
  const path = env["VREM_P2P_PATH"] ?? "config/p2p.json";
  try {
    const parsed: unknown = await Bun.file(path).json();
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) file = parsed as Record<string, unknown>;
  } catch {
    /* absent or unreadable: env-only, and env-only with nothing set is off */
  }

  const listen = (isObj(file["listen"]) ? file["listen"] : {}) as Record<string, unknown>;
  const envListen = env["VREM_P2P_LISTEN"];
  const listenEnabled = envListen !== undefined ? envListen === "1" || envListen === "true" : listen["enabled"] === true;
  const rawSeeds = env["VREM_P2P_SEEDS"] ? env["VREM_P2P_SEEDS"].split(",") : seedsOf(file);
  const seeds = rawSeeds.map((s) => normalizePeerUrl(s)).filter((s): s is string => s !== null);
  const port = Number(env["VREM_P2P_PORT"] ?? listen["port"] ?? P2P_DEFAULTS.port);

  // The off rule: nothing to dial and nobody to accept -- the NET must not
  // construct a relay at all (section 9).
  if (!seeds.length && !listenEnabled) return null;

  const origin = env["VREM_P2P_ORIGIN"] ?? (str(file["origin"]) ? (file["origin"] as string) : crypto.randomUUID());
  return {
    origin,
    listen: { enabled: listenEnabled, port: Number.isFinite(port) ? port : P2P_DEFAULTS.port },
    advertise: env["VREM_P2P_ADVERTISE"] ?? (str(file["advertise"]) ? (file["advertise"] as string) : null),
    seeds,
    maxPeers: P2P_DEFAULTS.maxPeers,
    maxFrameBytes: P2P_DEFAULTS.maxFrameBytes,
    backlog: P2P_DEFAULTS.backlog,
    seen: { maxEntries: P2P_DEFAULTS.seenMaxEntries, windowMs: P2P_DEFAULTS.seenWindowMs },
    pollMs: P2P_DEFAULTS.pollMs,
    dialMs: { base: P2P_DEFAULTS.dialBaseMs, max: P2P_DEFAULTS.dialMaxMs },
  };
}

/** Build and start the relay, or return null when off. The onRecord path is
 * the node-ingest pattern from net/src/index.ts, with one refinement: a frame
 * whose ingest is byte-identical to what the store holds (action "unchanged")
 * is not re-broadcast -- the mesh's exactly-once would be pointless if the
 * local fan-out re-announced what nobody changed. Updates and merges still
 * broadcast, and the alert decision is the NET's own, age guard included. */
export async function attachP2P(deps: P2PAttachDeps, env: Env = process.env): Promise<P2PRelay | null> {
  const cfg = await loadP2PConfig(env);
  if (!cfg) return null;
  const relay = new Relay(cfg, {
    onRecord: (record, meta) => {
      const outcome = deps.store.ingest(record);
      if (outcome.action !== "unchanged") {
        deps.broadcast({ type: "record", data: outcome.record, meta: { action: outcome.action, origin: "p2p", via: meta.via } });
      }
      if (!outcome.ageSuppressed && deps.mayTrigger(outcome.record, deps.isLive)) {
        const evt: StreamEvent = { type: "alert", data: outcome.record };
        deps.broadcast(evt);
        deps.onAlert(evt);
      }
    },
  });
  await relay.start();
  return relay;
}

function isObj(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function seedsOf(file: Record<string, unknown>): string[] {
  const raw = file["seeds"];
  return Array.isArray(raw) ? raw.filter((s): s is string => typeof s === "string") : [];
}

/** Boot-log helper so `bun run net/start` says what the mesh is doing. */
export function p2pBootLine(relay: P2PRelay | null): string {
  if (!relay) return `${iso(new Date())} p2p relay off (no config/p2p.json, no VREM_P2P_SEEDS) -- direct SSE only`;
  return `${iso(new Date())} p2p relay on: ${relay.summary()}`;
}
