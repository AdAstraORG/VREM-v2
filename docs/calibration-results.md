# Calibration results — the `calibrated: false` era ends, with receipts

**Status:** executed 2026-10-13, per `calibration-plan.md`. The fit ran, the
independent audit ran, and the verdict is **`calibrated: "true"`** — winner
`si-midorikawa-adjustment` — **APPROBADO con reservas explícitas**. Nothing in
`physics/` has been touched yet; the concrete payoff is proposed, not applied,
in `../calibration/corpus-proposal.md`. Every number below is reproducible from
the repo: `python calibration/fit_model.py` and
`python calibration/review_independent_check.py`.

---

## 1. What was fitted, and on what

**The observable.** PGV = max|v| on the vertical channel (BHZ), in a fixed
window from origin −30 s to origin +180 s
(`calibration/build_dataset.py:79-80`). The window is a *convention, not a
standard*: strong-motion PGV is normally band-limited and instrument-corrected;
ours is a self-consistent measure of broadband vertical velocity — good enough
to calibrate one model against itself, and labelled as such in every caveat.

**Counts → m/s.** Each count series is divided by the instrument sensitivity
(counts per m/s) of the epoch valid at event time, taken from the
pre-generated `calibration/data/stations.json` (source: EarthScope FDSN
station service, level=response; raw XML kept at
`calibration/data/stations_raw.xml`). **StationXML was NOT parsed inside the
download script** — the gain table was fetched and reduced once, beforehand;
`build_dataset.py` only looks epochs up (`build_dataset.py:173-207`). Epochs
actually used:

| Station | Epoch | Sensor | Sensitivity (counts per m/s) |
|---|---|---|---|
| IU.SDV (Santo Domingo, Mérida Andes, 8.884 N, −70.634) | 2015-01-29 → 2020-08-05 | STS-1VBB w/E300 | 5.5956e9 |
| IU.SDV | 2020-08-05 → open | STS-2 High-gain | 3.2628e10 |
| CU.GRGR (Grenville, Grenada) | 2014-07-06 → 2018-07-06 | Velocity Sensor | 2.4478e9 |
| CU.GRGR | 2018-07-06 → 2024-02-15 | Velocity Sensor | 1.9848e9 |

**Processing.** miniSEED decoded with **obspy 1.5.1 on Python 3.14.0**
(verified in this session: `import obspy` → `1.5.1`), demean only — no
instrument-response deconvolution, no filtering (`build_dataset.py:274-289`).
Download via EarthScope `fdsnws/dataselect` with stdlib `urllib`
(`service.earthscope.org`; the old `service.iris.edu` host 301-redirects
there and urllib follows it), 1.2 s politeness gap between requests, retries
on 429/5xx, and a location-code `10` fallback for off-nominal eras
(`build_dataset.py:76, 84-86, 342-343`).

**PGA, with an honest label.** `pairs.csv` also carries `pga_ms2_approx`:
max|dv/dt| by numerical differentiation of the velocity trace
(`build_dataset.py:286`). That is an **approximation** — no response
deconvolution stands behind it — and it is marked `pga_ms2_approx` everywhere
it appears. **It was not used in the fit.** The calibration is PGV-only.

**The dataset.** 18 pairs = 9 events × 2 stations, no gaps. From the 17-event
working catalog (`calibration/data/catalog.csv`, M 5.5–7.5, 2001–2026), the 9
events below yielded usable waveforms at both stations (8400 samples = 210 s
at 40 Hz each; one window, us10007ggp at IU.SDV, came back half-length at
4200 samples and was kept — well above the 10-sample floor):

| Event | Date | M | Depth km | Place | Role |
|---|---|---|---|---|---|
| us6000t7zp | 2026-06-24 | 7.5 | 10 | 20 km W of Catia La Mar | train |
| **us1000gez7** | **2018-08-21** | **7.3** | **146.8** | **40 km ENE of Carúpano** | **HOLDOUT** |
| us6000t7zc | 2026-06-24 | 7.2 | 10 | 20 km E of San Felipe | train |
| us6000rcqw | 2025-09-25 | 6.3 | 14 | Mene Grande | train |
| us6000rcnw | 2025-09-24 | 6.2 | 9 | Mene Grande | train |
| us7000mu1p | 2024-06-23 | 6.0 | 77 | 20 km NE of Yaguaraparo | train |
| us10007ggp | 2016-12-06 | 5.9 | 31.8 | SW of Scarborough (TT) | train |
| us1000gfc8 | 2018-08-22 | 5.8 | 108 | 35 km E of Carúpano | train |
| us2000bivm | 2017-11-05 | 5.5 | 47.2 | SE of Saint David's (Grenada) | train |

R_hypo spans 87–1093 km. Distances are epicentral (haversine) with
hypocentral correction √(epi² + depth²) (`build_dataset.py:349-350`).

## 2. The protocol — declared before fitting, applied mechanically

Both candidate forms and the verdict bar were fixed **before** the fit ran
(`calibration/fit_model.py:20-42` docstring; constants at `fit_model.py:60-76`):

- The 2018 anchor **us1000gez7 is reserved**: it takes no part in either fit.
- **Form A `wu-refit`**: `log10 PGV[m/s] = a + b·M − c·log10(R_hypo)`, OLS.
- **Form B `si-midorikawa-adjustment`**: the operational Si & Midorikawa (1999)
  JMA-EEW chain **frozen** (0.58·M + 0.0038·D − 1.29 − log10(X + 0.0028·10^0.5M)
  − 0.002·X; Utsu half-length; site ×1.31) with exactly **one** fitted
  multiplicative factor k in log10.
- **Verdict**: < 12 training pairs → `false`; winner holdout |resid| ≤ 0.60 dex
  at *every* holdout station **and** holdout RMS ≤ 2× its train RMS → `true`;
  ≤ 1.00 dex → `partial`; else `false`. Winner = lower holdout RMS, ties on
  train RMS (`fit_model.py:35-40, 73-76`; `fit_results.json:18-24`).

## 3. Results

| | wu-refit | si-midorikawa-adjustment (raw, k=0) | si-midorikawa-adjustment (calibrated) |
|---|---|---|---|
| fitted params | a=−1.293992, b=0.489019, c=1.992553 | — | **k = −0.336563 dex → factor ×0.46072** |
| train RMS (16 pairs) | 0.362 dex | 0.589 dex | 0.483 dex |
| holdout RMS (2 pairs) | 0.819 dex | 0.370 dex | **0.406 dex** |

**Winner: `si-midorikawa-adjustment`** (0.406 < 0.819). And the choice is not
an artefact of k: the frozen chain **without any fitted factor still beats the
refit** out of sample (0.370 vs 0.819 dex). Venezuela looks like the region the
Si-Midorikawa chain was built for, shifted by one regional factor — not like a
place needing a new attenuation law.

**Holdout 2018 Carúpano (M 7.3, depth 146.8 km), station by station:**

| Station | R_hypo km | PGV obs (m/s) | SM cal pred (m/s) | resid (dex) | factor | wu-refit resid (dex) → factor |
|---|---|---|---|---|---|---|
| CU.GRGR | 250.8 | 2.192e-2 | 3.014e-2 | −0.138 | ×0.73 over | +0.846 → ×7.0 under |
| IU.SDV | 885.0 | 1.567e-3 | 4.347e-4 | **+0.557** | **×3.6 under** | +0.791 → ×6.2 under |

The worst calibrated error on reserved data is a **×3.6** under-prediction at
the far station; the refit's worst is ×7.0. The k factor helps the close
station and costs at the far one — a station term we deliberately did not fit
(one factor, two stations; `fit_results.json:105`).

## 4. The independent audit — what it checked, what it found

`calibration/review_independent_check.py` re-derives everything from
`pairs.csv` + `catalog.csv` **without importing `fit_model.py`** (Cramer's-rule
OLS, its own chain implementation). Run in this session, full output:

- **Parameters reproduce exactly** from the pairs table alone: wu
  (−1.293992, 0.489019, 1.992553) and k −0.336563 — match=True (`[1a]`, `[2a]`).
- **No holdout leakage**: fitting on all 18 pairs gives different numbers
  (wu a=−2.272; k=−0.313) — the reported fits demonstrably never saw the
  reserved event (`[1b]`, `[2b]`).
- **Verdict implies `true` mechanically**: n_train 16 ≥ 12; max |resid|
  0.557 ≤ 0.6; RMS ratio 0.840 ≤ 2 (`[3]`).
- **Margin is thin**: 92.8 % of the 0.6-dex budget is spent (0.043 dex ≈ ×1.10
  headroom, `[4a]`). The verdict flips to `partial` if k were below −0.3796
  (`[4b]`). Leave-one-event-out: dropping any single training event keeps the
  IU.SDV holdout residual ≤ +0.593 < 0.6 — **no single-event removal flips the
  verdict**, but dropping us10007ggp comes within 0.007 dex of doing so (`[4c]`).
- **Extrapolation check**: the holdout sits inside the training M range
  (5.5–7.5) and R range (87–1093 km) but **outside the depth range**
  (train 9–108 km vs holdout 146.8 km) — `true` covers an extrapolation in
  depth, stated, not hidden (`[5a]`).
- **Units are coherent end to end**: the raw chain's bias is −0.337 dex; a
  cm/s-vs-m/s slip would be ~2 dex (`[5c]`). PGA/PGV ratios 9–18 /s are
  physically plausible dominant frequencies.

**Audit-script fix, disclosed:** `review_independent_check.py:105` crashed on
first run with `NameError` — its sort lambda declared parameter `e` but the
body referenced `eid`. One-character fix (`eid` → `e`), applied in this
session; sections `[0]`–`[4b]` were already verified before the fix, and
`[4c]`–`[5c]` were produced by the fixed script. No computed quantity changed.

## 5. The verdict, and what "true" is allowed to mean

`fit_results.json:91-107` records `calibrated: "true"`, winner
`si-midorikawa-adjustment`. After the independent review: **APPROBADO con
reservas explícitas**. What the evidence actually sustains:

- The criteria were **predeclared** (`fit_model.py:35-40, 73-76`), applied
  mechanically, and every number reproduces exactly under an independent
  re-implementation. The holdout never entered estimation. Units are coherent
  from counts to dex.
- A **single regional factor (×0.461)** carries the frozen Si-Midorikawa chain
  to a worst error of ×3.6 on a reserved event at two stations — better than
  the refit's ×7 — and the chain wins even with k set to zero.
- So `calibrated: "true"` is justified **as "passes the pre-declared bar"** —
  not as "calibration demonstrated". The reserves are already in the JSON and
  they are binding: **7.2 % margin** left on the residual budget; **effective n
  of 8 events** (the magnitude term rests on 8 event means, not 16 independent
  observations); the holdout validates an **extrapolation in depth**; and the
  holdout was also used to **choose the winner**, so the verdict is mildly
  optimistic by construction (`fit_results.json:99-106`).
- **Pending before any production payoff:** integrate k into `physics/`
  *respecting the cm/s domain* — pasting the m/s-representation numbers
  naively is a 2-dex error (the full trap-by-trap walkthrough is
  `../calibration/corpus-proposal.md`) — and reserve more events to widen the
  7.2 % margin before anyone leans on it.

## 6. The blind spots that remain (and now have numbers attached)

- **The Caracas valley is still blind.** Both stations sit west/northeast
  (Mérida Andes, Grenada); no path terminates in the valley and no station
  samples its soft-soil amplification. The ×1.31 JMA site factor in the chain
  is a Japanese engineering-bedrock-to-surface average, **not** a Caracas site
  term. Until a Caracas-side stream exists (the R1818 host, or the mesh), the
  valley stays a declared blind zone — calibration of attenuation does not
  change that.
- **Above M 7.5 we extrapolate with nothing under us.** The largest fitted
  event is M 7.5; only three event means (2 train + 1 holdout) support the
  M ≥ 7 region at all. The magnitude term has 8 rungs; the top rung is thin.
- **Cariaco 1997 remains outside this fit entirely.** The waveform archive at
  SDV is usable from ~2001 (1997 is silent on every channel) and the working
  catalog starts in 2001. Constraining Cariaco means fitting published
  intensity catalogs (FUNVISIS macrosísmicos / DYFI) — a different dataset,
  not attempted here.
- **The PGV convention is ours, not the industry's** (fixed origin-anchored
  window, vertical channel, demean-only). Self-consistent for calibration;
  do not compare its absolute values to strong-motion network PGVs.
- **One factor for two stations.** The close-station/far-station tension in the
  holdout (−0.138 vs +0.557 dex) is a hint of a distance- or station-dependent
  term we chose not to fit. With 8 events, fitting it would have been
  overfitting theatre.

---

*Artefacts of record: `calibration/fit_results.json` (the fit),
`calibration/data/pairs.csv` (the measurements),
`calibration/review_independent_check.py` (the audit),
`calibration/build_dataset.py` + `calibration/data/stations.json` (the
observable). Proposal for the physics payoff:
`calibration/corpus-proposal.md`. Plan this executes:
`docs/calibration-plan.md`.*
