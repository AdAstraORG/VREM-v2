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

> **Decisions for this phase live in
> [`docs/phase1-decisions.md`](./docs/phase1-decisions.md)** — that file is the
> source of truth. This is the work list.

**What we know (2026-10-13):** the VE network is registered as active in the
FDSN catalogue (~40 stations, no end date) but is **not publishing waveforms** —
of 27 VE stations queried, none currently transmit, and VE.FUNV last had data in
July 2024. The one live station near Caracas (AM.R1818) carries **~1 h latency**,
so it verifies but cannot warn. FUNVISIS has been emailed; no reply, and we are
not waiting. Full records: `docs/feed-recon.md`, `docs/sensor-inventory.md`.

### Decided

- [x] **Architecture (D1).** Adopt the Taiwan (TREM) data architecture and build
      **VREM-NET** — one server all data flows through, which caches, analyses
      and distributes, so clients never mass-request the government's server.
- [x] **FUNVISIS (D2).** Proceed in parallel; never block on the reply.
- [x] **Verification (D3).** Mathematical predictions we derive ourselves, since
      the region's ~1–2 MMI events cannot serve as ground truth.

### Open — delegated

Each is decided and recorded in `docs/phase1-decisions.md`.

- [x] **O1 Data model** — the internal alert record, plus the source descriptor
      with a per-source freshness threshold.
- [ ] **O2 Health & resilience** — staleness tracking, degraded mode, and a
      source registry where adding a source is data, not code.
- [ ] **O3 Scoping & normalisation** — Venezuela bbox, magnitude/depth/time
      rules, and Venezuelan place names for alert text.

### Ours to build

- [ ] Choose the adapter runtime — **TypeScript on Bun** (matches TREM-Lite, one
      toolchain) vs **Python + obspy** (stronger for waveform work).
- [ ] Stand up **VREM-NET**: one upstream poller (USGS) and one SSE fan-out, end
      to end.
- [ ] Wire the sources — USGS + EMSC (anchor), IU.SDV, AM.R1818 (verification
      only), FUNVISIS (placeholder behind the same interface).
- [ ] Compute and publish the **predicted ground motion for a scenario event**,
      with the confidence stated (replaces "replay a felt event" — see D3).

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
