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

- [ ] **Pick the Venezuelan authoritative source.** Candidate: FUNVISIS
      (Fundación Venezolana de Investigaciones Sismológicas). *Must verify a
      machine-readable feed actually exists before committing to it.*
- [ ] **Reliable fallback:** USGS / EMSC FDSN or GeoJSON. These are
      guaranteed-reachable and let us ship a working parser on day one, then
      swap in the domestic source when it is confirmed.
- [ ] Write the feed adapter against the `TW-EEW` interface shape.
- [ ] Define the internal alert record (the one shape every layer speaks).

**Exit:** one real event ingested and normalised into the internal record.

## Phase 2 — Detection

- [ ] Cherry-pick the preserved SeedLink daemon (`xdfkenny/VREM` `f5b2952`).
- [ ] Stand up the first community sensor node.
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
