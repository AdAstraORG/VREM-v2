# VREM architecture

VREM is four layers and one spine. Every upstream project in `../repos/` maps
onto exactly one layer — that mapping is what tells us the build order.

```
┌──────────────────────────────────────────────────────────────┐
│  Delivery layer                    shrink the delivery gap   │
│    TREM-Core-p2p   MPR   DPIP   (ntfy / GlobalQuake)         │
├──────────────────────────────────────────────────────────────┤
│  Application core                  the app we rebuild        │
│    TREM-Lite  →  VREM app                                    │
├──────────────────────────────────────────────────────────────┤
│  Authoritative feed                the official numbers      │
│    TW-EEW  →  Venezuelan feed adapter                        │
├──────────────────────────────────────────────────────────────┤
│  Detection                         shrink the detection gap  │
│    community sensor mesh  ·  SeedLink daemon                 │
└──────────────────────────────────────────────────────────────┘
   Transparency machinery — commit log · snapshots ·
   felt reports · blind zones      (spans every layer)
```

---

## Layer 1 — Detection

The ground truth. Stations, however cheap, that see the P-wave first.

- **Community sensor mesh** — citizens and sponsors host real sensors. The
  upstream analogue is TREM-Net (SE-Net / MS-Net); ours has to be built from
  parts a student can afford and mount.
- **SeedLink daemon** — the ingest path. Prior Venezuela work on this exists
  and is preserved on the `xdfkenny/VREM` fork (`origin/main`, commit
  `f5b2952`). It is cherry-pickable, not lost.

**Shrinks:** the detection blind zone. More nodes → smaller gap around any
given epicenter.

## Layer 2 — Authoritative feed

The official numbers, parsed. VREM never invents an official magnitude; it
relays the authority's.

- **TW-EEW** (`../repos/TW-EEW`) is the template: it parses Taiwan's CWB
  central weather bureau feed into the internal alert shape, plus
  `locations.json` for place naming.
- Our job is the **Venezuelan feed adapter** — the same interface, pointed at
  a Venezuelan source. See `ROADMAP.md` phase 1 for the candidate feeds.

**Provides:** the authoritative anchor the community layer defers to.

## Layer 3 — Application core

The app people actually open. This is where VREM is a *rebuild*, not a fork
dump.

- **TREM-Lite** (`../repos/TREM-Lite`) is the base: a Bun + Vite + React
  monorepo (`apps/desktop` = Tauri v2, `apps/web`, `packages/core` = shared
  React UI + domain logic) with a Rust shell.
- VREM keeps that shape — web + desktop from one core — and re-points the
  domain logic at Venezuelan feeds, geography, and intensity conventions.

**Delivers:** the visible surface — map, alerts, intensity, replay, settings.

## Layer 4 — Delivery

Where alerts survive. Any single server can fail; the alert still has to
arrive.

- **TREM-Core-p2p** (`../repos/TREM-Core-p2p`) — the P2P relay mesh. Every
  client can relay, so delivery does not depend on one host.
- **MPR** (`../repos/MPR`) — self-hosted chat bots. Each community runs its own
  bot in its own Discord/chat.
- **DPIP** (`../repos/DPIP`) — the mobile app (Flutter/Dart) and the phone
  push vehicle, alongside the ntfy / GlobalQuake bridge we already started.

**Shrinks:** the delivery blind zone. P2P + self-hosted bots + phone push +
felt reports mean an alert has several independent ways to reach a person.

---

## The backbone — VREM-NET

The four layers above describe *what* each part does. **VREM-NET** is *how they
are served*: one server through which all data flows, so that a client never
touches an upstream directly.

```
 upstreams                VREM-NET                        clients
 ─────────                ────────                        ───────
 FUNVISIS  ─┐
 USGS      ─┤      ┌───────────────────────────┐
 EMSC      ─┼─────▶│  fan-in    one poller     │
 IU.SDV    ─┤      │            per upstream   │
 AM.R1818  ─┘      │  cache     ETag / 304     │──▶ SSE  ──▶ web · desktop
                   │  analyse   normalise,     │──▶ SSE  ──▶ chat bots
 community mesh ──▶│            correlate      │──▶ push ──▶ phones
 (later)           │  fan-out   SSE, push      │
                   └───────────────────────────┘
```

**The requirement, in one line:** N clients must never become N upstream
requests. One poller per upstream, regardless of how many clients exist. This is
both an engineering constraint and the *companion* posture — we add reach, we do
not add load to the authority's infrastructure.

Adopted from the Taiwan stack (ExpTech's TREM), which runs it at national scale.
The elements worth naming: region tiering with failover, ETag revalidation, SSE
rather than polling, a staleness model that never presents aged safety data as
current, SNTP-calibrated time, delta/sentinel encoding, and a separate static
host for tiles and historical snapshots. Full mapping and the decision record:
[`docs/phase1-decisions.md`](./docs/phase1-decisions.md) (D1).

**Consequence:** VREM-NET is a single point of failure. That is exactly why the
P2P relay in Layer 4 is not decoration — it is what keeps an alert moving when
the NET is down.

---

## The spine — transparency machinery

This is not a layer; it cuts across all four. It is the reason the flywheel
turns at all: **trust is what keeps adding nodes**, and trust comes from being
checkable.

- **Commit-as-changelog** — CI-enforced. The commit message *is* the release
  note (see `commit.md`).
- **Snapshot releases** — a stable channel and a weekly channel.
- **Replay / verification catalog** — past events replayed against the system
  so anyone can audit what it would have said, and when.
- **Honest blind-zone documentation** — publish where we *cannot* see, and how
  long we *cannot* warn. Upstream is candid about a ~75 km early-warning blind
  zone and the PGA attenuation it uses
  (`PGA = 1.657 · e^(1.533·M) · r^-1.607`). We document ours the same way.

---

## The flywheel

```
 more users ──▶ more sensor nodes, relays, felt reports
      ▲                          │
      │                          ▼
 more trust ◀── smaller blind zones, honest reporting
```

Every design decision should be judged by whether it turns this wheel. A
feature that adds density but not trust, or trust but not density, is
half-finished.
