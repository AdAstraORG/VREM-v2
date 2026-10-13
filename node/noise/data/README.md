# `node/noise/data` — the committed sample

The archive is **1.3 GB and is not in this repository**. These files are the
small, documented subset that is, so that the numbers in
`docs/noise-characterisation.md` can be checked without it and so tests have
real data to run against.

Regenerate (offline tier, needs numpy):

```
python node/noise/make_dataset.py --db <archive.db> --out node/noise/data
```

**The windows are chosen by a rule, not by hand.** Quietest and loudest are
ranked by per-minute scatter on `lz`, the same rule `characterise.py` uses. Run
it against a different archive and it will pick that archive's windows.

## Files

| file | rows | rate | window (UTC) |
|---|---|---|---|
| `quiet-20hz-10min.csv.gz` | 12,000 | full | 2026-10-12 11:22 → 11:32 |
| `handling-20hz-10min.csv.gz` | 12,000 | full | 2026-10-10 14:45 → 14:55 |
| `quiet-1hz.csv.gz` | 59,644 | 1 Hz | 2026-10-11 23:22 → 2026-10-12 15:56 |
| `live-probe.csv` + `.meta.json` | 1,202 | full | 2026-10-13 22:25 → 22:26 |

## Columns

```
t, device_ts, ax, ay, az, lx, ly, lz, gx, gy, gz, grx, gry, grz
```

- `t` — ingest wall clock, unix seconds. `device_ts` — the phone's clock, unix ms.
- `ax..az` accelerometer (m/s²), `lx..lz` linear_acceleration (m/s²)
- **`gx..gz` gyroscope (rad/s)** — same meaning as `raw_frames` in the archive
- **`grx..grz` gravity (m/s²)** — named apart on purpose

`g` means the gyroscope and `gr` means gravity. An earlier revision of
`capture.py` used `gx..gz` for gravity and `wx..wz` for the gyroscope, which
collided with the archive's naming for two different physical quantities. That
is why both are spelled out here and in the script.

The gzipped files carry a `#` comment line naming the window and the exact
operation that produced them, then the header.

## The full-rate files are NOT uniformly sampled

`t` is the ingest wall clock and it **jitters**: `quiet-20hz-10min.csv.gz` has
8,093 distinct `dt` values across its 11,999 intervals, ranging from 0.000156 s
to 0.683 s, and **2 gaps longer than 0.15 s**. "20 Hz" is nominal; the effective
rate over the archive is 17.4 Hz.

This matters for anything spectral. A naive FFT of the whole file is
contaminated by the jitter and the gaps and reads the floor **~20 % high**
(4.56 mg against the 3.83 mg in `docs/noise-characterisation.md` §5). Resample
onto a uniform grid first — and note that the longest **gap-free** stretch of
this file is **301.4 s**, which is exactly the "301 s gap-free" window §4 of that
document says it used. That is the window to analyse.

## Decimation is lossy, and this is what is lost

`quiet-1hz.csv.gz` is averaged into 1 s buckets — a **boxcar low-pass** with its
first null at 1 Hz and roughly −4 dB at 0.44 Hz. **Do not use it for spectral
work**; use `quiet-20hz-10min.csv.gz`, which is unfiltered.

`quiet-1hz.csv.gz` is named for its rate, not its duration. The 24 h window it
was taken from contains 16.5 h of data, because the archive is 87 % covered.

## What is *not* here

No real earthquake. The archive window's nearest real event was M5.1 at 808 km,
expected to arrive at **0.082 mg** against a **3.83 mg** floor — 47× below it.
Every large excursion in `handling-20hz-10min.csv.gz` is handling or building
noise. The committed sample can constrain false alarms; it cannot constrain
detection.
