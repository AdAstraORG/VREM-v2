#!/usr/bin/env python3
"""Independent review of VREM calibration wave 2 (read-only on the artifacts).

Checks, all offline:
  1. stations_history.json epochs vs the cached EarthScope StationXML
     (data/station_xml_raw/*.xml): same loc, start, end, sensitivity?
  2. pairs.csv: for every row, resolve the gain epoch exactly like
     build_dataset.pick_history_epoch does; report resolved loc/gain/fs and
     the fs implied by n_samples (210 s window). Flag rows where the served
     stream's sample rate belongs to a DIFFERENT epoch/location than the
     applied gain (gain/stream mismatch), with the implied inflation factor.
  3. Duplicate-event check: pairwise catalog time gaps (< 12 h flagged) and
     the epicentral separation for flagged pairs.
  4. Independent recomputation of the Si-Midorikawa fit (k, holdout resid,
     margin, verdict) straight from pairs.csv + catalog.csv, compared against
     fit_results.json. Also: mean chain residual over ALL 32 pairs (does k
     include the holdout?) and over the wave-1 16 train pairs.
  5. Counterfactuals (in-memory only, nothing is written to the dataset):
     a) correct the 2017-2018 IU.SDV pairs to the loc-10 (STS-2) gain,
     b) drop the usp000gwtx IU.SDV pair,
     c) drop every SDV pair older than 2014 (sensitivity-epoch skeptic view).
"""
from __future__ import annotations

import csv
import json
import math
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from pathlib import Path

CAL = Path(__file__).resolve().parents[1]
DATA = CAL / "data"
NS = {"f": "http://www.fdsn.org/xml/station/1"}
WINDOW_S = 210.0

# ------------------------------------------------------------------ helpers

def parse_iso(ts: str) -> datetime:
    s = ts.strip().replace("Z", "+00:00")
    try:
        dt = datetime.fromisoformat(s)
    except ValueError:
        head, _, frac = s.partition(".")
        frac = "".join(ch for ch in frac if ch.isdigit())[:6]
        dt = datetime.fromisoformat(f"{head}.{frac}" if frac else head)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def haversine_km(lat1, lon1, lat2, lon2):
    rad = math.pi / 180.0
    p1, p2 = lat1 * rad, lat2 * rad
    dphi = (lat2 - lat1) * rad
    dlmb = (lon2 - lon1) * rad
    a = math.sin(dphi / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dlmb / 2) ** 2
    return 2 * 6371.0088 * math.asin(math.sqrt(a))


def covers(ep, t):
    return ep["start"] <= t and (ep["end"] is None or t < ep["end"])


def pick_history_epoch(epochs, t):
    """Replica of build_dataset.pick_history_epoch (loc 00 > '' > other)."""
    covering = [ep for ep in epochs if covers(ep, t)]
    if not covering:
        return None
    def rank(ep):
        cls = 0 if ep["loc"] == "00" else (1 if ep["loc"] == "" else 2)
        return (cls, -ep["start"].timestamp())
    return sorted(covering, key=rank)[0]


# --------------------------------------------------------- Si-Midorikawa chain

def sm_chain_log10_pgv_ms(mag, depth_km, r_hypo_km):
    L = 10.0 ** (0.5 * mag - 1.85) / 2.0
    x = r_hypo_km - L
    if x < 1.0:
        x = 1.0
    pseudo = 0.0028 * 10.0 ** (0.5 * mag)
    log10_pgv600_cm_s = (0.58 * mag + 0.0038 * depth_km - 1.29
                         - math.log10(x + pseudo) - 0.002 * x)
    return log10_pgv600_cm_s + math.log10(1.31) + math.log10(1e-2)


def rms(vals):
    return math.sqrt(sum(v * v for v in vals) / len(vals))


# ------------------------------------------------------------------- 1. XML

print("=" * 78)
print("CHECK 1  stations_history.json vs cached StationXML (station_xml_raw/)")
print("=" * 78)
xml_epochs = {}
for name in ("sdv_merged.xml", "grgr_merged.xml"):
    root = ET.fromstring((DATA / "station_xml_raw" / name).read_text(encoding="utf-8"))
    for net in root.iter("{http://www.fdsn.org/xml/station/1}Network"):
        for sta in net.iter("{http://www.fdsn.org/xml/station/1}Station"):
            for cha in sta.iter("{http://www.fdsn.org/xml/station/1}Channel"):
                if cha.get("code") != "BHZ":
                    continue
                sens = cha.find("f:Response/f:InstrumentSensitivity/f:Value", NS)
                fs = cha.get("sampleRate")
                key = (net.get("code"), sta.get("code"), cha.get("locationCode") or "",
                       cha.get("startDate"), cha.get("endDate"))
                xml_epochs[key] = {
                    "sens": float(sens.text) if sens is not None and sens.text else None,
                    "fs": float(fs) if fs else None,
                }
print(f"XML BHZ epochs found: {len(xml_epochs)}")

hist = json.loads((DATA / "stations_history.json").read_text(encoding="utf-8"))
ok = bad = 0
for h in hist:
    key = (h["network"], h["station"], h["location_code"] or "", h["start"], h["end"])
    m = xml_epochs.get(key)
    if m is None:
        print(f"  MISMATCH (not in XML): {key}")
        bad += 1
        continue
    if m["sens"] is None or h["sensitivity_counts_per_ms"] is None:
        print(f"  MISSING SENS: {key}")
        bad += 1
        continue
    rel = abs(m["sens"] - h["sensitivity_counts_per_ms"]) / h["sensitivity_counts_per_ms"]
    if rel > 1e-9:
        print(f"  SENS DIFF {key}: xml={m['sens']:.6e} json={h['sensitivity_counts_per_ms']:.6e}")
        bad += 1
    else:
        ok += 1
print(f"  history epochs matching XML exactly: {ok}/{len(hist)} (mismatches: {bad})")

xml_by_sta = {}
for (net, sta, loc, s, e), m in xml_epochs.items():
    xml_by_sta.setdefault((net, sta), []).append({
        "loc": loc, "start": parse_iso(s), "end": parse_iso(e) if e else None,
        "gain": m["sens"], "fs": m["fs"],
    })

# ------------------------------------------------------------------ 2. pairs

print()
print("=" * 78)
print("CHECK 2  pairs.csv epoch resolution (build_dataset.pick_history_epoch logic)")
print("=" * 78)
catalog = {}
with (DATA / "catalog.csv").open(newline="", encoding="utf-8") as fh:
    for row in csv.DictReader(fh):
        catalog[row["id"]] = {
            "time": parse_iso(row["time_iso"]), "time_iso": row["time_iso"],
            "lat": float(row["lat"]), "lon": float(row["lon"]),
            "depth": float(row["depth_km"]), "mag": float(row["mag"]),
            "place": row["place"],
        }
pairs = []
with (DATA / "pairs.csv").open(newline="", encoding="utf-8") as fh:
    for row in csv.DictReader(fh):
        row["time"] = parse_iso(row["time_iso"])
        pairs.append(row)
print(f"pairs: {len(pairs)} rows, {len({p['event_id'] for p in pairs})} events")

# Sample-rate knowledge: the merged XML carries no sampleRate attribute, so
# take fs from stations.json (EarthScope 2018-2026 loc-00 query) and extend it
# with what the pairs.csv sample counts themselves imply per (sta, loc, era).
fs_know = {}
with (DATA / "stations.json").open(encoding="utf-8") as fh:
    for ep in json.loads(fh.read())["stations"]:
        fs_know[(ep["net"], ep["sta"], ep["loc"] or "",
                 parse_iso(ep["epoch_start"]),
                 parse_iso(ep["epoch_end"]) if ep["epoch_end"] else None)] = ep["sample_rate_hz"]

def known_fs(net, sta, loc, t):
    for (n, s, l, s0, e0), fs in fs_know.items():
        if (n, s, l) == (net, sta, loc) and s0 <= t and (e0 is None or t < e0):
            return fs
    return None

flagged = []
pmap = {}
for p in pairs:
    net, sta = p["station"].split(".")
    eps = xml_by_sta.get((net, sta))
    ep = pick_history_epoch(eps, p["time"])
    implied_fs = float(p["n_samples"]) / WINDOW_S
    note = ""
    if ep is None:
        note = "NO EPOCH"
    else:
        ep_fs = ep["fs"] or known_fs(net, sta, ep["loc"], p["time"])
        if ep_fs and abs(ep_fs - implied_fs) >= 0.01:
            same_fs = [e for e in eps if e["fs"] and abs(e["fs"] - implied_fs) < 0.01
                       and covers(e, p["time"])]
            # also allow fs inferred from the served stream itself (loc 10 eras)
            if not same_fs and implied_fs == 40.0:
                same_fs = [e for e in eps if e["loc"] not in ("00", "") and covers(e, p["time"])
                           and e["gain"] != ep["gain"]]
            if same_fs:
                other = same_fs[0]
                factor = ep["gain"] / other["gain"]
                note = (f"GAIN/STREAM MISMATCH: applied loc'{ep['loc']}' fs={ep_fs:g} "
                        f"gain={ep['gain']:.6e}; stream fs={implied_fs:g} matches "
                        f"loc'{other['loc']}' gain={other['gain']:.6e} "
                        f"-> PGV inflated x{factor:.4f} (+{math.log10(factor):.4f} dex)"
                        if factor > 1 else
                        f"GAIN/STREAM MISMATCH: applied loc'{ep['loc']}' fs={ep_fs:g} "
                        f"gain={ep['gain']:.6e}; stream fs={implied_fs:g} matches "
                        f"loc'{other['loc']}' gain={other['gain']:.6e} "
                        f"-> PGV deflated x{1/factor:.4f} ({math.log10(factor):.4f} dex)")
                flagged.append((p, ep, other, factor))
                pmap[(p["event_id"], p["station"])] = (p, ep, other, factor)
            else:
                note = (f"fs mismatch: resolved loc'{ep['loc']}' fs={ep_fs:g} "
                        f"but stream implies fs={implied_fs:g}; no covering epoch "
                        f"at that fs")
    print(f"  {p['event_id']} {p['station']} {p['time_iso'][:10]} "
          f"gain={ep['gain'] if ep else float('nan'):13.6e} "
          f"loc='{ep['loc'] if ep else '?'}' fs_res={ep['fs'] if ep and ep['fs'] else 0:g} "
          f"n={p['n_samples']:>5s} fs_stream={implied_fs:g}  {note}")

print(f"\nflagged gain/stream mismatches: {len(flagged)}")

# ------------------------------------------------------------ 3. duplicates

print()
print("=" * 78)
print("CHECK 3  duplicate / aftershock check (catalog pairwise time gaps)")
print("=" * 78)
evs = sorted(catalog.items(), key=lambda kv: kv[1]["time"])
near = []
for i, (id1, e1) in enumerate(evs):
    for id2, e2 in evs[i + 1:]:
        dt = (e2["time"] - e1["time"]).total_seconds()
        if dt < 12 * 3600:
            de = haversine_km(e1["lat"], e1["lon"], e2["lat"], e2["lon"])
            near.append((dt / 3600, de, id1, e1, id2, e2))
for dt_h, de, id1, e1, id2, e2 in near:
    print(f"  {id1} (M{e1['mag']}) <-> {id2} (M{e2['mag']}): dt={dt_h:.2f} h, "
          f"epicentral {de:.0f} km  [{e1['place'][:32]}] / [{e2['place'][:32]}]")
in_pairs = {p["event_id"] for p in pairs}
print(f"  flagged near-in-time pairs: {len(near)}; both members present in "
      f"pairs.csv: {sum(1 for _, _, a, _, b, _ in near if a in in_pairs and b in in_pairs)}")
tcat = all(p["time_iso"] == catalog[p["event_id"]]["time_iso"] for p in pairs)
print(f"  every pairs.csv time_iso equals its catalog time: {tcat}")

# ------------------------------------------------- 4. independent refit

print()
print("=" * 78)
print("CHECK 4  independent recomputation of the fit (train = 30, holdout = 2)")
print("=" * 78)
HOLDOUT = "us1000gez7"
rows = []
for p in pairs:
    c = catalog[p["event_id"]]
    rows.append({
        "id": p["event_id"], "sta": p["station"], "M": float(p["mag"]),
        "depth": c["depth"], "r": float(p["dist_hypo_km"]),
        "y": math.log10(float(p["pgv_ms"])),
        "role": "holdout" if p["event_id"] == HOLDOUT else "train",
    })
train = [r for r in rows if r["role"] == "train"]
hold = [r for r in rows if r["role"] == "holdout"]
res = [r["y"] - sm_chain_log10_pgv_ms(r["M"], r["depth"], r["r"]) for r in train]
k = sum(res) / len(res)
print(f"  k (30 train pairs, SM chain)      = {k:+.6f}  "
      f"[fit_results.json says -0.471991]")
res_all = [r["y"] - sm_chain_log10_pgv_ms(r["M"], r["depth"], r["r"]) for r in rows]
print(f"  mean chain resid over ALL 32 pairs = {sum(res_all)/len(res_all):+.6f} "
      f"(must differ from k -> holdout NOT in the fit)")
for r in hold:
    raw = sm_chain_log10_pgv_ms(r["M"], r["depth"], r["r"])
    print(f"  holdout {r['sta']}: obs={r['y']:+.6f} raw={raw:+.6f} "
          f"cal={raw + k:+.6f} resid={r['y'] - raw - k:+.6f}")
worst = max(abs(r["y"] - sm_chain_log10_pgv_ms(r["M"], r["depth"], r["r"]) - k) for r in hold)
tr_rms = rms([r["y"] - sm_chain_log10_pgv_ms(r["M"], r["depth"], r["r"]) - k for r in train])
ho_rms = rms([r["y"] - sm_chain_log10_pgv_ms(r["M"], r["depth"], r["r"]) - k for r in hold])
margin = (0.60 - worst) / 0.60 * 100
print(f"  worst |resid|={worst:.4f}  train RMS={tr_rms:.4f}  holdout RMS={ho_rms:.4f} "
      f"(ratio {ho_rms/tr_rms:.2f})  margin={margin:+.1f}%")
verdict = ("true" if worst <= 0.60 and ho_rms / tr_rms <= 2.0
           else "partial" if worst <= 1.0 else "false")
print(f"  mechanical verdict: {verdict}  [fit_results.json says partial / -15.4%]")

# wave-1 reproduction from pairs_wave1.csv
w1 = []
with (DATA / "pairs_wave1.csv").open(newline="", encoding="utf-8") as fh:
    for row in csv.DictReader(fh):
        c = catalog[row["event_id"]]
        w1.append({"id": row["event_id"], "sta": row["station"],
                   "M": float(row["mag"]), "depth": c["depth"],
                   "r": float(row["dist_hypo_km"]),
                   "y": math.log10(float(row["pgv_ms"]))})
w1_tr = [r for r in w1 if r["id"] != HOLDOUT]
w1_ho = [r for r in w1 if r["id"] == HOLDOUT]
w1_res = [r["y"] - sm_chain_log10_pgv_ms(r["M"], r["depth"], r["r"]) for r in w1_tr]
w1_k = sum(w1_res) / len(w1_res)
w1_worst = max(abs(r["y"] - sm_chain_log10_pgv_ms(r["M"], r["depth"], r["r"]) - w1_k)
               for r in w1_ho)
w1_margin = (0.60 - w1_worst) / 0.60 * 100
print(f"  wave1 k recomputed = {w1_k:+.6f} [reference -0.336563], worst holdout "
      f"|resid|={w1_worst:.4f} [0.557], margin={w1_margin:+.1f}% [7.2%]")

# ------------------------------------------------------- 5. counterfactuals

print()
print("=" * 78)
print("CHECK 5  counterfactuals (in-memory only)")
print("=" * 78)

def refit(rows_in, label):
    tr = [r for r in rows_in if r["role"] == "train"]
    ho = [r for r in rows_in if r["role"] == "holdout"]
    rr = [r["y"] - sm_chain_log10_pgv_ms(r["M"], r["depth"], r["r"]) for r in tr]
    kk = sum(rr) / len(rr)
    worst = max(abs(r["y"] - sm_chain_log10_pgv_ms(r["M"], r["depth"], r["r"]) - kk)
                for r in ho)
    tr_r = rms([r["y"] - sm_chain_log10_pgv_ms(r["M"], r["depth"], r["r"]) - kk for r in tr])
    ho_r = rms([r["y"] - sm_chain_log10_pgv_ms(r["M"], r["depth"], r["r"]) - kk for r in ho])
    mg = (0.60 - worst) / 0.60 * 100
    vd = ("true" if worst <= 0.60 and ho_r / tr_r <= 2.0
          else "partial" if worst <= 1.0 else "false")
    print(f"  {label:44s} k={kk:+.4f} worst|res|={worst:.4f} margin={mg:+7.1f}% "
          f"hoRMS={ho_r:.3f} trRMS={tr_r:.3f} -> {vd}")
    return kk, worst, mg, vd

refit(rows, "baseline (as published)")

# (a) correct the gain/stream mismatches: measured PGV = counts/5.59558e9 but
# the stream's own sensitivity is 3.26284e10, so the true PGV is SMALLER by
# factor ep_gain/other_gain = 0.1715 -> y_corrected = y + log10(factor)
if flagged:
    corr = [dict(r) for r in rows]
    for r in corr:
        key = (r["id"], r["sta"])
        if key in pmap:
            r["y"] += math.log10(pmap[key][3])
    print(f"  (a) correcting {len(flagged)} mis-gained pair(s) "
          f"{sorted((r['id'], r['sta']) for r in corr if (r['id'], r['sta']) in pmap)} "
          f"to their stream's own epoch gain:")
    refit(corr, "(a) gain-corrected dataset")

# (b) drop the usp000gwtx IU.SDV pair entirely
b = [r for r in rows if not (r["id"] == "usp000gwtx" and r["sta"] == "IU.SDV")]
print("  (b) dropping the usp000gwtx IU.SDV pair "
      "(obs -5.653 dex, the LOO-dominant event):")
refit(b, "(b) without usp000gwtx IU.SDV")

# (c) skeptic: drop ALL pre-2014 IU.SDV pairs (old sensitivity epochs)
c_rows = [r for r in rows if not (r["sta"] == "IU.SDV"
                                  and catalog[r["id"]]["time"] < parse_iso("2014-01-01"))]
n_drop = len(rows) - len(c_rows)
print(f"  (c) dropping all {n_drop} pre-2014 IU.SDV pairs (old-epoch skeptic):")
refit(c_rows, "(c) without pre-2014 IU.SDV pairs")

# (d) keep only pairs whose measurement is gain/stream-consistent (subset of a)
d_rows = [r for r in rows if (r["id"], r["sta"]) not in pmap]
print(f"  (d) dropping the {len(rows) - len(d_rows)} mis-gained pairs instead of "
      f"correcting them:")
refit(d_rows, "(d) mis-gained pairs excluded")

# (e) same gain correction applied to the WAVE-1 dataset: was the wave-1
# 7.2% margin itself an artifact of the same bug?
w1_corr = []
for r in w1:
    rr = dict(r)
    key = (rr["id"], rr["sta"])
    if key in pmap:
        rr["y"] += math.log10(pmap[key][3])
    w1_corr.append(rr)
w1_tr_c = [r for r in w1_corr if r["id"] != HOLDOUT]
w1_ho_c = [r for r in w1_corr if r["id"] == HOLDOUT]
w1_res_c = [r["y"] - sm_chain_log10_pgv_ms(r["M"], r["depth"], r["r"]) for r in w1_tr_c]
w1_k_c = sum(w1_res_c) / len(w1_res_c)
w1_worst_c = max(abs(r["y"] - sm_chain_log10_pgv_ms(r["M"], r["depth"], r["r"]) - w1_k_c)
                 for r in w1_ho_c)
w1_margin_c = (0.60 - w1_worst_c) / 0.60 * 100
print(f"  (e) wave-1 dataset with the same 3 pairs gain-corrected: "
      f"k={w1_k_c:+.4f} worst|res|={w1_worst_c:.4f} margin={w1_margin_c:+.1f}% "
      f"[published wave-1: k=-0.3366 worst=0.557 margin=+7.2%]")
