# Node app calibration — Phase 1 design and test record

**Workstream:** App (TASKS.md N7) · **Branch:** `agent/app` · **Date:** 2026-10-14.
**Scope:** Phase 1 only — guided onboarding + calibration, no transport.
Phase 2 (daemon-in-app) is blocked on A2's transport contract and is **not**
started here.

---

## 1. What Phase 1 delivers

A volunteer installs the debug APK, taps **Calibrar dispositivo**, and is
walked through the measurement that earns (or refuses) the numbers a
community node needs:

1. **Apoyo (placement)** — live tilt and stillness: any attitude is allowed,
   what is required is ~4 s of demonstrable stillness before starting. The
   protocol is attitude-agnostic; "flat" is advice, not a gate.
2. **Actitud 1 (rest 60 s)** — the countdown restarts whenever the envelope
   breaks the stillness gate. Behind the countdown, the ported `Calibrator`
   accumulates exactly as the Python module does; a broken window is never
   hidden, the countdown simply starts over.
3. **Muévelo (move)** — pick up, put down **clearly differently**. The app
   measures the angle between gravity directions and refuses anything under
   ~20° ("más distinto todavía"). This automates the two-attitude rest — the
   one measurement the 94-hour archive could not take for itself and the
   reason A3's confidence sat capped at `low`. It can be skipped, and the
   skip is stated honestly: *la ganancia valdrá solo para una actitud*.
4. **Actitud 2 (rest 60 s)**, then an **offer** of a third attitude (the
   `high` rung wants ≥5 windows / ≥300 s, so more is better but two is the
   honest minimum).
5. **Veredicto** — gain, floor, spread, expiry, confidence, refusals — the
   protocol's own output in plain Spanish. `No se puede decir` is a normal
   outcome with its reasons, not an error. The record is saved and can be
   copied to the clipboard for the operator (Phase 3 formalises the queue).
6. **Prueba del instrumento** — corrected |accel| ≈ 1 g (±2%); a prompted
   table tap must appear (≥10 mg envelope peak) **and settle** back under the
   floor gate; the measured floor must sit inside a deliberately wide sanity
   band (0.2–200 mg). The screen says what this is and is not:
   *Esta prueba verifica el instrumento. No afirma que el teléfono detecte
   sismos — eso lo decidirán los datos cuando ocurra uno.*

## 2. The port

`node/noise/calibrate.py` → `org.vrem.sensor.calibrate`:

| Python | Kotlin | Notes |
|---|---|---|
| `detect.Biquad` | `calibrate/Filters.kt` | RBJ, transposed direct form II, identical coefficients |
| `detect.Envelope` | `calibrate/Filters.kt` | rectify + one-pole, τ = 0.25 s |
| `calibrate.Calibrator` | `calibrate/Calibrator.kt` | O(1)/sample, bounded (512 windows), same constants |
| `calibrate.Calibration` | `calibrate/Calibration.kt` | + `toRecord()` emitting `$defs/calibrationRecord`'s shape |

Decisions worth recording:

- **Refusals carry stable codes** (`no-rest-window`, `gain-implausible`,
  `gain-unstable`, `single-attitude`, `fixed-bias-signature`,
  `gyro-indeterminate`) mapped 1:1 from the Python messages. The human
  sentence is Spanish; the code is what an operator queue and the golden
  vectors can match on.
- **The record's `status` is derived, never claimed**: `calibrated` only when
  the measurement is usable (gain measured, confidence ≥ low), else
  `refused` with reasons. "Never measured" is the record being absent. This
  is the schema-gap discipline from the registry patch, now enforced at the
  producing end.
- **The runtime filter rate is measured, not assumed.** The flow times the
  accelerometer's own intervals over its first 40 events and constructs the
  Biquad chain at that rate; the 20 Hz constants live only in the golden
  vectors. A phone that delivers 50 Hz gets 50 Hz filters.
- **No new runtime dependencies.** Android stdlib + SensorManager, same rule
  as D4's stdlib-only Python. JUnit is test-scope only. The ISO-UTC stamp is
  20 lines of civil-days arithmetic so the JVM tests share it without
  `java.time` formatting surprises.

## 3. Test record

| Check | Result |
|---|---|
| Golden-vector parity, 7 scenarios (seeded, deterministic) | **pass** — gain, |accel| mean, spread, gyro state+floor, site floor, drift, recalibrate-after-days, orientation spread, confidence, window count, refusal codes |
| Scenario coverage | single-attitude low · two-attitude medium · never-rest refusal · fixed-bias signature refusal · 4-day drift expiry (1.41 mg/day) · gyro bimodality dead-band refusal · five-attitude high |
| Record shape (`calibrated` ⇒ device+attitude+confidence; `refused` ⇒ reasons) | **pass** |
| ISO-UTC stamp (`isoUtc`) incl. leap day | **pass** |
| `:app:testDebugUnitTest` | **BUILD SUCCESSFUL — 4/4** |
| `:app:assembleDebug` | **BUILD SUCCESSFUL — 947 KB APK** |

Parity tolerance is `1e-6 + 1e-9·|expected|` — wide enough for last-ulp libm
differences between CPython and the JVM across a ~4000-sample IIR chain, far
tighter than any threshold the protocol compares against. The scenarios were
deliberately placed away from every boundary (see the generator's docstring):
an earlier draft of the fixed-bias scenario used a 0.6% bias, which sits under
the 1% stability threshold and produced a clean pass with no signature — a
reminder that a scenario must be designed to fire the branch it names.

**Vectors are regenerated only as a recorded decision.** The expected values
are the Python module's output; if port and reference disagree, the port
moves. `apps/android/README.md` §"Regenerating" says the same thing where the
keystroke lives.

## 4. What Phase 1 does not do, on purpose

- **No transport.** No frame builder, no WAL, no uploader — Phase 2 waits for
  A2's contract (`docs/node-transport.md` exists; the Phase 2 port builds
  against it when this workstream picks it up).
- **No continuous background re-calibration yet.** The plan's core UX insight
  (drift corrupts gain, never detection; re-fit silently at rest; prompt the
  guided flow only on exceptions) needs the Phase 2 service to be meaningful
  — a screen that re-calibrates only when opened is not that. Phase 1 ships
  the guided exception path; Phase 2 ships the invisible routine path.
- **No on-device run yet.** The JVM tests and the build are green; nobody has
  walked the flow on a physical phone in this session (no adb device). That
  is the first thing a volunteer — or the user with the VREM-S phone — does
  with the APK, and its result belongs in this record's next revision.

## 5. Provenance

Imported from `D:\dev\VREM\VREM-S\` @ `1a9ce43` (branch `master` of the
`D:\dev\VREM` repository). That repo is the estate's own project; its history
is deliberately **not** merged (unrelated project). The two original source
files arrive verbatim; see `apps/android/README.md`.
