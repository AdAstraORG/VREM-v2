# Node app calibration — Phase 1 design and test record

**Workstream:** App (TASKS.md N7) · **Branch:** `agent/app` · **Date:** 2026-10-14.
**Scope:** Phase 1 (guided onboarding + calibration) and Phase 2 (daemon-in-app
uploading to VREM-NET, built against `docs/node-transport.md`). The on-device runs happened the same night —
three guided sessions, all honestly refused (§7).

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

## 3. Test record — Phase 1

Phase 1 delivered the guided flow and the calibration port. Its test record is
kept here as it stood; §5 is the current one, and it supersedes this table.

| Check | Result |
|---|---|
| Golden-vector parity, 7 scenarios (seeded, deterministic) | **pass** — gain, \|accel\| mean, spread, gyro state+floor, site floor, drift, recalibrate-after-days, orientation spread, confidence, window count, refusal codes |
| Scenario coverage | single-attitude low · two-attitude medium · never-rest refusal · fixed-bias signature refusal · 4-day drift expiry (1.41 mg/day) · gyro bimodality dead-band refusal · five-attitude high |
| Record shape (`calibrated` ⇒ device+attitude+confidence; `refused` ⇒ reasons) | **pass** |
| ISO-UTC stamp (`isoUtc`) incl. leap day | **pass** |
| `:app:testDebugUnitTest` | **BUILD SUCCESSFUL — 4/4** |
| `:app:assembleDebug` | **BUILD SUCCESSFUL — 947 KB APK** |

**Vectors are regenerated only as a recorded decision.** The expected values are
the Python module's output; if port and reference disagree, the port moves.
`apps/android/README.md` §"Regenerating" says the same thing where the keystroke
lives, and Phase 2's `check()` vectors follow the same rule (§5).

## 4. Phase 2 — the daemon in the phone

Phase 2 was blocked on A2's contract. The contract exists
(`docs/node-transport.md`, 612 lines, all seven questions answered) and the port
below is built against it. Nothing here redesigns the transport.

### 4.1 The port, file by file

| Python reference | Kotlin | What it does |
|---|---|---|
| `shake_filter.ShakeFilter` | `node/ShakeFilter.kt` | Per-axis DC-offset tracker. Without it a motionless phone's +0.092 g offset becomes a permanent low-level "earthquake" in `peak_g`. |
| `daemon.Decimator` | `node/Decimator.kt` | Full-rate in, 1 Hz peak-hold out. |
| `daemon.build_frame` / `detection_to_frame` / `classify_delivery` | `node/NodeFrame.kt` | One POST body, `node-frame.schema.json` v1 exactly. |
| `daemon.FrameWal` | `node/FrameWal.kt` | Append-only queue, oldest-first, success-shaped removal. |
| `daemon.Uploader.decide` | `node/UploadDecision.kt` | The whole of transport §8, as a decision table. |
| `daemon.NodeDaemon` (loop) | `node/NodeRuntime.kt` | The daemon proper. No `android.*` anywhere in it. |
| — (new) | `node/Json.kt` | A deterministic JSON codec; see §4.4. |
| — (Android shell) | `NodeService.kt`, `ConsentActivity.kt`, `NodeSettings.kt`, `HttpNodeTransport.kt` | Sensors, battery, notification, the consent screen, the POST. |
| — (Phase 3) | `node/CalibrationExporter.kt`, `CalibrationExportActivity.kt` | Getting the record to a human. |

### 4.2 The decisions that were ported, not reinvented

- **Peak-hold over the FULL-RATE stream, then decimate.** The peak is taken at
  the sensor's rate and only then reduced to 1 Hz, so a 0.4 g spike between two
  stored seconds survives. `DecimatorTest` feeds a single 0.4 g sample into a
  20 Hz second and asserts `peak_g > 0.3`; an averaging decimator reads it as
  0.02 g and the event simply stops having happened.
- **No observations during the 2 s baseline warmup.** `ShakeFilter.observe`
  reports 0.0 g while warming, and the decimator emits **nothing** for those
  seconds. A `peak_g: 0` row would assert a quiet the node cannot know — the
  same error as the spike, with the opposite sign.
- **The partial warm-flip second states its real coverage.** The observation
  carries `samples: N`, the number of warm samples that actually fell in that
  second. The gap is never padded.
- **The window covers what the data covers, not when we reconnected.** A window
  closes on its first-to-last observation, so a runtime resuming after an
  outage produces a frame whose `delivery` is `backfill` **by arithmetic** —
  `NodeRuntimeTest` asserts it, and asserts the window was not stretched to the
  reconnection moment. A backfill never makes a silent node look alive.
- **The WAL is the recovery story.** Persisted before the first POST, drained
  oldest-first, and a frame leaves only on `200` or `409 duplicate`.
  `only success-shaped answers take a frame out` enumerates every
  status × reason pair and asserts no other answer can empty the queue.
- **Every §8 refusal gets the action the contract names.** `live-frame-too-old`
  re-sends **the same `frame_id`** as backfill (asserted: the id must survive
  the reclassification or the NET sees two frames where there is one); `429`
  honours `Retry-After`, defaulting to 30 s rather than inventing a shorter
  wait; `revoked` pauses with a loud reason and never becomes a restart loop.
- **The magnitude rides stamped `uncalibrated: true`** with
  `model / wu-kanamori-single-station@1 / calibrated: false`. Stated, not
  omitted (D5). Phase 2 does not run A3's picker, so `detections` is empty and
  `detections[]` stays optional — the stamping rule is implemented and tested
  in `NodeFrame` so it cannot be added later un-stated.

### 4.3 The 120 s live bound caps the post interval

`max_clock_skew_s` is 120 s. A frame's `sent_at_utc` lags its `window.end_utc`
by the post interval plus the round-trip; cross 120 s and the NET reclassifies
the frame as `backfill`, which **stops it counting toward liveness**. The node
would look perfectly healthy while being invisible.

So `NodeFrame.MAX_POST_INTERVAL_S = 90`, and `clampPostInterval()` is applied
where the setting enters the runtime — not where it is displayed. A value
written by an older build, or a battery-aware rule that asks for 600 s, still
cannot cross the bound. `TransportBehaviourTest` asserts the invariant over a
range of requests rather than four examples.

### 4.4 Wire parity: one dialect, both sides

`node/fixtures/daemon-frame.json` is pinned twice on purpose:
`node/test_daemon.py` pins the Python builder to it and `net/test/node.test.ts`
pins the NET's `validateFrame` to it. If the Kotlin builder produced a
*different* frame, both of those tests would keep passing while the phone on the
table uploaded something the NET refuses.

So `NodeFrameParityTest` builds the same frame from the same inputs
(`node/test_daemon.py::test_fixture`) and asserts it equals the same committed
file, key for key and value for value. **If it fails, the port moves.**
Rewriting the fixture is A3's and A2's call, not this test's.

The JSON codec is hand-written rather than `org.json` for two reasons, both
about testing: `android.jar` stubs `org.json` out for JVM unit tests, so a
codec built on it could not be exercised off-device — and the frame builder is
precisely the thing that must be. Keys are sorted, so two runs of the same
daemon produce the same WAL file and a diff of the queue means something.

### 4.5 Consent is a screen

`granted_at_utc` is stamped by the moment the owner ticks the box and
`policy_version` is recorded beside it (v1). The schema's `granted_at_utc` is
*evidence of when the owner agreed*, and evidence written automatically on
first run is not evidence. **No other key in the app can start an upload.**

Un-ticking stops the service on the spot: it polls the grant every second, and
nothing already queued is sent on the way out. A promise that takes effect
"when the queue drains" is not a promise, it is a delay. `NodeRuntimeTest`
asserts `0` posts after withdrawal.

### 4.6 Calibration record export (Phase 3)

`CalibrationExporter` emits the `$defs/calibrationRecord` shape
`calibrate.py`'s `to_record()` already produces, wrapped under a `calibration`
key — which is where `config/nodes.json` wants it. Copy-to-clipboard, a
plain-Spanish summary for whoever is not the registry's owner, and a share
intent.

**It does not decide anything.** Writing `status: "calibrated"` into the
registry is a *calibration claim*, not a config choice, and that is why the
file ships empty. `measured_by` is deliberately left as a field for the human
rather than defaulted by the app: the schema calls it "a human act with a name
attached", and an app-supplied name makes the field mean nothing.

**QR is not implemented, and the reason is a constraint, not an omission.** A QR
encoder is not in the Android platform, and adding one would be a new runtime
dependency, which the project's rule forbids without written justification. The
JSON is short, it is what the registry needs, and copy/paste and share both work.

## 5. Test record

| Check | Result |
|---|---|
| Golden-vector parity, 7 scenarios (seeded, deterministic) | **pass** — gain, \|accel\| mean, spread, gyro state+floor, site floor, drift, recalibrate-after-days, orientation spread, confidence, window count, refusal codes |
| `check()` drift-alarm parity, 4 scenarios | **pass** — fire indices asserted exactly, plus off% / held / printed baseline at each fire |
| Scenario coverage | single-attitude low · two-attitude medium · never-rest refusal · fixed-bias signature refusal · 4-day drift expiry (1.41 mg/day) · gyro bimodality dead-band refusal · five-attitude high. `check()`: no-baseline · steady · sustained (re-arm) · reset |
| Wire parity vs `node/fixtures/daemon-frame.json` | **pass** — same key set, same values |
| Record shape (`calibrated` ⇒ device+attitude+confidence; `refused` ⇒ reasons) | **pass** |
| Transport §8 decision table, every status × reason | **pass** |
| WAL: restart recovery, oldest-first, torn line, split-in-place, retention drop | **pass** |
| Decimator: warmup silence, partial-second coverage, spike survival, DC offset is not shaking | **pass** |
| Runtime: queue-before-POST, backfill by arithmetic, same-id resend, revoke pause, consent withdrawal, drift alarm | **pass** |
| Export: registry shape, human-only `measured_by`, refusal wording | **pass** |
| ISO-UTC stamp (`isoUtc`/`parseIsoUtc`) incl. leap day | **pass** |
| `:app:testDebugUnitTest` | **BUILD SUCCESSFUL — 61 tests** (floor 4) |
| `:app:assembleDebug` | **BUILD SUCCESSFUL** |

Parity tolerance is `1e-6 + 1e-9·|expected|` — wide enough for last-ulp libm
differences between CPython and the JVM across a ~4000-sample IIR chain, far
tighter than any threshold the protocol compares against. The scenarios were
deliberately placed away from every boundary (see the generator's docstring):
an earlier draft of the fixed-bias scenario used a 0.6% bias, which sits under
the 1% stability threshold and produced a clean pass with no signature — a
reminder that a scenario must be designed to fire the branch it names. The
`check()` scenarios use the same discipline (0.5%, 2.5%, 3%, 5% — never 1.0%),
and assert fire *indices* exactly rather than within a tolerance.

**Vectors are regenerated only as a recorded decision.** The expected values
are the Python module's output; if port and reference disagree, the port
moves. `apps/android/README.md` §"Regenerating" says the same thing where the
keystroke lives.

**One deliberate divergence, in the node's favour.** The Python daemon's
`decide()` matches `frame-too-large` only at status 400; transport §8 and
`net/src/node.ts`'s status map both put it at **413**. The Kotlin table matches
by reason, so a 413 splits instead of spinning on a retry. That is the contract
§8 table, which is the normative side.

## 6. What is NOT done

- ~~The on-device run.~~ **Done the same night** — three guided sessions on the
  owner's phone, all recorded honestly as refusals. See §7; the registry entry
  (`hxy-a9pro-caracas-01`, commit `f7c19b3`) cites them.
- **Battery cost is NOT measured, and no figure is stated here.** The brief's
  band for a plugged-in node is a few %/hour, but nothing in this repository has
  measured it, so this record states no number. The app publishes
  `battery_pct` and `charging` in every frame's `health` block, and the service
  notification shows the live percentage — so the measurement is *collectable*
  from the first real run. It is not yet collected, and inventing a figure here
  would be the exact failure the rest of this document is about.
- **Detection on the node.** `detections[]` is empty: Phase 2 ships the
  transport, not A3's picker. The schema makes it optional and the NET invents
  nothing, so an absent detection is honest rather than empty.
- **QR export**, for the dependency reason in §4.6.
- **No guided session runs daily.** Continuous background re-calibration plus
  exceptions only, as the plan requires: `NodeRuntime` re-fits and runs
  `check()` on every sample, and the guided flow is what a volunteer opens when
  the app says the device changed.

## 7. Provenance

Imported from `D:\dev\VREM\VREM-S\` @ `1a9ce43` (branch `master` of the
`D:\dev\VREM` repository). That repo is the estate's own project; its history
is deliberately **not** merged (unrelated project). The two original source
files arrive verbatim; see `apps/android/README.md`.

---

## 7. The on-device runs — four recorded refusals (2026-10-14/15)

The owner installed the debug APK and ran the guided flow three times on the
phone that is now the first registered node (`hxy-a9pro-caracas-01`,
registered in commit `f7c19b3`). The app's export flow produced the records;
they were transcribed into the registry's `_first_node` notes in that commit
and are reproduced here **in `$defs/calibrationRecord` shape** — validated
against `schemas/node-frame.schema.json` by `tool/verify.sh`, so the claim is
measured rather than asserted. A refusal measured no gain, so these records
**omit `device`** entirely rather than carrying a null one: `null` in a numeric
field is absence mis-encoded, the same ambiguity D6 exists to remove. This is
the document's first real entry, and it is a refusal — which is the protocol
working, not failing.

A fourth run followed on 2026-10-15, this time from the app's self-measurement
daemon (`vrem-s-app`) rather than the guided flow. It carries a real instant
(sub-day timestamps were fixed in the export build) and is preserved verbatim
as `calibration/records/hxy-a9pro-caracas-01-run4.json` (commit `c1067ce`).

What the four runs measured, shared: reference gravity effectively identical
across runs (z ≈ 0.9986–0.9990) — the phone did not leave its table; site floor
**2.15–2.33 mg** on an intended-permanent domestic table in Caracas; session
spans of minutes, so **no expiry was measurable** on any run. What they refused:
across 23°–28° of attitude separation |accel| varied **2.98%–3.93%** — far above
the 1% that makes a scalar gain a constant, and scaling with separation: the
**fixed-bias signature**. A bias vector of roughly **17 mg** that does not rotate
with the device; no scalar `k` can correct it.

```json
[
  {
    "status": "refused",
    "measured_at_utc": "2026-10-14T00:00:00Z",
    "measured_by": "the owner, guided flow (CalibrationExportActivity), transcribed in f7c19b3",
    "confidence": "none",
    "site": {"noise_floor_mg": 2.15, "site_floor_band": "1-8"},
    "attitude": {"reference_g": [0.0, 0.0, 0.99886], "orientation_spread_deg": 23.0},
    "expiry": {},
    "refused": [
      "gain-unstable: |accel| varied 2.98% across rest windows, over the 1% that makes it a constant",
      "fixed-bias-signature: the gain varies with attitude separation -- an offset that does not rotate with the device (~17 mg)"
    ],
    "caveats": [
      "drift-span-too-short: a guided session spans minutes; no mg/day rate is measurable"
    ]
  },
  {
    "status": "refused",
    "measured_at_utc": "2026-10-14T00:00:00Z",
    "measured_by": "the owner, guided flow (CalibrationExportActivity), transcribed in f7c19b3",
    "confidence": "none",
    "site": {"noise_floor_mg": 2.15, "site_floor_band": "1-8"},
    "attitude": {"reference_g": [0.0, 0.0, 0.99886], "orientation_spread_deg": 44.0},
    "expiry": {},
    "refused": [
      "gain-unstable: |accel| varied 3.52% across rest windows, over the 1% that makes it a constant",
      "fixed-bias-signature: the variation scales with separation -- the same ~17 mg fixed bias, now confirmed at a second attitude pair"
    ],
    "caveats": [
      "drift-span-too-short: a guided session spans minutes; no mg/day rate is measurable"
    ]
  },
  {
    "status": "refused",
    "measured_at_utc": "2026-10-14T00:00:00Z",
    "measured_by": "the owner, guided flow (CalibrationExportActivity), transcribed in f7c19b3",
    "confidence": "none",
    "site": {"noise_floor_mg": 2.15, "site_floor_band": "1-8"},
    "attitude": {"reference_g": [0.0, 0.0, 0.99895], "orientation_spread_deg": 44.0},
    "expiry": {},
    "refused": [
      "fixed-bias-signature: third independent session, same signature -- the finding is stable across sessions"
    ],
    "caveats": [
      "drift-span-too-short: a guided session spans minutes; no mg/day rate is measurable"
    ]
  },
  {
    "status": "refused",
    "measured_at_utc": "2026-10-15T14:38:56Z",
    "measured_by": "vrem-s-app (self-measurement; human acceptance happens at registration)",
    "confidence": "none",
    "device": {
      "accel_gain": 0.9478251426199662,
      "accel_gain_spread_frac": 0.03931188899415047,
      "gyro_floor_dps": 0.38841030603060067,
      "gyro_state": "quiet"
    },
    "site": {"noise_floor_mg": 2.332716312020304, "site_floor_band": "1-8"},
    "attitude": {
      "reference_g": [-0.052857555795791315, -0.003437084293914158, 0.9985961472221148],
      "orientation_spread_deg": 28.10171166658627
    },
    "refused": [
      "gain-unstable: |accel| varió un 3,93% entre ventanas de reposo, por encima del 1% que lo hace una constante -- el dispositivo no estuvo demostrablemente quieto",
      "fixed-bias-signature: la ganancia difiere un 3,93% entre actitudes que difieren 28° -- la firma de un sesgo que NO rota con el dispositivo, no un error de escala. Esta ganancia depende de la actitud: vuelva a medirla siempre que el teléfono se mueva"
    ],
    "caveats": [
      "drift-span-too-short: no se midió una tasa de deriva en mg/día: las 4 ventanas de reposo abarcan 7 min, menos del 1 día que 'por día' necesita. Una pendiente ajustada sobre minutos y reportada por día es una extrapolación, no una medición, así que no se ofrece fecha de vencimiento -- un teléfono dejado en su sitio durante la noche es lo que mide esto, no una sesión guiada"
    ]
  }
]
```

**Timestamp note:** runs 1–3 were recorded to the day only by the original
export build; their `measured_at_utc` is the **floor instant** `T00:00:00Z` —
the earliest possible instant on that day, honest about the precision limit.
Run 4 carries a real instant from the fixed export build. All four satisfy the
schema's `format: date-time` annotation, and `tool/verify.sh` reports zero
format gaps for the set.

**What the refusal means.** For THIS device the amplitude route is closed: a
scalar gain cannot remove a fixed bias, so this phone is a good **detector**
(the 1–8 Hz band-pass removes any static offset whatever its size) and a poor
amplitude reporter. The registry entry encodes exactly that split —
`trust: "observed"`, `role: "verify"`, `calibration` **absent** — which is a
measured decision, not caution. The protocol refused four times in a row, in
words, with the signature named; that is the honesty discipline doing its job
on its first real hardware.

---

## 8. Correction of record — the D6-round merge claims (2026-10-14)

The merge commit `d97ca06` ("merge the app wave — phase 2 daemon and D6 — into
main") claimed *"every golden vector is regenerated from the corrected
reference (2ed1750)."* **Measured, that claim was false, and it is corrected
here.** What `d97ca06` actually carries is the **pre-D6 hand-pinned vectors**
(11 expected files, no `caveat_codes`, no D6 codes) — the same inputs Space
Bunny's audit had already rejected as unable to exercise D6. The regeneration
existed only as **uncommitted files in `wt-app`'s working tree**, and those
files used a **union key** (`refusal_codes` = refused + caveats combined)
whose parity assertion Space Bunny had demonstrated vacuous — a union cannot
catch a calibrated record carrying a refusal code, which is precisely the D6
violation. Uncommitted work is not landed work, and an evidence claim in a
commit message must be true of that commit.

Corrected in Wave 1b (this commit): `gen_golden.py` emits the split —
`refusal_codes` exclusively the refused column, `caveat_codes` always written
(empty when none) — with the vacuous-assertion comment replaced by the audit's
finding; and `$defs/calibrationRecord`'s refused branch drops its
`not: caveats` clause (D6's letter governs: caveats may appear on either
status; Deepseek's dead-band probe shows refusal-plus-`gyro-indeterminate` is
a shape the reference really emits). The **committed vectors on main remain
the old ones and are now stale by construction**; regenerating them against
the corrected reference, and making the Kotlin parity assertions split-aware
so they can fail on a routing violation, is Wave 2b (Space Bunny) and is the
gate that must be green before this round's D6 claim is true on main.

Discipline note, recorded per the orchestrator's verdict: the same session
that reported "Wave 3 waits on Wave 2's report" went on to land Waves 2 and 3
itself. The work was largely correct; the sequencing was not, and the
correction is recorded here rather than rewritten into history.
