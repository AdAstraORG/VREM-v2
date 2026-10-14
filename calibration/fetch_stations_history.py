#!/usr/bin/env python3
"""Fetch ALL instrument-sensitivity epochs for IU.SDV.00.BHZ and CU.GRGR.00.BHZ.

Wave 2 of the calibration widening. Wave 1 (build_dataset.py) queried the
EarthScope FDSN station service with starttime=2018-01-01, so its
data/stations.json only covers 2018+. Here we download level=response with
NO time filter and NO default epoch merging, extract every
InstrumentSensitivity epoch with xml.etree, and write
data/stations_history.json:

    [{network, station, start, end, sensitivity_counts_per_ms,
      sensor_description}, ...]  sorted by start date.

No-merge strategies, tried in order (first success wins):
  1. fdsnws + nomerge=true        (wave-2 ask URL; empirically HTTP 400:
     "Unrecognized data selection: nomerge=true" on service v1.1.58)
  2. legacy irisws + nomerge=true (old IRIS ws-station endpoint, fdsn-style args)
  3. legacy irisws + nomerge=true (legacy arg names, stationxml format)
All three were rejected on 2026-10-13 (400/404/404), so the JSON is built
from plain fdsnws (default merge, NO time filter) and this fallback is
reported. The default merge only collapses adjacent epochs with IDENTICAL
metadata, and the response still splits at every real metadata change, so
all sensitivity-bearing epochs survive (see run log for the evidence).

The JSON includes every BHZ epoch (location codes '', 00, 10) with an extra
`location_code` field; the six fields named in the wave-2 ask are kept
verbatim. location_code="" marks legacy pre-~2010 epochs without a location
code. Historical events whose data was logged under loc 10 (e.g. IU.SDV
2010-2015) are only coverable through these epochs, hence their inclusion.

If SDV shows no epoch starting before 2014-01-01, the query is retried with
explicit starttime=2001-01-01 (per the ask) and the outcome is reported.

Finally, every pre-2015 catalog event in data/catalog.csv is checked against
the extracted epochs (is there an epoch covering the event time?) to answer
the covers-2001..2015 question.

Usage:
    python fetch_stations_history.py            # download fresh
    python fetch_stations_history.py --offline  # reuse data/station_xml_raw/*.xml

Requests are spaced 1.5 s apart. Raw XML cached under data/station_xml_raw/.
Writes only under VREM/calibration/.
"""

from __future__ import annotations

import csv
import json
import sys
import time
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path

CAL = Path(__file__).resolve().parent
RAW_DIR = CAL / "data" / "station_xml_raw"
OUT_JSON = CAL / "data" / "stations_history.json"
CATALOG = CAL / "data" / "catalog.csv"
NS = {"f": "http://www.fdsn.org/xml/station/1"}
SLEEP_S = 1.5
TIMEOUT_S = 300
OFFLINE = "--offline" in sys.argv

FDSN = "https://service.earthscope.org/fdsnws/station/1/query"
IRIS = "https://service.earthscope.org/irisws/station/1/query"


def fetch(url: str, dest: Path) -> str:
    if OFFLINE and dest.exists():
        print(f"CACHED (offline) {dest.name}")
        return dest.read_text(encoding="utf-8")
    req = urllib.request.Request(url, headers={"User-Agent": "VREM-calibration/0.2 (wave2 sensitivity epochs)"})
    print(f"GET {url}")
    with urllib.request.urlopen(req, timeout=TIMEOUT_S) as resp:
        body = resp.read().decode("utf-8", errors="replace")
        print(f"  -> HTTP {resp.status}, {len(body)} bytes, final URL: {resp.geturl()}")
    RAW_DIR.mkdir(parents=True, exist_ok=True)
    dest.write_text(body, encoding="utf-8")
    time.sleep(SLEEP_S)
    return body


def try_fetch(url: str, dest: Path):
    if OFFLINE and dest.exists():
        print(f"CACHED (offline) {dest.name}")
        return dest.read_text(encoding="utf-8")
    try:
        return fetch(url, dest)
    except urllib.error.HTTPError as e:
        print(f"  -> HTTP {e.code} (rejected): {e.read(400).decode('utf-8', 'replace')[:300]}")
        time.sleep(SLEEP_S)
        return None


NO_MERGE_CANDIDATES = [
    ("fdsnws_nomerge",
     FDSN + "?network=IU&station=SDV&channel=BHZ&level=response&format=xml&nomerge=true"),
    ("irisws_nomerge_fdsnargs",
     IRIS + "?network=IU&station=SDV&channel=BHZ&level=response&format=xml&nomerge=true"),
    ("irisws_nomerge_legacy",
     IRIS + "?net=IU&sta=SDV&cha=BHZ&level=response&format=stationxml&nomerge=true"),
]


def fetch_nomerge(save_prefix: str):
    """Try each no-merge strategy for SDV; return (strategy, xml) or (None, None)."""
    for name, url in NO_MERGE_CANDIDATES:
        body = try_fetch(url, RAW_DIR / f"{save_prefix}_{name}.xml")
        if body is not None:
            return name, body
    return None, None


def parse_epochs(xml_text: str):
    """Return every BHZ channel epoch with its InstrumentSensitivity."""
    root = ET.fromstring(xml_text)
    epochs = []
    for net in root.iter("{http://www.fdsn.org/xml/station/1}Network"):
        net_code = net.get("code")
        for sta in net.iter("{http://www.fdsn.org/xml/station/1}Station"):
            sta_code = sta.get("code")
            for cha in sta.iter("{http://www.fdsn.org/xml/station/1}Channel"):
                if cha.get("code") != "BHZ":
                    continue
                sensor = cha.find("f:Sensor", NS)
                desc = ""
                if sensor is not None:
                    d = sensor.find("f:Description", NS)
                    t = sensor.find("f:Type", NS)
                    desc = ((d.text or "") if d is not None else "") or ((t.text or "") if t is not None else "")
                sens = cha.find("f:Response/f:InstrumentSensitivity", NS)
                value = None
                in_units = out_units = freq = None
                if sens is not None:
                    v = sens.find("f:Value", NS)
                    value = float(v.text) if v is not None and v.text else None
                    iu = sens.find("f:InputUnits/f:Name", NS)
                    in_units = iu.text if iu is not None else None
                    ou = sens.find("f:OutputUnits/f:Name", NS)
                    out_units = ou.text if ou is not None else None
                    fq = sens.find("f:Frequency", NS)
                    freq = float(fq.text) if fq is not None and fq.text else None
                epochs.append(
                    {
                        "network": net_code,
                        "station": sta_code,
                        "locationCode": cha.get("locationCode"),
                        "code": cha.get("code"),
                        "start": cha.get("startDate"),
                        "end": cha.get("endDate"),
                        "sensitivity_counts_per_ms": value,
                        "input_units": in_units,
                        "output_units": out_units,
                        "sensitivity_freq_hz": freq,
                        "sample_rate_hz": float(cha.get("sampleRate")) if cha.get("sampleRate") else None,
                        "sensor_description": desc.strip(),
                    }
                )
    return epochs


def count_pre(epochs, iso="2014-01-01"):
    return sum(1 for e in epochs if e["start"] and e["start"] < iso)


def main() -> int:
    # --- 1. no-merge source -------------------------------------------------
    if OFFLINE:
        print("offline: skipping no-merge endpoint probes (already tested live: 400/404/404)")
        strat_sdv, sdv_nm = None, None
    else:
        strat_sdv, sdv_nm = fetch_nomerge("sdv")
    print(f"\nno-merge strategy that worked: {strat_sdv}")
    if strat_sdv is None:
        print("!! No endpoint accepted nomerge; falling back to default-merge fdsnws.")
        grgr_nm = None
    else:
        grgr_url = {n: u.replace("IU", "CU").replace("SDV", "GRGR") for n, u in NO_MERGE_CANDIDATES}[strat_sdv]
        grgr_nm = try_fetch(grgr_url, RAW_DIR / f"grgr_{strat_sdv}.xml")

    # --- 2. plain fdsnws, default merge, no time filter (comparison) --------
    sdv_m = fetch(FDSN + "?network=IU&station=SDV&channel=BHZ&level=response&format=xml", RAW_DIR / "sdv_merged.xml")
    grgr_m = fetch(FDSN + "?network=CU&station=GRGR&channel=BHZ&level=response&format=xml", RAW_DIR / "grgr_merged.xml")

    e_sdv_nm = parse_epochs(sdv_nm) if sdv_nm else None
    e_grgr_nm = parse_epochs(grgr_nm) if grgr_nm else None
    e_sdv_m = parse_epochs(sdv_m)
    e_grgr_m = parse_epochs(grgr_m)

    print("\n=== epoch counts: no-merge vs default merge ===")
    print(f"SDV  no-merge={len(e_sdv_nm) if e_sdv_nm is not None else 'N/A (endpoint rejected)'}  merged={len(e_sdv_m)}")
    print(f"GRGR no-merge={len(e_grgr_nm) if e_grgr_nm is not None else 'N/A (endpoint rejected)'}  merged={len(e_grgr_m)}")

    use_nm = e_sdv_nm is not None
    e_sdv = e_sdv_nm if use_nm else e_sdv_m
    e_grgr = e_grgr_nm if e_grgr_nm is not None else e_grgr_m
    src = strat_sdv if use_nm else "fdsnws_default_merge"
    print(f"JSON will be built from: {src}")

    all_e = e_sdv + e_grgr
    locs = sorted({f"{e['network']}.{e['station']}.{e['locationCode']}" for e in all_e})
    print(f"location codes present: {locs}")

    # --- 3. coverage probe pre-2014 ----------------------------------------
    pre_sdv = count_pre(e_sdv)
    print(f"SDV epochs starting before 2014-01-01: {pre_sdv}")
    if pre_sdv == 0:
        print("No pre-2014 SDV epochs; retrying with explicit starttime=2001-01-01 ...")
        extra = try_fetch(FDSN + "?network=IU&station=SDV&channel=BHZ&level=response&format=xml&starttime=2001-01-01",
                          RAW_DIR / "sdv_from2001.xml")
        if extra:
            e2 = parse_epochs(extra)
            print(f"  starttime=2001 query returned {len(e2)} epochs, pre-2014: {count_pre(e2)}")

    # --- 4. build the JSON: every BHZ epoch, all location codes -------------
    sel = all_e
    by_loc = {}
    for e in sel:
        by_loc.setdefault((e["network"], e["locationCode"]), 0)
        by_loc[(e["network"], e["locationCode"])] += 1
    print("epochs per (station, location):", dict(sorted(by_loc.items())))

    sel.sort(key=lambda x: (x["start"] or "", x["network"], x["station"], x["locationCode"] or ""))
    out = [
        {
            "network": e["network"],
            "station": e["station"],
            "location_code": e["locationCode"],  # "" = legacy epochs without location code
            "start": e["start"],
            "end": e["end"],  # null = open epoch
            "sensitivity_counts_per_ms": e["sensitivity_counts_per_ms"],
            "sensor_description": e["sensor_description"],
        }
        for e in sel
    ]
    OUT_JSON.write_text(json.dumps(out, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"\nwrote {OUT_JSON} ({len(out)} epochs)")

    print("\n=== epochs (all locations) ===")
    for e in sel:
        print(f"{e['network']}.{e['station']}.{e['locationCode'] or '--'}.BHZ  {e['start']} -> {e['end'] or 'open'}  "
              f"sens={e['sensitivity_counts_per_ms']} {e['input_units']}->{e['output_units']}  "
              f"f_ref={e['sensitivity_freq_hz']}Hz  fs={e['sample_rate_hz']}  sensor='{e['sensor_description']}'")

    bad_units = [e for e in sel if (e["input_units"] or "").upper() != "M/S"]
    no_sens = [e for e in sel if e["sensitivity_counts_per_ms"] in (None, 0)]
    print(f"\nepochs with input units != M/S: {len(bad_units)}")
    print(f"epochs with missing/zero sensitivity: {len(no_sens)}")

    # --- 5. catalog coverage check (pre-2015 events) ------------------------
    if CATALOG.exists():
        print("\n=== catalog event coverage (events before 2015-01-01) ===")
        covered = missed = 0
        with CATALOG.open(newline="", encoding="utf-8") as fh:
            for row in csv.DictReader(fh):
                t = row["time_iso"]
                if t >= "2015-01-01":
                    continue
                for st in ("SDV", "GRGR"):
                    eps = [e for e in all_e if e["station"] == st]
                    hit = [e for e in eps if (e["start"] or "9999") <= t and (e["end"] is None or t <= e["end"])]
                    if hit:
                        covered += 1
                        print(f"  {row['id']} {t[:10]} M{row['mag']} {st}: covered by "
                              f"loc '{hit[0]['locationCode']}' epoch {hit[0]['start'][:10]} -> "
                              f"{(hit[0]['end'] or 'open')[:10]} sens={hit[0]['sensitivity_counts_per_ms']}")
                    else:
                        missed += 1
                        print(f"  {row['id']} {t[:10]} M{row['mag']} {st}: NO covering epoch")
        print(f"covered={covered} missed={missed} (of pre-2015 events x stations)")

    return 0


if __name__ == "__main__":
    sys.exit(main())
