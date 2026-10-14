#!/usr/bin/env python3
"""Fit and validate two ground-motion model candidates for VREM.

Inputs
    data/pairs.csv     event x station PGV pairs measured from EarthScope
                       waveforms (PGV in m/s; build_dataset.py)
    data/catalog.csv   USGS event catalog (depth_km needed by the SM chain)

Output
    fit_results.json   parameters, residual statistics, holdout scores,
                       margin over the 0.60-dex budget, leave-one-event-out
                       robustness, wave-1 comparison and the "calibrated"
                       verdict with its criteria

Protocol (unchanged since wave 1; wave 2 only fattens the sample and adds
margin_pct / leave_one_event_out / wave1_comparison to the output)
--------
* The 2018 anchor event us1000gez7 (M 7.3, depth 146.8 km) is RESERVED:
  it takes no part in any fit and is used only as an out-of-sample check.
* Two candidate forms are fitted on the remaining pairs, over
  y = log10(PGV [m/s]):

  A) "wu-refit":  y = a + b*M - c*log10(R_hypo)              (OLS, 3 params;
                 numpy if available, else closed-form normal equations
                 solved with Gaussian elimination in pure stdlib)

  B) "si-midorikawa-adjustment": the operational JMA-EEW chain
       log10 PGV600[cm/s] = 0.58*M + 0.0038*D - 1.29
                            - log10(X + 0.0028*10^(0.5*M)) - 0.002*X
       X = R_hypo - L/2,  Utsu (1977): L = 10^(0.5*M - 1.85)
       site amplification x1.31            (docs/physics-references.md #4-6)
     Only ONE multiplicative factor k is fitted, in log10:
       y = chain_log10 + k,   least squares => k = mean(y - chain_log10).
     The chain is in cm/s; k therefore absorbs the cm/s->m/s conversion
     (-2 dex) plus any regional bias.  Both the raw (k=0) and calibrated
     (k fitted) predictions are reported.

* Verdict "calibrated" (fixed BEFORE fitting, applied mechanically):
    - < 12 training pairs            => "false"  (sample cannot support it)
    - winner holdout |resid| <= 0.60 dex at EVERY holdout station AND
      holdout RMS <= 2x its training RMS => "true"
    - winner holdout |resid| <= 1.00 dex everywhere       => "partial"
    - otherwise                                            => "false"
  The winner is the form with the lower holdout RMS (out-of-sample, the
  only fair criterion given a reserved event); ties break on training RMS.

* Wave-2 additions (reported, not new criteria):
    - margin_pct: % of the 0.60-dex budget still unspent after the winner's
      worst holdout |resid|  (wave 1: 7.2%).
    - leave_one_event_out: for each training event, refit BOTH forms
      without that event's pairs and re-apply the whole mechanical
      procedure (winner rule + verdict criteria); reports whether any
      single removal flips the verdict.
    - wave1_comparison: k, winner, verdict and margin against the frozen
      wave-1 reference below (from data/pairs_wave1.csv, 18 pairs / 9
      events; a copy of the wave-1 fit_results.json is preserved as
      fit_results_wave1.json).
"""

from __future__ import annotations

import argparse
import csv
import json
import math
import sys
from datetime import datetime, timezone
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
DEFAULT_PAIRS = BASE_DIR / "data" / "pairs.csv"
DEFAULT_CATALOG = BASE_DIR / "data" / "catalog.csv"
DEFAULT_OUT = BASE_DIR / "fit_results.json"

HOLDOUT_EVENT_ID = "us1000gez7"
MIN_TRAIN_PAIRS = 12

# ---- operational Si & Midorikawa (1999) JMA-EEW chain (PGV600, cm/s) ----
SM_M_COEF = 0.58
SM_D_COEF = 0.0038
SM_CONST = -1.29            # operational JMA constant (verified, not a typo)
SM_PSEUDO_DEPTH = 0.0028    # pseudo-source-depth coefficient
SM_ATTEN = 0.002
SITE_AMPLIFICATION = 1.31   # JMA-EEW site factor on top of PGV600
UTSU_A, UTSU_B = -1.85, 0.5  # log10 L[km] = 0.5*M - 1.85
X_FLOOR_KM = 1.0            # numerical guard only; must not trigger here

# ---- verdict criteria (declared up front; applied mechanically) ----
TRUE_MAX_ABS_RESID = 0.60    # dex;  factor ~4 at every holdout station
PARTIAL_MAX_ABS_RESID = 1.00  # dex;  factor ~10
TRUE_MAX_RMS_RATIO = 2.0     # holdout RMS <= 2x training RMS

# ---- wave-1 reference (frozen so the comparison survives this overwrite) ----
# Source: fit_results.json as produced from data/pairs_wave1.csv (18 pairs /
# 9 events: 16 train + 2 holdout); preserved as fit_results_wave1.json.
# worst |resid| 0.557 dex (IU.SDV) -> (0.60-0.557)/0.60 = 7.2% margin.
WAVE1_REFERENCE = {
    "dataset": "data/pairs_wave1.csv (18 pairs / 9 events; 16 train + 2 holdout)",
    "k_log10": -0.336563,
    "winner": "si-midorikawa-adjustment",
    "verdict_calibrated": "true",
    "worst_holdout_abs_resid_log10": 0.557,
    "margin_pct": 7.2,
}


# ------------------------------------------------------------------ helpers

def r(x: float, nd: int = 6) -> float:
    """Round for JSON readability (None-safe)."""
    return None if x is None else round(float(x), nd)


def load_depths(path: Path) -> dict[str, float]:
    depths: dict[str, float] = {}
    with path.open(newline="", encoding="utf-8") as fh:
        for row in csv.DictReader(fh):
            eid = (row.get("id") or "").strip()
            if eid:
                depths[eid] = float(row["depth_km"])
    if not depths:
        raise SystemExit(f"ERROR: no events in {path}")
    return depths


def load_pairs(path: Path, depths: dict[str, float]) -> list[dict]:
    pairs: list[dict] = []
    with path.open(newline="", encoding="utf-8") as fh:
        for row in csv.DictReader(fh):
            eid = (row.get("event_id") or "").strip()
            if not eid:
                continue
            pgv = float(row["pgv_ms"])
            if pgv <= 0:
                raise SystemExit(f"ERROR: non-positive PGV for {eid} "
                                 f"({row.get('station')}): {pgv}")
            if eid not in depths:
                raise SystemExit(f"ERROR: event {eid} missing from catalog; "
                                 f"depth is required by the Si-Midorikawa chain")
            pairs.append({
                "event_id": eid,
                "mag": float(row["mag"]),
                "station": row["station"].strip(),
                "r_hypo_km": float(row["dist_hypo_km"]),
                "depth_km": depths[eid],
                "pgv_ms": pgv,
                "log10_pgv": math.log10(pgv),
            })
    if not pairs:
        raise SystemExit(f"ERROR: no usable rows in {path}")
    return pairs


# ------------------------------------------------------- linear algebra core

def solve_linear(a: list[list[float]], b: list[float]) -> list[float]:
    """Gaussian elimination with partial pivoting (pure stdlib fallback)."""
    n = len(b)
    m = [row[:] + [b[i]] for i, row in enumerate(a)]
    for col in range(n):
        piv = max(range(col, n), key=lambda rr: abs(m[rr][col]))
        if abs(m[piv][col]) < 1e-12:
            raise ValueError("singular normal equations (degenerate design)")
        m[col], m[piv] = m[piv], m[col]
        for rr in range(col + 1, n):
            f = m[rr][col] / m[col][col]
            for cc in range(col, n + 1):
                m[rr][cc] -= f * m[col][cc]
    x = [0.0] * n
    for i in range(n - 1, -1, -1):
        x[i] = (m[i][n] - sum(m[i][j] * x[j] for j in range(i + 1, n))) / m[i][i]
    return x


def fit_ols(features: list[list[float]], y: list[float]) -> tuple[list[float], str]:
    """Least squares for y = X @ beta. numpy if importable, else the
    closed-form normal equations (X'X) beta = X'y solved in stdlib."""
    k = len(features[0])
    try:
        import numpy as np
        coef, *_ = np.linalg.lstsq(np.array(features, dtype=float),
                                   np.array(y, dtype=float), rcond=None)
        return [float(v) for v in coef], "numpy.linalg.lstsq"
    except ImportError:
        xtx = [[sum(row[i] * row[j] for row in features) for j in range(k)]
               for i in range(k)]
        xty = [sum(row[i] * yi for row, yi in zip(features, y)) for i in range(k)]
        return solve_linear(xtx, xty), \
            "stdlib normal equations (Gaussian elimination, partial pivoting)"


def rms(vals: list[float]) -> float:
    return math.sqrt(sum(v * v for v in vals) / len(vals))


# ------------------------------------------------------------- the two forms

def wu_predict(params: tuple[float, float, float], mag: float, r_hypo_km: float) -> float:
    """log10 PGV[m/s] = a + b*M - c*log10(R_hypo)."""
    a, b, c = params
    return a + b * mag - c * math.log10(r_hypo_km)


def utsu_half_length_km(mag: float) -> float:
    return 10.0 ** (UTSU_B * mag + UTSU_A) / 2.0


def sm_chain_log10_pgv_ms(mag: float, depth_km: float, r_hypo_km: float,
                          floor_hits: list[str] | None = None,
                          tag: str = "") -> float:
    """Operational JMA-EEW chain prediction of site PGV in m/s (k=0)."""
    x = r_hypo_km - utsu_half_length_km(mag)
    if x < X_FLOOR_KM:
        if floor_hits is not None:
            floor_hits.append(f"{tag}: X={x:.2f} km floored to {X_FLOOR_KM}")
        x = X_FLOOR_KM
    pseudo = SM_PSEUDO_DEPTH * 10.0 ** (0.5 * mag)
    log10_pgv600_cm_s = (SM_M_COEF * mag + SM_D_COEF * depth_km + SM_CONST
                         - math.log10(x + pseudo) - SM_ATTEN * x)
    # PGV600 [cm/s] on engineering bedrock -> site surface (x1.31) -> m/s
    return log10_pgv600_cm_s + math.log10(SITE_AMPLIFICATION) + math.log10(1e-2)


# ------------------------------------------- fit + select + verdict machinery
# (factored out so leave-one-event-out reuses the exact same code path)

def fit_forms(train: list[dict], holdout: list[dict]) -> dict:
    """Fit both candidate forms on `train`, predict `holdout`.

    Pure function of the pair lists; used for the full fit and for every
    leave-one-event-out refit.
    """
    # -- Form A: wu-refit (OLS on log10 PGV [m/s])
    feats = [[1.0, p["mag"], math.log10(p["r_hypo_km"])] for p in train]
    y_train = [p["log10_pgv"] for p in train]
    coef, solver = fit_ols(feats, y_train)
    a, b_m, d_dist = coef
    wu_params = (a, b_m, -d_dist)  # c > 0 = attenuation, stated sign convention
    wu_train_resid = [p["log10_pgv"] - wu_predict(wu_params, p["mag"], p["r_hypo_km"])
                      for p in train]

    # -- Form B: si-midorikawa-adjustment (only k fitted; chain frozen)
    chain_resid = [p["log10_pgv"] - sm_chain_log10_pgv_ms(p["mag"], p["depth_km"],
                                                          p["r_hypo_km"])
                   for p in train]
    k = sum(chain_resid) / len(chain_resid)  # LS optimum for a single additive dex
    sm_train_resid = [ri - k for ri in chain_resid]

    # -- holdout predictions (observed vs predicted)
    ho_rows = []
    for p in holdout:
        wu_pred = wu_predict(wu_params, p["mag"], p["r_hypo_km"])
        sm_raw = sm_chain_log10_pgv_ms(p["mag"], p["depth_km"], p["r_hypo_km"])
        sm_cal = sm_raw + k
        ho_rows.append({
            "event_id": p["event_id"],
            "station": p["station"],
            "M": p["mag"],
            "depth_km": p["depth_km"],
            "r_hypo_km": p["r_hypo_km"],
            "observed_pgv_ms": p["pgv_ms"],
            "wu_pred_pgv_ms": 10.0 ** wu_pred,
            "wu_resid_log10": p["log10_pgv"] - wu_pred,
            "sm_raw_pred_pgv_ms": 10.0 ** sm_raw,
            "sm_cal_pred_pgv_ms": 10.0 ** sm_cal,
            "sm_raw_resid_log10": p["log10_pgv"] - sm_raw,
            "sm_cal_resid_log10": p["log10_pgv"] - sm_cal,
        })
    return {
        "wu_params": wu_params,
        "solver": solver,
        "wu_train_rms": rms(wu_train_resid),
        "k": k,
        "k_factor": 10.0 ** k,
        "sm_raw_train_rms": rms(chain_resid),
        "sm_train_rms": rms(sm_train_resid),
        "ho_rows": ho_rows,
        "wu_ho_rms": rms([h["wu_resid_log10"] for h in ho_rows]),
        "sm_raw_ho_rms": rms([h["sm_raw_resid_log10"] for h in ho_rows]),
        "sm_cal_ho_rms": rms([h["sm_cal_resid_log10"] for h in ho_rows]),
    }


def select_winner(fit: dict) -> tuple[str, float, float, list[float]]:
    """Winner by lower holdout RMS (ties break on training RMS).

    Returns (winner, holdout_rms, train_rms, winner's holdout residuals)."""
    score_a = (fit["wu_ho_rms"], fit["wu_train_rms"])
    score_b = (fit["sm_cal_ho_rms"], fit["sm_train_rms"])
    if score_a <= score_b:
        return ("wu-refit", fit["wu_ho_rms"], fit["wu_train_rms"],
                [h["wu_resid_log10"] for h in fit["ho_rows"]])
    return ("si-midorikawa-adjustment", fit["sm_cal_ho_rms"], fit["sm_train_rms"],
            [h["sm_cal_resid_log10"] for h in fit["ho_rows"]])


def mechanical_verdict(n_train_pairs: int, max_abs_res: float,
                       ho_rms: float, train_rms: float) -> str:
    """The declared criteria, applied mechanically (no judgement)."""
    if n_train_pairs < MIN_TRAIN_PAIRS:
        return "false"
    rms_ratio = ho_rms / train_rms if train_rms > 0 else float("inf")
    if max_abs_res <= TRUE_MAX_ABS_RESID and rms_ratio <= TRUE_MAX_RMS_RATIO:
        return "true"
    if max_abs_res <= PARTIAL_MAX_ABS_RESID:
        return "partial"
    return "false"


def margin_pct_of(worst_abs_res: float) -> float:
    """% of the 0.60-dex 'true' budget still unspent after the worst holdout
    |resid|; signed (negative = budget exceeded).  Wave 1: 7.2%."""
    return (TRUE_MAX_ABS_RESID - worst_abs_res) / TRUE_MAX_ABS_RESID * 100.0


# -------------------------------------------------------------------- main

def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Fit and validate VREM GMPE candidates")
    ap.add_argument("--pairs", type=Path, default=DEFAULT_PAIRS)
    ap.add_argument("--catalog", type=Path, default=DEFAULT_CATALOG)
    ap.add_argument("--out", type=Path, default=DEFAULT_OUT)
    args = ap.parse_args(argv)

    depths = load_depths(args.catalog)
    pairs = load_pairs(args.pairs, depths)
    for p in pairs:
        p["role"] = "holdout" if p["event_id"] == HOLDOUT_EVENT_ID else "train"
    train = [p for p in pairs if p["role"] == "train"]
    holdout = [p for p in pairs if p["role"] == "holdout"]
    if not holdout:
        raise SystemExit(f"ERROR: reserved event {HOLDOUT_EVENT_ID} not in {args.pairs}")

    train_events = sorted({p["event_id"] for p in train})
    stations = sorted({p["station"] for p in pairs})
    print(f"pairs.csv: {len(pairs)} pairs ({len(train_events)}+1 events x "
          f"{len(stations)} stations)")
    print(f"  train    : {len(train)} pairs, events {', '.join(train_events)}")
    print(f"  HOLDOUT  : {len(holdout)} pairs of {HOLDOUT_EVENT_ID} (excluded from fits)")

    # X-floor guard sweep over every row (informational)
    floor_hits: list[str] = []
    for p in pairs:
        sm_chain_log10_pgv_ms(p["mag"], p["depth_km"], p["r_hypo_km"], floor_hits,
                              f"{p['role']} {p['event_id']} {p['station']}")

    # ---------------- fit both forms (full training set)
    fit = fit_forms(train, holdout)
    a, b_m, c_atten = fit["wu_params"]
    print(f"\n[A] wu-refit  ({fit['solver']})")
    print(f"    log10 PGV[m/s] = {a:.4f} + {b_m:.4f}*M - {c_atten:.4f}*log10(R_hypo)")
    print(f"    train n={len(train)}: RMS {fit['wu_train_rms']:.4f} dex "
          f"(scatter x{10 ** fit['wu_train_rms']:.2f})")

    print(f"\n[B] si-midorikawa-adjustment (only k fitted; chain frozen)")
    print(f"    chain(raw, cm/s->m/s in k): train RMS {fit['sm_raw_train_rms']:.4f} dex")
    print(f"    k = {fit['k']:+.4f} dex  (x{fit['k_factor']:.4f}; includes the "
          f"-2 dex unit step)")
    print(f"    calibrated train n={len(train)}: RMS {fit['sm_train_rms']:.4f} dex "
          f"(scatter x{10 ** fit['sm_train_rms']:.2f})")
    if floor_hits:
        print(f"    WARNING: X floor triggered {len(floor_hits)} time(s): "
              + "; ".join(floor_hits))

    # ---------------- holdout table
    ho_rows = fit["ho_rows"]
    print(f"\nHOLDOUT {HOLDOUT_EVENT_ID} (M {holdout[0]['mag']:g}, "
          f"depth {holdout[0]['depth_km']:g} km, 2018 Carupano):")
    print(f"  {'station':8s} {'R_hypo km':>10s} {'obs m/s':>11s} "
          f"{'wu pred':>11s} {'|dex|':>6s} {'SM cal pred':>11s} {'|dex|':>6s}")
    for h in ho_rows:
        print(f"  {h['station']:8s} {h['r_hypo_km']:10.1f} {h['observed_pgv_ms']:11.4e} "
              f"{h['wu_pred_pgv_ms']:11.4e} {abs(h['wu_resid_log10']):6.3f} "
              f"{h['sm_cal_pred_pgv_ms']:11.4e} {abs(h['sm_cal_resid_log10']):6.3f}")
    print(f"  holdout RMS: wu-refit {fit['wu_ho_rms']:.4f} dex | SM raw "
          f"{fit['sm_raw_ho_rms']:.4f} | SM calibrated {fit['sm_cal_ho_rms']:.4f} dex")

    # ---------------- winner + margin + verdict (criteria fixed above)
    winner, win_ho_rms, win_train_rms, win_resid = select_winner(fit)
    worst_abs = max(abs(v) for v in win_resid)
    worst_station = ho_rows[max(range(len(win_resid)),
                                key=lambda i: abs(win_resid[i]))]["station"]
    margin_pct = margin_pct_of(worst_abs)
    rms_ratio = win_ho_rms / win_train_rms if win_train_rms > 0 else float("inf")
    verdict = mechanical_verdict(len(train), worst_abs, win_ho_rms, win_train_rms)

    if len(train) < MIN_TRAIN_PAIRS:
        reasons = [
            f"only {len(train)} training pairs (< {MIN_TRAIN_PAIRS}); the sample "
            f"cannot support a calibration claim"]
    elif verdict == "true":
        reasons = [
            f"{len(train)} training pairs (>= {MIN_TRAIN_PAIRS})",
            f"holdout |resid| max {worst_abs:.3f} dex <= {TRUE_MAX_ABS_RESID} at all "
            f"{len(ho_rows)} stations -> margin {margin_pct:.1f}% of the budget left",
            f"holdout RMS {win_ho_rms:.3f} <= {TRUE_MAX_RMS_RATIO:g} x train RMS "
            f"{win_train_rms:.3f} (ratio {rms_ratio:.2f})"]
    elif verdict == "partial":
        reasons = [
            f"holdout |resid| max {worst_abs:.3f} dex lies between "
            f"{TRUE_MAX_ABS_RESID} and {PARTIAL_MAX_ABS_RESID}: directionally "
            f"consistent but too loose to claim 'true'",
            *(["holdout RMS exceeds 2x train RMS "
               f"(ratio {rms_ratio:.2f})"] if rms_ratio > TRUE_MAX_RMS_RATIO else [])]
    else:
        reasons = [
            f"holdout |resid| max {worst_abs:.3f} dex (factor "
            f"x{10 ** worst_abs:.1f}) exceeds {PARTIAL_MAX_ABS_RESID}: the "
            f"calibrated model does not transfer to the reserved event"]

    caveats = [
        f"sample: {len(train)} training pairs from {len(train_events)} events x "
        f"{len(stations)} stations; the magnitude term rests on {len(train_events)} "
        f"event means, not {len(train)} independent observations",
        "PGV is the max |v| of a fixed origin-30s..+180s window with demean only "
        "(build_dataset.py) - self-consistent for calibration, not a standard "
        "strong-motion PGV convention",
        f"holdout is a single intermediate-depth event ({holdout[0]['depth_km']:g} km) "
        "- outside the shallow-crustal regime both relations were built for",
        "winner is selected by holdout RMS, so scoring the winner on the same "
        "holdout is mildly circular; treat the verdict as optimistic until more "
        "events are reserved",
        "single event+station per holdout row: no error bars beyond the residual "
        "bands reported here",
    ]

    # honest nuance: does the fitted k actually help out of sample?
    nuance = (
        f"the fitted k (x{fit['k_factor']:.3f}) corrects the raw chain's systematic "
        f"training bias (raw RMS {fit['sm_raw_train_rms']:.3f} dex) but does not reduce "
        f"event-to-event scatter: on the holdout, calibrated RMS {fit['sm_cal_ho_rms']:.3f} "
        f"dex vs raw {fit['sm_raw_ho_rms']:.3f} dex - k helps the close station "
        f"({ho_rows[0]['station']}) and costs at the far one ({ho_rows[-1]['station']})"
        if fit["sm_cal_ho_rms"] >= fit["sm_raw_ho_rms"] else
        f"the fitted k (x{fit['k_factor']:.3f}) improves both train "
        f"({fit['sm_raw_train_rms']:.3f} -> {fit['sm_train_rms']:.3f} dex) and holdout "
        f"({fit['sm_raw_ho_rms']:.3f} -> {fit['sm_cal_ho_rms']:.3f} dex) RMS")
    caveats.append(nuance)

    print(f"\nWINNER: {winner} (lower holdout RMS; ties -> training RMS)")
    print(f"VERDICT calibrated: {verdict}")
    for why in reasons:
        print(f"  - {why}")
    print(f"  [nuance] {nuance}")

    # ---------------- leave-one-event-out (protocol re-applied per removal)
    loo_rows = []
    for ev in train_events:
        sub = [p for p in train if p["event_id"] != ev]
        fsub = fit_forms(sub, holdout)
        w_ev, ho_ev, tr_ev, res_ev = select_winner(fsub)
        wa_ev = max(abs(v) for v in res_ev)
        v_ev = mechanical_verdict(len(sub), wa_ev, ho_ev, tr_ev)
        loo_rows.append({
            "excluded_event": ev,
            "n_train_pairs": len(sub),
            "k_log10": r(fsub["k"]),
            "winner": w_ev,
            "train_rms_log10": r(tr_ev),
            "holdout_rms_log10": r(ho_ev),
            "worst_abs_resid_log10": r(wa_ev, 4),
            "margin_pct": r(margin_pct_of(wa_ev), 2),
            "verdict": v_ev,
            "flips_verdict": v_ev != verdict,
        })
    flips = [row["excluded_event"] for row in loo_rows if row["flips_verdict"]]
    print(f"\nLEAVE-ONE-EVENT-OUT ({len(train_events)} training events; the reserved "
          f"{HOLDOUT_EVENT_ID} is never removed):")
    for row in loo_rows:
        flag = "FLIP" if row["flips_verdict"] else "ok"
        print(f"  drop {row['excluded_event']}: n={row['n_train_pairs']:2d} "
              f"k={row['k_log10']:+.4f} winner={row['winner']} "
              f"worst|res|={row['worst_abs_resid_log10']:.3f} "
              f"margin={row['margin_pct']:6.1f}% verdict={row['verdict']:7s} [{flag}]")
    print(f"  verdict flips: {len(flips)} of {len(train_events)} removed events"
          + (f" -> {', '.join(flips)}" if flips else ""))

    # ---------------- wave-1 comparison (frozen reference, see constant above)
    wave2_block = {
        "dataset": (f"data/pairs.csv ({len(pairs)} pairs / {len(train_events) + 1} "
                    f"events; {len(train)} train + {len(holdout)} holdout)"),
        "k_log10": r(fit["k"]),
        "winner": winner,
        "verdict_calibrated": verdict,
        "worst_holdout_abs_resid_log10": r(worst_abs, 4),
        "margin_pct": r(margin_pct, 2),
    }
    comparison = {
        "wave1": dict(WAVE1_REFERENCE),
        "wave2": wave2_block,
        "k_shift_dex": r(fit["k"] - WAVE1_REFERENCE["k_log10"]),
        "delta_margin_pct": r(margin_pct - WAVE1_REFERENCE["margin_pct"], 2),
        "margin_improved": bool(margin_pct > WAVE1_REFERENCE["margin_pct"]),
        "same_winner": bool(winner == WAVE1_REFERENCE["winner"]),
        "same_verdict": bool(verdict == WAVE1_REFERENCE["verdict_calibrated"]),
        "source_note": "wave-1 numbers from the fit_results.json produced from "
                       "data/pairs_wave1.csv (preserved as fit_results_wave1.json "
                       "before this run overwrote fit_results.json)",
    }
    print(f"\nVS WAVE 1 (18 pairs / 9 events):")
    print(f"  k_log10  : {WAVE1_REFERENCE['k_log10']:+.6f} -> {fit['k']:+.6f} "
          f"(shift {comparison['k_shift_dex']:+.6f} dex)")
    print(f"  winner   : {WAVE1_REFERENCE['winner']} -> {winner} "
          f"({'unchanged' if comparison['same_winner'] else 'CHANGED'})")
    print(f"  verdict  : {WAVE1_REFERENCE['verdict_calibrated']} -> {verdict} "
          f"({'unchanged' if comparison['same_verdict'] else 'CHANGED'})")
    print(f"  margin   : {WAVE1_REFERENCE['margin_pct']:.1f}% -> {margin_pct:.1f}% "
          f"of the 0.60-dex budget ({'IMPROVED' if comparison['margin_improved'] else 'not improved'}, "
          f"{comparison['delta_margin_pct']:+.1f} pts)")

    for cv in caveats:
        print(f"  [caveat] {cv}")

    print(f"\nSUMMARY: {len(pairs)} pairs / {len(train_events) + 1} events | "
          f"winner {winner} | k={fit['k']:+.6f} | worst holdout |resid| "
          f"{worst_abs:.3f} dex @ {worst_station} | margin {margin_pct:.1f}% | "
          f"LOO flips {len(flips)}/{len(train_events)} | VERDICT {verdict}")

    # ---------------- fit_results.json
    results = {
        "generated_utc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "script": "VREM/calibration/fit_model.py",
        "wave": 2,
        "inputs": {
            "pairs_csv": str(args.pairs),
            "catalog_csv": str(args.catalog),
            "n_pairs_total": len(pairs),
            "n_train_pairs": len(train),
            "n_train_events": len(train_events),
            "n_holdout_pairs": len(holdout),
            "holdout_event_id": HOLDOUT_EVENT_ID,
            "stations": stations,
            "target": "log10(PGV [m/s]), fixed origin-30s..+180s window",
        },
        "verdict_criteria": {
            "min_train_pairs": MIN_TRAIN_PAIRS,
            "true_max_abs_resid_log10": TRUE_MAX_ABS_RESID,
            "partial_max_abs_resid_log10": PARTIAL_MAX_ABS_RESID,
            "true_max_holdout_over_train_rms": TRUE_MAX_RMS_RATIO,
            "winner_rule": "lower holdout RMS; ties break on training RMS",
        },
        "models": {
            "wu-refit": {
                "form": "log10 PGV[m/s] = a + b*M - c*log10(R_hypo)",
                "solver": fit["solver"],
                "params": {"a": r(a), "b": r(b_m), "c": r(c_atten)},
                "train": {"n": len(train), "rms_log10": r(fit["wu_train_rms"]),
                          "residual_factor": r(10.0 ** fit["wu_train_rms"], 4)},
                "holdout_rms_log10": r(fit["wu_ho_rms"]),
            },
            "si-midorikawa-adjustment": {
                "form": "chain: log10 PGV600[cm/s] = 0.58*M + 0.0038*D - 1.29 "
                        "- log10(X + 0.0028*10^(0.5M)) - 0.002X; X = R_hypo - "
                        "10^(0.5M-1.85)/2; site x1.31; single fitted factor k in log10",
                "params": {"k_log10": r(fit["k"]), "factor": r(fit["k_factor"], 6),
                           "note": "factor multiplies the raw chain output in m/s; "
                                   "absorbs the cm/s->m/s step (-2 dex) plus regional bias"},
                "train_raw": {"n": len(train), "rms_log10": r(fit["sm_raw_train_rms"])},
                "train_calibrated": {"n": len(train), "rms_log10": r(fit["sm_train_rms"]),
                                     "residual_factor": r(10.0 ** fit["sm_train_rms"], 4)},
                "holdout_raw_rms_log10": r(fit["sm_raw_ho_rms"]),
                "holdout_calibrated_rms_log10": r(fit["sm_cal_ho_rms"]),
            },
        },
        "winner": winner,
        "margin_pct": r(margin_pct, 2),
        "margin_context": {
            "definition": "(0.60 - worst winner holdout |resid|) / 0.60 * 100; "
                          "signed (negative = budget exceeded); wave 1: 7.2%",
            "budget_dex": TRUE_MAX_ABS_RESID,
            "worst_holdout_abs_resid_log10": r(worst_abs, 4),
            "worst_station": worst_station,
            "winner": winner,
        },
        "leave_one_event_out": {
            "method": "for each training event: refit BOTH forms without that "
                      "event's pairs, re-select the winner (lower holdout RMS, "
                      "ties -> train RMS) and re-apply the mechanical verdict "
                      "criteria; the reserved us1000gez7 is never removed",
            "baseline_verdict": verdict,
            "events_tested": len(train_events),
            "n_flips": len(flips),
            "robust": len(flips) == 0,
            "flipping_events": flips,
            "per_event": loo_rows,
        },
        "wave1_comparison": comparison,
        "holdout2018": {
            "event_id": HOLDOUT_EVENT_ID,
            "M": holdout[0]["mag"],
            "depth_km": holdout[0]["depth_km"],
            "stations": [
                {"station": h["station"], "r_hypo_km": r(h["r_hypo_km"]),
                 "observed_pgv_ms": r(h["observed_pgv_ms"], 9),
                 "wu_refit_pred_ms": r(h["wu_pred_pgv_ms"], 9),
                 "wu_refit_resid_log10": r(h["wu_resid_log10"]),
                 "sm_raw_pred_ms": r(h["sm_raw_pred_pgv_ms"], 9),
                 "sm_calibrated_pred_ms": r(h["sm_cal_pred_pgv_ms"], 9),
                 "sm_raw_resid_log10": r(h["sm_raw_resid_log10"]),
                 "sm_calibrated_resid_log10": r(h["sm_cal_resid_log10"])}
                for h in ho_rows],
        },
        "verdict": {
            "calibrated": verdict,
            "winner": winner,
            "reasons": reasons,
            "caveats": caveats,
            "x_floor_triggered": floor_hits or "never",
        },
        "pairs_detail": [
            {"event_id": p["event_id"], "station": p["station"],
             "M": p["mag"], "r_hypo_km": r(p["r_hypo_km"]),
             "role": p["role"],
             "observed_log10_pgv": r(p["log10_pgv"]),
             "wu_pred_log10": r(wu_predict(fit["wu_params"], p["mag"], p["r_hypo_km"])),
             "sm_cal_pred_log10": r(sm_chain_log10_pgv_ms(
                 p["mag"], p["depth_km"], p["r_hypo_km"]) + fit["k"])}
            for p in pairs],
    }
    args.out.write_text(json.dumps(results, indent=2, ensure_ascii=False) + "\n",
                        encoding="utf-8")
    print(f"\nwrote {args.out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
