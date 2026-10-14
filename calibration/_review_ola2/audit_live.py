#!/usr/bin/env python3
"""Live spot-check of pairs.csv PGVs straight from EarthScope dataselect.

For each test: request the origin-30s..+180s BHZ window at a specific
location code, decode with obspy, demean, divide by a candidate sensitivity,
and compare max|v| against the value published in pairs.csv.

Tests:
  1. us1000gfc8 IU.SDV 2018-08-22 loc=00  -> expect NO data (mismatch theory)
  2. us1000gfc8 IU.SDV 2018-08-22 loc=10  -> expect data, 8400 samples @40sps;
       PGV/(5.59558e9) must reproduce pairs.csv 7.09038e-05 (bug confirmed)
       PGV/(3.26284e10) is the gain-corrected value
  3. usp000gwtx IU.SDV 2009-05-04 loc=00  -> expect 4200 samples @20sps;
       PGV/(1.098e9) must reproduce pairs.csv 2.22401e-06 (old-epoch OK)
  4. usp000h65y CU.GRGR 2010-01-15 loc='' -> expect 8400 samples @40sps;
       PGV/(2.4478e9) must reproduce pairs.csv 1.13378e-04 (GRGR legacy OK)
  5. us10007ggp IU.SDV 2016-12-06 loc=00  -> expect 4200 samples @20sps
       (proves loc-00 availability is patchy in 2015-2020, not absent)
Requests spaced 1.5 s apart.  Read-only; writes nothing outside _review_ola2.
"""
import io
import json
import time
import urllib.parse
import urllib.request
from pathlib import Path

import numpy as np
from obspy import read as obspy_read

HERE = Path(__file__).resolve().parent
DATA = HERE.parent / "data"
URL = "https://service.earthscope.org/fdsnws/dataselect/1/query"
UA = "VREM-calibration-review/0.1 (independent wave-2 audit)"

pairs = {}
with (DATA / "pairs.csv").open(newline="", encoding="utf-8") as fh:
    import csv
    for row in csv.DictReader(fh):
        pairs[(row["event_id"], row["station"])] = row

TESTS = [
    ("us1000gfc8", "IU", "SDV", "00", "2018-08-22T13:27:18.490", "2018-08-22T13:30:48.490",
     [("pairs.csv", 5.59558e9), ("corrected", 3.26284e10)]),
    ("us1000gfc8", "IU", "SDV", "10", "2018-08-22T13:27:18.490", "2018-08-22T13:30:48.490",
     [("pairs.csv", 5.59558e9), ("corrected", 3.26284e10)]),
    ("usp000gwtx", "IU", "SDV", "00", "2009-05-04T09:09:50.900", "2009-05-04T09:13:20.900",
     [("pairs.csv", 1.098e9)]),
    ("usp000h65y", "CU", "GRGR", "", "2010-01-15T18:00:16.700", "2010-01-15T18:03:46.700",
     [("pairs.csv", 2.4478e9)]),
    ("us10007ggp", "IU", "SDV", "00", "2016-12-06T21:41:50.760", "2016-12-06T21:45:20.760",
     [("pairs.csv", 5.59558e9)]),
]

def fetch(net, sta, loc, t0, t1):
    params = urllib.parse.urlencode({"net": net, "sta": sta, "loc": loc, "cha": "BHZ",
                                     "start": t0, "end": t1})
    req = urllib.request.Request(f"{URL}?{params}", headers={"User-Agent": UA})
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            return resp.status, resp.read()
    except urllib.error.HTTPError as e:
        return e.code, b""

for eid, net, sta, loc, t0, t1, cands in TESTS:
    status, raw = fetch(net, sta, loc, t0, t1)
    time.sleep(1.5)
    key = (eid, f"{net}.{sta}")
    ref = pairs[key]
    print(f"{eid} {net}.{sta} loc='{loc}' {t0[:19]} -> "
          f"HTTP {status}, {len(raw)} bytes")
    if not raw:
        print(f"    no data at loc='{loc}'")
        continue
    st = obspy_read(io.BytesIO(raw), format="MSEED")
    n = sum(tr.stats.npts for tr in st)
    fs = st[0].stats.sampling_rate
    pgvs = []
    for tr in st:
        if tr.stats.npts == 0:
            continue
        tr.detrend("demean")
        pgvs.append(float(np.max(np.abs(tr.data.astype(np.float64)))))
    counts_pgv = max(pgvs)
    print(f"    decoded: {len(st)} trace(s), n={n}, fs={fs:g}")
    for label, gain in cands:
        pgv = counts_pgv / gain
        refv = float(ref["pgv_ms"])
        rel = abs(pgv - refv) / refv
        print(f"    PGV counts={counts_pgv:.6e}  /{gain:.6e} -> {pgv:.6e} m/s  "
              f"[pairs.csv {refv:.6e}] rel.diff={rel:.2e}"
              + ("  <= MATCH" if rel < 1e-5 else ""))
    print()
