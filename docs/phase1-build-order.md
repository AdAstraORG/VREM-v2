# Phase 1 — build order

**Status:** Phase 1 **decisions are closed** (D1–D3, O1–O3 — see
[`phase1-decisions.md`](./phase1-decisions.md)). This file assigns the **build**.

**Owner:** the build agent. One item per commit, through the gate.

---

## 1. Assigned work

### B1 — Settle the runtime, then stop discussing it

`legacy-fit.md` §5.3 already converged on a split, from real experience rather
than preference:

```
app / UI / domain   →  TypeScript + React (one core, web + desktop)
VREM-NET            →  TypeScript on Bun
waveform physics    →  Python + ObsPy, AS A SIDECAR, never in the hot path
node daemons        →  Python, STDLIB ONLY — a personal server should not
                       need pip to serve a page
```

**Confirm it, record it as decision D4** in `phase1-decisions.md`, and move on.
Do not re-litigate it — the question is already answered by experiment.

### B2 — Stand up VREM-NET

The spine, per D1. One upstream poller (USGS GeoJSON) → ETag revalidation →
normalise into the `alert-record` schema → SSE fan-out.

- One poller per upstream, **regardless of how many clients exist**.
- Staleness per O2 — `connecting` / `live` / `stale` / `offline` — with
  thresholds taken from the source descriptor, never hard-coded.
- Take the **patterns** from the legacy `server.cjs`: provenance discipline,
  `computeHealth`, `computeLatency`, cross-author dedup, freshness guard.
- **Do not port the file.** `legacy-fit.md` §2.1: it would be a second,
  competing backbone, and it contains none of D1's vocabulary.

**Exit:** a client connects and receives a normalised record over SSE.

### B3 — Wire the sources

From `config/sources.json`, in `health-model.md`'s roles:

| Source | Role | May trigger an alert? |
|---|---|---|
| usgs | anchor | yes |
| emsc | confirm | yes |
| iu-sdv | verify | **no** |
| am-r1818 | verify | **no** (~1 h latency) |
| funvisis | placeholder, `enabled: false` | — |

Adding a source must stay a **data edit**, not a code change.

**Exit:** the registry drives ingest; a source can be added without touching code.

### B4 — Scenario ground motion (D3's acceptance test)

Compute and publish the **predicted ground motion** for
`fixtures/scenarios/1997-cariaco-m7.0.json` and
`fixtures/scenarios/2018-carupano-m7.3.json`, with the **confidence stated**.

This replaces "replay a felt event" — the region's ~1–2 MMI events cannot be
ground truth (D3).

Use the Wu relation already documented in `ARCHITECTURE.md`. The legacy
`packages/core/src/domain/` physics plus the attenuation corpus + golden are the
reference — **relocated into `physics/`**, not merged into the fork (the legacy
core forked from an older base and diverged — `legacy-inventory.md` §8.1). See
[`../physics/README.md`](../physics/README.md).

**Exit:** both scenarios yield a scoped, normalised record plus predicted
intensity, and the offshore/mainland classifier separates them (one is
`venezuela-mainland`, one `venezuela-offshore`, both Sucre).

---

## 2. Open question — what to do about the legacy estate

`./legacy-inventory.md` (inventory) and [`legacy-fit.md`](./legacy-fit.md) (verdict)
describe an abandoned but **working** VREM implementation at
`D:\dev\{VREM, vrem-monitor, gq-countdown-cn, gq-countdown-cn-minimap-backup-*}`.
Roughly **60 % of it fits** — but as **patterns, not systems**.

**Decide and record:**

- What to port in Phase 1 vs defer. `legacy-fit.md` §6 proposes an order
  (probe → physics/D3 → NET spine → geography/O3 → detection → delivery).
- Whether to merge `domain/` **now** or **after** VREM-NET stands (B2).
- How to handle the **quarantine** — anything derived from the closed-source
  GlobalQuake binary inherits its EULA, which forbids reverse-engineering and
  redistribution. For an AGPL-3.0 public-safety project this is a credibility
  problem as much as a legal one. It must not be redistributed.
- Honour the two traps: **merge, not copy**; and **never port
  `services/vrem-api/index.ts`** (forbidden by its own `package.json`, and it
  binds the same port as `server.cjs` while disagreeing with it).

**Where:** a new `docs/legacy-plan.md`, or a new section in
`phase1-decisions.md`. Either is fine — but it must be written down.

---

## 3. Housekeeping inherited

- **`docs/legacy-fit.md` is untracked.** Commit it — it is the most valuable
  document produced so far and it is not versioned.
- **`ROADMAP.md` has not absorbed** the legacy findings, the Step 0 probe, or
  the §5.1 gap. It also still reads "Phase 0 — in progress" when Phase 0 is
  **complete**. Fix all four.
- **Record the Step 0 result where it belongs.** `../probes/r1818-latency.csv`
  shows 0 bytes at ≤15 min and 72 kB at ~55 min → the ~1 h latency is
  **confirmed** and is *not* a poll-interval artefact. `sensor-inventory.md` and
  `feed-recon.md` should cite the probe and say so. The "phone is our only
  real-time-capable sensor" premise **stands**.
- Keep the probe running to pin the exact latency (currently bracketed to
  >15 min, ≤50 min).

---

## 4. Flag but do not build — the unowned gap

`legacy-fit.md` §5.1: **there is no transport from a sensor node to
VREM-NET.** VREM-S is LAN-only (`ws://0.0.0.0:8765`), and Layer 4's P2P relay is
for **alert delivery**, not **sensor ingest**.

Phase 2 is entirely about sensor nodes, so this is **new work, not a port**, and
it currently has **no owner**. Flag it; do not start it under this order.

---

## 5. Prompt for the build agent

```text
You are the build agent on VREM (Venezuela Real-time Earthquake Monitoring), a
community-operated earthquake early warning system, in the repo D:/AdAstraORG/VREM.

READ FIRST, in this order: VREM/docs/phase1-build-order.md (your assignment),
VREM/ROADMAP.md, VREM/docs/phase1-decisions.md (the source of truth for Phase 1),
VREM/ARCHITECTURE.md (the four layers plus the VREM-NET backbone),
VREM/docs/data-model.md, VREM/docs/health-model.md,
VREM/docs/scoping-normalisation.md, VREM/docs/sensor-inventory.md,
then D:/AdAstraORG/VREM/docs/legacy-inventory.md and VREM/docs/legacy-fit.md.

YOUR ASSIGNMENT is sections 1-4 of phase1-build-order.md. In short:

1. Confirm the runtime split (legacy-fit.md 5.3: app TS+React, VREM-NET TypeScript
   on Bun, waveform physics Python+ObsPy as a sidecar never in the hot path, node
   daemons Python stdlib only). Record it as decision D4. Do not re-litigate.
2. Stand up VREM-NET: one USGS GeoJSON poller -> ETag revalidation -> normalise
   into the alert-record schema -> SSE fan-out. One poller per upstream regardless
   of client count (D1). Staleness states per O2, thresholds from the source
   descriptor. Take the PATTERNS from the legacy server.cjs (provenance,
   computeHealth, computeLatency, cross-author dedup) but DO NOT port the file.
3. Wire config/sources.json: usgs + emsc may trigger; iu-sdv and am-r1818 are
   verify-only and must NEVER trigger; funvisis stays a disabled placeholder.
   Adding a source must remain a data edit.
4. Compute and publish the predicted ground motion for
   fixtures/scenarios/1997-cariaco-m7.0.json and 2018-carupano-m7.3.json with
   stated confidence. That is D3's acceptance test. Use the Wu relation; the
   legacy domain/ physics plus attenuation corpus and golden were relocated into
   VREM/physics/ - do NOT merge them into the fork (the legacy core diverged, and
   repos/ is read-only reference).

SECOND TASK: decide what to do about the legacy estate (legacy-inventory.md inventory,
legacy-fit.md verdict) - an abandoned but working VREM implementation that is
about 60 percent reusable as patterns, not systems. Decide what to port in Phase 1
versus defer, whether to merge domain/ now or after VREM-NET stands, and how to
handle the GlobalQuake quarantine (its EULA forbids reverse-engineering and
redistribution - it must not be redistributed). Honour two traps: merge not copy,
and never port services/vrem-api/index.ts. Write the decision into a new
docs/legacy-plan.md or a new section of docs/phase1-decisions.md.

HOUSEKEEPING: commit docs/legacy-fit.md (currently untracked); update ROADMAP.md
(it has not absorbed the legacy findings, the Step 0 probe, or the 5.1 gap, and
still says Phase 0 is in progress when it is complete); and record the Step 0
result in docs/sensor-inventory.md and docs/feed-recon.md - ../probes/r1818-latency.csv
shows 0 bytes at 15 minutes or less and 72 kB at about 55 minutes, so the one-hour
latency is CONFIRMED and is not a poll-interval artefact.

FLAG BUT DO NOT BUILD: legacy-fit.md 5.1 - there is no transport from a sensor node
to VREM-NET (VREM-S is LAN-only), and the P2P relay is for alert delivery, not
sensor ingest. Phase 2 is entirely about sensor nodes, so this is new work with no
owner.

RULES: every user-facing commit needs es-VE AND en-US changelog entries plus a
Platform: trailer, or the gate rejects it (see commit.md). One decision per commit.
docs: commits need no changelog entries. Work inside VREM/ only - never commit
inside repos/.
```
