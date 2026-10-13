# Legacy plan — the estate, the port, and the quarantine

**Status:** decisions of the build agent under
[`phase1-build-order.md`](./phase1-build-order.md) §2. Companions:
[`legacy-fit.md`](./legacy-fit.md) is the *verdict* (what fits),
`../../INGREDIENTS.md` is the *inventory* (what exists). This file is the
**when, how, and what never**. Decisions here are **LP1–LP5**; they inherit and
do not reopen D1–D4.

---

## LP1 — Sequencing: what ports when

`legacy-fit.md` §6 proposed probe → physics → NET → geography → detection →
delivery. With the probe run (Step 0, confirmed) and the delegated decisions
closed, the Phase 1 order that actually executed is:

| Order | Item | Status | Where |
|---|---|---|---|
| 1 | **Physics subset** — `mmi` / `shaking` / `countdown` + corpus + golden + Rust twin | **merged** (see LP2) | TREM-Lite core, working tree |
| 2 | **VREM-NET spine** — poller → validate → normalise → dedup → SSE | this build order, B2/B3 | `net/` |
| 3 | **Scenario ground motion** (D3 acceptance) | this build order, B4 | `fixtures/scenarios/` |
| 4 | **Full `domain/` merge** — `alertEngine`, `drill`, `sismobot`, `stations`, `regions`, and the four upstream-overlapping files | **deferred to the app layer** (Phase 2/3 start) | — |
| 5 | `slagg`, `ShakeFilter`, `onsite_eew.py`, the node→NET transport | Phase 2 (detection) | — |
| 6 | `ntfy.cjs` | Phase 3 (first delivery adapter — trivially portable when needed) | — |
| 7 | DLNA/TV stack | Phase 3, last, only if a community site actually wants TV | — |

**Why the full `domain/` merge waits.** The six deferred modules import the
legacy app's `@/lib/config`, `@/lib/env`, `@/lib/constants` and
`@tauri-apps/api` — couplings that collide with upstream's *current* lib tree
(`INGREDIENTS.md` §8.1 warned exactly this: the port is a merge, and real
conflicts live here). Resolving them needs the app-layer context they serve;
merging them into a server-only Phase 1 would mean inventing an app shell
first. The physics subset has **zero** such couplings, which is why it goes
now. This answers "merge `domain/` now or after VREM-NET stands": **the pure
subset now, the coupled majority with the app layer.**

## LP2 — "Merge, never copy" made concrete

What landed in `repos/TREM-Lite` (working tree **only** — the house rule
"never commit inside `repos/`" is honoured; this is the reviewer inventory):

```
packages/core/src/domain/vrem/        mmi.ts · shaking.ts · countdown.ts   (new namespace)
packages/core/tests/vrem/             corpus.ts · attenuation.test.ts ·
                                      attenuation-golden.test.ts · gen-golden.ts
packages/core/tests/vrem/fixtures/    attenuation-corpus.tsv · attenuation-golden.tsv
packages/core/package.json            + "test": "bun test tests/vrem"
apps/desktop/src-tauri/src/seismology.rs                                   (Rust twin, standalone)
```

The mechanics, each a deliberate answer to a trap:

- **A `vrem/` namespace, never an overwrite.** Upstream's own `domain/` files
  are untouched; the Taiwan app keeps compiling and running; an upstream pull
  cannot clobber VREM physics, and VREM cannot regress upstream.
- **The one seam is documented, not duplicated.** `countdown.ts` merged
  *minus* its app-layer `locationByCode` (the VE place equivalent arrives with
  the app layer), and its `intensity_float_to_int` now imports **upstream's**
  `../utils` rather than carrying a private copy — one implementation, even
  across the namespace boundary.
- **The iasp91 table is shared, not copied.** `src/data/time.json` verified
  byte-identical between legacy and upstream before merging — the legacy data
  directory was *not* imported wholesale.
- **The corpus travels with the physics.** `INGREDIENTS.md` §4.3: taking the
  Wu relation without its golden corpus is how the model drifted three times
  before. Both fixture TSVs are in the merge, and both implementations are
  asserted against them.
- **Verified on both languages, today:**
  `bun test tests/vrem` → **44 pass / 0 fail** (513 assertions);
  `rustc --edition 2021 --test seismology.rs` → **13 pass / 0 fail**.
  The Rust twin stays a standalone unit — not wired into upstream's
  `main.rs` — so nothing about the Tauri build changes; its `include_str!`
  corpus paths were adjusted for the `tests/vrem/` location.
- **VREM-NET's committed hot path does not import from `../repos/` yet.** The
  merge lives uncommitted in a working tree; a fresh VREM clone must not
  depend on it. Server code that needs the physics waits until the merge is
  committed on the TREM-Lite side. The offline scenario runner
  (`net/scripts/scenarios.ts`, B4) imports the merged modules explicitly and
  says so in its header — a tool, not the spine.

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
(`INGREDIENTS.md` §6): `gq_extract/` (333 carved `.class` files),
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
