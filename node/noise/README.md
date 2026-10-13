# `node/noise` — what a phone can actually measure

One consumer phone, sitting in a building in Caracas, as a seismic sensor. This
directory is the whole of the answer: what it measures, what it cannot, and the
floor below which its data is not evidence.

Everything here is derived from the archive and from live captures — **nothing
in this directory is an estimate, and every number that is not measured says so
in the record it travels in.**

---

## The two tiers, and why the split is not negotiable

| tier | runs where | may import | files |
|---|---|---|---|
| **runtime** | on the volunteer's node | **Python 3.9+ stdlib only, no pip** | `detect.py`, `calibrate.py` |
| **offline** | on a machine with the archive | numpy / scipy / obspy | `capture.py`, `characterise.py`, `make_dataset.py` |
| **tests** | anywhere | stdlib only | `test_detect.py`, `test_calibrate.py`, `fixtures/synthetic.py` |

> **A personal server should not need pip to serve a page.**

That is the whole reason for the split. `detect.py` and `calibrate.py` are the
two files that ship to a node, so they are written longhand — every biquad, every
envelope, every STA/LTA window — and both are O(1) per sample with bounded
memory, because a node daemon runs for months.

`test_calibrate.py` asserts this rather than trusting it: it checks that `numpy`
is not in `sys.modules` after importing the module, and that `calibrate.py`
contains no file-writing call at all.

---

## The pipeline

```
capture.py ──> raw_frames ──> characterise.py ──> the numbers
    │                              │
    │                              └──> make_dataset.py ──> data/ (the committed sample)
    │
    └──> live-probe.csv ──> calibrate.py ──> a gain, a floor, and a confidence

detect.py ──> "the ground moved"          (runtime, independent of the gain)
calibrate.py ──> "how hard did it shake"  (runtime, needs the gain)
```

| script | what it does | run it with |
|---|---|---|
| `capture.py` | live RFC6455 capture, stdlib, with an advisory lock and a provenance sidecar | `python node/noise/capture.py --seconds 600 --out node/noise/data/live-probe.csv` |
| `characterise.py` | the offline source of every published number | `python node/noise/characterise.py --db <archive.db>` |
| `make_dataset.py` | rule-based window selection into the small committed sample | `python node/noise/make_dataset.py --db <archive.db> --out node/noise/data` |
| `detect.py` | band-pass → envelope → time-based STA/LTA → gate → decision | `python node/noise/detect.py --db <archive.db> --hours 4` |
| `calibrate.py` | self-characterisation: gain, gyro state, site floor, confidence, expiry | `python node/noise/calibrate.py --csv node/noise/data/live-probe.csv --windows` |
| `verify_claims.py` | recomputes every published number with numpy/scipy, importing none of the above | `python node/noise/verify_claims.py --db <archive snapshot>` |

---

## The three findings, and the three documents

| document | the finding |
|---|---|
| [`docs/noise-characterisation.md`](../../docs/noise-characterisation.md) | the 90 mg phantom offset is an **uncalibrated accelerometer gain**, not a filter artefact — and it is **static**, so a fixed high-pass removes it and no adaptive baseline is needed |
| [`docs/detection-design.md`](../../docs/detection-design.md) | **4 detections in 94.42 h = 0.042/hour** on real data; the site floor is **3.83 mg**; the nearest real event in the archive (M5.1 at 808 km) would arrive at **0.082 mg — 47× below the floor** |
| [`docs/device-calibration.md`](../../docs/device-calibration.md) | the gain reproduces A1's independent derivation to **0.16%**; the archive is **single-attitude (0.3°)** so the protocol refuses its own orientation claim and caps confidence at `low` |

Two consequences worth carrying forward, because they shape everything else:

> **Detection does not need the gain calibration. Amplitude does.**

The band-pass removes the offset whatever its size, so an uncalibrated phone
still detects. That is why `detect.py` has no dependency on `calibrate.py`, and
why the two can be verified separately.

> **A documented floor beats a confident wrong answer.**

The floor is published as a number — 3.83 mg broadband, 3.30 mg in-band — rather
than left implicit, because a node that cannot say "I cannot tell" cheaply will
say something confident instead.

---

## Running the tests

```bash
python node/noise/test_detect.py       # 35 assertions
python node/noise/test_calibrate.py    # 99 assertions
python node/noise/fixtures/synthetic.py   # generator self-check: exact RMS and peak
```

Both suites are stdlib-only and seeded, so a failure is reproducible from the
seed alone. They run against the committed sample in `data/` when it is present
and skip cleanly when it is not — that is a documented no-op, not a pass by
default.

Both also assert things that are *supposed* to be absent: that no magnitude is
invented, that the gyro gate is off by default, that the coherence gate does not
silently report a single-axis event as coherent, and that the orientation claim
is **not** refused when the attitudes genuinely differ. That last one caught a
bug in which the check could never have fired at all — see
`docs/device-calibration.md` §9.

### The claims are verified independently too

```bash
python node/noise/verify_claims.py --db <archive snapshot>    # 46 assertions
```

**Offline tier** — needs numpy/scipy, so it is deliberately outside
`run_all.py` and `tool/verify.sh`. It imports nothing from this directory and
recomputes every load-bearing number from the raw archive with scipy, so a claim
that only holds because of a bug in the module under test cannot survive it. It
reproduces the +8.98 % gain error, the 90 mg offset, the floor table, the gyro's
bimodality, A1's whole magnitude table, A2's detections and false-alarm rate, and
A3's single-attitude finding.

It is also where two of this directory's corrections came from: the residual a
static correction leaves is the **drift since the fit** (now a field in the
record), and A1's 3.83 mg floor is an **0–10 Hz** number carrying a 0.5–10 Hz
label. A green suite here is not evidence that the numbers in the documents are
right — that is what this script is for.

---

## What is not here, and will not be guessed

- **No magnitude.** `Detection.magnitude` returns `None`, `uncalibrated` is
  `True`, and `calibrate.py` does not even carry the field. A single station
  cannot give a magnitude, and a node's own claim to be calibrated is refused by
  `net/src/node.ts` on purpose.
- **No earthquake in the archive.** The committed sample can constrain false
  alarms; it cannot constrain detection. `docs/detection-design.md` §4 documents
  the resulting flat ablation rather than dropping it.
- **No second attitude.** The phone never moved, so whether the gain survives
  re-orientation is untested. The measurement that settles it is 60 s of rest,
  pick the phone up, 60 s of rest again.
- **No `clock_offset_s`.** The field exists and is always `None`; reading
  `capture.py`'s recorded offset into it is not implemented. An unimplemented
  field is better left visibly empty than quietly filled with something else.

---

## The archive is not in this repository

It is 1.3 GB. `node/noise/data/` holds the small, documented subset that is, and
its own README states exactly how each file was produced, what the decimation
destroyed, and which columns mean what. Read it before using those files —
`gx..gz` is the **gyroscope**, and gravity is `grx..grz`.
