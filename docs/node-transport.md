# Sensor node → VREM-NET transport

**This is a contract, not documentation.** Agent A3 builds node implementations
against it. It settles seven questions and states the arithmetic. Where it leaves
a hole, it says so in §9 rather than quietly widening.

**Why it exists at all.** Step 0 came back negative: the R1818 probe ran 23
sample cycles and confirmed the public archive is **~1 h behind** (`0 bytes` at
every window ≤15 min old, ~70–73 kB at ~50–55 min —
[`sensor-inventory.md`](./sensor-inventory.md) §Live and streaming). The
"aggregate the stream tail and beat the archive" hypothesis is dead. Every
upstream we can reach is post-event.

**So nodes we control, pushing directly, are the only real-time path in the
system**, and this document is the wire that carries them. `ARCHITECTURE.md` puts
sensors in Layer 2 and VREM-NET in the middle and never connects the two;
`VREM-S` is LAN-only (`ws://0.0.0.0:8765`), so a phone in Mérida has no route.
And the obvious fallback does not work either: **Layer 4's P2P relay is alert
*delivery*, not sensor *ingest*** — it does not carry this direction. This is the
gap [`legacy-fit.md`](./legacy-fit.md) §5.1 wrote down before any of it existed.

---

## 1. Transport — **HTTPS POST, batched, one endpoint**

**Decision.** A node uploads by `POST`ing one JSON document — a *frame* — to a
single endpoint, `POST /ingest/node`. Batched, not streamed: one frame covers a
window of up to 20 minutes of decimated observations. Response is a small JSON
ack. **No WebSocket, no bespoke protocol, no new dependency** — `Bun.serve` is
already there (decision D4) and the whole implementation is JSON in, JSON out.

### The three options, honestly assessed

| Option | Verdict |
|---|---|
| **HTTPS POST of batched frames** | **Chosen.** See below. |
| Persistent WebSocket | Loses, narrowly. |
| Relay-assisted (Layer 4 mesh carries frames) | Loses, decisively. |

**Why POST wins.** After decimation (§6) a node speaks once every 30–60 s. That
is far below any keepalive's value: the WebSocket's entire advantage is avoiding
a handshake per message, and we are not paying that. What we get instead is
everything HTTP gives for free:

- **The buffer/reconnect semantics we actually need.** The node's recovery story
  is "POST what I have, get an ack, repeat" — which is idempotent, retryable and
  crash-safe with no state machine on the wire. A WebSocket that dies mid-outage
  needs the same logic plus a second protocol to resume it.
- **Idempotency.** `frame_id` in the body is an idempotency key. A POST retried
  after a timeout that the NET actually processed returns `duplicate` and is
  counted once. This is what makes "upload on reconnect" safe to retry forever.
- **Replay.** A captured frame can be re-POSTed to a fresh NET and take the
  identical path — which is exactly Phase 4's replay/verification catalog
  (D1's "same code path, fixed input"). A socket capture is not that.
- **Every network in Venezuela already carries it.** Carrier NAT, captive
  portals, school Wi-Fi, a phone hotspot — all of them pass HTTPS POST and many
  of them break long-lived sockets silently.
- **TLS and reverse proxies for free**, which is what makes revocation (§3)
  deployable in front of anything.

**Why WebSocket loses.** Not because it is a worse protocol — because it is
answering a question we do not have. A phone at 50–100 Hz would want it; a node
at 1 Hz summary rate posting once a minute would be using it as an expensive
`POST`. The costs are real and none of them buy anything here: a WS connection
through carrier NAT is the least reliable object in the chain, a connection that
opens and then sends nothing is *indistinguishable from healthy* unless bytes are
required (`failover.py`'s stall-detection rule — we would have to reinvent it),
and a proxy in the middle buffers a POST just fine. VREM-S already speaks WS on
the LAN; that is a **node↔local-dashboard** protocol and stays one. This is the
node↔NET direction and it is a different direction.

**Why the relay loses — decisively.** Making the Layer 4 mesh carry sensor ingest
would give the NET N ingest paths in, which is the *second backbone*
[`legacy-fit.md`](./legacy-fit.md) §2.2 exists to prevent, and it would let a
node's data reach a client without ever passing the NET's validation, clock
bounding and provenance stamp. The relay's job is that an alert survives VREM-NET
being down. Sensor frames have the opposite requirement: they must be
**authoritative about arrival time**, and the NET's clock is the only one that
can say when data arrived. A relay cannot forward that honestly.

**Route.** `POST /ingest/node`. Companion reads: `GET /node/health`,
`GET /node/observations?node_id=…`.

---

## 2. Frame shape — **one node frame, batched**

Normative: [`../schemas/node-frame.schema.json`](../schemas/node-frame.schema.json).
It is **derived**, not invented: it reuses the provenance stamp verbatim, borrows
`kind: waveform` from the source descriptor, and reuses O3's ISO-8601-UTC rule.

A frame is **observations, not an alert.** That is the single most important
structural decision in this document, and it follows from O1's record: an alert
record asserts an *event with a magnitude*, and a node frame asserts *"these are
the numbers my accelerometer produced over this window"*. Conflating them is how
a community sensor starts inventing earthquakes.

```
frame
├── frame_id          uuid — the idempotency key. A retried POST is `duplicate`.
├── sent_at_utc       the node's own claim. ADVISORY ONLY — see §5.
├── node              id, software, hardware, site (lat/lon/placement), consent
├── clock             source, synced, offset_estimate_ms, uptime_s   ← §5
├── delivery          "live" | "backfill"                            ← §4
├── window            start_utc / end_utc — what the frame claims to cover
├── observations[]    decimated, peak-holding summaries              ← §6
├── detections[]      the node's OWN detector output, if any
└── health            battery, storage, buffered count, last upload  ← the node judges itself
```

**The node's own health and clock state travel *inside* the frame.** The NET must
be able to judge the node without a second round-trip: a node at 3 % battery
sending 20-minute backfills is telling us something a green connection would
hide.

**Every derived value carries `provenance`** (`provenance.schema.json`, $ref'd
into the frame):

| Value | `kind` | Why |
|---|---|---|
| `observations[].pga_g`, `peak_g` | **`measured`** | An instrument produced them. `source_ref` is the node id — the field's own description says exactly that. |
| `detections[].magnitude` | **`model`** | A single-station magnitude is `M ≈ 3.09·log10(τc) + 5.3` — Wu & Kanamori, applied to one phone. It is a *model output*, never a measurement, and `model_ref` names the method and version. |
| `detections[].p_pick_snr`, `tau_c_s`, `pga_g` | **`measured`** | Instrument-derived pick statistics. |
| Arrival / `retrieved_at_utc` | **`measured`** (NET-side) | The NET's own clock. This is why §5 works. |

### A node's magnitude stays `uncalibrated`

`tools/onsite_eew.py` sets `uncalibrated: True` on its magnitude estimate for
exactly this reason, and that discipline is the reason the legacy work was
trustworthy. The frame preserves it as an explicit `uncalibrated: true` boolean on
the detection's magnitude — **not** as an inference from the magnitude type string.

When the NET turns a node detection into an O1 record it sets
`event.magnitude.type = "m_uncalibrated"` so no consumer can mistake it for a
catalogue value at a glance, and carries the full stamp in
`derived.node_magnitude`:

```json
"derived": {
  "node_magnitude": {
    "value": 4.2,
    "uncalibrated": true,
    "provenance": { "kind": "model", "model_ref": "wu-kanamori-single-station@1", "age_ms": 4200 }
  }
}
```

A node becomes `calibrated` only through a **registry edit** — a human decision,
recorded as data (§3) — not by the NET deciding it looks convincing.

**Consent is in the frame, and it is required.** A citizen's phone is donating
data to a public-safety system; the frame states `consent.granted`, the scope, the
timestamp and the policy version. A frame without `consent.granted: true` is
**rejected** — the NET does not accept shaking data from a device whose owner has
not said yes. There is no location finer than the node's own published position
(≈1–2 m for a Raspberry Shake on a wall, which is public information by nature),
no device identifier, no user identifier, no street address. The `site.label` is
free text the owner writes, and "living room, Mérida" is allowed while a home
address is a field we simply do not have.

---

## 3. Node identity and trust

### Registration

A node is registered by an entry in a node registry — **data, not code**, the same
move as O2's `config/sources.json`:

```json
{
  "registry_version": 1,
  "nodes": [
    {
      "node_id": "vrem-ve-000123",
      "token_sha256": "…",
      "trust": "observed",
      "role": "verify",
      "latitude": 8.5936, "longitude": -71.1473, "elevation_m": 1630,
      "registered_at_utc": "2026-10-13T18:00:00Z",
      "calibrated": false
    }
  ]
}
```

The entry is `schemas/node-frame.schema.json#/$defs/nodeDescriptor`, so the frame
and the registry cannot drift apart. `token_sha256` is a **hash** — the NET never
stores a bearer token in the clear. Authentication is
`Authorization: Bearer <token>`; the NET hashes and compares.

> **Reported hole:** this registry wants a file at `config/nodes.json`, and
> `config/**` is read-only for this wave. The loader treats a missing file as
> "zero registered nodes" — see §9.

### Trust tiers — four, and they decide what the data is worth

| `trust` | What it means | What its data may do |
|---|---|---|
| `unregistered` | No registry entry. Anyone can claim any id. | **Quarantine only.** Stored with full provenance, never enters the record store, never alerts, never counts toward coverage. |
| `observed` | Registered, token valid, not yet corroborated. | Enters the store as a `community-detection` record with `role` from the registry (default `verify`), so it can never ground an alert. Visible in `/node/health`. |
| `trusted` | Observed **and** corroborated by an offline check (see below). | Same as `observed`, and the registry may raise `role` to `confirm`. That is a human edit, not an automatic promotion. |
| `revoked` | Withdrawn. | **Refused.** `403`, and the frame is counted in the health log so a revocation that a node keeps ignoring is visible rather than silent. |

**The honest answer to "what is an unregistered node's data worth?"** — on its
own, nothing, and the code says so rather than pretending otherwise. But it is
not discarded: it is kept, with its arrival time and its claims, so that when the
same node registers and starts correlating, the history exists and an auditor can
check that the registration did not invent the past. **Quarantine is retention
with no authority**, and that is the difference between a public endpoint and a
disposable one.

### Revocation

Set `trust: "revoked"` in the registry. The registry is hot-reloaded on mtime,
the same mechanism `registry.ts` already uses for sources. From the next frame
the node gets `403`. There is no key rotation scheme and no revocation list —
there is one file, and editing it is the whole procedure. For a project with
single-digit to low-hundreds of nodes that is the correct amount of machinery.

### The abuse surface, stated plainly

**This is a public POST endpoint. Anyone on the internet can claim to be a sensor
in Mérida and claim to have felt something.** That is not a hypothetical; it is
what an open endpoint is. Here is the whole mitigation list, and it is short:

1. **It cannot fabricate an alert.** Trigger policy is unchanged: only `anchor`
   or `confirm` sources at `live` may ground one (`mayTrigger`). A node's
   registry `role` defaults to `verify`, and *no amount of frame content changes
   that* — the role comes from the registry, never from the payload. A forged
   frame therefore cannot produce an alert, at all.
2. **It cannot forge an arrival time.** Arrival is the NET's clock (§5). The
   node's timestamps are bounded and their offset is measured and published.
3. **It cannot make a record look authoritative.** A node's record is
   `kind: "community-detection"` with `m_uncalibrated` and a `model` provenance
   stamp. It is structurally unable to be confused with an USGS `authoritative-event`.
4. **It cannot claim a place.** The claimed location must lie inside the region
   bbox and within `max_site_drift_km` of its registered position. A node in
   Caracas cannot upload a frame claiming Caracas from another continent.
5. **Rate and volume are capped per node** (§6): body size, frame count,
   observation count, and a token bucket. A flood costs us bytes, never
   correctness.
6. **Everything is retained and auditable.** Frame ids, arrival times, declared
   and measured clock offset, trust tier at arrival. An outsider can ask "what
   did this node send, and when did we say we got it?" and get an answer.

**What is *not* mitigated, and I will not pretend otherwise:** a coordinated
group of registered, trusted nodes could in principle manufacture a corroborating
cluster. That is why promotion to `trusted` requires an **offline** check
(§ below) and why `role: confirm` is a human registry edit, and why every value
they contribute is stamped `measured`-with-a-`node-id` or `model` rather than
`source`. The provenance stamp means a manufactured cluster is *visible as
manufactured* — every number traces to a phone, not to an authority. That is the
honest limit: we can make forgery legible, not impossible.

### `observed` → `trusted`

Not automatic, and not by vote count. Corroboration is offline and physical: the
node's reported peaks must agree with a nearby reference instrument within its
stated uncertainty, over a window long enough to be non-trivial (≥3 overlapping
events or ≥24 h). A node that never disagrees with its neighbours is not thereby
trusted — that is what a broken accelerometer does. **The promotion is recorded
in the registry as a human act with a name attached.**

### The corroboration contract (N11)

The paragraph above is the shape; this is the contract. It exists so that
*"may this node be promoted?"* is **measured** rather than argued, and so the
measurement is a piece of data a human reads rather than a decision a program
makes. Implemented in `net/src/corroborate.ts`.

**What corroboration is.** A node's detection is corroborated when a **reference
instrument near it independently recorded the same shaking at the same time**.
Three axes, all three required:

| Axis | Question | Source |
|---|---|---|
| **Spatial** | Is the reference close enough that the same ground motion is expected? | registry coordinates + `greatCircleKm` |
| **Temporal** | Was the reference recording, and did it see a transient in the bracket around the node's pick? | prober (availability) **+ decoder (energy)** |
| **Energy** | Did the two transients agree within tolerance? | decoder |

**Why axes and not a vote.** A vote count is what an attacker controls. The axes
are what the *ground* controls: proximity, simultaneity and amplitude are
physical facts a forged frame cannot manufacture without also being a working
seismometer.

#### The axes, concretely

**Spatial.** The reference must lie within `corroboration.max_reference_km`
(default **25 km**). This is the load-bearing gate and it decides which
references are even candidates: **AM.R1818 is ~6.3 km** from the one registered
node (`hxy-a9pro-caracas-01`), so it qualifies; **IU.SDV is ~500 km** away in
Mérida and does not — one station in Mérida cannot corroborate a Caracas phone,
and the contract says so by geometry rather than by opinion. The nearest
in-range instrument is consulted first, and an unreachable one falls through to
the next.

**Temporal.** A single-station `origin_time_utc` carries the picker's
uncertainty, and a regional S wave arrives after the node's P pick. So the
reference is asked about the bracket `[T − pre_s, T + post_s]` (defaults
**5 s / 120 s**), not the instant `T`.

**Energy — the honest limit.** This is the axis the probers cannot supply, and
it is stated rather than papered over:

> **Measured (N11, `probes/r1818-dataselect-probe.json`).** The probers reach
> the reference and its bytes (HTTP 200) — but the payload is **Steim-2
> MiniSEED** (`encoding=11`, 512-byte records) and there is **no ASCII route**
> (`format=ascii` → 400; the IRIS `timeseries` service → 404, retired). Byte
> count tracks **sample count, not amplitude**: 15 fixed-length records cover a
> 30 s window however hard the ground moved. So the prober can answer *"did this
> instrument have data covering instant T"* and **cannot** answer *"how hard did
> it shake"*.

**The consequence, stated plainly: the prober is the AVAILABILITY source, not
the corroboration source.** Availability is necessary and not sufficient. A
reference that was recording is a reference that *could* have disagreed, not one
that did. A report reading `corroborated` from availability alone would be the
exact false-confidence failure D6 exists to prevent, one layer up — so there is
no code path that does it.

**The energy axis belongs to the sidecar the architecture already mandates.**
D4 / §5.3: *waveform physics = Python + ObsPy as a sidecar, never in the hot
path.* That is not a dependency invented for N11 — it is the prescribed home for
exactly this, and `calibration/build_dataset.py` already decodes real MiniSEED
that way (`obspy.read(..., format="MSEED")`) to produce `pairs.csv`. The net
lane (zero npm dependencies) owns the **comparison and the report**; the sidecar
owns **decoding**. Neither blocks the other. Until the sidecar is wired the
energy axis is a port that returns `null`, and every report reads
`not-measurable` **with its reason stated** — the D6 rule applied to
corroboration itself.

#### The report — data, never a mutation

Corroboration produces a **`CorroborationReport`**, not a trust change. It is
the evidence a human reads before editing the registry; it never edits the
registry itself. `promotes` is always `false`.

```
report
├── node_id, window{start,end}
├── verdict            corroborated | refuted | insufficient | not-measurable
├── reason             ALWAYS present — why this verdict, in words
├── events[]           one row per detection: the three axes, measured
├── references_used[]  which instruments were in range and reachable
├── never_disagreed    §3's rule, mechanised (below)
└── promotes: false    the report is advisory; the registry edit is the act
```

Each `events[]` row carries both `co_detected` (did the reference see a transient?
`null` when the axis was unreadable) and `agreement`. They are kept apart on
purpose: a co-detection whose **amplitude** differs is still a co-detection, and
collapsing the two would let an amplitude error read as *"the reference saw
nothing"* — a different, stronger claim.

The verdict vocabulary follows **"absence with a stated reason"** — the same D6
rule, applied to corroboration. There is no silent verdict and no default:

- **`corroborated`** — ≥ `min_events` (default 3) **agreed** detections, or ≥
  `min_window_h` (default 24 h), with the energy axis measured. (Agreement, not
  mere co-detection: §3 requires the peaks to *agree*.)
- **`refuted`** — the reference had data and saw **no** transient where the node
  claims shaking.
- **`insufficient`** — too few agreed detections over too short a window to
  judge. Stated, not implied by a zero.
- **`not-measurable`** — the energy axis could not be read. **This is the state
  today, until the sidecar lands**, and it is stated out loud with its reason,
  never rendered as a quiet "0 events".

**`never_disagreed` — §3's rule, mechanised.** "A node that never disagrees with
its neighbours is not thereby trusted — that is what a broken accelerometer
does." So the report counts disagreements, and a run of co-detections with **no
disagreement at all** is flagged in the reason, not celebrated. The flag is
**not folded into the verdict** — the verdict reports the measurement, the flag
qualifies it, and that is exactly D6's `status` + `caveats` split. The human
weighs both.

**Why a single disagreement is not automatically damning.** A phone on a table
can catch a local footstep 6 km from the reference and be right to. So the report
*records* disagreements and never converts one into a refusal on its own — the
pattern over many events is the signal, and reading a pattern is a human act.

#### The promotion

Unchanged, and it is the whole point of separating report from act: **a human
reads the report and writes `trust: "trusted"` into `config/nodes.json`, with
their name in `registered_by`.** The NET cannot promote a node, the report
cannot promote a node, and no amount of frame content changes a node's `role`
(§ above). Corroboration makes the *evidence* for a human decision reproducible;
it does not make the decision.

---

## 4. Buffer and reconnect — **the core semantics**

The design is inherited from `vrem_ingest/store.py` and rebuilt, not ported
(`legacy-fit.md` §2.2: *move + rethink*).

### A node may buffer locally and upload on reconnect

That is the node's job, and it is the reason this survives a phone that walked
out of coverage mid-quake. The node writes its decimated observations to a local
WAL-backed store, batched (a 1 Hz stream must not become an fsync loop), and
flushes oldest-first whenever it has connectivity. The NET is the **authority on
what it has**; the node is the authority on **what it observed**. Neither
overrides the other.

The net effect on detection latency: a phone that reconnects 10 minutes late still
contributes the shaking it measured 10 minutes ago — it cannot warn anyone
retroactively, but it fills the verification and coverage record that the ~1 h
archives will eventually carry anyway.

### Backfill is tagged as backfill, never as live

`delivery: "backfill"` is **set by the node** and is the only thing that decides
whether a frame's observations may influence *current* state. The NET does not
infer it from the timestamps — it does not trust a node's claim about the
recency of its own data any more than it trusts its clock.

- `delivery: "live"` → the window's end must be within `max_clock_skew_s` of NET
  arrival. A "live" frame claiming to be an hour old is malformed, not stale:
  **rejected**.
- `delivery: "backfill"` → the window must lie inside the retention window
  (§6). Accepted, tagged `backfill` on every observation it produces, and
  **excluded from the node's coverage and health arithmetic for "right now"** —
  a backfilled frame must not make a dead node look alive.

### A node going quiet is a health event, not an event

This is the rule the whole module exists to enforce, and it is the opposite of
the intuitive one. **Silence carries no information about the ground.** A phone
that stops reporting has stopped reporting — it may be in a tunnel, out of
battery, on a plane, or asleep. It is *not* evidence of calm.

So the NET's type surface makes the wrong thing unrepresentable:

```ts
export type NodeCoverage =
  | { coverage: "measured"; samples: number; peak_g: number | null; window: {...} }
  | { coverage: "unknown"; reason: "no-data-yet" | "silent" | "out-of-window" };
```

There is **no `"quiet"` member**. A consumer asking what a node saw gets either
measurements or `unknown`, and `unknown` is the only honest reading of silence.
`NodeBuffer.coverage()` returns `unknown` for a window with no data and no
ability to prove there was none, and no code path anywhere in VREM-NET turns a
missing frame into a zero, a clear, or a `cancelled` status. A silent node is
visible as a **health transition**, timestamped and logged, exactly like
AM.R1818's honest `offline` is (`health-model.md`: *an offline source that says so
is worth more than one silently assumed present*).

### Outage spans, reconstructed

`store.py`'s `outages()` is the shape to copy: an **append-only health log**,
from which contiguous silent spans are reconstructed on demand rather than stored
incrementally. Every node health transition is appended with a timestamp, and
`outages()` folds consecutive bad states into one span with a `duration_s` and an
`end: null` while it is still open. That is the raw material for Phase 4's audit
trail — *an outsider must be able to ask "when exactly did node X go quiet?" and
get an answer*, which is the same standard `health-model.md` §7 sets for sources.

Rebuilt rather than ported: spans are reconstructed from *transitions* only (no
`time.time()` calls buried in a query method), an open span is explicitly
`open: true` rather than an `end: null` that a caller has to remember about, and
bad states are the O2 vocabulary (`connecting`/`stale`/`offline`) instead of the
legacy's `down`/`error`/`degraded`/`retrying`.

---

## 5. Clock drift — **the NET's clock is the only one that counts**

Nodes are Android phones with unsynchronised clocks. A phone whose clock is three
minutes fast must not be able to forge an arrival time — and it must not be able
to *smuggle* one either.

### What the NET trusts

**Only its own clock, for arrival.** `received_at_utc` is stamped by the NET at
the moment the request lands. It is the value that goes into `age_ms`, into
latency decomposition, into the restart freshness guard, and into the audit log.
Nothing a node sends can move it. This is the same rule as everywhere else in the
NET — health is judged on data received, never on connections made — applied to
time instead of to liveness.

### What the NET uses the node's clock for

Only the **shape of the window**: ordering, span, and the decimation's internal
consistency. A frame claiming 10:00:00–10:00:10 of data tells the NET it holds
ten seconds of observations, and the NET bounds how far from arrival that claim
may sit:

| Bound | Value | What it stops |
|---|---|---|
| `max_clock_skew_s` | **120 s** | A frame claiming to be *live* with an end time more than 120 s from arrival — a fast clock smuggled in as freshness. |
| `max_backfill_s` | **86 400 s** (24 h) | A frame claiming to be *backfill* from last year, which is a retention question the registry answers, not a guess. |

Both are enforced against `window.end_utc` vs NET arrival. A frame outside the
bound is **rejected** with a stated reason — not clamped, not silently repaired.

> **Why 120 s and not 10 s.** The bound has to admit the transport's own cadence:
> a node posts a window ending at its last sample, up to a full post-interval
> (60 s) before the post itself arrives. A 10 s bound would refuse every honest
> frame from a once-a-minute node — it would measure the post interval and call
> it drift. It must also sit strictly **outside** the advisory band below, or the
> advisory band could never fire: with reject at 10 s and suspect at 30 s, a node
> is thrown away before it can be measured and "suspect" is decoration. 120 s
> admits an honest minute of cadence and still catches a clock that is three
> minutes fast (180 s).

### How drift is measured and handled

```
offset_ms = window.end_utc  −  received_at_utc
```

Computed from **live frames only**. For a backfill frame the same expression is
dominated by how old the data is rather than by the node's clock, and folding
those in would make a node dutifully uploading an hour of history look like a
node whose clock is an hour wrong.

The NET keeps the **median of the last 20 frames** per node and publishes it on
`/node/health` as `clock_offset_estimate_ms`, alongside `clock.source` and
`clock.synced` as the node reported them. Median, not mean: one NTP correction
mid-quake must not move the estimate.

- `|offset| ≤ 30 000 ms` → `clock: "ok"`. Normal.
- `|offset| > 30 000 ms` → `clock: "suspect"`. **The data is still accepted** —
  we threw out real shaking observations because a phone's clock was wrong, and
  a wrong timestamp is a smaller sin than a discarded earthquake. But every
  record from that node carries the measured offset, the frame is recorded in
  the health log with it, and a suspect clock is *visible*. Over a sustained
  `suspect`, a human looks at the node's `site` — an offset that tracks a
  timezone change means the volunteer changed phones, not that the ground moved.
- `|offset| > 120 000 ms` → the frame is **rejected** (§5 bound above).

**A node cannot promote itself out of `suspect`.** Only a human, in the
registry.

The asymmetry is deliberate and is the whole point: **drift degrades trust
incrementally and visibly; it never silently rewrites history.** The NET's own
clock is the one D1 already insisted on — *SNTP primary, HTTPS `Date` fallback* —
and a node's clock is decoration on top of it.

---

## 6. Rate and bandwidth — **the arithmetic**

### At the node: decimate hard, peak-hold while you do it

A phone samples at 50–100 Hz. Uploading that is a firehose and it buys nothing:
the detection has already happened in `onsite_eew`'s 0.075 Hz high-pass, and the
verification question is *"how big was the peak"*, not *"what did the waveform
look like at 100 Hz"*.

- **Raw 20 Hz, full 9 channels** (accelerometer + gravity + linear +
  gyroscope), with per-frame storage: **~550 MB/day** — the number
  `store.py` records in its own comment. As bare JSON on the wire, 3 axes at
  20 Hz is ~55 B/sample → 20 × 55 B = 1.1 kB/s → **~95 MB/day**.
- **Decimated to 1 Hz summaries with a peak-hold envelope**: one observation
  `{"t_utc":"…","pga_g":0.041,"peak_g":0.098,"samples":20,"snr":3.1}` is ~95 B
  on the wire → **~8.2 MB/day**, the same order as `store.py`'s **8.6 MB/day**
  downsampled figure.

**Peak-hold is what makes the decimation honest.** The node computes `peak_g` and
`pga_g` over the full-rate stream *before* decimating, so a 0.4 g spike that
lands between two stored seconds still shows up. A short event is never averaged
into invisibility — the same reason `store.py` tracks a running peak across the
full stream regardless of downsampling.

**The node keeps its own full-rate buffer locally** and uploads only summaries
over the network. Full-rate data stays where the companion-posture says it
should: on the volunteer's own disk, on their own terms. The NET never asks a
citizen's phone for raw waveforms at 100 Hz; if a researcher needs them, that is a
separate, explicit, opt-in conversation, not the default path.

### On the wire

| Quantity | Value | Arithmetic |
|---|---|---|
| Node POST interval | 60 s (`live`) | One frame per minute per node |
| Frame body, live | **~6.3 kB** | 60 obs × 95 B + ~600 B envelope |
| **Per node per day** | **~9.7 MB** | 6.3 kB × 1440 |
| Per node per month | **~290 MB** | On a metered Venezuelan connection this is the number that decides whether a volunteer keeps the daemon running |
| Backfill per hour offline | **~95 kB/node** | 3600 obs × 95 B, ≈ 2 frames of the 1200-obs cap |

### NET-side ceilings

| Limit | Value | Why this number |
|---|---|---|
| Max body | **256 kB** | 1200 obs × 95 B ≈ 114 kB worst case, so the cap never truncates a legitimate full frame |
| Max observations/frame | **1200** | 20 minutes at 1 Hz — a normal 60 s frame uses 1 % of it |
| Max detections/frame | **32** | A node that classified 32 things in one window is malfunctioning |
| Rate limit | **1 frame / 30 s sustained, burst 5** | A 60 s node never touches it; a node spamming at 1 Hz is limited after its burst |
| Frame retention | **7 days** summaries | Verification and replay; beyond that the ~1 h archives have it |
| Raw retention on the NET | **never** | The NET is not an archive. Nodes hold their own raw data. |

**Scale, honestly:** 100 nodes at 1 frame/min = 100 POST/min, ~15 MB/day of
ingress. 1000 nodes ≈ 150 MB/day. Both are boring numbers for one server, and
that is the point — this transport does not become the reason VREM-NET falls
over. It is also, by design, the *only* real-time path we have, which is a
concentration risk worth writing down here rather than discovering later.

**Limits are enforced, not requested.** The node is told the caps in the schema;
the NET enforces them independently, because a client that respects its own
limits is a client that has not been tested.

---

## 7. What the NET does with a frame

Route: `POST /ingest/node`. Companions: `GET /node/health`,
`GET /node/observations?node_id=…`.

In order, and every step can refuse:

1. **Authenticate.** Hash the bearer token, resolve the node. Unknown → treated
   as `unregistered` (quarantine, not rejection — see §3). Revoked → `403`.
2. **Validate.** Structural validation against the schema's rules: required
   fields, types, bounds, `additionalProperties: false`, consent present and
   granted. **A malformed frame is rejected with a reason, and the reason is
   logged** — it is a measurement of the node software's health, not noise to
   swallow. This is the same "a clean answer is data, a failure is data" rule the
   poller follows.
3. **Bound the clock and the window** (§5). Outside the bounds → reject.
4. **Check the site** (§3). Claimed position must be in the region bbox and within
   `max_site_drift_km` of registration.
5. **Classify.** `delivery: live` → contributes to *current* coverage and health.
   `delivery: backfill` → tagged, retained, contributes to neither.
6. **Stamp provenance.** Every value leaves with `measured`/`source`/`model` and
   `age_ms`. There is no path that produces an unstamped number.
7. **Store** the observations in the per-node buffer (`buffering.ts`), capped,
   oldest-evicted first with the eviction counted — never silently truncated.
8. **Health.** Feed the O2 state machine. A frame is data received, so it counts
   as a success even if it carries zero observations: a clean answer is not a
   failure. Append any transition to the append-only health log.
9. **Detect → record, only under conditions.** If the node sent `detections[]`
   **and** its trust is `observed` or better, convert each detection into an O1
   `AlertRecord` with `kind: "community-detection"`, `role` from the registry
   (default `verify`), `freshness` from the node's health state at arrival, and
   the `m_uncalibrated` / `model` stamp from §2. Then it goes through the store's
   normal dedup and correlation path, and through `mayTrigger` — where a
   `verify`-role node **cannot** ground an alert.
10. **Publish.** Node health rides the existing SSE `health` event. Node
    observations are available at `/node/observations`. Nothing new to fan out:
    the NET's fan-out surface is unchanged, so D1's shape is untouched.

### What the NET explicitly does **not** do

- **It does not detect.** No thresholding, no ShakeFilter, no P-picking on
  uploaded data. Detection belongs to the node (`legacy-fit.md` §2.2: *a node may
  buffer and upload; it may not decide or fan out*) and to slagg on the waveform
  side. If the NET ever runs its own detector on node data, that output is
  `kind: "model"` in `derived` and **never** in `event.magnitude`. This is the
  single most important non-goal in the document: it is what keeps the NET from
  fabricating.
- **It does not model, smooth or infer.** No attenuation, no interpolation across
  a gap, no "probably shook here". A gap stays a gap.
- **It does not infer absence of shaking from absence of data** (§4).
- **It does not invent a magnitude.** A node's number is the node's number,
  marked uncalibrated, forever, until a human changes the registry.

---

## 8. Rejection vocabulary

Every refusal is one of these, with an HTTP status. A node can act on all of
them; "400 Bad Request" cannot.

| Status | `reason` | What the node should do |
|---|---|---|
| 400 | `malformed-frame` | Fix the software. Logged with the offending path. |
| 400 | `consent-missing` | The owner has not granted; do not send. |
| 400 | `window-out-of-bounds` | The clock is wrong. Re-sync, then retry as `backfill`. |
| 400 | `live-frame-too-old` | The node is buffering: re-send as `backfill`. |
| 400 | `too-many-observations` | Halve the decimation. |
| 403 | `revoked` | Stop sending. The registration was withdrawn. |
| 409 | `duplicate` | **Success.** The frame was already accepted; its idempotency key matched. |
| 413 | `frame-too-large` | Split the window; send two frames. |
| 429 | `rate-limited` | Back off. `Retry-After` carries the seconds. |
| 422 | `site-out-of-region` | The claimed position is impossible for this node. |
| 500 | `net-error` | Retry with the same `frame_id`; idempotency makes it safe. |

`409 duplicate` returning success-shaped behaviour is deliberate: the node's
correct response to a retried POST is to move on, not to retry harder.

---

## 9. Holes, stated rather than papered over

1. **`config/nodes.json` does not exist** — `config/**` is read-only for this
   wave. The loader treats its absence as **zero registered nodes**: every frame
   then lands in `unregistered` quarantine and nothing reaches the record store.
   The endpoint is fully functional and testable in this state; promotion to
   `observed` needs that file and whoever owns it. This is the one thing standing
   between the current code and a node actually contributing.
   *(CLOSED: the file now ships — empty, so registering one remains a human,
   calibration-claim act — with its envelope validated by
   `schemas/node-registry.schema.json`.)*
2. **No persistence.** Consistent with the rest of the NET (`net/README.md`:
   records live in memory; Phase 4's replay catalog decides the on-disk format).
   Node observations and the health log are in-memory. The health log's
   *append-only shape* is chosen now so that persistence is a sink swap, not a
   redesign — which is precisely `store.py`'s lesson.
3. **The alert-record schema cannot express "uncalibrated" formally.** It has no
   such field, so the flag lives in two places: `event.magnitude.type =
   "m_uncalibrated"` (visible at a glance, greppable) and
   `derived.node_magnitude.uncalibrated` (explicit, with its provenance stamp). A
   future schema version should add `magnitude.uncalibrated: boolean` properly.
   Not done here because `alert-record.schema.json` is not this task's file and
   changing it is a schema-version decision for its owner.
4. **No `node-registry.schema.json`.** The descriptor lives as
   `$defs/nodeDescriptor` inside the frame schema so the two cannot drift, but the
   tidy mirror of `source-registry.schema.json` is a one-file follow-up for
   whoever owns `config/`.
   *(CLOSED: `schemas/node-registry.schema.json` — the envelope is validated,
   underscore keys are commentary by rule, and `nodes[]` still `$refs`
   `$defs/nodeDescriptor` of the frame schema, so the no-drift property is
   kept. The registry entry's calibration claim is now a `$defs/calibrationRecord`
   object, not a bare boolean.)*
5. **Frame-level signing is absent.** TLS plus a per-node bearer token is the
   authentication model for v1. Frame signatures only become necessary when a
   relay carries frames — and §1 rules relays out for exactly that reason.
6. **Cross-node corroboration — the contract and the comparison are implemented;
   the ENERGY axis is not, and that is a stated limit, not a block.** §3 now
   carries the implementable contract, and `net/src/corroborate.ts` implements
   it: the spatial gate, the temporal bracket, the report and the verdict
   vocabulary, with tests. What is missing is the **reference-instrument
   decoder** — the probers reach the reference but its payload is Steim-2
   MiniSEED with no ASCII route (measured,
   `probes/r1818-dataselect-probe.json`), so the prober is the *availability*
   source and never the *energy* source. The energy axis is a port
   (`ReferencePort`); until the D4/§5.3 Python+ObsPy sidecar implements it, every
   report reads `not-measurable` **with its reason stated** — the D6 rule
   applied to corroboration itself. This is deliberately **not** "blocked on
   slagg": the probers *are* the reference, they are already ingested, and
   R1818's ~1 h latency is irrelevant to an offline check. The missing piece is
   a decoder, and it has a prescribed home.
7. **The reference port needs the reference's POSITION, which the source
   descriptor does not carry.** `config/sources.json` gives a waveform source a
   `coverage.bbox`, not a station position, so `dataselectReferencePort` takes
   lat/lon as arguments and the caller must supply them. Wiring the corroborator
   into a route therefore needs one more piece of data — a station position per
   waveform source — which is a `config/` + `source-descriptor.schema.json`
   change for their owner, not this task's. The comparison itself does not
   depend on it, which is why `net/src/corroborate.ts` is testable today.

---

## 10. See also

- [`legacy-fit.md`](./legacy-fit.md) §2.2 (what of `vrem_ingest` survives), §5.1
  (the gap this closes)
- [`phase1-decisions.md`](./phase1-decisions.md) — D1 (one NET), D4 (runtime split),
  O1 (the record), O2 (health as data), O3 (normalisation)
- [`health-model.md`](./health-model.md) — the state machine a node health reuses
- [`data-model.md`](./data-model.md) — provenance discipline, extended here
- [`../schemas/node-frame.schema.json`](../schemas/node-frame.schema.json) — the
  normative frame
- `D:\dev\vrem-monitor\vrem_ingest\store.py` — the buffering design this rebuilds
