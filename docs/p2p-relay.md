# Peer-to-peer alert relay (the delivery mesh)

**This is a contract, not documentation.** It settles every question an
implementer of a VREM relay — or of a peer that talks to one — needs answered,
in the same spirit as [node-transport.md](./node-transport.md), which settled
the opposite direction. Where it leaves a hole, it says so in §12 rather than
quietly widening.

**Why it exists at all.** VREM-NET's spine (decision D1) is one server through
which all data flows. That is the right shape for *ingest*: N clients must
never become N upstream requests. But it makes delivery a single point of
failure: if the NET is down, its clients are blind, no matter how good the
detections were. Phase 3's exit criterion says an alert must survive any single
server. The upstream TREM-Core-p2p exists for exactly this ("TREM-Core lets
TREM support p2p" — README), and its docs state its discipline in one line:
data **will** arrive duplicated from multiple sources, and dedup is the
receiver's job. This contract keeps that division of labour but moves the dedup
into the protocol itself, so every peer behaves identically instead of every
consumer reinventing it.

**What this is not.**

- **Not sensor ingest.** node-transport.md §1 rejected carrying node frames on
  the mesh — "making the P2P mesh carry sensor ingest would give the NET N
  paths in". This mesh carries **records out**: the normalised O1 record, the
  same object `/stream` serves, nothing else. The mesh has no write path into
  anything except the record store's ordinary ingest.
- **Not authenticity.** A relay proves a record arrived intact; it cannot prove
  a record is true. Trust machinery (signatures, key transparency) is Phase 4.
  §8 states the threat model honestly.

---

## 1. Transport — WebSocket, Bun built-ins, zero new dependencies

**Decision.** Peers speak JSON text frames over a WebSocket at path `/p2p` on
the relay's port. Server and client are both Bun's built-ins (`Bun.serve`'s
`websocket` handler, the global `WebSocket` client). **No new npm dependency**:
the whole protocol is JSON in, JSON out, and Bun ships both ends. Where the
upstream TREM-Core-p2p needs Node 18 plus `bytenode` and a compiled
`client.jar`, a VREM relay is one readable TypeScript module.

A connection is **full-duplex regardless of who dialled**. The dialer pushes
records up the same socket it pulled the peer list down from. Direction of the
TCP handshake carries no meaning on the wire.

Two frames exist:

| Frame | Meaning |
|---|---|
| `{"m":"hello","v":1,"origin":<id>,"peers":[<url>...]}` | Both sides send this immediately on open. `peers` is the sender's known listening addresses (peer exchange). |
| `{"m":"frame","e":<envelope>}` | One relayed record. The only frame that carries data. |

The upgrade request MAY carry `x-vrem-origin: <id>` and
`x-vrem-peers: <url>,<url>` — the header form of hello, for clients that cannot
speak first (and so hello remains authoritative when both exist). A listener
folds header peers into its dial candidates exactly like hello peers.

An HTTP endpoint rides the same port for the poll fallback (§6):

```
GET /p2p/tail   ->  {"v":1,"envelopes":[...]}   (the relay's recent outbound log, oldest first, capped)
```

## 2. The envelope

One relayed record, wrapped. **The record is never touched in transit** — a
forwarding relay's only writes are to the envelope fields listed below, never
to anything inside `record`.

```jsonc
{
  "v": 1,                          // protocol version; a peer drops what it cannot parse
  "origin": "<relay id>",          // the relay that originated the frame (a configured uuid)
  "seq": 17,                       // monotonically increasing per origin session, starts at 1
  "ttl": 8,                        // hops remaining; every forwarder spends one
  "sent_at_utc": "2026-...",       // the origin's stamp; ADVISORY, like a node frame's
  "hash": "<64 hex>",              // sha256 over the canonical record — the seen-id (§3)
  "record": { ... }                // the O1 AlertRecord, schema v3, byte-faithful
}
```

- **`origin`** identifies the originating relay, not the record: two records
  from one relay share the origin. A relay never forwards a frame whose
  `origin` is its own id — that single check kills the most common loop (your
  own gossip coming home) before the seen-set is even consulted.
- **`seq`** orders an origin's frames within one process session. It is an
  ordering hint, **never an identity**: a restarted relay starts at 1 again,
  and that is safe because identity is the hash, not the pair. Nothing in the
  protocol keys on seq alone.
- **`ttl`** is the hop budget, default 8 at origination. A forwarder sends a
  frame on with `ttl - 1` or not at all; `ttl` reaching 0 ends the frame. This
  bounds any misconfigured topology's damage to 8 hops of gossip.
- **`sent_at_utc`** is advisory exactly as `sent_at_utc` is advisory in
  node-transport.md: arrival decisions never trust the sender's clock.

## 3. Identity: the content hash is the seen-id

A frame's identity is `sha256(canonical(record))` where **canonical** means
JSON with object keys sorted lexicographically at every depth — a stable
encoding, so two relays holding the same record compute the same hash. The
receiver **recomputes** the hash from the record it received and refuses the
frame on mismatch: a frame whose own hash disagrees with its content was
corrupted or tampered with in transit, and neither may be delivered (the
upstream's `verify: true/false` idea, made strict — a bad hash is a drop, not a
warned delivery).

Exactly-once is therefore per **frame identity**: a relay delivers a given hash
to its local consumer at most once, however many times and from however many
peers the same bytes arrive.

**Why not exactly-once per `record_id` forever.** Agencies revise and cancel.
A cancellation that arrives as a new frame under the same `record_id` must
re-flow — suppressing every same-id frame would freeze a bad magnitude or a
withdrawn event on every client, which is precisely how a system quietly lies.
So: same id + same hash = duplicate, dropped; same id + different hash = a
revision, a new frame in its own right, delivered once, and the record store's
update path does what it already does (keeps the record_id, carries the status
change). The store's cross-author correlation (store.ts) remains the last word
on what consumers see.

## 4. Loop prevention

Three independent stops, in the order a receiving relay applies them:

1. **Origin self-check** — own-origin frames are dropped on arrival.
2. **Seen-set** — a bounded in-memory set of recent seen-ids (§11: 8192
   entries, 24 h window, pruned on admit). A hash already present is dropped
   before delivery and before forwarding; this is what makes the loop topology
   A->B->C->A deliver exactly once everywhere.
3. **TTL** — bounds every other kind of cycle.

The bounded seen-set is a deliberate hole, stated: after 24 h or 8192 entries a
hash can be admitted twice. The consequence is bounded too — a re-delivered old
record re-enters the store, where the restart freshness guard flags it
age-suppressed so it can never re-alert. The mesh cannot re-cry wolf; the
oldest thing a duplicate can do is refresh a record the store already holds
byte-identically, which changes nothing.

On connect, both sides send their **outbound log** — the capped ring (last 50)
of envelopes they originated or accepted, oldest first — after hello. A peer
that joins mid-stream catches up by ordinary gossip, dropping what it has seen.
The log is process-lifetime memory: a just-restarted relay has an empty log,
and its store backfill is `/records` and `/stream` snapshots as today — the
mesh carries live flow, not history replay.

## 5. Peer discovery — static seeds + peer exchange

- **Seeds.** A relay is given a static list of `ws://` URLs from configuration
  (§10): well-known community relays first, exactly the upstream
  `server_list.json` pattern (`p2p-1.exptech.com.tw:1015` and friends), but
  data in our own config instead of a CDN fetch.
- **Peer exchange.** Every hello carries up to 8 listening addresses the sender
  knows; the upgrade header may carry the same. Received addresses are dialed
  only if the dialer is under its peer cap (§11: 8), have not been dialed
  recently, and are not itself. A relay that learns nothing new dials nothing
  new.
- **Advertise.** A listening relay states its own URL in configuration
  (`advertise`, §10) — the address it tells peers to dial. Without it the mesh
  cannot grow past its seeds: a discovered peer knows a socket exists but not
  where. A relay that does not listen (or is not publicly reachable) advertises
  nothing, is never exchanged, and loses nothing but inbound capacity.
- **No self-dial.** After hello, a connection whose remote origin equals the
  local origin is closed immediately and the address cooled down — two relays
  that somehow share a config must not talk to themselves in a loop.

## 6. NAT posture — dial-out only, no inbound requirement

The mesh never requires a peer to accept inbound connections. The default
posture, and the only one a home deployment needs:

- **Dial out** to seeds; gossip flows both ways over the outbound socket.
- **Listen** only when configured to (a relay with a public address — a
  university server, a VPS — sets `listen.enabled: true` so others can dial it
  and seeds its URL into the community config).
- **A relay that can neither listen nor hold a socket polls.** After 3 failed
  dial attempts to a seed, the relay falls back to `GET /p2p/tail` on that seed
  every 15 s, feeding responses through the identical receive path, and keeps
  retrying the WebSocket in the background. A phone on carrier NAT therefore
  still participates, at poll cadence, with zero inbound reachability.

The degrade ladder, worst to best, is: direct SSE/poll from VREM-NET (today's
behaviour, always available) → HTTP tail poll of a seed → full WebSocket mesh.
Each step down loses freshness, never correctness.

## 7. Record revalidation — the receiver's job, done in code

A relay **never mutates records** and equally never trusts them. Before a frame
is delivered or forwarded, the receiver revalidates the record structurally
against the invariants of `schemas/alert-record.schema.json` (v3) and the
origin rules the NET already applies:

- exact key sets at every level (schema `additionalProperties: false`, mirrored
  field by field — the same drift-protection pattern types.ts uses);
- `schema_version === 3`; `kind` and `status` from their enums; `record_id` a
  UUID-shaped string;
- `origin_time_utc` and `issued_at_utc` ISO-8601 UTC and parseable;
  `sources[]` non-empty, each with a registry-shaped `source_id`,
  `source_event_id`, `retrieved_at_utc`, `freshness` (and `role` from its enum
  when present); magnitude and location numbers finite and in schema range;
  provenance stamps honouring the v2 rule (a `model` stamp must carry
  `model_ref` and `calibrated`; `source`/`measured` must carry `source_ref`);
- **origin rules**: `origin_time_utc` no older than 24 h (the retention bound
  node-transport.md §6 gives backfill) and `issued_at_utc` no more than 120 s
  in the future (the clock-skew bound the same document sets for live frames) —
  a record dated tomorrow is a broken clock or a forgery, and both are refused
  rather than clamped;
- the frame's own integrity checks first: `v === 1`, non-empty `origin` that is
  not ours, positive integer `seq`, integer `ttl` in 1..255, recomputed hash
  equal to the declared hash, whole frame within the size cap (§11: 256 KiB —
  the node frame cap, for the same reasons).

**The alert decision stays where it is.** The relay delivers records; whether a
record grounds an *alert* is decided by the NET's existing exported policy
(`mayTrigger` + per-source health), applied at the same choke point the poller
and node paths already use. A relayed record therefore triggers only the way a
locally ingested one would: an anchor/confirm source that this NET currently
holds `live`. A forged `role` on the wire buys nothing the local health map
does not confirm, and the store's correlation still merges same-event records
into one.

## 8. Trust — what the mesh does and does not give

**It gives availability.** Alerts survive the loss of any single server,
including the NET itself, because other relays hold recent records and re-gossip
them.

**It does not give authenticity.** Any relay can originate a structurally valid
false record; hash integrity proves *intact*, not *true*; the 120 s/24 h bounds
and the NET's trigger policy bound the damage but do not eliminate it. This is
stated, not hidden: signed records and relay reputation are Phase 4
(transparency machinery), and this contract leaves the envelope room — `v`
bumps — for them without reshaping it.

Operational trust rules, in force now:

- relays never mutate records (§2) and drop what fails revalidation (§7);
- unparseable, oversized, own-origin, expired-TTL and duplicate frames are
  counted and dropped, never forwarded;
- a peer that floods garbage is disconnected; the seen-set bounds the work its
  garbage can cause to one hash computation per frame.

## 9. Degrade — zero peers must mean zero change

The relay is **off unless configured** (§10). With no config file and no env
seeds, the NET constructs no relay, opens no socket, and behaves byte-for-byte
as before this existed: pollers, `/stream`, `/alerts`, `/ingest/node`,
`/records`, `/health`. This is a hard acceptance rule, tested.

With a config but unreachable peers, the relay dials, backs off, (optionally)
polls, and its absence changes nothing else: clients keep the direct SSE path
they always had. The mesh is *additive delivery*; the direct path is never
removed, deprecated, or routed through it.

## 10. Configuration

Data, not code — the same rule as `config/sources.json` and `config/nodes.json`.
The NET reads, in order of precedence:

| Source | Keys |
|---|---|
| `VREM_P2P_ORIGIN` | relay id (uuid); generated per session if unset |
| `VREM_P2P_SEEDS` | comma-separated `ws://host:port/p2p` URLs |
| `VREM_P2P_LISTEN` | `1` to accept inbound (default `0`) |
| `VREM_P2P_PORT` | listener port; `0` = OS-assigned (default `8788`) |
| `VREM_P2P_ADVERTISE` | this relay's public `ws://` URL, exchanged in hello |
| `VREM_P2P_PATH` | config file path (default `config/p2p.json`), env values win per key |

File shape (committed to ops when a community relay is stood up; deliberately
**not** committed by the code lane — an absent file is the off state, and the
off state is the tested default):

```json
{
  "p2p_version": 1,
  "origin": "0f0e0d0c-0b0a-4938-8726-35d4c9b1a2f3",
  "listen": { "enabled": true, "port": 8788 },
  "advertise": "ws://this-relay.example.ve:8788/p2p",
  "seeds": ["ws://relay1.example.ve:8788/p2p"],
  "max_peers": 8
}
```

## 11. Caps and defaults

| Cap | Default | Why |
|---|---|---|
| hop TTL | 8 | bounds misconfigured topologies |
| peers (in + out) | 8 | a relay is a fan-out point, not a hub; seeds carry the load |
| frame size | 256 KiB | the node-frame cap; a record is ~2-6 KiB |
| connect backlog (log) | 50 frames | matches the SSE connect snapshot |
| tail response | 50 frames | the poll fallback reads the same log |
| seen-set | 8192 ids / 24 h | bounded memory; the store's age guard makes eviction safe (§4) |
| dial backoff | 1 s doubling to 30 s | seeds restart too |
| poll interval (fallback) | 15 s | freshness on carrier NAT without socket churn |

## 12. Honest holes

1. **No signatures.** Availability, not authenticity (§8). Until Phase 4, a
   malicious seed can inject a structurally valid false record.
2. **`seq` is not persisted.** A restart renumbers from 1. Safe because
   identity is the hash (§2), but it means consumers cannot use `(origin,seq)`
   for gap detection across restarts.
3. **The seen-set is bounded.** Stated with its consequence in §4.
4. **No per-peer rate limiting yet.** The size cap + seen-set bound a flood's
   cost; a malicious peer can still waste bandwidth. Disconnection-on-garbage
   is the current answer.
5. **TCP/WebSocket only.** The upstream speaks UDP; we chose WS for readable
   code and proxy/TLS compatibility. A datagram mode, if ever wanted, is a new
   `v`, not a flag.
6. **One listener port, plaintext.** TLS terminates wherever the operator
   already terminates it (the same place the NET's SSE does today).

## 13. What the tests prove (net/test/p2p/)

1. **Two in-process peers** — a record published at one arrives at the other,
   revalidated, exactly once, over real Bun sockets on OS-assigned ports.
2. **Loop topology** — A seeds B, B seeds C, C seeds A: one published record is
   delivered exactly once at every relay, and the copy that returns to its
   origin is dropped, proving loop-freedom with the mesh fully connected.
3. **TTL expiry** — a frame entering a chain with `ttl: 1` is delivered at the
   first hop and dies there; the third relay never sees it.
4. **No-peer degrade** — a relay configured with zero seeds and no listener
   opens nothing, delivers nothing, and publishing into it is a no-op; and the
   NET's attach path with no config returns "off".
5. **The revalidator** — mutated, unknown-field, wrong-enum, out-of-range,
   future-dated, over-retention and hash-corrupted frames are all refused.
