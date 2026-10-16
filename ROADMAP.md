# VREM roadmap

Five phases. The order is not arbitrary: **get one honest alert flowing
end-to-end before adding density.** A dense sensor mesh with no delivery is
just a database. Each phase makes the previous one more trustworthy.

```
 0  Foundations          name, scaffold, CI + commit-as-changelog   ✓ complete
 1  Authoritative feed   the feed adapter + VREM-NET spine          ✓ complete
 2  Detection            community sensor mesh + SeedLink daemon    ✓ code complete
 3  Delivery flywheel    P2P relay, chat bots, phone push, felt reports   ✓ built (handset proof open)
 4  Trust & transparency snapshots, replay catalog, blind-zone docs   ✓ complete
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
- [x] **Build the sensor-node → VREM-NET transport** — **MERGED `aadf327`**
      (`docs/node-transport.md`, `net/src/node.ts`, `net/src/buffering.ts`,
      `schemas/node-frame.schema.json`, 972-line suite).
- [x] **Promote the phone accelerometer to a first-class sensor node** —
      **landed** (`apps/android/`: guided calibration `9f7531f`; daemon-in-app
      Phase 2 + D6 `d97ca06`; plan `docs/node-app-plan.md`, calibration record
      `docs/node-app-calibration.md`).
- [ ] **Wake the dormant Mérida cluster** — ~14 citizen stations are registered
      around the Andes but publishing nothing. Reconnecting hardware beats
      buying it.
- [x] Port `slagg` behind VREM-NET as a waveform upstream, `ShakeFilter`,
      `onsite_eew.py` (the sidecar, per D4) — **MERGED `1ce3d0d`**
      (`node/slagg/`, `node/shake_filter.py`, `node/onsite_eew.py`;
      stdlib-only, 205+ assertions).
- [x] **Physics has its home: `VREM/physics/`** (LP2, N2): relocated out of
      the read-only fork and committed under our own gate (`a6b2dbd`);
      verified 44/44 JS and 13/13 Rust after the move. The full `domain/`
      merge (alertEngine, drill, sismobot…) still follows with the app layer,
      and only then is `repos/TREM-Lite` consumed — deliberately, once
      (legacy-plan LP2).
- [x] Cherry-pick the preserved SeedLink daemon (`xdfkenny/VREM` `f5b2952`)
      — **DECIDED: rejected, with reasons** (`docs/phase2-exit.md` §2):
      obspy/numpy-bound (D4 violation), targets the retired astra-api, and
      slagg already ships the better stdlib version; the FDSN instrument-
      sensitivity lookup is salvaged as the sidecar decoder's conversion.
- [x] P-wave detection + local intensity estimation — **closed end-to-end**
      (`docs/phase2-exit.md`: onsite trigger → daemon frame → first-class
      `detection` SSE record; `9b201ae`, `33c6011`; corroboration evidence
      `1d43550`).

**Exit:** a locally-detected event, not just a relayed official one.

## Phase 3 — Delivery flywheel — built 2026-10-16 (wave 3)

> **Owner ruling, later the same day:** the product surface is the
> **TREM-Lite fork** (`apps/pc`), not from-scratch sites. The scratch web
> client is removed (`04b203a`); the flywheel surfaces below are IN the fork
> (apps/pc), each verified VISUALLY with the playwright harness (`tool/shot.ts`,
> evidence in `probes/screens/`): felt reports in the UI, the spoken countdown
> through TREM-Lite's own audio system, desktop notifications, the es-VE sweep
> -- and the fork boots VENEZUELA-FIRST: CARTO dark basemap with the repo's
> own states/municipios/faults rendered, report list on VREM-NET /records,
> zero runtime ExTech calls (test-enforced). The NET endpoints are unchanged
> -- every client, including the fork, the phone and the bot, consumes the
> same records.

- [x] P2P relay via `TREM-Core-p2p` — **MERGED `1c1a7ed`**: `net/p2p/` gossip
      mesh (Bun WS, zero deps), exactly-once by frame identity, seen-set + TTL
      loop prevention proven on an A→B→C→A loop, dial-out NAT posture,
      revalidation at every receiver, alert decision untouched; **off unless
      configured**. Contract: `docs/p2p-relay.md`.
- [x] Self-hosted chat bot via `MPR` (one per community) — **MERGED
      `e4578b6`**: `bots/vrem-bot`, a pure `/stream` client (D1) with a narrow
      `Sender` seam so an MPR plugin wrapper is a thin adapter; dedupe,
      thresholds, quiet hours that never silence M ≥ 5.5, honest backoff.
      Contract: `docs/chat-bot.md`.
- [x] Phone push: `DPIP` + the ntfy / GlobalQuake bridge — **server side
      MERGED `61764c3`**: `net/push/` publishes classified alerts to per-state
      + national ntfy topics (primary→fallback tiers, priority ladder from the
      region's own floors, cancellations never suppressed, health per
      publisher). Contract: `docs/push.md`. **Open: the handset subscribe
      wave** — the Kotlin app consuming these topics and proving delivery.
- [x] Felt reports ("did you feel it?") — **MERGED `c7cfe51`**: `POST /felt`
      + per-municipio decayed aggregates + the map overlay; municipio-level
      coarsening at the NET, precise coordinates dropped before storage; a
      report can never ground an alert. Contract: `docs/felt-reports.md`.
- [x] **Spoken countdown** — **MERGED `2299fc9`**: `web/src/audio/` speaks
      the seconds to the S-wave from the *first* detection, continuously, in
      `es-VE` (grammar committed as `assets/audio/es-VE/lines.txt` and pinned
      by a parity test), gated to events that matter at the listener's own
      point, with a mute that kills in-flight speech and an honest degrade to
      silence. Wording review, TTS engine choice and screen-off delivery stay
      open in `docs/audio-alerting.md` §0/§7.3.

**Exit:** a felt report flows back — **met** (`POST /felt` → aggregate →
map, live-probed). "An alert reaches a phone over two independent paths" —
both server paths now ship (direct SSE and the p2p mesh carrying every record;
push one topic away), but the proof needs the handset wave, so the exit stays
honestly open until an app subscribes and a delivery is measured.

## Phase 4 — Trust & transparency — complete 2026-10-16 (wave 3)

- [x] Snapshot releases (stable + weekly) — **MERGED `3a0ca3a`**: `tool/release.sh`
      cuts `vX.Y.Z` / `snapshot/YYYY.WW` from the log, reads its notes grammar
      straight out of `tool/check/commits.sh` (one grammar, two consumers),
      refuses to tag on a red gate, dry-run by default; hermetic 27-assertion
      fixture suite in the gate; `release.yml` drafts weekly, a human publishes.
      `docs/release-channels.md`.
- [x] Replay / verification catalog — **MERGED `2e9a401`** (`826836f`,
      `95c3a67`): `data/replay/` holds real upstream bytes with provenance
      (sha256, fetch date, validators-or-honest-note); `tool/replay/verify.ts`
      replays them through the **real** `index.ts --replay` seam under a
      loopback-only harness (no live interleaving, no public push), golden
      byte-compared after run-stamp normalisation; tamper-probed (one flipped
      byte ⇒ FAIL, restored ⇒ GREEN), consumed by the gate (18 assertions).
- [x] Publish our blind zones honestly — **MERGED `2e9a401`**:
      `docs/blind-zones.md`, every number from the shipped physics over
      `config/nodes.json`, with the method attached. The stark findings are
      printed, not buried: a Caracas-basin event gives the lone node **1.3 s**
      of theoretical warning; Cariaco/Carúpano/Boconó-class events leave it at
      MMI 3 / tier `none`; the only early-warning path that exists today is the
      USGS anchor at ~3 minutes — negative warning time at exactly the coast
      that gets hit. Shrink paths named (the dormant Mérida cluster sits on the
      Boconó fault; Caracas density; phones-as-detectors).

**Exit:** met — an outsider can audit what the system would have said, and
when: release notes assembled verbatim from gate-judged commits, a replay
catalog that proves the pipeline's output against preserved upstream bytes,
and a blind-zone atlas whose every number carries its method and its
reproduce command.

---

## Standing work

- Keep `../repos/` forks current with upstream (see `../CONTEXT.md`).
- Every user-facing commit carries an `es-VE` and `en-US` changelog entry.
