# Phase 1 — decisions & handoff

**Status:** Phase 1 in progress. **This file is the single place Phase 1
decisions live.**

**How this file works.** Decisions in *Part A* are **taken and closed** — do not
reopen them without the human. Decisions in *Part B* are **delegated**: the
assigned agent decides, **edits this file in place** to record the decision and
its rationale, and commits through the gate. One decision per commit.

---

# Part A — Decisions taken

## D1 — Persistence: adopt the Taiwan stack, and build VREM-NET

**Decision.** VREM uses the **same data architecture that runs in Taiwan**
(ExpTech's TREM), and we build **VREM-NET** — a server through which **all data
flows**, which caches, analyses and distributes it — specifically so that
**clients never mass-request the government's server.**

**Why.** The Taiwan stack is proven at national scale and already solves the
exact problem we have: many clients, few fragile upstreams. Copying it means we
inherit a decade of hard-won decisions rather than rediscovering them. The NET
is what makes the whole thing survivable: with ~5–6 stations and a ~1 h-latency
upstream, N clients polling the source directly would both **hammer the
authority's infrastructure** and still get stale data. One aggregator fans in,
caches, analyses and fans out. Not flooding FUNVISIS is also simply the
*companion* posture — we add reach, we do not add load.

**What "the Taiwan architecture" concretely means** — the real vocabulary, not a
paraphrase:

| Element | What it is | Documented in |
|---|---|---|
| **Region tiering** | `ApiTier` with LB (multi-active) and Core (multi-active) tiers, plus pinned tiers for exclusive endpoints. Clients fail over on transient/5xx **only** — a 4xx throws immediately. | `repos/DPIP/api.md`, `repos/DPIP/ARCHITECTURE.md` § Networking |
| **ETag revalidation** | Clients hold validators and revalidate; the server 304s. Non-canonical queries are 302'd to canonical form *to make caching work*. | `repos/DPIP/api.md` |
| **SSE for live feeds** | `?sse=1` → `text/event-stream`; `&compress=1` → base64-gzip `event: g`. **Not polling.** | `repos/DPIP/api.md` |
| **Polling spine + staleness** | `RealtimeChannel<T>` over `RealtimeSource<T>`; states `connecting` / `live` / `stale` / `offline`. A stale safety feed is never presented as current. | `repos/DPIP/ARCHITECTURE.md` § Realtime feeds |
| **Calibrated time** | SNTP primary, HTTPS fallback, validated against the response's own `Date` header. | `repos/DPIP/ARCHITECTURE.md` § Calibrated time |
| **Snapshot + history** | `/list` of available times, a latest snapshot, and `/{sec}` historical snapshots on **static** hosts → replay. | `repos/DPIP/api.md` |
| **Static host split** | Tiles and historical snapshots served from `static.*`, separate from API hosts. | `repos/DPIP/api.md` |
| **P2P relay** | Clients relay to each other, so delivery survives any single server. | `repos/TREM-Core-p2p/` |
| **Push** | FCM / APNs data messages, per channel. | `repos/DPIP/ARCHITECTURE.md` § Push notifications |
| **Delta / sentinel encoding** | Time lists as `[base, Δ…]`; `-99` = null; base64-gzip payloads. Bandwidth is a design constraint, not an afterthought. | `repos/DPIP/api.md` |

**VREM-NET's job, stated as a requirement.** Every upstream (FUNVISIS, USGS,
EMSC, IU.SDV, R1818, and later the community mesh) is fetched **by VREM-NET,
once**, on its own schedule. Clients talk only to VREM-NET. The NET:

- **fans in** — one poller per upstream, no matter how many clients exist;
- **caches** — ETag/validators, so an unchanged upstream costs a 304, not a payload;
- **analyses** — normalises, correlates, and derives what it can (see D3);
- **fans out** — over SSE to clients, with the staleness model intact.

**Consequence to design around:** VREM-NET is a single point of failure. That is
precisely why the **P2P relay layer is not optional decoration** — it is what
keeps an alert moving when the NET is down.

## D2 — FUNVISIS: proceed in parallel, never block

**Decision.** We are awaiting FUNVISIS's reply. **We do not wait for it.**
Everything in Phase 1 that does not require their feed proceeds now.

**Why.** Their public feed has been dark since ~July 2024; an institution that
let that lapse may not answer an educational email quickly. Cooperate if they
engage — the letter already frames us as companion, not competitor — but never
put the critical path behind their reply. Their feed slots in behind the same
interface whenever it arrives.

## D3 — Verification: derive it mathematically, for now

**Decision.** Phase 1 verification uses **mathematical predictions we derive
ourselves**, not replayed felt events.

**Why.** The region currently produces only ~**1–2 MMI** events, which are not
reliably felt and therefore cannot serve as ground truth. So we validate against
physics instead: predicted P/S arrival times, the PGA attenuation relation, and
the geometry of the network. This is not a stopgap to be embarrassed about — it
is the honest state of the region, and it gets **documented as such** (the
transparency pillar).

**Implication.** The "replay a past event" item becomes **"compute and publish
the predicted ground motion for a scenario event, and state the confidence."**
A real felt event is a bonus, not the acceptance test.

## D4 — Runtime split: settled by experiment, not reopened

**Decision.** Four runtimes, four jobs — the split the legacy estate already
converged on (`legacy-fit.md` §5.3), adopted as-is:

| Job | Runtime | Constraint |
|---|---|---|
| App / UI / domain | **TypeScript + React** (one core, web + desktop) | the TREM-Lite shape, kept |
| **VREM-NET** | **TypeScript on Bun** | matches TREM-Lite's toolchain; one language across the spine and the app |
| Waveform physics | **Python + ObsPy — as a sidecar**, never in the hot path | obspy for the miniSEED/SeedLink work the JS side has no business reimplementing |
| Node daemons | **Python, stdlib only** | *a personal server should not need pip to serve a page* — a student's machine runs it with zero installs |

**Why.** The legacy estate ran both languages against the same problems and
already paid for this answer. The line worth keeping is the last: node daemons
must run on a volunteer's machine with no dependency install, so when Phase 2
puts a daemon on someone's box, that constraint is paid for before it bites.
*Sidecar, not service:* the Python physics never sits inside VREM-NET's request
path — it posts results in, exactly the shape `onsite_eew.py` had.

**Scope of this decision:** processes, not preferences. Anything that speaks
SSE to clients is Bun/TS; anything that decodes miniSEED may be Python; the two
meet over a local socket or a queue, never by sharing a runtime.

## D5 — Uncalibrated magnitudes: provenance states it, the type names the method

**Decision.** The alert record moves to **v2**: **every magnitude carries a
required provenance stamp**, and the stamp gains a `calibrated` field that
must be **stated, never inferred**.

- **Authoritative magnitudes** stamp `{kind: "source", source_ref:
  "<source_id>:<event_id>"}`.
- **Community detections** stamp `{kind: "model", model_ref, calibrated}` —
  a picker magnitude is a model output and says so *in the record, where no
  consumer can miss it*. `calibrated: true` is a **calibration claim only the
  registry can make** for a node; the node itself may not (A2's frame already
  rejects a node that tries — that refusal stays).
- **`magnitude.type` returns to method-only.** A detection reads
  `type: "tau-c"` — honestly naming the τc pick, and ranking below every
  calibrated type if a merge ever has to choose. The invented
  `m_uncalibrated` / `m_node_calibrated` strings are **retired**: a quality
  judgement was wearing a measurement scale as a costume, and the same fact
  was duplicated in `derived`. One flag, one place.
- The **node frame protocol stays v1** — its required `uncalibrated` field is
  the node's wire self-declaration and was never the problem.
- The **Wu ground-motion predictions now stamp `calibrated: false` as data** —
  D3's prose caveat ("not calibrated for Venezuela") became a field, exactly
  as the transparency pillar wants: stated, not prose.

**Why.** A2's Phase 2 workaround (`m_uncalibrated` + a derived flag) worked
but taught the wrong lesson: it invented two type strings every consumer must
special-case, duplicated the flag, and let the magnitude preference order
depend on an accident of string sorting. The provenance system already
existed for exactly this — the fix is one flag in the one place quality
belongs, with the honest default forced to be visible.

**Consequences.** `schema_version: 2` (later v3, N12) — v1 readers reject v2
records *by design*; the bump is the message. The web client imports the record
types from `net/src/types.ts`, so it moved with the compile, not with a runtime
surprise. `mayTrigger` is unchanged: a `community-detection` record still
never grounds an alert on its own. Alert wording for detections
(*magnitud estimada, no calibrada*) is Phase 2 presentation, driven by this
field — not by string-matching a type.

## D6 — `calibration.status` and its reason list may not contradict

**Decision.** The calibration record's reason list is split in two, and `status`
becomes strictly derived:

- **`status` is binary and derived.** `calibrated` iff a gain was measured and is
  usable at its recorded attitude (`confidence` ∈ low/medium/high); `refused`
  otherwise (`confidence: none`). The two are exact complements — nothing else
  moves `status`.
- **`refused[]` belongs to `refused` only.** Non-empty and required when
  `status: "refused"`; **absent** when `status: "calibrated"`.
- **`caveats[]` is new.** The reasons that qualify a *usable* calibration without
  invalidating it. May appear on either status.

Mapping from the codes the protocol emits today:

| `caveats[]` — the gain stands, its scope is stated | `refused[]` — the gain was not taken |
|---|---|
| `single-attitude` (caps confidence at `low`) | `no-rest-window` |
| `gyro-indeterminate` (the gyro only; never touches the gain) | `gain-implausible` |
| `drift-span-too-short` (no expiry was measurable) | `gain-unstable` |
| | `fixed-bias-signature` |

**Why.** The app emitted `status: "calibrated"` on a record carrying a non-empty
`refused` array — and it was not wrong, which is the problem. One list was doing
two jobs: the reasons a calibration was **not taken**, and the reasons it was
taken but **scoped**. A consumer reading only `status` saw a clean bill of health;
one reading only `refused` saw a failure; both read the same record. That is the
false-confidence failure this module exists to prevent, moved one level up. The
registry reads `calibration.status` to decide whether a node's amplitudes may be
read as calibrated, so the ambiguity is not cosmetic.

`bc00984` sharpened it rather than settling it. A six-minute session now appends
`drift-span-too-short` — a statement that no expiry could be *measured* — while
the gain it just measured is perfectly usable and `status` reads `calibrated`.
The two halves of that record disagree about whether anything was refused.

**Enforcement.** The schema is tightened so it cannot regress:
`if status == "calibrated"` → `refused` must be **absent**, `confidence` ∈
[low, medium, high], `device` + `attitude` required; `if status == "refused"` →
`refused` required.

**Found with it — a schema bug.** `expiry.drift_mg_per_day` carries `minimum: 0`,
but the producer emits a **signed** slope (the A9 Pro run produced −8624 mg/day).
The schema rejects a value the producer produces. The bound goes; the sign is the
measurement.

**Consequences.** Three halves, serial, and the reference moves first:
`schemas/node-frame.schema.json` (ownership resolved to the orchestrator for this
change), then `node/noise/calibrate.py` (A3 — the reference), then
`apps/android/app/src/main/java/org/vrem/sensor/calibrate/Calibration.kt` with
regenerated golden vectors (App). Vectors are `calibrate.py`'s output, so the port
cannot move before it. **Nothing in this decision changes what is measured** —
only which list a reason lands in, and therefore what `status` is allowed to
claim.

---

# Part B — Open decisions (delegated)

> **To the agent picking these up.** Decide each one, then **edit this file in
> place** — replace the `**Decision:** _(fill in)_` placeholder with the decision
> and a short rationale — and commit through the gate (`docs:` type, so no
> changelog entries are required). One decision per commit. If a decision needs
> its own document, create it under `docs/` and link it here.

## O1 — Data model  *(was Phase 1 block 2)*

**The question.** Define (a) the **internal alert record** — the single shape
every layer speaks — and (b) the **source descriptor**: kind (event catalogue vs
waveform), coverage bbox, expected latency, and the **freshness threshold** past
which a source is treated as stale.

**Context you need.** One of our ~5–6 stations drops for >2 days; AM.R1818
carries ~1 h latency. So "fresh" means something different per source and must be
a **property of the source**, not a global constant. See
[`sensor-inventory.md`](./sensor-inventory.md).

**Decision.** The internal shapes are **JSON Schema draft 2020-12**, plain data
files under `schemas/`: `alert-record.schema.json` is the single shape every
layer speaks; `source-descriptor.schema.json` is one entry per upstream, with
**freshness as a per-source property** (`expected_latency_s`, `stale_after_s`,
`offline_after_s`); `provenance.schema.json` carries the legacy estate's
`measured`/`source`/`model` discipline (see below). Full rationale and a worked
example: [`data-model.md`](./data-model.md).

Key choices, in brief:

- **One record, many sources, provenance kept.** The record carries
  `sources[]` — per-upstream event id, retrieval time, and the source's health
  state *at retrieval*. `record_id` is VREM's own uuid; correlation can merge
  USGS + EMSC without losing where any number came from.
- **`status` = provisional / confirmed / revised / cancelled.** Agencies
  revise and cancel; a cancellation propagates as a record, it is never a
  deletion.
- **`derived` is the only free-form section, and every value inside it carries
  provenance** (`measured` / `source` / `model` + `age_ms`) — the discipline
  inherited from the legacy `server.cjs` via `legacy-fit.md` §1. D3's predicted
  ground motion can never masquerade as source data.
- **Runtime-neutral.** The schemas are plain data — validatable by anything.
  This decision deliberately does not choose Bun vs Python.

## O2 — Health & resilience  *(was Phase 1 block 4)*

**The question.** Specify per-source staleness tracking, the degraded-mode
behaviour when a source goes stale, and the source-registry config so that adding
a source is data, not code.

**Context you need.** A feed layer that assumes a source is present is broken by
design here. The DPIP `RealtimeChannel` staleness model
(`connecting`/`live`/`stale`/`offline`) is the proven reference — adapt it
server-side, inside VREM-NET.

**Decision.** [`health-model.md`](./health-model.md) merges two proven
references: the DPIP staleness state machine adapted server-side
(`connecting`/`live`/`stale`/`offline`, thresholds per source from the O1
descriptor), and the legacy `server.cjs` health patterns via
`legacy-fit.md` §1 — latency decomposition, cross-author dedup (thresholds as
data in `data/region/venezuela.json`), and a restart freshness guard.

Degraded-mode rules, in brief:

- A stale source is **never presented as current**; SSE frames carry the
  per-source state next to the data.
- Only `anchor`/`confirm` sources at `live` may ground an alert; `verify`
  sources (R1818's ~1 h) never trigger, whatever their state.
- No anchor or confirm live → the NET announces degraded mode
  (*fuentes oficiales con retraso*) and **suspends rather than invents**.
- Backoff with a cap; ETag revalidation where offered — 304s, not payloads.
- Every transition is logged with timestamps — Phase 4's audit trail.

The source registry is [`config/sources.json`](./config/sources.json),
validated by `schemas/source-registry.schema.json`: five sources ship today —
usgs (anchor), emsc (confirm), iu-sdv and am-r1818 (verify), funvisis
(placeholder, `enabled: false`, endpoints empty per D2). Adding a source is
editing data, not code.

## O3 — Scoping & normalisation  *(was Phase 1 block 5)*

**The question.** Specify the Venezuela bounding box and region filter, the
normalisation rules for magnitude type / depth / origin time across sources, and
how Venezuelan place names (states and municipalities) map for alert text.

**Context you need.** `repos/TW-EEW/locations.json` is the upstream analogue for
place naming. Sources will disagree on magnitude type (mb vs Mw vs ML) — the rule
must say what we *publish* and what we merely *keep*.

**Decision.** [`scoping-normalisation.md`](./scoping-normalisation.md) + two
data moves:

- **The geography is adopted, not rewritten.** The legacy estate's VE datasets
  (verified in `legacy-fit.md` §1) come into `data/` verbatim: ADM1 polygons
  (25 features), **335 municipios** with codes, 221 GEM fault segments, Natural
  Earth coastline, the iasp91 table, and the FDSN-audited station inventory —
  provenance documented in [`../data/README.md`](../data/README.md). Names are
  native `es-VE`; municipality coverage is already complete.
- **The rules are data too:** [`../data/region/venezuela.json`](../data/region/venezuela.json)
  holds the bbox `[-73.4, 0.6, -59.8, 12.2]` (deliberately includes the
  Trinidad/Paria margin), the alert thresholds, and the correlation window.

Normalisation rules, in brief: publish one magnitude per record — the anchor
source's value at the highest precedence (moment types first) — and keep every
source's value verbatim; never average, never silently convert. Depth in km
positive down, flagged `depth_constrained: false` when the source fixed it.
Origin time always UTC ISO 8601. Classification: `venezuela-mainland` /
`venezuela-offshore` (polygon + coastline ray-cast) / `neighbour` (in-box,
foreign — alertable at M≥6) / `outside`.

---

# Part C — Facts these decisions rest on

- [`legacy-fit.md`](./legacy-fit.md) — which parts of the old `D:\dev` build
  actually belong in this architecture. Relevant to **O1** (the legacy
  `server.cjs` provenance/health/dedup patterns are the reference; note it
  contains **none** of D1's Taiwan vocabulary — no ETag, tiering, sentinel or
  SNTP — so take the patterns and rebuild in Bun/TS, do not port the file) and
  **O3** (the VE datasets are the reference).
- [`feed-recon.md`](./feed-recon.md) — the FUNVISIS outreach and the FDSN station
  reality.
- [`sensor-inventory.md`](./sensor-inventory.md) — verified live vs dormant
  stations, with measured latency.
- [`./legacy-inventory.md`](./legacy-inventory.md) — the full inventory of the old
  estate.
- [`../ROADMAP.md`](../ROADMAP.md) — the Phase 1 work list. Blocks 1, 3 and 6 are
  resolved or in flight here; 2, 4 and 5 are the open decisions above.
- [`phase1-build-order.md`](./phase1-build-order.md) — **what happens after these
  decisions.** The assigned build, the open legacy-estate question, and the
  housekeeping inherited.
