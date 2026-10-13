#!/usr/bin/env python3
"""Emit the committed, decimated dataset from the raw archive.

    python node/noise/make_dataset.py --db <archive.db> --out node/noise/data

The archive is 1.3 GB and is not in the repository. This writes the small,
documented subset that IS, so a reader can reproduce the headline numbers
without the archive and so tests have real data to run against.

**The windows are chosen by a rule, not by hand.** Quietest and loudest are
found by ranking per-minute scatter on `lz`, exactly as `characterise.py` does.
Nothing here is picked to look good; re-run it against a different archive and
it will pick whatever that archive's quietest and loudest minutes are.

**Decimation is lossy and the loss is stated.** `--decimate` averages into
fixed buckets, which is a boxcar low-pass; the corner frequency is recorded in
`data/README.md`. Full-rate windows are written unfiltered.

Offline tier: may import numpy.
"""

from __future__ import annotations

import argparse
import gzip
import math
import sqlite3
import sys

import numpy as np

G0 = 9.80665
AXES = ["ax", "ay", "az", "lx", "ly", "lz", "gx", "gy", "gz"]
HEADER = "t," + ",".join(AXES)
CHUNK = 500_000


def connect(path: str, immutable: bool) -> sqlite3.Connection:
    uri = f"file:{path}?mode=ro" + ("&immutable=1" if immutable else "")
    return sqlite3.connect(uri, uri=True, timeout=30)


def minute_scatter(con):
    """Per-minute count and lz std, the same rule characterise.py ranks on."""
    t0, t1 = con.execute("SELECT MIN(t), MAX(t) FROM raw_frames").fetchone()
    m0 = int(t0 // 60)
    nb = int(t1 // 60) + 1 - m0
    cnt = np.zeros(nb, dtype=np.int64)
    s = np.zeros(nb)
    sq = np.zeros(nb)
    cur = con.execute("SELECT t, lz FROM raw_frames ORDER BY t")
    while True:
        rows = cur.fetchmany(CHUNK)
        if not rows:
            break
        a = np.asarray(rows, dtype=np.float64)
        idx = (a[:, 0] // 60.0).astype(np.int64) - m0
        cnt += np.bincount(idx, minlength=nb)
        s += np.bincount(idx, weights=a[:, 1], minlength=nb)
        sq += np.bincount(idx, weights=a[:, 1] ** 2, minlength=nb)
    keep = cnt > 0
    mean = np.zeros(nb)
    std = np.full(nb, np.inf)
    mean[keep] = s[keep] / cnt[keep]
    std[keep] = np.sqrt(np.maximum(sq[keep] / cnt[keep] - mean[keep] ** 2, 0.0))
    return (np.arange(nb) + m0) * 60, cnt, std


def pick_window(minutes, cnt, std, want: str, span_min: int):
    """First contiguous `span_min` of live minutes that is quietest/loudest."""
    live = np.isfinite(std)
    order = np.argsort(std) if want == "quiet" else np.argsort(-std)
    for start in order:
        if not live[start]:
            continue
        lo = hi = int(start)
        ok = True
        while hi - lo + 1 < span_min:
            if hi + 1 < len(live) and live[hi + 1]:
                hi += 1
            elif lo - 1 >= 0 and live[lo - 1]:
                lo -= 1
            else:
                ok = False
                break
        if ok:
            return float(minutes[lo]), float(minutes[hi] + 60), float(
                std[lo:hi + 1].mean())
    raise SystemExit(f"no contiguous {span_min}-minute {want} window found")


def write_window(con, path: str, t_a: float, t_b: float, decimate: float,
                 note: str) -> dict:
    rows = con.execute(
        "SELECT t, " + ", ".join(AXES) + " FROM raw_frames "
        "WHERE t >= ? AND t < ? ORDER BY t", (t_a, t_b)).fetchall()
    if not rows:
        return {}
    a = np.asarray(rows, dtype=np.float64)
    if decimate > 0:
        bucket = np.floor((a[:, 0] - a[0, 0]) * decimate).astype(np.int64)
        nb = int(bucket.max()) + 1
        out = np.zeros((nb, len(AXES) + 1))
        cnt = np.maximum(np.bincount(bucket, minlength=nb), 1)
        for j in range(len(AXES)):
            out[:, j + 1] = np.bincount(bucket, weights=a[:, j + 1],
                                        minlength=nb) / cnt
        out[:, 0] = a[0, 0] + (np.arange(nb) + 0.5) / decimate
        a = out
    with gzip.open(path, "wt", newline="", encoding="utf-8") as fh:
        fh.write(f"# {note}\n")
        fh.write(HEADER + "\n")
        for row in a:
            fh.write(",".join(f"{v:.6f}" for v in row) + "\n")
    return {"rows": int(len(a)), "start": float(a[0, 0]),
            "end": float(a[-1, 0]), "decimate_hz": decimate or None}


def iso(epoch: float) -> str:
    import datetime as dt
    return dt.datetime.fromtimestamp(epoch, dt.timezone.utc).strftime(
        "%Y-%m-%d %H:%M:%S UTC")


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--db", required=True)
    ap.add_argument("--immutable", action="store_true")
    ap.add_argument("--out", required=True)
    ap.add_argument("--span-min", type=int, default=10)
    args = ap.parse_args(argv)

    con = connect(args.db, args.immutable)
    minutes, cnt, std = minute_scatter(con)

    qa, qb, qs = pick_window(minutes, cnt, std, "quiet", args.span_min)
    la, lb, ls = pick_window(minutes, cnt, std, "loud", args.span_min)
    print(f"quiet window {iso(qa)} -> {iso(qb)}  lz scatter {qs/G0*1000:.3f} mg")
    print(f"loud  window {iso(la)} -> {iso(lb)}  lz scatter {ls/G0*1000:.3f} mg")

    made = {
        "quiet-20hz-10min.csv.gz": write_window(
            con, f"{args.out}/quiet-20hz-10min.csv.gz", qa, qb, 0.0,
            f"quietest {args.span_min} min by per-minute lz scatter "
            f"({iso(qa)}), full rate, no filtering"),
        "handling-20hz-10min.csv.gz": write_window(
            con, f"{args.out}/handling-20hz-10min.csv.gz", la, lb, 0.0,
            f"loudest {args.span_min} min by per-minute lz scatter "
            f"({iso(la)}), full rate. Contains handling and building noise; "
            f"the archive holds no real earthquake this large"),
        "quiet-1hz.csv.gz": write_window(
            con, f"{args.out}/quiet-1hz.csv.gz",
            qa - 43200.0, qa + 43200.0, 1.0,
            f"24 h centred on the quietest window, decimated to 1 Hz by 1 s "
            f"boxcar mean (corner ~0.44 Hz; see data/README.md)"),
    }
    for k, v in made.items():
        if v:
            print(f"  {k}: {v['rows']:,} rows  "
                  f"{v['decimate_hz'] or 'full rate'}  "
                  f"{iso(v['start'])} -> {iso(v['end'])}")
    con.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
