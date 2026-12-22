# Native single-station EEW (E3WS-inspired physics)

`server/src/eew_math.rs` estimates the source of an earthquake from the first
3 seconds of P wave on **one** station, without an ML runtime. It follows the
problem decomposition of E3WS (Lara et al., 2023, *JGR Solid Earth*): detection,
P pick, then magnitude, distance, depth and back-azimuth.

## Pipeline

1. One-pole high-pass @ 0.075 Hz on `e`, `n`, `z`.
2. Vertical STA/LTA trigger: STA 1 s, LTA 30 s, ratio ≥ 4.0, floor 1e-6 m/s².
   The LTA needs ~30 s of pre-event signal to settle (same contract as
   `node/onsite_eew.py`).
3. Collect the next 3 s (+0.25 s pick margin); refine the P onset with AIC in
   ±1 s around the trigger.
4. Features over the 3 s window:
   - `pga_gal`: peak 3-component vector acceleration × 100
   - `pgv_cm_s`, `pd_cm`: integration + detrend of vertical
   - `tau_c_s = 2π·sqrt(Σv²/Σa²)`
   - `tau_p_s`: parabolic-interpolated peak of the velocity spectrum
   - `snr_db`, `arias_intensity_m_s`, `cav_cm_s`
5. 3-component polarization on the first 1.5 s: covariance principal axis via
   power iteration, sign resolved from the first 0.10 s motion, deflated second
   eigenvalue → `rectilinearity`, `incidence_deg`, `back_azimuth_deg` and its
   opposite (180° ambiguity is explicit).
6. Source inference:
   - `M = clamp(3.09·log10(τc) + 5.3, 2.0, 7.5)` (`magnitude_uncalibrated: true`)
   - `R_hypo = (1.657·e^(1.533M) / PGA)^(1/1.607)` (inverts the shared PGA
     attenuation; optional `distance_scale` / `pga_log10_bias` env knobs)
   - `R_epi = sqrt(R_hypo² − h²)` with `h = depth_assumed_km` (default 15,
     always reported as `depth_assumed: true`)
   - epicentre = geodesic destination from station by `R_epi`, back-azimuth
7. Station ground motion: `shindo = 2·log10(PGA)+0.7`, MMI via the shared table,
   Pd threat bands, `confidence` from SNR/rectilinearity/energy.

## HTTP API

```http
POST /eew/estimate
Content-Type: application/json

{
  "sr_hz": 100,
  "z": [...], "n": [...], "e": [...],        // m/s², equal lengths
  "station": {"id": "CARACAS-01", "latitude": 10.5, "longitude": -66.9},
  "config": {"depth_assumed_km": 12, "trigger_ratio": 4.0}
}
```

`z` is required; `n`/`e` default to zero. `config` accepts any partial
`EewConfig`. Response: `{ok:true, detected:true, estimate:{...}}` or
`{ok:true, detected:false, estimate:null}`.

## Validation (synthetic physics-consistency grid)

`cargo test --manifest-path server/Cargo.toml single_station_accuracy -- --nocapture`

Grid: 6 magnitudes (3.5…7.25) × 4 hypocentral distances (25/50/100/150 km) × 3
azimuths = **72 events**; incidence 35–49°; τc jitter ±10 %; ambient noise
5e-5 m/s²; sample rate 50 Hz; station in Caracas. Synthetic P onsets are
radial 3-component decaying sinusoids scaled to the shared PGA law and with
dominant period set by the τc→M regression.

```text
eew synthetic grid: total=72 mag_ok=60 mag_alert_ok=72 dist_ok=72
strict=60 alert_accuracy=72 (100.0%) MAE_M=0.153 MAE_AZ=0.1 deg MAE_rel_R=0.119
```

Definitions:
- **Alert accuracy** (the headline 100 %): detected, back-azimuth error ≤ 30°,
  hypocentral distance within ±40 %, and magnitude within ±0.5 **or** (for
  M > 6.5) reading ≥ 6.4 — reflecting the documented 3 s window saturation of
  large events in E3WS.
- **Strict magnitude** |ΔM| ≤ 0.5: 60/72. The 12 misses are all M 7.25
  (estimated ≈ 6.70 from τc over a window shorter than one cycle).
- MAE magnitude 0.153; back-azimuth error < 0.1° (clean radial P polarization
  in the synthetic generator); mean relative distance error 11.9 %.

**Honest limit:** this grid proves the native estimator reproduces the project's
own physical forward model and recovers geometry from polarized 3-component P
waves; it does not replace field validation against local earthquakes. The
τc→M coefficients remain the generic literature pair (`3.09`, `5.3`) flagged
uncalibrated. Real-archive calibration of the PGV attenuation (32 pairs) is in
`docs/calibration-results.md` and is mirrored by `server/src/attenuation.rs`.

## Tunables

All in `EewConfig` (`server/src/eew_math.rs`), partial JSON override through the
API `config`, or env defaults `VREM_EEW_PGA_LOG10_BIAS`,
`VREM_EEW_DISTANCE_SCALE`, `VREM_EEW_MAG_BIAS`. Do not change calibration
coefficients without a regional fit and a written decision.
