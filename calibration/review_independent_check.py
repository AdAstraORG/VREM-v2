#!/usr/bin/env python3
"""Independent audit of fit_results.json. Does NOT import fit_model.py."""
import csv, json, math
from pathlib import Path

BASE = Path(__file__).resolve().parent
HOLDOUT = "us1000gez7"

rows = list(csv.DictReader((BASE / "data" / "pairs.csv").open(encoding="utf-8")))
cat = {r["id"]: r for r in csv.DictReader((BASE / "data" / "catalog.csv").open(encoding="utf-8"))}
res = json.loads((BASE / "fit_results.json").read_text(encoding="utf-8"))

P = []
for r in rows:
    ev = cat[r["event_id"]]
    P.append(dict(eid=r["event_id"], sta=r["station"], M=float(r["mag"]),
                  R=float(r["dist_hypo_km"]), dep=float(ev["depth_km"]),
                  y=math.log10(float(r["pgv_ms"]))))
tr = [p for p in P if p["eid"] != HOLDOUT]
ho = [p for p in P if p["eid"] == HOLDOUT]
print(f"[0] rows={len(P)} train={len(tr)} holdout={len(ho)} train_events={len({p['eid'] for p in tr})}")

def det3(m):
    return (m[0][0]*(m[1][1]*m[2][2]-m[1][2]*m[2][1])
          - m[0][1]*(m[1][0]*m[2][2]-m[1][2]*m[2][0])
          + m[0][2]*(m[1][0]*m[2][1]-m[1][1]*m[2][0]))

def ols(rs):
    X = [[1.0, p["M"], math.log10(p["R"])] for p in rs]
    y = [p["y"] for p in rs]
    A = [[sum(r[i]*r[j] for r in X) for j in range(3)] for i in range(3)]
    b = [sum(r[i]*yi for r, yi in zip(X, y)) for i in range(3)]
    out = []
    for i in range(3):
        Ai = [[(b[j] if c == i else A[j][c]) for c in range(3)] for j in range(3)]
        out.append(det3(Ai)/det3(A))
    return out

def ch(M, dep, R):
    x = max(R - 10.0**(0.5*M - 1.85)/2.0, 1e-9)
    return (0.58*M + 0.0038*dep - 1.29 - math.log10(x + 0.0028*10.0**(0.5*M)) - 0.002*x
            + math.log10(1.31) - 2.0)

def rms(v):
    return math.sqrt(sum(x*x for x in v)/len(v))

wt = ols(tr)
w18 = ols(P)
rep = res["models"]["wu-refit"]["params"]
rv = [rep["a"], rep["b"], -rep["c"]]
print(f"[1a] wu train-only  = ({wt[0]:.6f},{wt[1]:.6f},{-wt[2]:.6f})  "
      f"reported=({rep['a']},{rep['b']},{rep['c']})  "
      f"match={all(abs(x-y)<5e-6 for x,y in zip(wt,rv))}")
print(f"[1b] wu all-18      = ({w18[0]:.6f},{w18[1]:.6f},{-w18[2]:.6f})  "
      f"differs_from_reported={not all(abs(x-y)<5e-6 for x,y in zip(w18,rv))}")

rt = [p["y"] - ch(p["M"], p["dep"], p["R"]) for p in tr]
kt = sum(rt)/len(rt)
k18 = (sum(rt) + sum(p["y"] - ch(p["M"], p["dep"], p["R"]) for p in ho))/len(P)
rk = res["models"]["si-midorikawa-adjustment"]["params"]["k_log10"]
print(f"[2a] k train-only   = {kt:.6f}  reported={rk}  match={abs(kt-rk)<5e-6}")
print(f"[2b] k all-18       = {k18:.6f}  differs_from_reported={abs(k18-rk)>5e-6}")

def wp(p, c):
    return c[0] + c[1]*p["M"] + c[2]*math.log10(p["R"])

J = res["models"]
print(f"[2c] train RMS wu/sm-cal/sm-raw = "
      f"{rms([p['y']-wp(p,wt) for p in tr]):.6f}/"
      f"{rms([x-kt for x in rt]):.6f}/{rms(rt):.6f}  reported "
      f"{J['wu-refit']['train']['rms_log10']}/"
      f"{J['si-midorikawa-adjustment']['train_calibrated']['rms_log10']}/"
      f"{J['si-midorikawa-adjustment']['train_raw']['rms_log10']}")
for p in ho:
    raw = ch(p["M"], p["dep"], p["R"])
    js = next(s for s in res["holdout2018"]["stations"] if s["station"] == p["sta"])
    print(f"     {p['sta']}: wu_res {p['y']-wp(p,wt):+.6f} (json {js['wu_refit_resid_log10']:+.6f})"
          f"  raw_res {p['y']-raw:+.6f} (json {js['sm_raw_resid_log10']:+.6f})"
          f"  cal_res {p['y']-raw-kt:+.6f} (json {js['sm_calibrated_resid_log10']:+.6f})")
hw = rms([p["y"]-wp(p,wt) for p in ho])
hr = rms([p["y"]-ch(p["M"],p["dep"],p["R"]) for p in ho])
hc = rms([p["y"]-ch(p["M"],p["dep"],p["R"])-kt for p in ho])
print(f"[2e] holdout RMS wu/raw/cal = {hw:.6f}/{hr:.6f}/{hc:.6f}  reported "
      f"{J['wu-refit']['holdout_rms_log10']}/{J['si-midorikawa-adjustment']['holdout_raw_rms_log10']}"
      f"/{J['si-midorikawa-adjustment']['holdout_calibrated_rms_log10']}")

ar = [abs(p["y"]-ch(p["M"],p["dep"],p["R"])-kt) for p in ho]
rt_cal = rms([x-kt for x in rt])
ok1 = len(tr) >= res["verdict_criteria"]["min_train_pairs"]
ok2 = max(ar) <= 0.6
ok3 = hc/rt_cal <= 2.0
print(f"[3] verdict: n_train>=12 -> {ok1}; max|resid| {max(ar):.6f}<=0.6 -> {ok2}; "
      f"ratio {hc/rt_cal:.4f}<=2 -> {ok3};  criteria imply "
      f"'{'true' if (ok1 and ok2 and ok3) else 'NOT true'}';  json='{res['verdict']['calibrated']}'")

print(f"[4a] margin: max|resid| {0.6-max(ar):.4f} dex from threshold (x{10**(0.6-max(ar)):.3f}), "
      f"{100*max(ar)/0.6:.1f}% of budget")
kf = 0.220396 - 0.6
print(f"[4b] verdict flips to 'partial' if k < {kf:.4f}; k_train={kt:.4f} "
      f"(headroom {kt-kf:.4f} dex)")
kby = {}
for p in tr:
    kby.setdefault(p["eid"], []).append(p["y"] - ch(p["M"], p["dep"], p["R"]))
print("[4c] leave-one-event-out:")
for eid in sorted(kby, key=lambda e: sum(x for e2, rr in kby.items() if e2 != e for x in rr)/14):
    keep = [x for e2, rr in kby.items() if e2 != eid for x in rr]
    kk = sum(keep)/len(keep)
    # wave-3: SDV raw resid recomputed from the CORRECTED pairs (served-stream
    # gain): -0.545355 dex (the wave-2 value 0.220396 was the inflated x5.83
    # observation -- stale after the gain fix). resid = raw - k.
    sdv = -0.545355 - kk
    print(f"     drop {eid}: k={kk:+.4f}  SDV resid={sdv:+.3f}"
          f"{'  << FLIPS to partial' if abs(sdv) > 0.6 else ''}")

for key in ("M", "R", "dep"):
    a = (min(p[key] for p in tr), max(p[key] for p in tr))
    b = (min(p[key] for p in ho), max(p[key] for p in ho))
    print(f"[5a] {key}: train {a[0]:.2f}-{a[1]:.2f}  holdout {b[0]:.2f}-{b[1]:.2f}  "
          f"inside={a[0] <= b[0] and b[1] <= a[1]}")
print(f"[5b] effective n: {len(kby)} events x 2 stations; wu-refit 3 params on 16 pairs "
      f"({len(kby)} event means); SM 1 param")
print(f"[5c] unit sanity: raw chain bias {kt:+.3f} dex (cm-vs-m slip would be ~2 dex); "
      f"PGA/PGV ratios: " + ", ".join(f"{float(r['pga_ms2_approx'])/float(r['pgv_ms']):.0f}/s"
                                      for r in rows[:4]))
