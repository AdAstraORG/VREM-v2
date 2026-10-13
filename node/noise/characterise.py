#!/usr/bin/env python3
"""Offline characterisation of the VREM node's noise floor.

    python node/noise/characterise.py --db <archive.db> [--json out.json]

**Offline tier.** This file may import numpy; it is analysis tooling, never
imported by the runtime detection path (see `node/noise/README.md` for the
two-tier rule and why it is not negotiable).

Answers, with numbers rather than adjectives:

  1. What is the per-axis DC offset, and does it *drift* over hours?
     (The legacy work assumed a constant ~0.093 g on z. Check it.)
  2. Where in the spectrum does the floor live, and how big is it?
  3. Is `linear_acceleration` really `accelerometer - gravity`?
  4. What is the gyroscope's noise level on a still phone — i.e. how many
     sigma is the legacy `handling_gyro_dps = 0.8` threshold?
  5. Which windows are quiet enough to be a baseline, and where are they?

Every number printed here is reproducible from the archive; the markdown this
emits is the source for `docs/noise-characterisation.md`.

Reads the DB read-only. Pass `--immutable` when pointing at a *live* archive
whose `-shm` cannot be locked (Windows); otherwise use a snapshot copy, because
`immutable=1` on a database that is being checkpointed can return an
inconsistent page set.
"""

from __future__ import annotations

import argparse
import json
import math
import sqlite3
import sys
from dataclasses import dataclass, field

import numpy as np

AXES = ["ax", "ay", "az", "lx", "ly", "lz", "gx", "gy", "gz"]
ACC = ["ax", "ay", "az"]
LIN = ["lx", "ly", "lz"]
GYR = ["gx", "gy", "gz"]
G0 = 9.80665
NOMINAL_HZ = 20.0
CHUNK = 500_000

# Bands chosen to match the legacy `probe_band.py` so the two are comparable.
BANDS = [(0.0, 0.5), (0.5, 2.0), (2.0, 5.0), (5.0, 8.0), (8.0, 10.0)]


# --------------------------------------------------------------------------
# loading
# --------------------------------------------------------------------------

def connect(path: str, immutable: bool) -> sqlite3.Connection:
    uri = f"file:{path}?mode=ro" + ("&immutable=1" if immutable else "")
    return sqlite3.connect(uri, uri=True, timeout=30)


def minute_stats(con: sqlite3.Connection):
    """Per-minute count / mean / std for every axis, O(n) via bincount.

    Returns (minutes, count, mean[N,9], std[N,9]) with `minutes` the epoch
    minute index, so callers can map back to wall clock.
    """
    t0, t1, nrows = con.execute(
        "SELECT MIN(t), MAX(t), COUNT(*) FROM raw_frames").fetchone()
    m0, m1 = int(t0 // 60), int(t1 // 60) + 1
    nb = m1 - m0
    count = np.zeros(nb, dtype=np.int64)
    s = np.zeros((nb, len(AXES)))
    sq = np.zeros((nb, len(AXES)))

    cur = con.execute("SELECT t, " + ", ".join(AXES) + " FROM raw_frames ORDER BY t")
    seen = 0
    while True:
        rows = cur.fetchmany(CHUNK)
        if not rows:
            break
        a = np.asarray(rows, dtype=np.float64)
        idx = (a[:, 0] // 60.0).astype(np.int64) - m0
        v = a[:, 1:]
        count += np.bincount(idx, minlength=nb)
        for j in range(len(AXES)):
            s[:, j] += np.bincount(idx, weights=v[:, j], minlength=nb)
            sq[:, j] += np.bincount(idx, weights=v[:, j] ** 2, minlength=nb)
        seen += len(rows)

    keep = count > 0
    mean = np.zeros_like(s)
    std = np.zeros_like(s)
    mean[keep] = s[keep] / count[keep, None]
    std[keep] = np.sqrt(np.maximum(
        sq[keep] / count[keep, None] - mean[keep] ** 2, 0.0))
    minutes = (np.arange(nb) + m0).astype(np.int64)
    return minutes, count, mean, std, (t0, t1, nrows, seen)


def window(con, t_a: float, t_b: float):
    """Raw samples in [t_a, t_b) as (t, values[N,9])."""
    rows = con.execute(
        "SELECT t, " + ", ".join(AXES) + " FROM raw_frames "
        "WHERE t >= ? AND t < ? ORDER BY t", (t_a, t_b)).fetchall()
    if not rows:
        return np.zeros(0), np.zeros((0, len(AXES)))
    a = np.asarray(rows, dtype=np.float64)
    return a[:, 0], a[:, 1:]


# --------------------------------------------------------------------------
# analysis
# --------------------------------------------------------------------------

def gap_report(t: np.ndarray) -> dict:
    """Sampling regularity — the archive is nominally 20 Hz but is not."""
    if len(t) < 3:
        return {}
    dt = np.diff(t)
    dt = dt[dt > 0]
    med = float(np.median(dt))
    return {
        "n": int(len(t)),
        "span_s": float(t[-1] - t[0]),
        "median_dt_ms": med * 1000.0,
        "effective_hz": 1.0 / med if med else 0.0,
        "dt_p99_ms": float(np.percentile(dt, 99) * 1000.0),
        "gaps_gt_1s": int((dt > 1.0).sum()),
        "gap_seconds_total": float(dt[dt > 1.0].sum()),
    }


def per_band_rms(x: np.ndarray, fs: float) -> dict:
    """One-sided periodogram -> RMS per band, via Parseval.

    The method `probe_band.py` got right (Hann window, Parseval per band) with
    an FFT instead of its O(N^2) DFT. `x` must be evenly sampled.
    """
    n = len(x)
    if n < 64:
        return {}
    x = np.asarray(x, dtype=np.float64)
    x = x - x.mean()
    w = np.hanning(n)
    X = np.fft.rfft(x * w)
    # one-sided PSD, density-normalised so that sum(Pxx)*df == variance
    scale = 2.0 / (fs * float((w * w).sum()))
    pxx = (np.abs(X) ** 2) * scale
    pxx[0] /= 2.0
    if n % 2 == 0:
        pxx[-1] /= 2.0
    freqs = np.fft.rfftfreq(n, d=1.0 / fs)
    df = fs / n
    out = {}
    for lo, hi in BANDS:
        m = (freqs >= lo) & (freqs < hi)
        var = float(pxx[m].sum() * df)
        out[f"{lo:g}-{hi:g}"] = {
            "rms": math.sqrt(max(var, 0.0)),
            "rms_g": math.sqrt(max(var, 0.0)) / G0,
        }
    band = (freqs >= 0.1) & (freqs <= 10.0)
    if band.any():
        k = int(np.argmax(np.where(band, pxx, 0.0)))
        out["dominant_hz"] = float(freqs[k])
        out["dominant_band"] = next(
            (f"{lo:g}-{hi:g}" for lo, hi in BANDS if lo <= freqs[k] < hi), "?")
    return out


def resample_uniform(t: np.ndarray, v: np.ndarray, fs: float):
    """Linear-interpolate onto a uniform grid. Returns (grid, values)."""
    if len(t) < 4:
        return np.zeros(0), np.zeros((0, v.shape[1] if v.ndim > 1 else 1))
    grid = np.arange(t[0], t[-1], 1.0 / fs)
    if len(grid) < 4:
        return np.zeros(0), np.zeros((0, v.shape[1]))
    return grid, np.column_stack([np.interp(grid, t, v[:, j])
                                  for j in range(v.shape[1])])


def contiguous_runs(t: np.ndarray, max_gap: float):
    """Index ranges of stretches with no gap larger than `max_gap` seconds."""
    if len(t) < 2:
        return []
    brk = np.flatnonzero(np.diff(t) > max_gap)
    edges = np.concatenate([[0], brk + 1, [len(t)]])
    return [(int(a), int(b)) for a, b in zip(edges[:-1], edges[1:]) if b - a > 2]


# --------------------------------------------------------------------------
# report
# --------------------------------------------------------------------------

@dataclass
class Report:
    meta: dict = field(default_factory=dict)
    axes: dict = field(default_factory=dict)
    drift: dict = field(default_factory=dict)
    residual: dict = field(default_factory=dict)
    gyro: dict = field(default_factory=dict)
    spectrum: dict = field(default_factory=dict)
    quiet_windows: list = field(default_factory=list)
    loud_windows: list = field(default_factory=list)

    def to_json(self) -> str:
        return json.dumps(self.__dict__, indent=2, sort_keys=False)


def iso(epoch: float) -> str:
    import datetime as dt
    return dt.datetime.fromtimestamp(epoch, dt.timezone.utc).strftime(
        "%Y-%m-%d %H:%M:%S UTC")


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--db", required=True, help="archive or capture, sqlite")
    ap.add_argument("--immutable", action="store_true",
                    help="open a LIVE archive without locking (see docstring)")
    ap.add_argument("--json", help="write the full report here")
    ap.add_argument("--quiet-minutes", type=int, default=10,
                    help="length of each quiet baseline window (default 10)")
    ap.add_argument("--top", type=int, default=5,
                    help="how many quiet/loud windows to list")
    args = ap.parse_args(argv)

    con = connect(args.db, args.immutable)
    rep = Report()

    minutes, count, mean, std, span = minute_stats(con)
    t0, t1, nrows, seen = span
    live = count > 0
    rep.meta = {
        "db": args.db,
        "rows": int(nrows),
        "rows_seen": int(seen),
        "start_utc": iso(t0),
        "end_utc": iso(t1),
        "span_days": round((t1 - t0) / 86400.0, 3),
        "minutes_total": int(len(minutes)),
        "minutes_with_data": int(live.sum()),
        "coverage_pct": round(100.0 * live.sum() / len(minutes), 1),
        "mean_rate_hz": round(seen / max(t1 - t0, 1.0), 3),
    }

    # ---- 1. per-axis level ------------------------------------------------
    for j, name in enumerate(AXES):
        m = mean[live, j]
        s = std[live, j]
        rep.axes[name] = {
            "mean": float(m.mean()),
            "mean_of_minutes_min": float(m.min()),
            "mean_of_minutes_max": float(m.max()),
            "offset_drift_range": float(m.max() - m.min()),
            "offset_drift_g": float((m.max() - m.min()) / G0),
            "std_median": float(np.median(s)),
            "std_p05": float(np.percentile(s, 5)),
            "std_p95": float(np.percentile(s, 95)),
            "std_max": float(s.max()),
        }

    # ---- 2. DC drift of the linear channel over the whole span -----------
    # Fit per-minute lz mean against time; report slope in g/day.
    for j, name in zip((3, 4, 5), LIN):
        m = mean[live, j]
        tt = minutes[live].astype(np.float64)      # epoch MINUTES
        hours = (tt - tt[0]) * 60.0 / 3600.0       # minutes -> seconds -> hours
        if len(hours) > 10:
            slope, intercept = np.polyfit(hours, m, 1)
            pred = slope * hours + intercept
            resid = m - pred
            rep.drift[name] = {
                "first_hour_mean": float(m[:60].mean()),
                "last_hour_mean": float(m[-60:].mean()),
                "slope_per_hour": float(slope),
                "slope_per_day": float(slope * 24.0),
                "slope_per_day_g": float(slope * 24.0 / G0),
                "range": float(m.max() - m.min()),
                "range_g": float((m.max() - m.min()) / G0),
                "residual_std": float(resid.std()),
                "residual_std_g": float(resid.std() / G0),
            }

    # ---- 3. where does the phantom offset actually come from? ------------
    # gravity is not a stored column, so derive it as (accel - linear) and ask
    # the question the brief does not: is the fault in the gravity ESTIMATE, or
    # in the accelerometer itself? A phone at rest must satisfy |accel| == G0
    # whatever its orientation, so a stable |accel| != G0 is a device fault.
    n_a = n_g = 0
    sum_a = sum_g = 0.0
    sq_a = sq_g = 0.0
    min_a, max_a = np.inf, -np.inf
    min_g, max_g = np.inf, -np.inf
    per_axis_a = np.zeros(3)
    per_axis_g = np.zeros(3)
    cur = con.execute(
        "SELECT ax,ay,az,lx,ly,lz FROM raw_frames WHERE lx IS NOT NULL")
    while True:
        rows = cur.fetchmany(CHUNK)
        if not rows:
            break
        a = np.asarray(rows, dtype=np.float64)
        acc = a[:, 0:3]
        grav = a[:, 0:3] - a[:, 3:6]
        A = np.sqrt((acc ** 2).sum(axis=1))
        G = np.sqrt((grav ** 2).sum(axis=1))
        n_a += len(a)
        sum_a += float(A.sum()); sq_a += float((A * A).sum())
        sum_g += float(G.sum()); sq_g += float((G * G).sum())
        min_a = min(min_a, float(A.min())); max_a = max(max_a, float(A.max()))
        min_g = min(min_g, float(G.min())); max_g = max(max_g, float(G.max()))
        per_axis_a += acc.sum(axis=0)
        per_axis_g += grav.sum(axis=0)

    mean_a, mean_g = sum_a / n_a, sum_g / n_g if n_g else sum_g / n_a
    rep.residual = {
        "n": int(n_a),
        "accel_magnitude_mean": mean_a,
        "accel_magnitude_std": math.sqrt(max(sq_a / n_a - mean_a ** 2, 0.0)),
        "accel_magnitude_min": min_a,
        "accel_magnitude_max": max_a,
        "gravity_magnitude_mean": mean_g,
        "gravity_magnitude_std": math.sqrt(max(sq_g / n_a - mean_g ** 2, 0.0)),
        "gravity_magnitude_min": min_g,
        "gravity_magnitude_max": max_g,
        "accel_minus_G0": mean_a - G0,
        "accel_error_pct": 100.0 * (mean_a - G0) / G0,
        "gravity_minus_G0": mean_g - G0,
        "gravity_error_pct": 100.0 * (mean_g - G0) / G0,
        "ratio_accel_over_gravity": mean_a / mean_g,
        "per_axis_accel_mean": [float(v) for v in per_axis_a / n_a],
        "per_axis_gravity_mean": [float(v) for v in per_axis_g / n_a],
        "note": ("A phone at rest must read |accel| == G0 at ANY orientation. "
                 "A stable |accel| != G0 is therefore a device fault, not a "
                 "filter artefact. Compare the two errors: whichever magnitude "
                 "is wrong is the one that owns the phantom offset."),
    }
    # If the error is a scalar gain, scaling accel by G0/|accel| should collapse
    # the phantom offset. Report the implied correction and what is left.
    k = G0 / mean_a if mean_a else 1.0
    rep.residual["implied_accel_gain_correction"] = k
    rep.residual["gain_corrected_linear_mean"] = [
        float(k * per_axis_a[i] / n_a - per_axis_g[i] / n_a) for i in range(3)]
    rep.residual["gain_corrected_linear_mean_note"] = (
        "IN-SAMPLE and therefore not evidence: the gain is fitted on the same "
        "rows it is tested against, so a near-zero residual is true by "
        "construction. Use `held_out_gain_test` for the real answer.")


    # ---- 4. gyroscope noise floor ---------------------------------------
    for j, name in zip((6, 7, 8), GYR):
        s = std[live, j]
        rep.gyro[name] = {
            "std_median_dps": float(np.degrees(np.median(s))),
            "std_p95_dps": float(np.degrees(np.percentile(s, 95))),
            "std_max_dps": float(np.degrees(s.max())),
        }
    # magnitude of the per-minute std vector, as a single "still phone" number
    gstd = std[live][:, 6:9]
    gmag_std = np.sqrt((gstd ** 2).sum(axis=1))
    rep.gyro["magnitude"] = {
        "std_median_dps": float(np.degrees(np.median(gmag_std))),
        "std_p05_dps": float(np.degrees(np.percentile(gmag_std, 5))),
        "std_p95_dps": float(np.degrees(np.percentile(gmag_std, 95))),
        "legacy_threshold_dps": 0.8,
        "sigma_vs_legacy_0p8": float(
            0.8 / max(np.degrees(np.median(gmag_std)), 1e-9)),
    }
    # The distribution is bimodal -- a quiet state and a loud one -- so report
    # both rather than a mean that describes neither.
    gd = np.degrees(gmag_std)
    rep.gyro["bimodality"] = {
        "quiet_state_dps": float(np.percentile(gd, 5)),
        "loud_state_dps": float(np.percentile(gd, 25)),
        "gap_ratio": float(np.percentile(gd, 25) / max(np.percentile(gd, 5), 1e-9)),
        "note": ("p05 and p25 differ by this ratio, so the gyro has two "
                 "operating states. A threshold that is safe in one is useless "
                 "in the other."),
    }

    # ---- 5. pick quiet and loud windows ---------------------------------
    # "Quiet" is judged on the linear channel's scatter, not the raw
    # accelerometer, because that is what the detector will see.
    lz_std = std[:, 5].copy()
    lz_std[~live] = np.inf
    n = max(1, args.quiet_minutes)
    valid = live.copy()
    order = np.argsort(lz_std)

    def contiguous_quiet(start_idx: int, n: int):
        """Expand from `start_idx` to n consecutive live minutes."""
        lo = hi = start_idx
        while hi - lo + 1 < n:
            grew = False
            if hi + 1 < len(valid) and valid[hi + 1]:
                hi += 1; grew = True
            if hi - lo + 1 < n and lo - 1 >= 0 and valid[lo - 1]:
                lo -= 1; grew = True
            if not grew:
                return None
        return lo, hi

    picked, used = [], set()
    for idx in order:
        if len(picked) >= args.top:
            break
        if not valid[idx] or idx in used:
            continue
        r = contiguous_quiet(int(idx), n)
        if not r:
            continue
        lo, hi = r
        if any(x in used for x in range(lo, hi + 1)):
            continue
        used.update(range(lo, hi + 1))
        picked.append((minutes[lo], minutes[hi] + 1,
                       float(lz_std[lo:hi + 1].mean()),
                       int(count[lo:hi + 1].sum())))

    # loudest windows: highest lz std, as the counterpart
    loud_order = np.argsort(np.where(live, lz_std, -np.inf))[::-1]
    loud, used2 = [], set()
    for idx in loud_order:
        if len(loud) >= args.top:
            break
        if not valid[idx] or idx in used2:
            continue
        r = contiguous_quiet(int(idx), n)
        if not r:
            continue
        lo, hi = r
        if any(x in used2 for x in range(lo, hi + 1)):
            continue
        used2.update(range(lo, hi + 1))
        loud.append((minutes[lo], minutes[hi] + 1,
                     float(lz_std[lo:hi + 1].mean()),
                     int(count[lo:hi + 1].sum())))

    def describe(wins):
        out = []
        for lo_m, hi_m, s, c in wins:
            out.append({
                "start_utc": iso(lo_m * 60),
                "end_utc": iso(hi_m * 60),
                "start_epoch": int(lo_m * 60),
                "end_epoch": int(hi_m * 60),
                "lz_std_mean": s,
                "lz_std_mean_g": s / G0,
                "samples": c,
            })
        return out

    rep.quiet_windows = describe(picked)
    rep.loud_windows = describe(loud)

    # ---- 5b. held-out test of the gain explanation ----------------------
    # Fitting a gain on the same data it is then tested against proves nothing:
    # the residual is zero by construction. Fit it on ONE quiet window and
    # measure what is left on windows the fit never saw. That number is the
    # only honest answer to "does a static correction actually work?".
    if len(rep.quiet_windows) >= 2:
        tq, vq = window(con, rep.quiet_windows[0]["start_epoch"],
                        rep.quiet_windows[0]["end_epoch"])
        if len(vq):
            acc_q = vq[:, 0:3]
            k = G0 / float(np.sqrt((acc_q ** 2).sum(axis=1)).mean())
            results = []
            for w, kind in ([(x, "quiet") for x in rep.quiet_windows[1:]]
                            + [(x, "loud") for x in rep.loud_windows[:2]]):
                tt, vv = window(con, w["start_epoch"], w["end_epoch"])
                if not len(vv):
                    continue
                a2 = vv[:, 0:3]
                lin2 = vv[:, 3:6]
                g2 = a2 - lin2
                # the phantom offset lives in the LINEAR channel: |mean(linear)|
                raw = float(np.sqrt((lin2.mean(axis=0) ** 2).sum())) / G0 * 1000.0
                r = (k * a2 - g2).mean(axis=0)
                results.append({
                    "window": w["start_utc"], "kind": kind,
                    "raw_offset_mg": float(raw),
                    "corrected_offset_mg": float(np.sqrt((r ** 2).sum()) / G0 * 1000.0),
                    "correction_factor": float(raw / max(np.sqrt((r ** 2).sum())
                                                         / G0 * 1000.0, 1e-9)),
                })
            rep.residual["held_out_gain_test"] = {
                "gain_fitted_on": rep.quiet_windows[0]["start_utc"],
                "gain": float(k),
                "results": results,
                "note": ("The gain is fitted on one window and applied to others. "
                         "If the residual lands near the site noise floor, a "
                         "one-off calibration is enough and the detector does not "
                         "need an adaptive baseline to remove this offset."),
            }

    # ---- 6. spectrum on the best quiet window ---------------------------
    if rep.quiet_windows:
        q = rep.quiet_windows[0]
        t, v = window(con, q["start_epoch"], q["end_epoch"])
        rep.spectrum["window"] = q
        rep.spectrum["gaps"] = gap_report(t)
        # keep only a gap-free stretch, then resample to the nominal rate
        runs = contiguous_runs(t, max_gap=0.3)
        if runs:
            a, b = max(runs, key=lambda r: r[1] - r[0])
            ts, vs = t[a:b], v[a:b]
            rep.spectrum["used_span_s"] = float(ts[-1] - ts[0])
            grid, gv = resample_uniform(ts, vs, NOMINAL_HZ)
            rep.spectrum["resampled_n"] = int(len(grid))
            rep.spectrum["bands"] = {}
            for j, name in zip((3, 4, 5, 6, 7, 8), LIN + GYR):
                r = per_band_rms(gv[:, j], NOMINAL_HZ)
                if not r:
                    continue
                r["unit"] = "m/s^2" if name in LIN else "rad/s"
                if name in GYR:                     # gyro reads better in deg/s
                    for k, val in list(r.items()):
                        if isinstance(val, dict):
                            val["rms_dps"] = float(np.degrees(val["rms"]))
                rep.spectrum["bands"][name] = r

        # ---- per-sample gyro exceedance: the decisive test of 0.8 dps ----
        # A threshold is only a discriminator if a STILL phone stays under it.
        gm = np.degrees(np.sqrt((v[:, 6:9] ** 2).sum(axis=1)))
        rep.gyro["quiet_sample_exceedance"] = {
            "n": int(len(gm)),
            "percentiles_dps": {f"p{p}": float(np.percentile(gm, p))
                                for p in (50, 90, 99, 99.9, 100)},
            "mean_dps": float(gm.mean()),
            "rms_dps": float(np.sqrt((gm ** 2).mean())),
            "fraction_above_dps": {str(t): float((gm > t).mean())
                                   for t in (0.8, 1.0, 2.0, 5.0, 10.0)},
            "verdict": ("`handling_gyro_dps = 0.8` is only usable if this "
                        "fraction is small. If it is not, the threshold does "
                        "not measure handling -- it measures the sensor."),
        }

    if args.json:
        with open(args.json, "w", encoding="utf-8") as fh:
            fh.write(rep.to_json())
        print(f"[written] {args.json}", file=sys.stderr)
    summarise(rep)
    con.close()
    return 0


def summarise(rep: Report) -> None:
    m = rep.meta
    print("=" * 74)
    print("VREM node — noise characterisation")
    print("=" * 74)
    print(f"  {m['rows']:,} rows  {m['start_utc']} -> {m['end_utc']}")
    print(f"  {m['span_days']} days  {m['mean_rate_hz']} Hz effective  "
          f"{m['coverage_pct']}% of minutes have data")

    print("\n-- the phantom offset: which magnitude is wrong? --")
    r = rep.residual
    print(f"  |accelerometer| = {r['accel_magnitude_mean']:.5f} m/s^2  "
          f"({r['accel_error_pct']:+.3f} % vs G0)")
    print(f"  |gravity|       = {r['gravity_magnitude_mean']:.5f} m/s^2  "
          f"({r['gravity_error_pct']:+.3f} % vs G0)")
    print(f"  ratio           = {r['ratio_accel_over_gravity']:.6f}")
    print(f"  implied accel gain correction = {r['implied_accel_gain_correction']:.6f}")
    print(f"  gain-corrected linear mean (m/s^2) = "
          + ", ".join(f"{x:+.4f}" for x in r["gain_corrected_linear_mean"]))
    hg = r.get("held_out_gain_test")
    if hg:
        print(f"  held-out gain test — fit on {hg['gain_fitted_on']}, "
              f"gain {hg['gain']:.6f}, applied elsewhere:")
        for x in hg["results"]:
            print(f"    {x['window'][:16]} [{x['kind']:5}] "
                  f"raw {x['raw_offset_mg']:7.2f} mg -> corrected "
                  f"{x['corrected_offset_mg']:6.2f} mg  "
                  f"({x['correction_factor']:.0f}x better)")

    print("\n-- per-axis DC offset (linear channel) --")
    for name in LIN:
        a = rep.axes[name]
        print(f"  {name}: mean {a['mean']:+.4f} m/s^2   wanders "
              f"{a['offset_drift_g']*1000:.2f} mg peak-to-peak")
    for name in LIN:
        d = rep.drift.get(name)
        if d:
            print(f"  {name}: trend {d['slope_per_day_g']:+.5f} g/day   "
                  f"range {d['range_g']*1000:.2f} mg   "
                  f"residual scatter {d['residual_std_g']*1000:.3f} mg")

    print("\n-- gyroscope vs the legacy 0.8 dps threshold --")
    g = rep.gyro
    ex = g.get("quiet_sample_exceedance")
    if ex:
        print(f"  still phone, quiet window: |gyro| median {ex['percentiles_dps']['p50']:.3f} dps, "
              f"rms {ex['rms_dps']:.3f} dps")
        for t, f in ex["fraction_above_dps"].items():
            print(f"    above {t:>5} dps: {100*f:6.2f} % of samples")
    b = g.get("bimodality")
    if b:
        print(f"  bimodal: quiet state {b['quiet_state_dps']:.3f} dps, "
              f"loud state {b['loud_state_dps']:.3f} dps ({b['gap_ratio']:.1f}x)")

    print("\n-- spectrum on the quietest window --")
    s = rep.spectrum
    if s.get("bands"):
        print(f"  {s['window']['start_utc']}  ({s.get('used_span_s',0):.0f} s gap-free)")
        for name, bnds in s["bands"].items():
            cells = " ".join(f"{k}={bnds[k]['rms']:.5f}" for k in
                             ("0-0.5", "0.5-2", "2-5", "5-8", "8-10"))
            print(f"  {name}: {cells}   dominant {bnds.get('dominant_hz',0):.3f} Hz")

    print("\n-- quietest windows --")
    for w in rep.quiet_windows[:3]:
        print(f"  {w['start_utc']}  lz scatter {w['lz_std_mean_g']*1000:.3f} mg")
    print("-- loudest windows --")
    for w in rep.loud_windows[:3]:
        print(f"  {w['start_utc']}  lz scatter {w['lz_std_mean_g']*1000:.3f} mg")
    print()


if __name__ == "__main__":
    raise SystemExit(main())
