# Device calibration — when is a citizen phone's data worth using?

**A3 deliverable.** The code is `node/noise/calibrate.py` (runtime tier: stdlib
only, O(1) per sample, bounded memory). The tests are
`node/noise/test_calibrate.py` — 99 assertions, all stdlib. Measured numbers
below come from running the protocol over the 94.4 h archive, over a 10-minute
real quiet window, and over a 60 s live capture.

---

## 1. The question, and the shape of the answer

> "When is a citizen phone's data worth using?"

The tempting answer is a threshold: a phone is worth using if its noise floor is
below X. That answer is wrong twice over. It has no place to say *how sure*, and
it has no place to say *no* — so every phone that can produce a number gets one,
and the numbers carry no weight.

This protocol answers a different question, and it answers it in a shape that
can be refused:

| it produces | of the | valid until |
|---|---|---|
| `accel_gain` = G0 / mean(\|accel\|) at rest | **device** | the drift reaches the floor — **measured, ~1.5 days on this device** |
| `gyro_state` (quiet / loud / unknown) | **device** | it changes state, which it does |
| `site_floor_mg` | **site** | the phone moves |
| `orientation_spread_deg` | **evidence** | — |
| `recalibrate_after_days` | **expiry** | only when the windows span ≥ 1 day |
| `confidence`, and a list of `refused` reasons | — | — |

Two design commitments follow from that table, and both are load-bearing:

> **A node must be able to say "I cannot tell", and saying so must be cheap.**
> A protocol that offers only *confident* or *silent* pushes every device toward
> false confidence: a phone in a lift lobby would report a gain, a noise floor
> and a clean bill of health, because it has no vocabulary for "I do not know".
> `confidence == "none"` is therefore a normal, expected result, not an error —
> and it always arrives with a *specific* reason, because a bare `none` is
> indistinguishable from a bug.

> **The gain is a device property; the noise floor is a site property.** They
> expire for different reasons — the gain when the hardware changes, the floor
> when the phone is carried to another room — and they are reported as separate
> objects so that neither can be read as the other.

**It never reports a magnitude**, and it never reports the site floor as if it
were a device property. Those are the two ways this protocol could lie.

---

## 2. The protocol

```
frame -> band-pass 1-8 Hz -> envelope -> "is it still?" -> accumulate -> verdict
```

Rest is judged the same way `detect.py` judges quiet — the band-passed envelope
against the same 7.66 mg gate — so the two modules cannot disagree about what
"still" means. `calibrate.py` imports `detect.Biquad` and `detect.Envelope`
rather than reimplementing them, for the same reason.

A rest **window** is a contiguous stretch of stillness of at least
`--min-rest-s` (default 30 s). Short stretches are counted but not used, and the
count appears in the refusal text, because "we saw 8 short periods" is a
different situation from "we saw nothing".

Per window it accumulates six things, all O(1):

| quantity | why it is kept |
|---|---|
| `mean(\|accel\|)` | the gain, `k = G0 / mean(\|accel\|)` |
| mean accel **vector** | with the linear vector, gives the gravity direction |
| mean linear **vector** | …and therefore the **attitude** of the phone |
| gyro RMS | the device's gyro state |
| envelope RMS | the in-band site floor |
| seconds, samples | how much evidence there is |

The vector accumulators exist for §4. They cost two additions per axis per
sample and they are the difference between *asserting* orientation-independence
and *demonstrating* it.

### The confidence ladder

| confidence | needs |
|---|---|
| `high` | ≥5 windows, `\|accel\|` spread ≤0.1%, ≥300 s of rest, **and** more than one attitude |
| `medium` | ≥3 windows, spread ≤0.3%, ≥120 s, **and** more than one attitude |
| `low` | spread ≤1% — or any of the above at a single attitude (a cap) |
| `none` | no qualifying window, an implausible gain, or a spread over 1% |

The ladder is computed first and the single-attitude condition is applied as a
**cap, never a floor**. An earlier revision assigned `low` directly, which
silently *raised* a verdict the spread had already sent to `none`.

---

## 3. The result on the real archive

Whole archive: **5,924,572 samples over 94.42 h**, 10 qualifying rest windows
out of 15 periods seen, 339,880 s (94.4 h) of rest.

```
verdict: gain 0.91825 at confidence LOW
  caveat: gyro spent 19% of the time in its quiet state -- that is neither
          quiet (needs 75%) nor loud (needs 10% or less)
  caveat: orientation-independence was NOT demonstrated: all 10 rest windows
          were within 0.3 deg of one attitude.
```

| # | seconds | \|accel\| m/s² | gain | gyro dps | env mg | tilt deg |
|---|---|---|---|---|---|---|
| 1 | 21,650.6 | 10.684934 | 0.91780 | 4.929 | 3.465 | 0.0 |
| 2 | 32,095.5 | 10.658204 | 0.92010 | 4.905 | 3.242 | 0.2 |
| 3 | 17,041.7 | 10.648006 | 0.92098 | **0.286** | 3.241 | 0.6 |
| 4 | 11,287.3 | 10.642396 | 0.92147 | 4.404 | 3.227 | 0.3 |
| 5 | 58,104.1 | 10.667225 | 0.91933 | 4.574 | 3.177 | 0.3 |
| 6 | 7,262.4 | 10.677724 | 0.91842 | 4.649 | 3.195 | 0.4 |
| 7 | 64,010.0 | 10.683969 | 0.91788 | 4.500 | 3.435 | 0.4 |
| 8 | 14,979.1 | 10.699308 | 0.91657 | 4.532 | 3.375 | 0.3 |
| 9 | 787.6 | 10.702409 | 0.91630 | 4.730 | 3.867 | 0.4 |
| 10 | 112,662.0 | 10.733356 | 0.91366 | 3.710 | 3.292 | 0.7 |

**The gain reproduces A1's independent derivation.** A1 fitted `k = 0.916816` on
one window; the archive mean gives 0.9176; this protocol, which never sees the
linear channel's DC and works only from `|accel|`, gives **0.91825**. Three
routes, three numbers within 0.16% of each other. A 10-minute real quiet window
gives 0.91678 and a 60 s live capture gives 0.91221.

**The offset is 89.03 mg** (`mean|accel| − G0 = 0.873103 m/s²`). Window 3 is the
only one whose gyro is in its quiet state (0.286 dps against 4.4–4.9 dps
everywhere else) — an independent confirmation of A1's bimodality finding, and a
reminder that the gyro state is a **device** property that changes with no
notice.

**The in-band floor is 3.30 mg**, below A1's 3.83 mg broadband figure, and the
difference is the sub-1 Hz tilt the band-pass discards. The record says so in
`evidence.site_floor_is`, so the two numbers cannot be silently compared.

### The per-window scatter agrees with A1's drift measurement

| | this protocol | A1 §2 (per-axis `lz`) |
|---|---|---|
| scatter | **2.67 mg** (std of the 10 window means) | **1.39 mg** (about a linear trend) |
| wander | **9.28 mg** peak-to-peak | **11.70 mg** peak-to-peak |

Two different estimators — a per-window mean of the magnitude, against a
per-minute mean of the z component — land on the same phenomenon. A1's
conclusion stands: the offset wanders, but by less than the site's own noise
floor, so a **static** correction is sufficient and an adaptive baseline would
be chasing a signal the device cannot resolve.

---

## 4. What the offset actually is — and why one attitude cannot say

An 89 mg phantom offset in `linear` can come from two different faults:

- **a scale error** — the sensor reads `gravity / gain`, so the offset is
  `(1/gain − 1) · gravity`. It is **parallel to gravity**, and therefore
  **rotates with the phone**.
- **a fixed bias** — a constant offset in the **device frame**. It does **not**
  rotate with the phone.

At one attitude these are indistinguishable, and the reason is arithmetic rather
than philosophical: one attitude yields exactly one 3-vector
`mean(linear) = (−0.0321, −0.0080, +0.8801) m/s²`, and the scale-error model has
three parameters. The fit is **exact by construction** — there is no residual
left to test. A second attitude yields three more numbers and makes the model
over-determined, which is the only way it can fail.

### The protocol separates them, and it is not subtle

`node/noise/test_calibrate.py::test_bias_signature` builds both devices and
measures them across 55° of attitude change:

| model | `\|accel\|` spread across 55° |
|---|---|
| scale error (`gain = 0.9176`) | **0.00005 %** |
| fixed bias (89 mg along device z) | **3.885 %** |

A factor of 77,000. A scale error gives one gain at every attitude; a fixed bias
gives a different one at each, because only its projection onto gravity reaches
`|accel|`. So the protocol does not merely *report* the spread — it **names the
signature**:

> the gain differs by 3.88% between attitudes that differ by 55 deg — the
> signature of an offset that does NOT rotate with the device (a fixed bias),
> not a scale error. […] do not use it to compare amplitudes across attitudes

Naming it matters because the two look identical in the numbers and need
different responses: a scale error is a device constant you measure once, a bias
is an attitude-dependent quantity you must re-measure whenever the phone moves.

### What it costs to be wrong

If the offset is really a fixed bias and we treat it as a scale error, we apply
`k = 0.9182` where the correct amplitude scale is 1.0 — an **8.18 % amplitude
error**. That is the whole cost of the ambiguity, and it is bounded: the
plausibility gate confines `k` to [0.80, 1.20], so the error can never exceed
20 %, and in practice it cannot exceed the offset-to-gravity ratio.

Worth stating plainly: **8.18 % is smaller than the other uncertainties in the
chain** — the site floor is only known to about a factor of 1.2, and the
network's attenuation law carries far more than 8 % of model error. So the
ambiguity does not block the project. It has to be written down anyway, because
a number with the authority of having been measured must not be one we cannot
defend.

### The archive is single-attitude, and the protocol says so

The ten rest windows lie within **0.3°** of one attitude over 94.4 hours. The
phone never moved. So:

- the protocol **refuses** its own central claim on the real data, and
- confidence drops from MEDIUM to **LOW**.

This is the honest result, not a regression. A1's held-out proof (90 mg → 2–5 mg
across six windows) is a *same-attitude* proof, and remains valid as such; what
the archive cannot show is that the correction survives the phone being turned
over. The check that would have caught this silently is the one that produced
the 0.0° reading in the first place — see §9.

**The measurement that settles it costs one minute of a volunteer's time:**
rest 60 s, pick the phone up, put it down at a different angle, rest 60 s again.
The protocol then either earns the claim or names the bias. Until that is done
for a device, its gain is a **one-attitude** gain and `confidence` is capped at
`low`.

### The correction is static; the calibration is not

Found while verifying A1 independently, and not stated in
`docs/noise-characterisation.md`: **the residual a single static correction
leaves is not a floor, it is the drift of the offset since the fit.** Fit `k` on
one end of the archive and the residual at the other end is just how far the
offset moved in between. Splitting the archive into six contiguous chunks, fitting
on the first and applying it to the other five:

| chunk | raw offset | corrected | predicted by \|Δoffset\| |
|---|---|---|---|
| 0 (k fitted here) | 87.68 mg | 0.007 mg | — *(in-sample)* |
| 1 | 86.29 mg | 1.280 mg | 1.38 mg |
| 2 | 88.91 mg | 1.132 mg | 1.24 mg |
| 3 | 89.96 mg | 2.092 mg | 2.28 mg |
| 4 | 92.85 mg | 4.745 mg | 5.17 mg |
| 5 | 95.00 mg | 6.721 mg | 7.32 mg |

The prediction holds to better than 0.6 mg across all five held-out chunks. So
A1's "the residual wander is below the noise floor" is about the scatter *about
a trend* — the total drift over 94 h is ~9 mg peak-to-peak, and a `k` fitted at
one end leaves **6.7 mg at the other, which is above the 3.83 mg floor.**

That is not a refutation, it is the missing half of the sentence: **a static
correction is sufficient at any instant and does not stay sufficient.** The
protocol therefore measures its own expiry from the retained windows:

```
"expiry": {
  "drift_mg_per_day": 2.172,
  "recalibrate_after_days": 1.521
}
```

Independent estimate from the chunk offsets: 3.25 mg/day → 1.2 days. Two
methods, one conclusion — **re-calibrate about every day and a half**, or accept
a residual that grows past the floor. `recalibrate_after_days` is `null` when the
windows show no drift (a device that does not move must not be given a fabricated
expiry date) and when there are fewer than three windows (one point is not a
trend, and two give a line with no residual to check). **N25:** and each of those
absences is *stated*, not silent — the guard that skips the fit emits the same
`drift-span-too-short` caveat, naming the cause (a span under a day, or too few
windows to fit), because a two-window run is an ordinary outcome and a bare
omission of the expiry reads as a clean bill of health.

**And when the windows do not span a day** (`DRIFT_MIN_SPAN_DAYS = 1.0`), which is
the case a guided session is *always* in. The least-squares slope is
`(offset change) / (time change)`, so three rest windows inside one six-minute
sitting divide by a denominator ~1/240th of the intended one and then multiply the
answer back out by 240 when it is labelled per day. Found on a real A9 Pro,
2026-10-14: three windows in one sitting published `drift_mg_per_day:
-8624.017897811455` and `recalibrate_after_days: 0.000266684077549161` —
*"recalibrate 23 seconds after you calibrated"*. Two runs the same day published
an empty `expiry` instead, because their slope happened to land under the
0.05 mg/day significance gate, so the protocol disagreed with itself depending on
how long the operator sat there.

A per-day rate is a claim about an interval; it cannot be earned over a shorter
one. So below the floor the protocol publishes no rate and no expiry, and says so
in `caveats[]` rather than going quietly null (D6 moved this reason there: the
gain it just measured stands, so the record is `calibrated` and a `refused[]`
entry would contradict its own status):

> a mg/day drift rate was NOT measured: the 3 rest windows span 4.0 h, less than
> the 1 day that 'per day' needs. A slope fitted over minutes and reported per day
> is an extrapolation, not a measurement, so no expiry date is offered — a phone
> left in place overnight is what measures this, not a guided session

This costs the app its expiry field: **a six-minute session cannot measure a daily
drift rate, and after this change it says so instead of guessing.** Measuring it
is an archive job (the 2.172 mg/day above spans ~4 days), which is also why
`docs/node-app-plan.md` §"calibrate-once" reaches for a different answer.

Note the asymmetry with `check()`: that watches for a **sudden** change in
`|accel|` (1 % sustained for 30 s) and would take a month to notice 2.2 mg/day.
The two are complements, not duplicates — `check()` catches a phone that was
dropped, `recalibrate_after_days` catches one that is quietly aging.

---

## 5. The schema gap — reported, not patched

> **CLOSED the same day, on main.** `schemas/node-registry.schema.json` now
> validates the registry's envelope, and `$defs/calibrationRecord` in
> `schemas/node-frame.schema.json` replaces the bare boolean with the record
> this section asked for. The list below is kept as written because it is the
> finding's record. `Calibration.to_record()` is now a valid transcription
> target: `calibration.status: "refused"` and object absence carry what
> `calibrated: false` could not, and `--gap` prints the closure item by item.

What this protocol produces has nowhere to go in the current data model.
`schemas/` is not this module's to edit, so the gap is recorded in
`schema_gap()` and printed by `--gap`, and the next wave inherits the finding
instead of rediscovering it. Every claim was checked against the files:

1. **`config/nodes.json` has no schema of its own.** Its per-entry shape is
   defined as `$defs.nodeDescriptor` inside
   `schemas/node-frame.schema.json` (lines 233–261), and the file's own envelope
   — `_comment`, `_how_to_register`, `registry_version`, `nodes` — is validated
   by nothing at all. (A node *is* a legitimate `waveform` source under
   `source-descriptor.schema.json`, so a missing `kind` member is *not* the gap:
   the entry is.)
2. **`calibrated` is a bare boolean** (`net/src/types.ts:154`,
   `schemas/node-frame.schema.json:258`, whose description already reads "Set by
   a recorded offline calibration, never inferred" — the intent is right and the
   type is too small). A boolean cannot *be* the record: there is nowhere to put
   the gain, the floor, the date, the confidence, or who measured it. It asserts
   "calibrated" with no evidence attached, which is precisely the failure the
   honesty discipline exists to prevent. `config/nodes.json`'s own `_comment`
   agrees: "setting it is a calibration claim, not a config choice."
3. **No field for a per-device `accel_gain`** — the single number that removes
   the 89 mg phantom offset.
4. **No field for the attitude** at which a gain was measured, and therefore no
   way to record a gain that is valid at only one. The registry has `latitude`,
   `longitude` and `elevation_m` — the sensor's position on the planet — and
   nothing about its position in gravity.
5. **No field distinguishing a device property from a site property.** They
   expire for different reasons and one field cannot carry both.
6. **No way to record a refusal.** `calibrated: false` cannot distinguish "not
   measured yet" from "measured and found unusable" — different states with
   different next actions.
7. **No field for an expiry.** A calibration has a date (`measured_at` in this
   protocol's record, `registered_at_utc` in the registry) but no *duration*.
   The registry cannot say "this gain is good for another day and a half", so
   nothing can go stale visibly — which is the same failure as item 2, one level
   further out.

The record this protocol *would* write is `Calibration.to_record()`. It is
JSON-serialisable, it keeps `device` and `site` apart, and it carries `usable`
and `cannot_tell` as explicit fields so that a consumer reading only the JSON
cannot mistake a refused calibration for a good one.

---

## 6. When is a citizen phone's data worth using?

The answer this protocol supports, stated as narrowly as the evidence allows:

| the node's data is worth | when |
|---|---|
| **detecting** — "the ground moved here" | almost always. The detector band-passes 1–8 Hz, which removes *any* static offset whatever its origin. **Detection does not need this calibration at all.** |
| **reporting an amplitude** | when a gain was measured, at confidence ≥`low`, **at the attitude the phone will operate in** |
| **contributing to a magnitude** | only after a human records the calibration in `config/nodes.json`. A node's own claim is refused by `net/src/node.ts`, deliberately. |
| **nothing at all** | when the protocol returns `cannot_tell`. That is a valid outcome, and it is the right one for a phone that is carried around, or sits on a washing machine, or has a mis-scaled sensor. |

The last row is the one worth defending. A phone in a lift lobby produces no
usable calibration and this protocol says so in one run, cheaply, with a reason.
The alternative — a threshold that silently passes it — produces a node that
looks healthy and contributes noise.

---

## 7. Running it on a node

```bash
# over a live capture
python node/noise/calibrate.py --csv node/noise/data/live-probe.csv --windows

# over the archive, for a device that has already been running
python node/noise/calibrate.py --db /path/to/vrem-raw.db --node VREM-S --windows --gap
```

`--windows` prints the per-window table from §3 including the `tilt deg` column;
it is the first thing to look at when the verdict is not what was expected.
`--gap` prints the schema gap.

The recommended sequence for a new node, in order:

1. **Rest 60 s** somewhere quiet. One window, `low` confidence, gain measured.
2. **Pick the phone up and put it down at a noticeably different angle.** Rest
   60 s again. Repeat once more. Now there are ≥3 windows at ≥2 attitudes and
   the claim is either earned (`medium`) or the bias signature appears.
3. **Leave it where it will operate.** The floor measured in step 1 belongs to
   wherever the phone was then; if it moves, the floor is stale and the gain may
   be too.

Step 2 — **the two-attitude rest** — is the one measurement this report's wave
could not take for itself: the archive is single-attitude (all ten windows
within 0.3° of one attitude across 94.4 h), so the orientation-independence
claim stays capped at `low` until a human does this. **It has now been done** —
three guided runs on the first registered phone (2026-10-14, records in
`docs/node-app-calibration.md` §7) — and the protocol **refused all three**:
the variation scales with attitude separation (2.98% at 23°, 3.52% at 44°),
the fixed-bias signature. The procedure below stands for the next phone; for
this one, the archive's scale-error story is replaced by a measured ~17 mg
fixed bias. It costs about seven minutes, mostly waiting:

```bash
# phone stays powered and streaming; ONE capture, move the phone twice mid-way:
#   0:00  put it down flat, screen up, do not touch it
#   1:30  pick it up, put it down at a clearly different angle (propped ~45-90°,
#         or face down), do not touch it
#   3:00  a third attitude if convenient
#   4:30  hands off until the capture ends
python node/noise/capture.py --seconds 420 --out node/noise/data/two-attitude.csv
python node/noise/calibrate.py --csv node/noise/data/two-attitude.csv --windows
```

What to look for in the `--windows` table: ≥2 rest windows whose `tilt deg`
genuinely differ (tens of degrees, not 0.3). If the per-window gains agree,
orientation-independence is *earned* and the confidence cap lifts; if the
fixed-bias signature appears instead, the scale-error model is wrong for this
device and the record says so. Either outcome is a result — the refusal with a
reason is worth as much as the pass. The record then has somewhere to go:
`config/nodes.json`'s `calibration` object
(`schemas/node-frame.schema.json#/$defs/calibrationRecord`), transcribed by a
human — `attitude.reference_g` and `attitude.orientation_spread_deg` exist for
exactly this measurement.

A node that will never be moved — screwed to a shelf — can legitimately stop at
step 1 and carry `confidence: low` forever. That is an honest description of
what was measured, and it is what the archive's own node is doing.

---

## 8. What it refuses to say, and why

| refused | because |
|---|---|
| a magnitude | a single station cannot give one. `Detection.magnitude` returns `None` and `uncalibrated` is `True`; this module does not even carry the field. |
| the site floor as a device property | it is the building's, and it expires when the phone moves. Kept under `site`, separately. |
| a gain from a phone that never rested | there is nothing to measure. The refusal counts the short periods it saw. |
| a gain outside [0.80, 1.20] | that is a broken or mis-scaled sensor. The gain is **withheld** (`None`), not reported with a caveat, because a wrong number downstream is worse than no number. |
| a gain from windows that disagree by >1% | the device was not demonstrably still, so it is not a constant. |
| a gyro conclusion from an ambiguous gyro | the measured device sits at 19% quiet — in neither state. A bare 51% majority is deliberately *not* enough to call it quiet. |
| orientation-independence from one attitude | the claim that makes the gain survive being picked up. Refused unless a second attitude was actually seen. |
| a "calibrated" verdict for the network | that is a human act recorded in `config/nodes.json`. This module produces the evidence; it cannot perform the act. |

---

## 9. Two bugs the tests caught, kept as a design record

Both are the kind that ship silently, and both were found by asserting the
*absence* of a refusal where the claim was genuinely earned.

1. **The orientation check could never fire.** `orientation_spread_deg()`
   normalised the mean resultant vector before taking `acos`, so the argument was
   always 1.0 and the answer always 0.0° — including for three deliberately
   different attitudes. The refusal it guards was therefore unconditional, and
   the real archive would have been refused whether or not it deserved it. The
   test that caught it asserts that the refusal does **not** appear when three
   attitudes genuinely differ; a test that only asserted "the refusal appears
   when I expect it" would have passed.
2. **The single-attitude cap raised a verdict instead of capping it.** The
   ladder assigned `confidence = "low"` directly when all windows shared an
   attitude, which overwrote the `"none"` that a 7.45% spread had already
   produced. A device whose windows disagreed by 7% was reported at `low`
   confidence. The fix computes the ladder first and applies the cap as a
   `min`.

The pattern is the same in both: the failure was in the *refusal* logic, which is
the half of the protocol that is easiest to get wrong and hardest to notice,
because a protocol that refuses too much looks conservative rather than broken.

---

## 10. Method, provenance and limits

**Method.** `accel_gain = G0 / mean(|accel|)` over rest windows. Rest is the
band-passed 1–8 Hz envelope below a 7.66 mg gate. Windows are pooled as a true
RMS where a length-weighted average is meant, and as a plain mean where the
window means are the quantity of interest. `site_floor_mg` is the **in-band**
envelope RMS — the same quantity `detect.py`'s gate compares against — and the
record says so, because it is not A1's 3.83 mg broadband figure.

**Provenance.** Every measured constant traces to
`docs/noise-characterisation.md`: the 89 mg offset (§1), the gyro's bimodality
(§3), the floor (§5). The `provenance` block in the record carries the band, the
gate, the minimum rest, the sample count and the orientation claim *with the
condition that earns it*.

**Limits, stated rather than implied.**

- **One device, one model, one site.** Every number here describes one phone in
  one building. The protocol is general; the constants are not.
- **One attitude — resolved for the registered phone, by refusal.** The archive
  cannot separate a scale error from a fixed bias (§4); the consequence for the
  archive phone is bounded at 8.18% of amplitude. The two-attitude rest HAS now
  been run on the first registered phone (three sessions, 2026-10-14): the
  protocol refused all three with the fixed-bias signature (~17 mg bias that
  does not rotate with the device — `docs/node-app-calibration.md` §7). For
  that phone the scalar-gain amplitude claim is off the table; detection is
  untouched.
- **The expiry is measured on one device, over four days.** 2.17 mg/day → 1.5
  days is this phone's rate, not a law. The *protocol* measures whatever rate it
  finds, over whatever span it is given — and refuses to publish one at all when
  that span is under a day (§4). The *number* should not be copied to another
  device.
- **The expiry assumes the offset is the only thing drifting.** If the phone is
  moved, the attitude changes, and the attitude is not in the drift model — so
  `recalibrate_after_days` is a bound on aging, not on relocation.
- **The site floor is not separable from the sensor's own noise** with one
  sensor, exactly as A1 reported. This protocol reports the total and does not
  attribute it.
- **`clock_offset_s` is always `None`.** The field exists because the protocol
  should measure it, and `capture.py`'s sidecar already records a device-clock
  offset (−2.13 s on the live probe). Reading it is not implemented, and an
  unimplemented field is better left visibly empty than quietly populated with
  something else.
- **`gyro_state` is a state, not a threshold.** It is reported so a future
  consumer can decide; nothing in this project currently uses it, because A1
  measured that it cannot discriminate here.
