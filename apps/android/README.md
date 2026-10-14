# VREM-S — the VREM community sensor app

The phone **is** the node: it calibrates itself, detects ground motion, and
(from Phase 2) buffers and POSTs frames directly to VREM-NET. No PC, no LAN
assumption.

## Provenance — an honest import, not a silent copy

Imported from the legacy estate: `D:\dev\VREM\VREM-S\` @ `1a9ce43`
(`feat(seismology): extract ground-motion model to dependency-free module`,
branch `master` of the `D:\dev\VREM` repository, 2026-10-14). That repository
is the estate's own project and its history is **not** merged here — importing
it would have dragged in an unrelated project's history, so this is a fresh
import with the source commit cited instead. The two source files
(`MainActivity.kt`, `SensorWebSocketServer.kt`) arrive verbatim; everything
under `calibrate/`, the guided flow, and the golden vectors are new work built
on top.

## What is here

```
apps/android/
  app/src/main/java/org/vrem/sensor/
    MainActivity.kt             sensor publisher (LAN WebSocket, as imported)
    SensorWebSocketServer.kt    RFC6455 broadcast server (as imported)
    CalibrationActivity.kt      the guided calibration flow (Phase 1)
    calibrate/Filters.kt        Biquad + Envelope — the shared band-pass
    calibrate/Calibrator.kt     the self-characterisation protocol
    calibrate/Calibration.kt    the verdict + the registry-shaped record
  app/src/test/                 golden-parity tests (JVM, no emulator needed)
  app/src/test/resources/golden/  the pinned vectors
  golden/gen_golden.py          regenerates them from node/noise/calibrate.py
```

## Build

```sh
# from apps/android/ (gradle 8.14.3, AGP 8.7.3; local.properties points at the SDK)
gradle :app:testDebugUnitTest     # golden parity — must be green before anything
gradle :app:assembleDebug         # app/build/outputs/apk/debug/app-debug.apk
```

## Regenerating the golden vectors — a decision, not a keystroke

```sh
# from the repo root (VREM/), stdlib-only, imports the reference module
python apps/android/golden/gen_golden.py
```

The vectors ARE `node/noise/calibrate.py`'s verdicts on deterministic
synthetic sequences. If the Kotlin port and the Python module ever disagree,
**the port is what moves** — the Python numbers are the ones the archive's
published results (gain ≈ 0.918, floor ≈ 3.8 mg, expiry ≈ 1.5 days) were
measured with. Regenerating to make a failing test pass silently unpins every
threshold we have published; if the reference itself changed, that reason
belongs in `docs/node-app-calibration.md`.

## Honest limits

- The instrument check verifies the instrument (corrected |accel| ≈ 1 g, a
  tap appears and settles, the floor is inside a wide sanity band). It does
  not claim the phone will detect earthquakes — that needs a real event.
- UX copy must not hardcode this phone's numbers (N=1 hardware caveat): the
  floor sanity band is deliberately wide (0.2–200 mg), and the verdict
  screen's numbers are the measured ones, not expectations.
