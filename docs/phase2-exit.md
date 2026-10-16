# Phase 2 exit — the record

**The exit condition** (ROADMAP.md): *a locally-detected event, not just a
relayed official one.* This document records what closed it, what was decided
against, and what remains open. Every claim here has a command.

Commits, in order: `9b201ae` + `33c6011` (the detection end-to-end, then its
envelope-assignability type fix), `1d43550` (the corroboration re-land), this
document.

---

## 1. D1 — the detection end-to-end (the proof)

The chain, hop by hop (full design in
[`detection-design.md`](./detection-design.md) §8):

```
node/onsite_eew.py         the picker fires: Pd / τc / threat / M (uncalibrated)
node/daemon.py             detection_to_frame(): rides the node frame as detections[]
schemas/node-frame.schema.json       the frame's contract (pre-existing)
schemas/detection-frame.schema.json  the payload made addressable standalone (new)
net/src/node.ts            ingest: validateFrame() + detectionToRecord() → O1
                           community-detection record, arrival = the NET's clock
net/src/detect.ts          publish gate + the first-class `detection` frame
net/src/index.ts           broadcast onto /stream  (5 additive lines + 1 import)
```

**What reproduces it**, from the repository root:

```sh
cd net && bun test test/detect.test.ts
```

13 tests, all driven from the **committed daemon frame**
(`node/fixtures/daemon-frame.json` — the bytes the daemon actually POSTs,
already schema-validated by the gate's schema suite) at an **injected
instant** (`2026-10-13T23:00:02Z`). The load-bearing assertion ingests that
frame through the real `NodeIngest`, takes the converted record through the
publish gate, and asserts the stream frame field by field — `kind:
community-detection`, `m_uncalibrated`, the `wu-kanamori-single-station@1`
model stamp, `retrieved_at_utc` equal to the injected NET instant (a literal,
proving no wall-clock dependence), and the event named `detection`. A second
test replays the same frame and demands the identical record — one field
excepted, `record_id`, a UUID minted inside the ingest path.

Two honesty assertions ride with it, because the exit is worthless if the
detection can masquerade:

- `mayTrigger(record, () => true)` is **false**: the record's role is the
  registry's `verify`, and the alert gate is untouched. `detection` is a
  measurement reaching consumers; `alert` is a decision that stays in one
  place.
- The publish gate refuses anything that lost its stamps on the way: a
  detection whose magnitude stopped stating `uncalibrated`, one dressed with a
  `source` provenance instead of `model`, one with no `node:` source behind
  it. Ingest validation and publish validation are different boundaries; both
  are guarded.

Design decisions with their reasons (why a first-class frame at all, why it is
a live delta and never in the connect snapshot, why clients that never
registered for the name are not even woken by it) are in
[`detection-design.md`](./detection-design.md) §8 and the `9b201ae` commit.

---

## 2. D2 — the SeedLink daemon (`xdfkenny/VREM` `f5b2952`): **rejected, with reasons**

The preserved commit was fetched and read from the fork
(`git -C repos/TREM-Lite fetch origin; git show f5b2952`). It carries two
daemons:

- `tools/seedlink-daemon.py` (323 lines) — streams miniSEED from IRIS
  SeedLink, computes short-window PGA per station, runs the on-site picker
  inline, POSTs to the retired `astra-api`;
- `tools/e3ws/e3ws-daemon.py` (344 lines) — the E3WS ML pipeline (XGBoost
  detection/picking/source characterisation) against live SeedLink.

**Neither is folded in.** The reasons, in the order that decides it:

1. **Dependencies are a hard wall.** Both import `obspy`; the E3WS daemon adds
   `numpy`, `scipy` and pinned `xgboost` joblib models (Python 3.7–3.9). D4's
   constraint — node daemons are **stdlib-only** — is enforced, not aspirational.
   Folding either in as-is is not possible; rewriting them is a port, and a
   port is only worth doing where the shape wins.
2. **The shape does not win — slagg already is the better version of it.** The
   one real advantage the old daemon had over an FDSN poller was *direct
   SeedLink push streaming*. `node/slagg/` already ships exactly that,
   stdlib-only: `SeedLinkUpstream` opens the SeedLink connection, reads the
   inventory, subscribes, decodes packets, and reconnects with backoff — plus
   the things the old daemon never had: failover across sources, ownership-based
   duplicate suppression, ring buffers, per-subscriber queues, loopback-only
   binding, and an independent protocol verifier. Its 134-test suite runs in
   the gate.
3. **Its ingest target is retired.** Both daemons POST to the old
   `astra-api`/`/api/v2/e3ws` shape — no consent, no registry, no provenance
   stamps, no node-frame contract. Everything that made the old work
   trustworthy (uncalibrated magnitudes, honest refusals) has already been
   re-homed in the transport contract and the daemon that speaks it
   (`node/daemon.py`).
4. **The good part was already carried.** The picker — the only module in
   either estate that picks a P-wave — is `node/onsite_eew.py`, ported with
   its tests (`38` in the gate), and it now feeds D1's chain.

**Salvage notes, recorded so the rejection is not a loss:**

- The old daemon's **instrument-sensitivity lookup** (FDSN station service →
  counts→physical-units factor per channel) is a genuinely good idea nothing
  of ours has yet. It is the missing half of the corroborator's energy axis:
  `ReferencePort`'s decoder (`net/src/corroborate.ts`) will need exactly this
  conversion. Prescribed home: the D4 Python+ObsPy sidecar, which is allowed
  its dependencies.
- Its **audited 2026-08-30 station list** (IU.SDV, six CM.* Colombian
  accelerometers, CU.BBGH, PR.ACPR — and "no Raspberry Shake inside Venezuela
  on SeedLink") survives as a dated observation in this document. slagg's live
  catalog now shows 10 AM.* VE stations reachable via Raspberry Shake's FDSN —
  the network moved; the audit is history, not a survey to update.

The decision is therefore: **slagg stays the waveform upstream; the old
daemons stay preserved on the fork, referenced, not re-homed.**

---

## 3. D3 — `agent/n11` (eb49ed6): **re-landed** as `1d43550`

The corroboration evidence builder — the `observed` → `trusted` contract made
implementable — cherry-picked onto today's net and re-fitted:

- Applied clean; `net/src/types.ts` auto-merged against this lane's additive
  `detection` union member without collision.
- The prober refactor (the shared `dataselectBytes` primitive so the health
  prober and the corroborator ask the reference the *identical* question)
  fit today's `prober.ts` as written.
- The honest vocabulary is intact and now measured by `19` tests
  (`net/test/corroborate.test.ts`): every report carries `promotes: false`,
  every verdict carries its reason, and until a reference decoder exists the
  verdict reads `not-measurable` **with the actual cause named** (missing
  decoder vs empty archive vs dead link are three different facts).

**Measurement:** net suite 97 → **129 pass** (13 detection + 19 corroboration
added), 0 fail, before the full gate below.

**What it deliberately does not do:** promote anything. A report is data; the
promotion stays a human registry edit. The energy axis is a port
(`ReferencePort`) awaiting the sidecar decoder — see the salvage note in §2:
the old daemon's sensitivity lookup is the prescribed conversion for that
decoder, and the measured fact that stands behind the port design is
`probes/r1818-dataselect-probe.json` (byte count tracks *sample count*, not
amplitude, so the prober can never be the energy source).

---

## 4. Honest gaps (what Phase 2 did not close)

- **No real event has travelled the chain yet.** The proof is a committed
  fixture replayed deterministically — the same standard Phase 1 met with
  Carúpano 2018, and the honest one until a node fires during a real quake.
- **The corroborator's energy axis is not measurable** until the sidecar
  decoder exists (§2 salvage note). Every report reads `not-measurable`, with
  its reason — by design, not by omission.
- **The `detection` frame has no consumer wired yet.** Phase 3 is exactly
  that: the spoken countdown subscribes to `detection` events; chat bots and
  the relay follow. The delta-only semantics (an old detection never fires a
  countdown on connect) are already in the wire contract.
- **Cross-node correlation of detections** (two phones agreeing is a different
  claim from one phone's trigger) remains open — the corroborator compares a
  node against *reference instruments*, not node-against-node.
- `config/nodes.json` still does not exist (its wave was read-only); until an
  operator creates it, every frame lands in `unregistered` quarantine —
  retained, never authoritative. D1's proof registers its node in-test, which
  is exactly what an operator's first registry edit will do for real.

## 5. Gate

`bash tool/verify.sh` from this worktree, at the tip of `agent/detector`:

| Suite | Result | Floor |
|---|---|---|
| net (bun) | **129 pass** | 90 |
| physics (bun) | 44 pass | 44 |
| physics rust twin | 13 passed | 13 |
| node (python) | 436 passed | 393 |
| web (bun) | 113 pass | 97 |
| pc (bun) | 123 pass | 123 |
| android parity | SKIPPED - no Android SDK (green by design, never "OK") | 4 |
| schema records | 16 passed | 16 |

**ALL GREEN.** The net suite grew 97 -> 129 (+13 detection, +19 corroboration);
every other suite is at or above its main-tip count.

One environment note, recorded because it cost a red run: the pc suite needs
`bun install` in a fresh worktree (`@tauri-apps/api/core` is reached
transitively); the first gate run failed 108 < 123 on the missing install, the
second passed at 123 with zero code change. The install is gitignored and
touches nothing tracked.
