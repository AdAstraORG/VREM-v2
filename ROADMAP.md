# VREM roadmap

Five phases. The order is not arbitrary: **get one honest alert flowing
end-to-end before adding density.** A dense sensor mesh with no delivery is
just a database. Each phase makes the previous one more trustworthy.

```
 0  Foundations          name, scaffold, CI + commit-as-changelog   ◀ we are here
 1  Authoritative feed   pick the Venezuelan feed, write the adapter
 2  Detection            community sensor mesh + SeedLink daemon
 3  Delivery flywheel    P2P relay, chat bots, phone push, felt reports
 4  Trust & transparency snapshots, replay catalog, blind-zone docs
```

---

## Phase 0 — Foundations ✓ (in progress)

- [x] Name the app: **VREM** (Venezuela Real-time Earthquake Monitoring).
- [x] Folder beside the forks: `AdAstraORG/VREM/`, never inside `repos/`.
- [x] Commit-as-changelog gate, hooks, and CI.
- [ ] Define the module boundaries for the VREM app (what we take from
      TREM-Lite core, what we rewrite).
- [ ] Decide the release channels (stable / weekly snapshot).

**Exit:** a repo that rejects a bad commit and publishes a bilingual note from
it.

## Phase 1 — Authoritative feed

**What we know (2026-10-13):** the VE network is registered as active in the
FDSN catalogue (~40 stations, no end date) but is **not publishing waveforms** —
of 27 VE stations queried, none currently transmit, and VE.FUNV last had data in
July 2024. The one live station near Caracas (AM.R1818) carries **~1 h latency**,
so it verifies but cannot warn. FUNVISIS has been emailed; no reply, and we are
not waiting. Full records: `docs/feed-recon.md`, `docs/sensor-inventory.md`.

### Decisions still open

- [ ] Confirm **USGS + EMSC** as the Phase 1 anchor (FDSN event service and
      GeoJSON).
- [ ] Choose the adapter runtime — **TypeScript on Bun** (matches TREM-Lite,
      one toolchain) vs **Python + obspy** (stronger for waveform work). Decide
      before writing code, not during.
- [ ] Decide where ingested events are **persisted** — Phase 4's replay catalog
      depends on this existing from the start.

### Data model

- [ ] Define the **internal alert record** — the one shape every layer speaks.
- [ ] Define the **source descriptor**: kind (event catalogue vs waveform),
      coverage bbox, expected latency, and a **freshness threshold** past which
      a source is treated as stale.

### Sources to wire

- [ ] USGS GeoJSON event feed (poll).
- [ ] EMSC event feed (poll) — independent confirmation of the same event.
- [ ] IU.SDV waveform (FDSN dataselect) — the one regional continuous source.
- [ ] AM.R1818 waveform — **verification / calibration only** (~1 h latency).
- [ ] FUNVISIS — a placeholder behind the same interface, ready if they answer.

### Health & resilience

- [ ] **Per-source staleness tracking and degraded-mode behaviour.** One of our
      ~5–6 stations routinely drops for >2 days; a feed layer that assumes a
      source is present is broken by design.
- [ ] A source registry config, so adding a source is data, not code.

### Scoping & normalisation

- [ ] Venezuela bounding box and region filter.
- [ ] Normalise magnitude type, depth, and origin time across sources.
- [ ] Venezuelan place names (states / municipalities) for alert text.

### Verification

- [ ] Replay a known past Venezuelan event end-to-end and assert the normalised
      record.
- [ ] Document the blind zone these sources imply — honestly, with the method.

**Exit:** one real event ingested and normalised into the internal record.

## Phase 2 — Detection

**Why this is the critical path:** every public archive we probed is dark or ~an
hour behind, so real-time detection can only come from sensors we control or can
stream directly. See `docs/sensor-inventory.md`.

- [ ] Promote the **phone accelerometer** to a first-class sensor node — it is
      our only real-time-capable instrument today (prior art: MyShake).
- [ ] **Wake the dormant Mérida cluster** — ~14 citizen stations are registered
      around the Andes but publishing nothing. Reconnecting hardware beats
      buying it.
- [ ] Cherry-pick the preserved SeedLink daemon (`xdfkenny/VREM` `f5b2952`).
- [ ] P-wave detection + local intensity estimation.

**Exit:** a locally-detected event, not just a relayed official one.

## Phase 3 — Delivery flywheel

- [ ] P2P relay via `TREM-Core-p2p`.
- [ ] Self-hosted chat bot via `MPR` (one per community).
- [ ] Phone push: `DPIP` + the ntfy / GlobalQuake bridge.
- [ ] Felt reports ("did you feel it?") — the cheapest sensor is a person.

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
