/** Wire shapes for the relay -- docs/p2p-relay.md sections 1-2. The record
 * inside an envelope is the O1 AlertRecord and only the O1 AlertRecord; the
 * envelope is the mesh's own minimal bookkeeping around it. */

import type { AlertRecord } from "../src/types.ts";

export interface P2PEnvelope {
  v: 1;
  /** The relay that originated the frame. Never mutated in transit. */
  origin: string;
  /** Monotonically increasing per origin session, starts at 1. An ordering
   * hint, never an identity: identity is the hash (section 2). */
  seq: number;
  /** Hops remaining. Every forwarder spends one; 0 ends the frame. */
  ttl: number;
  /** The origin's stamp. Advisory, like a node frame's sent_at_utc. */
  sent_at_utc: string;
  /** sha256 over the canonical record -- the seen-id (section 3). Recomputed,
   * never trusted, on every receiver. */
  hash: string;
  record: AlertRecord;
}

export type P2PWireMessage =
  | { m: "hello"; v: 1; origin: string; peers: string[] }
  | { m: "frame"; e: P2PEnvelope };

export interface P2PConfig {
  origin: string;
  listen: { enabled: boolean; port: number };
  /** This relay's own public ws:// URL, exchanged in hello. Null when not
   * publicly reachable -- nothing to advertise, nothing lost but inbound
   * capacity (docs/p2p-relay.md section 5). */
  advertise: string | null;
  seeds: string[];
  maxPeers: number;
  maxFrameBytes: number;
  backlog: number;
  seen: { maxEntries: number; windowMs: number };
  pollMs: number;
  dialMs: { base: number; max: number };
}

/** The defaults behind every cap in docs/p2p-relay.md section 11. */
export const P2P_DEFAULTS = {
  port: 8788,
  maxPeers: 8,
  maxFrameBytes: 256 * 1024,
  backlog: 50,
  seenMaxEntries: 8192,
  seenWindowMs: 86_400_000,
  pollMs: 15_000,
  dialBaseMs: 1_000,
  dialMaxMs: 30_000,
  /** Hop TTL at origination (section 2). */
  maxHops: 8,
} as const;

export interface DeliveryMeta {
  origin: string;
  seq: number;
  hash: string;
  /** "ws" = arrived over a socket; "poll" = the tail fallback (section 6). */
  via: "ws" | "poll";
  /** The peer relay's id when its hello (or upgrade header) named one. */
  peer: string | null;
}

export interface P2PRelayStats {
  published: number;
  delivered: number;
  forwarded: number;
  droppedDuplicate: number;
  droppedLoop: number;
  droppedTtl: number;
  droppedInvalid: number;
  droppedBadHash: number;
  droppedOversize: number;
}
