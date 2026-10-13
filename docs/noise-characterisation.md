# Noise characterisation — what a still phone actually measures

**A1 deliverable.** Source of every number here: `node/noise/characterise.py`,
run against the archive. Reproduce with:

```
python node/noise/characterise.py --db <archive.db> --json report.json
```

---

## 1. The headline: the phantom offset is a gain error, not a filter artefact

The brief framed the problem as Android's gravity estimate lagging, leaving a
constant `+0.978 m/s²` on a motionless phone. Half of that is right, and the
half that is wrong changes the fix.

A phone at rest must satisfy `|accelerometer| == G0` **at any orientation** —
tilt redistributes the vector between axes but cannot change its length. So the
two magnitudes are separately checkable, and over 5.92 M samples they disagree
in a way that has only one explanation:

| quantity | mean | error vs `G0 = 9.80665` |
|---|---|---|
| `\|accelerometer\|` | **10.68746 m/s²** | **+8.982 %** |
| `\|gravity\|` (device's own) | **9.80665 m/s²** | **+0.000 %** |

The device's gravity vector is *perfect* to five decimal places. The
accelerometer reads **9 % high**. Android normalises the gravity sensor to true
1 g; the raw accelerometer is uncalibrated. The phantom offset is simply
`accel − gravity` on an accelerometer whose scale is wrong:

```
0.0898 g  ×  9.80665  =  0.881 m/s²   ← matches the measured lz mean of +0.8801
```

**It is a device calibration fault, not a filter artefact.** The brief's live
sample (`+0.978 m/s²`, 0.0998 g) and my live probe (`+0.942 m/s²`, +9.62 %)
both sit above the archive mean (`+8.98 %`) — the gain is not perfectly
constant, which matters for the fix (§2).

### Held-out proof that one static number fixes most of it

Fitting a gain on the same rows you test it against proves nothing — the
residual is zero by construction. So the gain was fitted on **one** quiet
window (`k = 0.916816`) and applied to windows it never saw:

| window | kind | raw offset | after correction | improvement |
|---|---|---|---|---|
| 2026-10-13 05:01 | quiet | 93.36 mg | **2.41 mg** | 39× |
| 2026-10-13 02:53 | quiet | 92.90 mg | **1.99 mg** | 47× |
| 2026-10-13 11:23 | quiet | 94.48 mg | **3.44 mg** | 27× |
| 2026-10-13 04:45 | quiet | 93.26 mg | **2.32 mg** | 40× |
| 2026-10-10 14:41 | loud | 86.22 mg | **4.04 mg** | 21× |
| 2026-10-10 19:26 | loud | 85.11 mg | **5.16 mg** | 17× |

A single scalar calibration removes ~95 % of a 90 mg phantom and leaves
**2–5 mg** — the same order as the site's own noise floor (§5). That is the
answer to "does the baseline wander, because a wandering baseline changes what
the filter has to do": **it wanders, but by less than the noise, so a static
correction is sufficient.**

---

## 2. The DC offset per axis, and how it drifts

The legacy work assumed a constant `~0.093 g` on z. It is neither constant nor
exactly that value.

| axis | mean | wanders (peak-to-peak) | trend | scatter about the trend |
|---|---|---|---|---|
| `lx` | −0.0321 m/s² | 4.36 mg | −0.00039 g/day | 0.52 mg |
| `ly` | −0.0080 m/s² | 5.82 mg | −0.00014 g/day | 0.16 mg |
| **`lz`** | **+0.8801 m/s²** | **11.70 mg** | **+0.00246 g/day** | **1.39 mg** |

Read against the three numbers in circulation — `0.0897 g` (archive mean),
`0.092 g` (legacy docstring), `0.0998 g` (brief's live sample) — **all three
are correct measurements taken at different times.** The offset genuinely
moves, mostly on z, by ~12 mg peak-to-peak over 3.9 days, and there is a real
residual wander of 1.4 mg on z that a straight line does not capture.

Why this matters, and why it is smaller than it sounds: 1.4 mg is **below the
site's own noise floor** (4.7 mg, §5). A static per-device correction is
therefore not a compromise — an adaptive baseline is chasing a signal the
device cannot even resolve.

> **Note on units.** The per-axis trend is in g/day and the wander in mg,
> because those are the units the alerting thresholds are written in. The
> earlier revision of `characterise.py` reported a trend 60× too large from an
> epoch-minutes/epoch-seconds mix-up; the axis label in the code now says
> `epoch MINUTES` in capitals for that reason.

---

## 3. The gyroscope cannot be used as a handling discriminator here

`probe_handling.py` set `MOTION_GYRO = 0.8 °/s`, reasoning that a building does
not rotate the sensor but a hand does. The physics is sound. **The number is
not, on this device.**

On the quietest window — phone untouched, nothing happening:

| threshold | fraction of samples above it |
|---|---|
| 0.8 °/s | **78.8 %** |
| 2.0 °/s | 62.3 % |
| 5.0 °/s | 25.3 % |
| 10.0 °/s | 0.9 % |

Over the whole archive, **91.3 %** of quiet seconds have a gyro RMS above
0.8 °/s. The threshold does not measure handling; it measures the sensor.

The reason is visible in the distribution, which is **bimodal**:

- a **quiet state** at 0.287 °/s (p05),
- a **loud state** at 3.832 °/s (p25) — **13.4× higher**.

`0.8 °/s` sits in the gap, which is why it passed a short probe: the probe
happened to run in the quiet state. Any threshold in the gap is unstable by
construction. On this device the gyro is only a discriminator while it is in
the quiet state, and nothing in the data announces which state it is in.

Worse, the gyro does not even separate the events you would want it to. Taking
the loudest 0.5 % of seconds by linear-acceleration RMS versus the quietest
50 %:

| | quiet seconds | loudest seconds | ratio |
|---|---|---|---|
| median gyro RMS | 4.28 °/s | 4.55 °/s | **1.06×** |

**Recommendation: do not gate alerting on the gyroscope.** Use duration and
multi-axis coherence instead (A2's brief). If a gyro gate is wanted anyway, the
only defensible form is *relative* — flag handling when the gyro RMS exceeds
its own recent quiet baseline by a large factor — and it must fail open, not
closed, because a false "handling" verdict silently discards a real event.

---

## 4. Where the floor lives

Quietest 10 minutes, 301 s gap-free, Hann-windowed periodogram, per-band RMS
via Parseval (the method `probe_band.py` got right, with an FFT instead of its
O(N²) DFT):

| band | `lx` | `ly` | `lz` |
|---|---|---|---|
| 0–0.5 Hz | 0.00755 | 0.00883 | 0.00473 |
| 0.5–2 Hz | 0.00978 | 0.01269 | 0.00843 |
| **2–5 Hz** | **0.01298** | **0.01643** | **0.01131** |
| 5–8 Hz | 0.01009 | 0.01226 | 0.00948 |
| 8–10 Hz | 0.00751 | 0.00862 | 0.00673 |
| dominant | 0.279 Hz | 0.385 Hz | 0.826 Hz |

*(m/s². Values are the unit convention `probe_band.py` used, so the two are
directly comparable.)*

The floor is **broadband between 0.5 and 10 Hz**, peaking in 2–5 Hz, not
concentrated in one line. Summing the seismic band:

- per axis: `lx` 2.10 mg, `ly` 2.61 mg, `lz` 1.86 mg
- **3-axis vector, 0.5–10 Hz: 3.83 mg RMS**

---

## 5. The floor, published

This is the number that matters, and it is not flattering.

| statistic | value |
|---|---|
| quietest window, 3-axis, 0.5–10 Hz | **3.83 mg RMS** |
| median second over the whole archive | **4.67 mg RMS** |
| p5 / p99 / p99.9 second | 3.90 / 6.13 / 6.79 mg |

**Independently verified, and one label corrected.** Reproducing the 301 s
gap-free stretch with a Hann periodogram gives per-axis 2.091 / 2.536 / 1.902 mg
against the 2.10 / 2.61 / 1.86 mg in §4 — a **3-axis vector of 3.80 mg against
the 3.83 mg published, a 0.9 % agreement.** The number is right. The band label
is slightly off: summing §4's own table over 0.5–10 Hz gives 3.64 mg and over
0–10 Hz gives 3.80 mg, so the 3.83 mg figure is an **0–10 Hz** number rather than
the 0.5–10 Hz the tables label it. The difference is 5 % and it is inside the
model error, but the floor is the most-cited number in this wave and it should
carry the band it was actually measured over.

Worth recording *why* the first reproduction attempt read 20 % high (4.56 mg):
`data/quiet-20hz-10min.csv.gz` is not uniformly sampled — 8,093 distinct `dt`
values and 2 gaps > 0.15 s — so a naive FFT of the whole file is contaminated and
the stream must be resampled onto a uniform grid first. `data/README.md` now says
so.

The median second is 22 % worse than the quietest window, and the archive is
87 % covered — so the honest operating figure is **≈4.7 mg RMS**, not 3.8.

Converting to magnitude via the repository's own attenuation relation
(`pga = 1.657 · e^(1.533 M) · R^−1.607` gal, `physics/shaking.ts`):

> **This table is `model`, not `measured`.** It inherits the attenuation law's
> own error, it assumes a point source, and it compares an RMS floor against a
> peak ground acceleration. Treat the magnitudes as ±0.5, and treat A2's
> measured detection-rate curve as the authority.

| distance | magnitude that reaches the floor | magnitude for a 3× margin |
|---|---|---|
| 10 km | M 2.95 | M 3.66 |
| 25 km | M 3.91 | M 4.63 |
| 50 km | M 4.63 | M 5.35 |
| 100 km | M 5.36 | M 6.08 |
| 200 km | M 6.09 | M 6.80 |

**A consumer phone on the 11th floor of a residential building in Caracas
cannot detect anything smaller than roughly M4.5 at 50 km, or M6 at 200 km.**
That is the floor. It is not a number to be improved by tuning; it is what this
building's noise allows.

### The floor is not hypothetical — it is measured against a real event

The archive window (3.93 days) contains **33 real events and no nearby one**.
The nearest was **M5.1 northern Colombia, 808 km**, depth 186 km:

```
hypocentral 829 km  ->  expected site PGA 0.0805 gal = 0.082 mg
floor (quietest window)                             = 3.83  mg
                                        ratio        = 47× BELOW the floor
```

The node could not have seen it, and did not. **The archive contains no real
earthquake signal at all.** Every large excursion in it is handling or building
noise. This is the single most important limitation of this document: the
archive can constrain the *false-alarm* rate, and it cannot constrain the
*detection* rate, because it contains nothing to detect.

---

## 6. How much is the device, and how much is the building?

Partly separable, and the separation is instructive.

**The device, unambiguously:**

- the **+8.98 % accelerometer gain error** — 90 mg of phantom offset. A building
  cannot change `|accel|`.
- the **gyroscope's 0.29–4.19 °/s noise** — a building does not rotate the
  sensor. All of it is the device.
- the **per-axis offsets** on `lx`/`ly` (32 mg, 8 mg) — also gain, redistributed
  by the phone's tilt.

**The building and its contents:** everything left in the linear channel once
the gain is removed — the 2–5 mg residual in §1, and the 0.5–10 Hz broadband
energy in §4. Elevators, pumps, traffic on the street below, neighbours, the
ThinkCentre the phone is charging from, its own fan.

**What cannot be separated with one sensor:** how much of that residual is the
building and how much is the accelerometer's own broadband noise. Typical MEMS
noise density puts the sensor's own contribution at roughly 0.3–1 mg over this
bandwidth, which would leave ~3 mg to the building — but that is an inference
from a datasheet class, not a measurement of this device, and it is labelled
`model` accordingly.

**The method that would settle it** (not done here, and the honest next step):
correlate this site against a reference station. `AM.R1818` is ~8.3 km from
Caracas and `slagg` already speaks SeedLink, so a coherence estimate between
the two in the 0.5–10 Hz band would split co-seismic ground motion from local
building response. Co-locating a second phone of a different model would do the
same thing more cheaply and would also expose the shared component.

---

## 7. What this changes

1. **Correct the gain before anything else.** A per-device scalar calibration
   (`k = G0 / |accel|` at rest) removes ~95 % of the phantom offset for the cost
   of one division. It is a one-time measurement per device and it is exactly
   the kind of thing A3's self-characterisation protocol should produce. A
   static correction is sufficient: the residual wander (1.4 mg) is below the
   noise floor (4.7 mg).

2. **Keep `ShakeFilter`.** Its freeze/adapt/recovery machinery is aimed at a
   *wandering* baseline, and this offset barely wanders — but the machinery
   also protects against the failure it was actually written for (a burst during
   warmup poisoning the baseline: measured at 0.73 g of permanent phantom
   shaking). The gain correction goes *in front of* it, it does not replace it.

3. **Do not gate on the gyroscope.** See §3.

4. **Design for a 4.7 mg floor, and say so.** Any threshold below ~3 mg will
   fire on a still phone; A2 must publish false alarms per hour at whatever
   threshold it picks, and must not reach the answer by raising the threshold.

5. **The honesty rule applies to this document.** The gain table is `measured`;
   the magnitude table is `model`; the device-versus-building split is
   `measured` for the device and `model` for the building. They are not
   presented as the same kind of number.

---

## 8. Method, provenance and limits

- **Archive**: `D:\dev\vrem-monitor\data\vrem-raw.db`, 5,924,572 rows,
  2026-10-09 23:50:05 → 2026-10-13 22:15:24 UTC, 3.934 days, **17.429 Hz
  effective** (not 20 Hz), 87.3 % of minutes have data. Table
  `raw_frames(id, t, device_ts, ax..az, lx..lz, gx..gz, extra)`.
- **`gx..gz` is the gyroscope** and there is **no gravity column** — gravity is
  `accel − linear`. An earlier capture script in this worktree wrote gravity as
  `gx..gz`; that is fixed and the reason is recorded in `capture.py`.
- **Reading a live archive**: the writer holds the WAL, so `mode=ro` fails on
  Windows and only `mode=ro&immutable=1` opens. That skips locking *and* the
  uncheckpointed WAL, and the row count moved between two reads while a
  checkpoint was in flight. The published numbers are from a **snapshot copy**
  (`cp` of the db + wal) opened normally, verified with `PRAGMA quick_check`.
  Re-derive with a snapshot, not with `--immutable`, if you need the tail.
- **Live probe**: `capture.py --seconds 60` → 1202 frames, 20.021 Hz, 0
  malformed, device clock **−2.13 s** behind wall clock. Confirms the archive's
  rate and the gain error independently of it.
- **Not measured here**: anything below 0.1 Hz (the resampling and windowing
  start there), the sub-0.5 Hz tilt/noise, and any real earthquake — see §5.
