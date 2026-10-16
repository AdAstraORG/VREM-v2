# Blind zones — where we cannot see, and how long we cannot warn

Phase 4. Upstream is candid about a ~75 km early-warning blind zone and the
PGA attenuation it uses; we owe Venezuela the same honesty, with the method
behind every number. This document is the atlas of our gaps. It is meant to
shrink: every added node, every deployed relay, every hosted bot moves a
number here, and a number that stops moving without a reason is a finding.

**Contract of this document:** every number states its inputs and is
reproducible from the repository (commands at the end). Nothing here is
aspirational; deployment reality is marked as deployment reality.

## Method (how every number below is produced)

- **Distances** — `greatCircleKm` (`physics/shaking.ts`), spherical
  earth 6371.008 km, from `config/nodes.json` coordinates to the named
  epicenter.
- **Shaking** — `estimateShaking(epicenter, point, depthKm, magW)` from the
  same module: the **published relation** `PGA = 1.657 · e^(1.533·M) ·
  r^-1.607` below 30 km, the **fitted regional calibration** (k = −0.523041,
  ×0.30 on PGV; 32 pairs from IU.SDV + CU.GRGR, holdout margin 92% —
  `docs/calibration-results.md`) at R_hypo ≥ 72 km, log-linear taper between.
  The calibration's own validity limits apply as stated there: PGV branch
  only, near field < 30 km unconstrained by Venezuelan data, no Caracas-valley
  site term, typical scatter ~0.5 dex (×3.25) — and **never** a validation of
  single-station phone magnitudes.
- **Warning-time arithmetic** — `waveTimeByDistance(depth, dist, "P"|"S")`
  (`physics/countdown.ts`). "Max theoretical warning at the node" is
  `t_S(epi→node) − t_P(epi→node)`: the best case if the node detected the
  P-wave instantly, before any compute or delivery. Real warning is always
  less.
- **Tiers** — `alertTier` (`physics/mmi.ts`): `alert` at MMI ≥ V, `soft` at
  IV, `none` below. An event the node ranks `none` is one the node would not
  even surface as a soft advisory.

## The network today (what the registry and the archive hold)

- **Community nodes: exactly one.** `config/nodes.json` —
  `hxy-a9pro-caracas-01`, a phone on a domestic table in Caracas
  (10.483015, −66.884773, ±14 m self-declared), trust `observed`, role
  `verify`, **calibration ABSENT**: three measurement runs refused a constant
  gain (|accel| varied 2.98% at 23° attitude separation, 3.52% at 44° — fixed
  bias ≈ 17 mg), so the device is a **detector, not an amplitude reporter**;
  the band-pass removes the offset either way (`docs/node-app-calibration.md`,
  recorded in `nodes.json`).
- **The public archive: one live station we can verify with, and it is an
  hour behind.** AM.R1818 (Greater Caracas, ~8.3 km from the city centre,
  6.3 km from our node) streams at 100 Hz but its public latency is
  **~55–60 min**, confirmed by probe — it verifies, it cannot warn
  (`docs/sensor-inventory.md`, `probes/r1818-latency.csv`).
- **The dormant mesh.** Fourteen Raspberry Shakes are registered inside
  Venezuela and publish **zero bytes** — about fourteen of them cluster on
  the Mérida Andes, i.e. on the Boconó fault, the country's dominant seismic
  source. Reconnecting existing hardware is the shortest path to detection
  coverage anywhere in the country (`docs/sensor-inventory.md`).

## Detection blind zones

Scenarios are real events or their faults; numbers from the method above.
`tier@node` uses `alertTier`; `max warning` is the physics ceiling at the
node, before any detection or delivery cost.

| scenario | epi→node | MMI @ source region | MMI @ node | tier @ node | t_P | t_S | max warning at node |
|---|---|---|---|---|---|---|---|
| Caracas basin M6.0, 10 km deep | 2 km | 6 (alert) | 7 | **alert** | 1.8 s | 3.1 s | **1.3 s** |
| Cariaco 1997 M7.0 repeat (El Pilar) | 368 km | 7 (alert) | 3 | **none** | 53.3 s | 92.9 s | 39.5 s |
| Carúpano 2018 M7.3 (`us1000gez7`, 146.8 km deep) | 436 km | 5 (alert) | 3 | **none** | 59.8 s | 105.9 s | 46.1 s |
| Boconó M7.0 (Mérida Andes) | 594 km | 7 (alert) | 3 | **none** | 81.7 s | 143.3 s | 61.6 s |

Three findings, none of them comfortable:

1. **Near the sources, we are inside the classic EEW blind zone.** A
   Caracas-basin event is felt at the node at MMI 7 — but the S-wave is 3.1 s
   behind the P-wave. One node 2 km from the epicentre warns nobody, not even
   itself: 1.3 s of theoretical warning is not an alert, it is a jolt. EEW for
   a city needs detectors in and around that city; this is the same ~75 km
   physics upstream documents, read at Venezuela's scale.
2. **Everywhere else, the node never leaves `none`.** For Cariaco, Carúpano
   and Boconó-class events — the ones that damage coasts and the Andes — the
   single node receives MMI 3, below even the soft tier. The community layer
   today can **corroborate** an authoritative alert after the fact; it cannot
   originate one, and its one node cannot even rank these events as worth
   surfacing. (By design a `verify`/`observed` node cannot trigger anyway —
   `config/nodes.json`, health-model decision.)
3. **Therefore the only early-warning path that exists today is the
   authoritative feed, and it is slow where it matters.** The anchor is USGS
   (`config/sources.json`): poll every 60 s, `expected_latency_s` 180,
   stale after 600 s, offline after 3600 s. For an offshore M7 whose shaking
   reaches the coast in well under a minute, an alert that depends on a
   ~3-minute feed latency arrives after the shaking — warning time **negative**
   at exactly the places that get hit. The catalog in `data/replay/` pins what
   the system would have said for Carúpano 2018; it would have said it
   minutes late.

**What shrinks each gap:** the dormant Mérida cluster sits on the Boconó
fault — reconnecting those fourteen devices puts detectors on the country's
dominant source for the first time (finding 2 for the Andes; finding 1
remains physics). Caracas basin coverage needs density in and around the
city — each added node moves the "1.3 s line" outward for the people behind
it. Phones are good detectors and poor amplitude reporters (that is a
measurement, not a hedge — the calibration runs above), so the cheapest unit
of detection coverage is a calibrated-enough phone.

## Delivery blind zones

Code on main is not delivery. The honest table — what exists as merged code
vs what exists in deployment:

| path | code on main | deployed today | gap to a delivered alert |
|---|---|---|---|
| NET HTTP (`/stream`, web/PC client) | yes (`net/src/index.ts`, `apps/pc`) | the NET itself | the user must run the client, and reach the NET (LAN/broadband; `docs/pc-net-binding.md`) |
| Phone push (ntfy) | yes (`e129572`, `docs/push.md`, `config/push.json`) | **0** servers, **0** phones | someone must host an ntfy server (primary endpoint is a placeholder `127.0.0.1`), and the phone subscriber app is not built yet |
| P2P relay mesh | yes (`6afc515`, `docs/p2p-relay.md`) | **0** peers | the mesh is off unless configured (`config/p2p.json` / `VREM_P2P_SEEDS`); it needs ≥ 2 online peers to be a mesh |
| Chat bot (MPR family) | yes (`docs/chat-bot.md`) | **0** bots | a community must host one per chat |
| Felt reports | yes (`/felt`, `docs/felt-reports.md`) | works wherever the NET is reachable | the only two-way path that needs nothing beyond the NET itself |

**Summary line, stated plainly:** deployed delivery today is the NET's own
HTTP surface. An alert reaches a phone over an independent path (the Phase-3
exit) only when one volunteer hosts an ntfy server and the subscriber app
exists; it survives the NET going down only when the first two peers dial
each other. The code is ready; the flywheel has not turned yet.

## When we cannot warn at all

- **The NET is down.** It is a single server by design for now — the P2P mesh
  exists precisely because of this sentence (`ARCHITECTURE.md`, Layer 1
  consequence). Until two peers are online, NET down means everything down.
- **The sources are stale or dark.** Freshness per O2 with the registry's own
  thresholds: USGS data goes `stale` at 600 s and `offline` at 3600 s without
  a fresh poll; EMSC confirms only. A stale datum is labelled, never shown as
  current.
- **The event is outside the anchor's truth.** A `verify`-only source or an
  uncalibrated node can never originate an alert — refusal is the honest
  state (`docs/health-model.md`).

## Reproduce

```sh
bun tool/replay/verify.ts                 # what the system said for Carúpano 2018 (golden-pinned)
bun -e '...'                              # the table above: estimateShaking + waveTimeByDistance
                                          # over config/nodes.json — see this file's Method
git grep -n "expected_latency_s" config/sources.json
```

Re-run the table whenever `config/nodes.json`, the physics, or the source
registry changes, and rewrite this file with the new numbers and the same
method. A gap that this document no longer describes is the flywheel
working; a gap this document describes wrong is a bug in us.