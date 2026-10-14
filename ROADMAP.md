# VREM roadmap

Five phases. The order is not arbitrary: **get one honest alert flowing
end-to-end before adding density.** A dense sensor mesh with no delivery is
just a database. Each phase makes the previous one more trustworthy.

```
 0  Foundations          name, scaffold, CI + commit-as-changelog   ✓ complete
 1  Authoritative feed   the feed adapter + VREM-NET spine          ✓ complete
 2  Detection            community sensor mesh + SeedLink daemon    ◀ we are here
 3  Delivery flywheel    P2P relay, chat bots, phone push, felt reports
 4  Trust & transparency snapshots, replay catalog, blind-zone docs
```

---

## Phase 0 — Foundations ✓ complete

- [x] Name the app: **VREM** (Venezuela Real-time Earthquake Monitoring).
- [x] Folder beside the forks: `AdAstraORG/VREM/`, never inside `repos/`.
- [x] Commit-as-changelog gate, hooks, and CI.
- [x] Module boundaries — decided in
      [`docs/legacy-plan.md`](./docs/legacy-plan.md): TREM-Lite stays the
      application core (extended under a `vrem/` namespace, never overwritten);
      VREM-NET is the Bun/TS spine; physics lives in the core's domain; the
      waveform sidecar is Python (D4).
- [x] Release channels — stable + weekly snapshot, as stated in
      `ARCHITECTURE.md` (the transparency spine); machinery lands in Phase 4.

**Exit:** a repo that rejects a bad commit and publishes a bilingual note from
it — met and CI-enforced.

## Phase 1 — Authoritative feed ✓ complete

> **Decisions live in [`docs/phase1-decisions.md`](./docs/phase1-decisions.md)**
> (D1–D4, O1–O3); the build record is below; the port plan is
> [`docs/legacy-plan.md`](./docs/legacy-plan.md).

**What we know (2026-10-13):** the VE network is registered but dark
(0/27 transmitting, last data July 2024); AM.R1818's ~1 h public latency is
**confirmed by probe** (0 bytes ≤15 min, ~72 kB at ~50–55 min —
`tool/probe-r1818-latency.py`, results in `./probes/`), so it verifies but
cannot warn; FUNVISIS has been emailed, no reply, and we do not block.
Records: `docs/feed-recon.md`, `docs/sensor-inventory.md`.

### Decided

- [x] **Architecture (D1).** The Taiwan data architecture + **VREM-NET**.
- [x] **FUNVISIS (D2).** Proceed in parallel; never block.
- [x] **Verification (D3).** Mathematical predictions, confidence stated.
- [x] **Runtime (D4).** App TS+React; NET Bun/TS; waveform physics
      Python+ObsPy as a sidecar; node daemons Python stdlib-only.

### Open — delegated (all closed)

- [x] **O1 Data model** — `schemas/` + `docs/data-model.md`.
- [x] **O2 Health & resilience** — `docs/health-model.md` +
      `config/sources.json`.
- [x] **O3 Scoping & normalisation** — `docs/scoping-normalisation.md` +
      `data/region/venezuela.json` + the adopted VE datasets.

### Built

- [x] **B1** — runtime settled (D4).
- [x] **B2** — **VREM-NET stands** (`net/`, commits `276bc2f`): USGS poller →
      validator revalidation (ETag / Last-Modified, verified live) →
      normalise into the O1 record → cross-author dedup → SSE fan-out. One
      poller per upstream; staleness per O2 with thresholds from the
      descriptors; a client receives normalised records over `/stream`
      (proven live, and deterministically via `--replay`).
- [x] **B3** — sources wired by registry data (`881315d`): usgs anchor +
      emsc confirm may ground alerts; iu-sdv and am-r1818 are
      **verify-only and never trigger** (waveform probers report their true
      state: R1818 `live` at ~90 min age, IU.SDV `offline`); funvisis stays a
      disabled placeholder. Adding a source is a data edit.
- [x] **B4** — **scenario ground motion published** (`7de7326`,
      `f2eaa09`; `docs/ground-motion.md`): Cariaco 1997 graded within one MMI
      band; Carúpano 2018's intermediate-depth gap published as a finding.
      Physics merged into TREM-Lite core `domain/vrem/` — corpus-pinned
      (44 JS + 13 Rust tests). Physics now lives in **`VREM/physics/`**
      (commit `a6b2dbd`) — relocated out of the fork on review; see LP2 and
      N2-HANDOFF's outcome in `../TASKS.md`.

**Exit:** met — a real event (Carúpano 2018, replayed from its actual USGS
response; live polls normalise the rolling feed continuously) ingested and
normalised into the internal record, classified, and served.

## Phase 2 — Detection

**Why this is the critical path:** every public archive we probed is dark or ~an
hour behind (the R1818 probe confirmed the hour is real, not a probing
artefact), so real-time detection can only come from sensors we control or can
stream directly. See `docs/sensor-inventory.md`.

- [x] **Calibrate the ground-motion model against the archive** (wave 3):
      regional PGV factor ×0.30 fitted on 32 pairs from IU.SDV + CU.GRGR
      (holdout = Carúpano 2018, margin 92%), integrated into the shared
      physics with taper to the published relation below 72 km
      (`docs/calibration-results.md`, `calibration/corpus-proposal.md`).
      Follow-up: station term + second reserved intermediate-depth event.
- [ ] **Build the sensor-node → VREM-NET transport.**
      **Owner: A2** (`wt-transport`). The contract (`docs/node-transport.md`) is
      the first deliverable — frame format, identity, clock drift, rate limits,
      buffering semantics. See [`PROMPT-A2-transport.md`](../PROMPT-A2-transport.md).
- [ ] **Promote the phone accelerometer to a first-class sensor node.**
      **Owner: App** (`wt-app`). Extend the existing Kotlin app `VREM-S`
      (`D:\dev\VREM\VREM-S\`) to do guided calibration (Phase 1, no transport
      needed) and later decimate + POST directly to VREM-NET (Phase 2, builds
      against A2's contract). Eliminates the PC daemon. Plan:
      [`docs/node-app-plan.md`](./docs/node-app-plan.md).
- [ ] **Wake the dormant Mérida cluster** — ~14 citizen stations are registered
      around the Andes but publishing nothing. Reconnecting hardware beats
      buying it.
- [ ] Port `slagg` behind VREM-NET as a waveform upstream, `ShakeFilter`,
      `onsite_eew.py` (the sidecar, per D4) — `docs/legacy-plan.md` LP1.
- [x] **Physics has its home: `VREM/physics/`** (LP2, N2): relocated out of
      the read-only fork and committed under our own gate (`a6b2dbd`);
      verified 44/44 JS and 13/13 Rust after the move. The full `domain/`
      merge (alertEngine, drill, sismobot…) still follows with the app layer,
      and only then is `repos/TREM-Lite` consumed — deliberately, once
      (legacy-plan LP2).
- [ ] Cherry-pick the preserved SeedLink daemon (`xdfkenny/VREM` `f5b2952`)
      where it beats slagg's shape, else fold it in.
- [ ] P-wave detection + local intensity estimation.

**Exit:** a locally-detected event, not just a relayed official one.

## Phase 3 — Delivery flywheel

- [ ] P2P relay via `TREM-Core-p2p`.
- [ ] Self-hosted chat bot via `MPR` (one per community).
- [ ] Phone push: `DPIP` + the ntfy / GlobalQuake bridge.
- [ ] Felt reports ("did you feel it?") — the cheapest sensor is a person.
- [ ] **Spoken countdown** — say out loud how many seconds remain until the
      S-wave, continuously, from the first detection rather than from the last
      ten. It needs no screen and no interaction, so it reaches someone who
      cannot look at a phone. Grammar, audio pipeline, licence boundary and an
      `es-VE` prototype: [`docs/audio-alerting.md`](./docs/audio-alerting.md).

**Exit:** an alert reaches a phone over two independent paths, and a felt
report flows back.

## Phase 4 — Trust & transparency

- [ ] Snapshot releases (stable + weekly).
- [ ] Replay / verification catalog.
- [ ] Publish our blind zones honestly, with the method behind every number.

**Exit:** an outsider can audit what the system would have said, and when.

---

## Standing work

- Keep `../repos/` forks current with upstream (see `../CONTEXT.md`).
- Every user-facing commit carries an `es-VE` and `en-US` changelog entry.
