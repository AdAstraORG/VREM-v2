# Calibration plan — ending the `calibrated: false` era

**Status:** plan proposed 2026-10-13 (data inventory verified by probing the
live services the same day). This is the workstream that turns D3's honest
`calibrated: false` into a **fitted, receipt-backed calibration** for
Venezuela — using EarthScope/IRIS archive waveforms, the known-event catalog,
and the E3WS single-station ML estimator as the node-side candidate.

---

## 1. The goal

Every model value VREM publishes — attenuation, picker magnitudes, predicted
intensity — currently carries `calibrated: false` (D5). That was honest and
correct: no Venezuelan strong-motion baseline existed to fit against. But
**the archive exists**: a GSN station sits in the Mérida Andes with a
quarter-century of continuous records covering hundreds of catalogued
Venezuelan earthquakes. The waveforms to fit our chain against **are already
downloaded to EarthScope's servers**. This workstream fetches them, pairs
them with the catalog, fits the regional correction, and pays off the stamp.

## 2. The data inventory — verified today, not assumed

| Item | Verified | Source |
|---|---|---|
| Event catalog | **406 events M≥4.5**, VE bbox (8–12.5 N, −73…−60 W), 1995→now | USGS FDSN event service (`count` query, probed) |
| IU.SDV waveforms | Station live since 1994-08-19; **archive usable from ~2001** (probed 2001/03/05/08/12: all 200 with data; July 1997 silent on every channel) | EarthScope `fdsnws-dataselect`, `service.earthscope.org` |
| Flagship event | **Carúpano 2018 M7.3 recorded at SDV** — 107,520 B for the 10-min window after origin (probed) | same |
| Second station | **CU.GRGR** (Grenville, Grenada), 2006→now, ~600 km east | station service (only IU+CU near VE with recent data) |
| Historical events (Cariaco 1997 and earlier) | **No waveforms in archive** (SDV silent July 1997, all channels) → calibrate on **published intensity catalogs** instead (FUNVISIS macrosísmicos, USGS DYFI): an intensity-vs-(M,R) fit needs no waveforms | probed + known |
| E3WS estimator | Single-station ML EEW (XGBoost): detection, P-picking, **magnitude from 3 s of P** (MAG7tp3). CC-BY-4.0. Lara, Bletery, Ampuero, Inza, Tavera — JGR 2023JB026575 | github.com/PabloELara/E3WS |

**Training window: ~2001 → now, 25 years, ≥406 catalogued events at one
well-sited station** — plus the historical intensity record where waveforms
do not reach.

## 3. What E3WS is for here (and what it is not)

E3WS gives us a **published, single-station ML estimator** — exactly the
shape a Phase 2 node needs (it even runs on 3 s of P-wave, matching our
phone/station reality). Two roles:

1. **Candidate node-side magnitude estimator.** Our current picker is the
   τc regression (`3.09·log10 τc + 5.3`, Wu & Kanamori 2008 — verified in
   `physics-references.md`). E3WS's MAG7tp3 may beat it; the same 406-event
   dataset validates both against Venezuelan truth, and the winner ships.
2. **Not a calibration shortcut.** E3WS's models were trained on Peruvian and
   international data — **they arrive uncalibrated for Venezuela too.** The
   honest framing: one dataset calibrates *both* our operational chain and
   the candidate estimator. The Drive folder (models/features) gets
   inventoried during the build; the repo's `models/` is the reachable part.

Also, quietly: Pablo Lara is a Venezuelan-seismicity-adjacent author with
exactly the expertise this project needs. CC-BY-4.0 means we can build on it
with attribution; a companion-posture letter is the human's move if they want
collaboration, not extraction.

## 4. The method

Build the dataset, then fit — decided by residuals, not by preference:

1. **Dataset builder** — for each catalogued event: pull SDV (+GRGR, +others
   as they qualify) waveform windows, remove instrument response, compute
   observed PGA and PGV. Output: a pairs table
   `(event_id, M, Mtype, depth, station, R_epicentral, R_hypocentral,
   PGA_obs, PGV_obs, source_ref)` — CSV, in the corpus tradition.
2. **Fit**, two candidate forms:
   - (a) refit the Taiwan e-form coefficients to Venezuela;
   - (b) keep the operational Si-Midorikawa chain and fit a regional +
     station-term adjustment.
   The residuals decide. Hold out the flagship events (2018 first) for
   validation; publish the **residual bands** — that is the confidence
   statement D3 asks for.
3. **Payoff** — corpus + golden regenerated, `model_ref` bumped
   (`wu-attenuation@2-ve`), `calibrated: true` stamped **only where the fit
   supports it**, and the blind zones (Caracas valley, M>7 extrapolation)
   restated with the method.

## 5. The honest constraints, stated up front

- **Single-station dominance.** SDV is in the Mérida Andes: the fit will be
  strongest for western Venezuela, and the **Caracas valley stays
  uncalibrated** until a Caracas-side stream exists (the R1818 host, or the
  mesh). We publish the fit for what the data constrains and keep the
  Caracas blind zone honest — that is the pillar, not an apology.
- **Magnitude ceiling.** 25 years of regional seismicity brackets M≤7 well
  through Carúpano 2018; above M7 we extrapolate, and we say so.
- **Cariaco 1997 rides on intensity catalogs**, not waveforms — a weaker but
  still useful constraint, clearly labelled as such.

## 6. The pipeline (D4 shapes it)

`calibration/` — a **Python + ObsPy sidecar** (response removal is exactly
the waveform-physics D4 assigned to Python; it never sits in the NET's hot
path). Stages: dataset builder → pairs table → fit/validate → outputs. The
outputs feed `physics/` (corpus + golden regenerated cross-language, the
legacy pattern) so the fitted model is pinned by the same machinery that
pins the current one.

**First move:** the dataset builder. It touches only `calibration/` and
reads only public services — no ownership conflicts, no upstream load (one
request per event-window, politely backed off).
