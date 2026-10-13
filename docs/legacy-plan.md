# Legacy plan — the estate, the port, and the quarantine

**Status:** decisions of the build agent under
[`phase1-build-order.md`](./phase1-build-order.md) §2. Companions:
[`legacy-fit.md`](./legacy-fit.md) is the *verdict* (what fits),
`./legacy-inventory.md` is the *inventory* (what exists). This file is the
**when, how, and what never**. Decisions here are **LP1–LP5**; they inherit and
do not reopen D1–D4.

---

## LP1 — Sequencing: what ports when

`legacy-fit.md` §6 proposed probe → physics → NET → geography → detection →
delivery. With the probe run (Step 0, confirmed) and the delegated decisions
closed, the Phase 1 order that actually executed is:

| Order | Item | Status | Where |
|---|---|---|---|
| 1 | **Physics subset** — `mmi` / `shaking` / `countdown` + corpus + golden + Rust twin | **done — lives in `VREM/physics/`** (see LP2) | `VREM/physics/`, commit `a6b2dbd` |
| 2 | **VREM-NET spine** — poller → validate → normalise → dedup → SSE | this build order, B2/B3 | `net/` |
| 3 | **Scenario ground motion** (D3 acceptance) | this build order, B4 | `fixtures/scenarios/` |
| 4 | **Full `domain/` merge** — `alertEngine`, `drill`, `sismobot`, `stations`, `regions`, and the four upstream-overlapping files | **deferred to the app layer** (Phase 2/3 start) | — |
| 5 | `slagg`, `ShakeFilter`, `onsite_eew.py`, the node→NET transport | Phase 2 (detection) | — |
| 6 | `ntfy.cjs` | Phase 3 (first delivery adapter — trivially portable when needed) | — |
| 7 | DLNA/TV stack | Phase 3, last, only if a community site actually wants TV | — |

**Why the full `domain/` merge waits.** The six deferred modules import the
legacy app's `@/lib/config`, `@/lib/env`, `@/lib/constants` and
`@tauri-apps/api` — couplings that collide with upstream's *current* lib tree
(`legacy-inventory.md` §8.1 warned exactly this: the port is a merge, and real
conflicts live here). Resolving them needs the app-layer context they serve;
merging them into a server-only Phase 1 would mean inventing an app shell
first. The physics subset has **zero** such couplings, which is why it goes
now. This answers "merge `domain/` now or after VREM-NET stands": **the pure
subset now, the coupled majority with the app layer.**

## LP2 — "Merge, never copy", and how it actually resolved

The pure physics subset was merged into the TREM-Lite fork first, as a `vrem/`
namespace — and then **relocated back out into `VREM/physics/`** on review
(N2). The fork is pristine again. The *mechanics* below were right; what changed
is where the code lives.

**Where each file ended up:**

```
fork (reverted)                              →   VREM/physics/
packages/core/src/domain/vrem/mmi.ts         →   mmi.ts
packages/core/src/domain/vrem/shaking.ts     →   shaking.ts
packages/core/src/domain/vrem/countdown.ts   →   countdown.ts
apps/desktop/src-tauri/src/seismology.rs     →   seismology.rs   (Rust twin, standalone)
packages/core/tests/vrem/*                   →   test/*
```

**Why it did not stay in the fork.** `repos/` is read-only reference
(`.workbuddy-ai/memory/MEMORY.md`); committing Venezuela physics onto the fork's
`main` recreates the divergence `../CONTEXT.md` deliberately escaped; our CI and
commit-as-changelog gate never see code under `repos/`; and nothing *inside*
TREM-Lite consumes it until the app core is rebuilt (N4). Full reasoning:
[`../physics/README.md`](../physics/README.md).

The mechanics, each a deliberate answer to a trap — these held regardless of
which repository the code sits in:

- **A `vrem/` namespace, never an overwrite.** Upstream's own `domain/` files
  were never touched, so the Taiwan app kept compiling throughout — and the move
  out is clean precisely because nothing upstream was modified to make room.
- **The iasp91 table is shared, not copied.** `data/time.json` was verified
  byte-identical between legacy and upstream before merging; the legacy data
  directory was *not* imported wholesale. `countdown.ts` reads it as
  `../data/time.json`.
- **The corpus travels with the physics.** `legacy-inventory.md` §4.3: taking the
  Wu relation without its golden corpus is how the model drifted three times
  before. Both fixture TSVs moved with it, and both implementations are
  asserted against them.
- **Verified on both languages, after the move:**
  `bun test` in `physics/` → **44 pass / 0 fail** (513 assertions);
  `rustc --test seismology.rs` → **13 pass / 0 fail**.
  The Rust twin stays a standalone unit — never wired into upstream's
  `main.rs` — so nothing about the Tauri build changes. Its `include_str!`
  corpus paths are now relative to `physics/`, resolving to `test/fixtures/`.
- **VREM-NET's committed hot path never imports from `../repos/`.** The offline
  scenario runner (`net/scripts/scenarios.ts`, B4) imports the physics as
  `../../physics/…` — an in-repo path. The earlier cross-repo temporary hack is
  gone, and with the fork reverted there is nothing left to hack around.
- **`intensity_float_to_int` is the one deliberate copy.** It came from
  upstream's `domain/utils.ts` and now sits inline in `countdown.ts` with a note
  saying why. Its CWA *labels* (`int_to_string`, `5弱`/`6強`/`7級`) were **not**
  ported: Venezuela publishes Mercalli, and `mmi.ts` is the only module allowed
  to name a level.
- **The golden fixtures are byte-unchanged.** The move was verified by
  re-running the D3 acceptance runner and diffing the predictions with the
  volatile run stamps (`record_id`, `retrieved_at_utc`, `issued_at_utc`)
  stripped — identical. Nothing numeric moved.

## LP3 — Never port `services/vrem-api/index.ts`

Recorded as a standing rule. Its own `package.json` comments forbid the port;
it binds the same port as `server.cjs` (3001) and disagrees with it on
station-id hashing (djb2 vs FNV-1a), response envelopes, and
`realtime-station-id`; and it ran a *synthetic RTS fallback* so dots would
light up around an epicentre — precisely the modelled-as-measured antipattern
the production server was explicitly fixed to stop, and the reason the
provenance discipline exists in O1 at all. If any single function in it is
ever wanted, that function comes across through review — never the file.

## LP4 — The GlobalQuake quarantine

**Nothing derived from the closed-source GlobalQuake binary enters this
repository, any fork, any release, ever.** Concretely quarantined
(`legacy-inventory.md` §6): `gq_extract/` (333 carved `.class` files),
`gq_client.py` (pure-Python reimplementation of its wire protocol),
`gq_bridge.py` (JDK discovery + subprocess pump),
`vrem_ingest/sources/globalquake.py`, `FakeGlobalQuakeServer`, and the
OXWU-converted audio assets.

**Why, stated once:** its EULA forbids reverse engineering and
redistribution. We are an AGPL-3.0 community public-safety project whose whole
posture is *companion, not competitor* — shipping reverse-engineered
proprietary code is a credibility failure before it is a legal one, and it
would poison every fork and mirror we ask volunteers to run.

**What stays legitimate:** GlobalQuake the *product* is a **source we may
poll**, the same way we poll USGS — a registry descriptor
(`role: verify`, nothing special), never patched, never bundled, never
redistributed. And the *pattern* the agent work produced — hooking an app
with no plugin API, touching nothing on disk, failing soft — stays in
`legacy-fit.md` §3.1 as prose. Ideas port; tainted bytes do not.

## LP5 — Flagged, unowned: the sensor→NET transport gap

`legacy-fit.md` §5.1, restated so it cannot be lost: **there is no transport
from a sensor node to VREM-NET.** VREM-S is LAN-only (`ws://0.0.0.0:8765`),
and Layer 4's P2P relay carries **alert delivery, not sensor ingest** — the
flywheel's input side has no road.

This is **new work, not a port**, and Phase 2 is entirely about sensor nodes.
It needs an owner before Phase 2 starts. The design seed is the legacy
`store.py` pattern: *a node buffers locally and uploads on reconnect; the NET
stays authoritative and never trusts a node's absence of data.* Flagged under
the build order §4; deliberately not started there.
