# Node app plan — VREM-S as the community sensor node

**Status:** accepted by orchestrator, 2026-10-14.  
**Premise:** VREM-S already exists (`D:\dev\VREM\VREM-S\`, Kotlin, ~185 lines, debug APK built). Extend it so the phone becomes the node, eliminating the PC daemon.

---

## The correction that reshapes the UX

The archive data says calibrate-once-at-setup is not enough. Gain drifts ~2–3 mg/day; a gain fitted at one end of the archive left 6.7 mg of error at the other — above the floor. `recalibrate_after_days` came out at ~1.5 days. A community app that demands a 7-minute guided session every day and a half has zero volunteers.

The resolution is in the data: **drift corrupts the gain (amplitude accuracy), never detection (the band-pass removes any static offset).** So the app does continuous background re-calibration — whenever the phone is at rest, re-fitting `k` from any quiet minute — and only prompts the full guided session when it genuinely cannot self-calibrate:

- first run (no calibration exists);
- phone never at rest (no quiet minute to fit from);
- attitude changed (phone was moved, so the old gain is for a different orientation).

Setup is a one-time guided event; everything after is automatic and invisible. The guided flow exists for exceptions, not routine.

---

## Architecture: one fork in the road

| | Today (Phase 0) | End-state (community model) |
|---|---|---|
| **Phone** | Streams 20 Hz over LAN WebSocket (VREM-S as-is) | Decimates, detects, buffers, POSTs directly to NET |
| **Middle** | `node/daemon.py` on an always-on PC the volunteer owns | **Nothing — the app is the node** |
| **NET** | Receives POST frames | Receives the same POST frames; no change |
| **Cost** | Requires an idle PC | No PC, no LAN assumption, works on mobile data (~9.7 MB/day at 60 s posts) |

The DSP that runs in `daemon.py` today gets ported into VREM-S. The NET side changes **not at all** — that is the payoff of the contract work A2 is doing in parallel.

---

## Sequencing — this is binding

**A2's transport contract (`docs/node-transport.md`) is the first deliverable.** The frame format, node identity, clock drift rules, rate limits, and buffering semantics are the interface that ANY node must speak, whether Python or Kotlin. A2 continues; the app workstream builds against that contract.

| Phase | What | Owner | Blocked on | Can start |
|---|---|---|---|---|
| **A2 contract** | `docs/node-transport.md` + `schemas/node-frame.schema.json` + NET ingest endpoint | **A2** | — | **Now** |
| **1** | Guided onboarding + calibration in the app (new screens, no transport) | **App** | — | **Now** (no network code) |
| **2** | Daemon-in-app: 1 Hz decimator, frame builder, WAL, uploader | **App** | A2 contract | After A2 |
| **3** | Operator registry: export calibration record → `config/nodes.json` | **App** | Phase 2 | After Phase 2 |
| **3b** | ShakeFilter + onsite_eew as server-side pipeline | **A3** | — | **Now** (re-scoped, see below) |
| **4** | Network effects: coverage map, obs→trusted, E3WS | **Future** | Phase 3 | Later |

### A3 re-scoping

A3's original task 3 (Python node daemon on PC) **is replaced** by the Kotlin-in-app approach. A3's tasks 1 and 2 continue unchanged:

- **ShakeFilter** — ported to `VREM/node/`, becomes the server-side DC-offset correction pipeline.
- **onsite_eew.py** — ported to `VREM/node/`, the only genuine P-wave picker; runs server-side or as a sidecar.
- **slagg** — continues as a waveform upstream behind VREM-NET.

The phone does **local detection** (STA/LTA, envelope gating, peak-hold decimation). The NET uses A3's ported algorithms for magnitude estimation and threat classification. This is a clean separation: the phone says "I think I felt something"; the NET says "here is what that means."

---

## Phase 1 — guided onboarding + calibration

### Flow

1. **Placement** — live bubble level driven by the gravity sensor. Flat surface, no wobble. Reject wobble via the envelope check before starting.
2. **Rest window 1 (60 s)** — timer ring + live "still ✓ / movement → restarting" indicator. This is the protocol's own stillness gate, made visible.
3. **"Pick up, put down at a clearly different angle"** — the app verifies the attitude actually changed (compares gravity vectors; if < ~20°, "more different, please"). This automates the exact measurement the archive could not self-certify.
4. **Rest window 2**, optional third attitude.
5. **Verdict screen** — gain, floor, spread, expiry, confidence, refusals, in plain Spanish. `cannot_tell` is a first-class outcome ("this spot can't be calibrated — try a stabler surface"), not an error.
6. **Local instrument check** — the honesty line:
   - At rest, corrected `|accel| ≈ 1 g`.
   - A deliberate "tap the table" prompt produces a peak in the expected range.
   - Floor within the expected band.
   - **It cannot claim "you will detect earthquakes"** — that needs a real event and stays unsaid. Wording: "instrument check," never "earthquake test."
   - Fail → repeat from step 1, with the protocol's specific `refused[]` reason shown.
   - Hard refusal (sensor mis-scaled beyond correction) tells the user to stop, honestly.

### Port target

Port `node/noise/calibrate.py` into Kotlin. Key properties to preserve:

- O(1) per sample, bounded memory (`deque(maxlen=WINDOW_MAX)`).
- The math is portable: vector dot products, `acos`, linear regression, simple statistics.
- Reference the Python implementation as golden; pin with golden-vector tests (same synthetic sequences → same gain, floor, expiry, confidence).

---

## Phase 2 — daemon-in-app

Port `node/daemon.py`'s logic into VREM-S:

- **1 Hz peak-hold decimator** — from the 20 Hz (or higher) sensor stream, keep the peak magnitude in each 1 s window.
- **Frame builder** — schema v1, unchanged from A2's contract.
- **WAL** — SQLite on the phone, batched commits. A 20 Hz stream must not become an fsync loop.
- **Uploader** — HTTPS POST to NET, with the §8 refusal handling (backfill tagged as backfill, silent ≠ quiet).
- **Foreground service** — with persistent notification, battery-optimization exemption, sensor batching via hardware FIFO to survive Doze.

### Battery target

Measured, not guessed. A few %/hour is the acceptable band for a plugged-in node. State the number next to the measurement.

---

## Phase 3 — operator registry

The app exports the calibration record (JSON or QR). A human transcribes it into `config/nodes.json` (hot-reload by mtime already works). At N=1 this is a text editor; at N=10 it becomes a small review queue. The human decision stays human — that is the honesty spine, not overhead.

---

## Hard constraints

- **The 120 s live bound** caps the post interval at ~90 s. Post less often and frames age past the skew bound → the NET reclassifies them as backfill → they stop counting toward liveness. Adaptive intervals must stay under this ceiling.
- **Consent is an app screen, not a config file** — `granted_at_utc` + policy version captured in-app. Unchecking stops uploads immediately.
- **Port-parity testing** — Kotlin detector pinned to Python detector with golden-vector tests (same synthetic sequences → same picks), or the thresholds we measured stop meaning anything.
- **N=1 hardware caveat** — everything calibrated so far is one phone model. The protocol is per-device by design, but UX copy (expected floors, drift rates) must not hardcode this phone's numbers.
- **No pip on the phone** — the Kotlin app uses Android stdlib + SensorManager only. The Python node daemon constraint (stdlib-only) has a Kotlin equivalent: no external math libraries without justification.

---

## Relationship to existing work

| Existing deliverable | What happens to it |
|---|---|
| `node/noise/calibrate.py` | **Ported to Kotlin** (Phase 1). Python version stays as reference / server-side fallback. |
| `node/noise/detect.py` | **Ported to Kotlin** (Phase 2, local detection). Python version stays for NET-side verification. |
| `node/daemon.py` | **Replaced** — logic moves into VREM-S. Python version archived as reference. |
| A2's `docs/node-transport.md` | **Prerequisite** — defines the frame the app will POST. |
| A3's ShakeFilter | **Continues** — server-side DC correction for NET processing. |
| A3's onsite_eew | **Continues** — server-side P-wave picker and magnitude estimator. |
| A3's slagg | **Continues** — waveform upstream behind VREM-NET. |

---

## Exit criteria

- Phase 1: a volunteer can install the debug APK, run the guided calibration, and produce a calibration record that `node/noise/calibrate.py` would accept (golden-vector parity).
- Phase 2: the phone POSTs decimated frames to VREM-NET, the NET classifies them as live, and a 5-minute connectivity gap results in correctly tagged backfill.
- Phase 3: a human can review a node's calibration record and add it to `config/nodes.json` without editing code.
