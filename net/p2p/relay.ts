/** The relay engine -- docs/p2p-relay.md.
 *
 * Dial-out-first WebSocket gossip over Bun's built-ins: no dependency, no
 * inbound requirement (section 6), JSON text frames only (section 1). One
 * receive path (`accept`, section 4) applies the three loop stops in order --
 * own-origin, seen-set, TTL -- then delivers once and forwards once.
 *
 * The mesh carries records OUT. Nothing here writes to the NET except through
 * the onRecord callback, which attach.ts points at the same store and the
 * same trigger policy every other ingest path uses. No second backbone.
 *
 * Tests drive `receive` (the conn-less form of accept) and `connect` directly;
 * everything else runs over real Bun sockets on OS-assigned ports. */

import { canonical, isObj, seenId } from "./canonical.ts";
import { SeenSet } from "./seen.ts";
import { checkEnvelopeShape, revalidateRecord } from "./validate.ts";
import { P2P_DEFAULTS, type DeliveryMeta, type P2PConfig, type P2PEnvelope, type P2PRelayStats } from "./types.ts";
import { iso, type AlertRecord } from "../src/types.ts";

/** The one thing both Bun's server sockets and its client WebSocket expose
 * that this class needs. */
type Socket = { send(text: string): void; close(code?: number, reason?: string): void };

interface PeerConn {
  id: number;
  /** What its hello (or upgrade header) claimed. Null until then. */
  origin: string | null;
  /** The URL we dial for outbound conns; null inbound. */
  url: string | null;
  outbound: boolean;
  /** True once identified -- the gate for fan-out (section 1: hello first). */
  helloed: boolean;
  /** Consecutive invalid frames; the flood rule (section 8) cuts at 32. */
  bad: number;
  ws: Socket;
}

export interface RelayDeps {
  /** Deliver a revalidated, never-before-seen record to the local consumer. */
  onRecord: (record: AlertRecord, meta: DeliveryMeta) => void;
}

interface WsData {
  origin?: string | null;
  peers?: string[];
}

export class Relay {
  readonly cfg: P2PConfig;
  private readonly deps: RelayDeps;
  private readonly seen: SeenSet;
  /** The outbound log (section 4): envelopes originated or accepted, oldest
   * first, capped. Connect-gossip and the tail endpoint both serve it. */
  private readonly log: P2PEnvelope[] = [];
  private readonly conns = new Map<number, PeerConn>();
  private readonly byWs = new Map<object, PeerConn>();
  /** Candidate URLs: seeds plus everything peer exchange ever taught us. */
  private readonly known = new Set<string>();
  private readonly attempts = new Map<string, number>();
  private readonly redials = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly polls = new Map<string, ReturnType<typeof setInterval>>();
  /** URLs that turned out to be ourselves (section 5: no self-dial). */
  private readonly selfUrls = new Set<string>();
  private seq = 0;
  private nextConnId = 1;
  private server: ReturnType<typeof Bun.serve> | null = null;
  private stopped = false;

  readonly stats: P2PRelayStats = {
    published: 0,
    delivered: 0,
    forwarded: 0,
    droppedDuplicate: 0,
    droppedLoop: 0,
    droppedTtl: 0,
    droppedInvalid: 0,
    droppedBadHash: 0,
    droppedOversize: 0,
  };

  constructor(cfg: P2PConfig, deps: RelayDeps) {
    this.cfg = cfg;
    this.deps = deps;
    this.seen = new SeenSet(cfg.seen.maxEntries, cfg.seen.windowMs);
    for (const s of cfg.seeds) {
      const url = normalizePeerUrl(s);
      if (url) this.known.add(url);
    }
  }

  /** Bind the listener (if enabled) and dial the seeds. An unreachable seed is
   * the degrade path (section 6), never an error: start() does not throw on
   * dial failures, backoff handles them. */
  async start(): Promise<void> {
    if (this.stopped) return;
    if (this.cfg.listen.enabled) {
      const self = this;
      this.server = Bun.serve<WsData>({
        port: this.cfg.listen.port,
        fetch(req, bunServer) {
          const url = new URL(req.url);
          if (url.pathname === "/p2p" && (req.headers.get("upgrade") ?? "").toLowerCase() === "websocket") {
            const upgraded = bunServer.upgrade(req, {
              data: {
                origin: req.headers.get("x-vrem-origin"),
                peers: parsePeerHeader(req.headers.get("x-vrem-peers")),
              },
            });
            if (upgraded) return undefined;
            return new Response("websocket upgrade failed", { status: 400 });
          }
          if (url.pathname === "/p2p/tail") return Response.json({ v: 1 as const, envelopes: self.tail() });
          return new Response("not found", { status: 404 });
        },
        websocket: {
          open(ws) {
            self.onOpen(ws, null, ws.data.peers ?? [], ws.data.origin ?? null);
          },
          message(ws, message) {
            const conn = self.byWs.get(ws);
            if (conn) self.onText(conn, typeof message === "string" ? message : null);
          },
          close(ws) {
            self.onClose(ws);
          },
        },
      });
    }
    for (const url of this.known) this.tryDial(url);
  }

  stop(): void {
    this.stopped = true;
    for (const t of this.redials.values()) clearTimeout(t);
    this.redials.clear();
    for (const t of this.polls.values()) clearInterval(t);
    this.polls.clear();
    for (const conn of this.conns.values()) {
      try {
        conn.ws.close(1001, "relay stopping");
      } catch {
        /* already gone */
      }
    }
    this.conns.clear();
    this.byWs.clear();
    if (this.server) {
      this.server.stop(true);
      this.server = null;
    }
  }

  /** Originate a record (section 2): stamp it, admit it, log it, fan it out.
   * The origin does not deliver to itself -- the record came from this NET's
   * own broadcast bus and is already in its store. */
  publish(record: AlertRecord): void {
    const hash = seenId(record);
    if (!this.seen.admit(hash)) {
      this.stats.droppedDuplicate += 1;
      return;
    }
    this.seq += 1;
    const envelope: P2PEnvelope = {
      v: 1,
      origin: this.cfg.origin,
      seq: this.seq,
      ttl: P2P_DEFAULTS.maxHops,
      sent_at_utc: iso(new Date()),
      hash,
      record,
    };
    this.stats.published += 1;
    this.logEnvelope(envelope);
    this.fanOut(envelope, null);
  }

  /** The conn-less form of `accept`: the poll fallback (section 6) and the
   * test seam both enter here. Same checks, same exactly-once, no exclusion. */
  receive(envelope: unknown, opts: { peerOrigin?: string | null; via?: "ws" | "poll" } = {}): void {
    this.accept(envelope, opts.peerOrigin ?? null, null, opts.via ?? "poll");
  }

  /** One tail poll. Public so tests (and operators) can drive the degrade
   * rung without waiting out the interval. */
  async pollOnce(url: string): Promise<void> {
    if (this.stopped) return;
    const tail = toTailUrl(url);
    try {
      const res = await fetch(tail, { signal: AbortSignal.timeout(5_000) });
      if (!res.ok) return;
      const body = (await res.json()) as { envelopes?: unknown };
      if (!Array.isArray(body.envelopes)) return;
      for (const e of body.envelopes) this.accept(e, null, null, "poll");
    } catch {
      /* the seed is down; the poll interval tries again */
    }
  }

  /** Dial a URL now (used by seeds at start and by the loop-topology tests;
   * peer exchange calls it through learn/tryDial). */
  connect(rawUrl: string): void {
    const url = normalizePeerUrl(rawUrl);
    if (!url) return;
    this.known.add(url);
    this.tryDial(url);
  }

  /** A listening relay learns its own port only after bind; tests set this
   * before any dial so hello carries a usable address. */
  setAdvertise(url: string): void {
    this.cfg.advertise = normalizePeerUrl(url);
  }

  get port(): number | null {
    return this.server ? this.server.port : null;
  }

  get peerCount(): number {
    return this.conns.size;
  }

  peerOrigins(): (string | null)[] {
    return [...this.conns.values()].map((c) => c.origin);
  }

  tail(): P2PEnvelope[] {
    return this.log.slice(-this.cfg.backlog);
  }

  summary(): string {
    const drops =
      this.stats.droppedDuplicate + this.stats.droppedLoop + this.stats.droppedTtl +
      this.stats.droppedInvalid + this.stats.droppedBadHash + this.stats.droppedOversize;
    const listen = this.cfg.listen.enabled ? String(this.port ?? "?") : "off";
    return `origin=${this.cfg.origin.slice(0, 8)} seeds=${this.cfg.seeds.length} peers=${this.conns.size}/${this.cfg.maxPeers} listen=${listen} published=${this.stats.published} delivered=${this.stats.delivered} forwarded=${this.stats.forwarded} dropped=${drops}`;
  }

  // --- the one receive path (section 4) -------------------------------------

  private accept(envelope: unknown, peerOrigin: string | null, from: PeerConn | null, via: "ws" | "poll"): void {
    const shape = checkEnvelopeShape(envelope);
    if (!shape.ok) {
      this.stats.droppedInvalid += 1;
      if (from) this.noteBad(from, shape.reason);
      return;
    }
    const e = shape.value;
    // Loop stop 1: our own origin coming home (section 5).
    if (e.origin === this.cfg.origin) {
      this.stats.droppedLoop += 1;
      return;
    }
    // Loop stop 2 precheck: identity is recomputed, never trusted (section 3).
    const canonicalRecord = canonical(e.record);
    const hash = sha256(canonicalRecord);
    if (hash !== e.hash) {
      this.stats.droppedBadHash += 1;
      if (from) this.noteBad(from, "hash mismatch");
      return;
    }
    if (canonicalRecord.length > this.cfg.maxFrameBytes) {
      this.stats.droppedOversize += 1;
      return;
    }
    // Section 7: revalidate before anything else touches the record.
    const v = revalidateRecord(e.record);
    if (!v.ok) {
      this.stats.droppedInvalid += 1;
      if (from) this.noteBad(from, v.reason);
      return;
    }
    // Loop stop 2: the seen-set. A duplicate dies here -- no delivery, no
    // forward -- however many peers brought it (section 4).
    if (!this.seen.admit(hash)) {
      this.stats.droppedDuplicate += 1;
      return;
    }
    const next = { ...e, ttl: e.ttl - 1 };
    this.logEnvelope(e);
    this.stats.delivered += 1;
    this.deps.onRecord(v.record, { origin: e.origin, seq: e.seq, hash, via, peer: peerOrigin });
    // Loop stop 3: the hop budget. A frame arriving at ttl 1 dies here.
    if (next.ttl <= 0) {
      this.stats.droppedTtl += 1;
      return;
    }
    this.fanOut(next, from);
  }

  private fanOut(envelope: P2PEnvelope, exclude: PeerConn | null): void {
    const text = JSON.stringify({ m: "frame", e: envelope });
    for (const conn of this.conns.values()) {
      if (conn === exclude || !conn.helloed) continue;
      try {
        conn.ws.send(text);
        this.stats.forwarded += 1;
      } catch {
        this.conns.delete(conn.id);
        if (conn.ws) this.byWs.delete(conn.ws as unknown as object);
      }
    }
  }

  private logEnvelope(envelope: P2PEnvelope): void {
    this.log.push(envelope);
    while (this.log.length > this.cfg.backlog) this.log.shift();
  }

  // --- sockets ---------------------------------------------------------------

  private onOpen(ws: Socket, url: string | null, headerPeers: string[], headerOrigin: string | null): void {
    if (this.conns.size >= this.cfg.maxPeers) {
      try {
        ws.close(1013, "peer cap");
      } catch {
        /* never really open */
      }
      return;
    }
    const conn: PeerConn = {
      id: this.nextConnId++,
      origin: headerOrigin,
      url,
      outbound: url !== null,
      // A header origin identifies the peer; hello remains authoritative.
      helloed: headerOrigin !== null,
      bad: 0,
      ws,
    };
    this.conns.set(conn.id, conn);
    this.byWs.set(ws as unknown as object, conn);
    this.sendHello(conn);
    this.sendLog(conn);
    for (const p of headerPeers) this.learn(p);
  }

  private onClose(ws: Socket): void {
    const conn = this.byWs.get(ws as unknown as object);
    if (!conn) return;
    this.conns.delete(conn.id);
    this.byWs.delete(ws as unknown as object);
    if (conn.url) this.onDialFailed(conn.url);
  }

  private onText(conn: PeerConn, text: string | null): void {
    if (text === null) {
      this.noteBad(conn, "binary frame");
      return;
    }
    if (text.length > this.cfg.maxFrameBytes) {
      this.stats.droppedOversize += 1;
      this.noteBad(conn, "oversize frame");
      return;
    }
    let msg: unknown;
    try {
      msg = JSON.parse(text);
    } catch {
      this.noteBad(conn, "unparseable frame");
      return;
    }
    if (!isObj(msg) || typeof msg["m"] !== "string") {
      this.noteBad(conn, "frame has no kind");
      return;
    }
    if (msg["m"] === "hello") {
      this.onHello(conn, msg);
      return;
    }
    if (msg["m"] === "frame") {
      this.accept(msg["e"], conn.origin, conn, "ws");
      return;
    }
    this.noteBad(conn, "unknown frame kind");
  }

  private onHello(conn: PeerConn, msg: Record<string, unknown>): void {
    const origin = typeof msg["origin"] === "string" ? msg["origin"] : null;
    if (!origin) {
      this.noteBad(conn, "hello without origin");
      return;
    }
    if (origin === this.cfg.origin) {
      if (conn.url) this.selfUrls.add(conn.url);
      try {
        conn.ws.close(1008, "self connection");
      } catch {
        /* closing a closing socket */
      }
      return;
    }
    conn.origin = origin;
    conn.helloed = true;
    const peers = Array.isArray(msg["peers"]) ? msg["peers"] : [];
    for (const p of peers) if (typeof p === "string") this.learn(p);
  }

  private noteBad(conn: PeerConn, why: string): void {
    this.stats.droppedInvalid += 1;
    conn.bad += 1;
    if (conn.bad <= 32) return;
    // The flood rule (section 8): a peer that floods garbage is disconnected,
    // and the seen-set has already bounded the work its garbage caused.
    try {
      conn.ws.close(1008, `too many invalid frames: ${why}`);
    } catch {
      /* gone already */
    }
  }

  // --- discovery (section 5) and the degrade ladder (section 6) --------------

  private helloText(): string {
    const peers = new Set<string>();
    if (this.cfg.advertise) peers.add(this.cfg.advertise);
    for (const conn of this.conns.values()) {
      if (conn.outbound && conn.url && conn.origin && conn.origin !== this.cfg.origin) peers.add(conn.url);
    }
    return JSON.stringify({ m: "hello", v: 1, origin: this.cfg.origin, peers: [...peers].slice(0, 8) });
  }

  private sendHello(conn: PeerConn): void {
    try {
      conn.ws.send(this.helloText());
    } catch {
      /* close handler prunes */
    }
  }

  /** Connect-gossip (section 4): hand a newcomer the recent log right after
   * hello. Its own seen-set drops whatever it already holds. */
  private sendLog(conn: PeerConn): void {
    if (!this.log.length) return;
    try {
      for (const e of this.log.slice(-this.cfg.backlog)) conn.ws.send(JSON.stringify({ m: "frame", e }));
    } catch {
      /* close handler prunes */
    }
  }

  private learn(raw: string): void {
    const url = normalizePeerUrl(raw);
    if (!url) return;
    if (this.cfg.advertise === url) return;
    if (this.selfUrls.has(url)) return;
    if (this.known.has(url)) return;
    if (this.known.size >= 64) return;
    this.known.add(url);
    this.tryDial(url);
  }

  private tryDial(url: string): void {
    if (this.stopped || this.selfUrls.has(url)) return;
    if (this.conns.size >= this.cfg.maxPeers) return;
    for (const conn of this.conns.values()) if (conn.url === url) return;
    this.dial(url);
  }

  private dial(url: string): void {
    if (this.stopped) return;
    const self = this;
    let ws: WebSocket;
    try {
      ws = new WebSocket(url);
    } catch {
      this.onDialFailed(url);
      return;
    }
    ws.onopen = () => {
      self.attempts.delete(url);
      const t = self.redials.get(url);
      if (t) {
        clearTimeout(t);
        self.redials.delete(url);
      }
      self.stopPolling(url);
      self.onOpen(ws, url, [], null);
    };
    ws.onmessage = (ev) => {
      const conn = self.byWs.get(ws as unknown as object);
      if (conn) self.onText(conn, typeof ev.data === "string" ? ev.data : null);
    };
    ws.onclose = () => self.onClose(ws);
    ws.onerror = () => {
      /* close always follows; the close handler owns recovery */
    };
  }

  private onDialFailed(url: string): void {
    if (this.stopped || this.selfUrls.has(url)) return;
    const n = (this.attempts.get(url) ?? 0) + 1;
    this.attempts.set(url, n);
    if (n >= 3) this.startPolling(url);
    const delay = Math.min(this.cfg.dialMs.max, this.cfg.dialMs.base * 2 ** (n - 1));
    const t = this.redials.get(url);
    if (t) clearTimeout(t);
    this.redials.set(
      url,
      setTimeout(() => {
        this.redials.delete(url);
        this.tryDial(url);
      }, delay),
    );
  }

  /** The poll rung: after 3 failed dials to a seed, read its tail on the
   * interval while the WebSocket keeps retrying in the background. A relay
   * behind carrier NAT participates at poll cadence with zero inbound
   * reachability (section 6). */
  private startPolling(url: string): void {
    if (this.stopped || this.polls.has(url)) return;
    const timer = setInterval(() => void this.pollOnce(url), this.cfg.pollMs);
    this.polls.set(url, timer);
  }

  private stopPolling(url: string): void {
    const t = this.polls.get(url);
    if (t) {
      clearInterval(t);
      this.polls.delete(url);
    }
  }
}

// --- url helpers (exported for the tests) ------------------------------------

/** Normalise a candidate peer URL; empty-path URLs get the /p2p path. */
export function normalizePeerUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!/^wss?:\/\//i.test(trimmed)) return null;
  try {
    const u = new URL(trimmed);
    if (u.pathname === "" || u.pathname === "/") u.pathname = "/p2p";
    return u.toString();
  } catch {
    return null;
  }
}

/** The x-vrem-peers upgrade header form of peer exchange (section 1). */
export function parsePeerHeader(value: string | null): string[] {
  if (!value) return [];
  return value
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
    .slice(0, 8);
}

function sha256(text: string): string {
  return new Bun.CryptoHasher("sha256").update(text).digest("hex");
}

/** ws(s)://host:port/p2p -> http(s)://host:port/p2p/tail */
function toTailUrl(url: string): string {
  return url.replace(/^ws(s?):\/\//i, "http$1://").replace(/\/p2p\/?$/, "/p2p/tail");
}
