#!/usr/bin/env python3
"""Build the VREM calibration dataset (event x station ground-motion pairs).

Reads
    VREM/calibration/data/catalog.csv    USGS event catalog (id, time, lat, lon, depth, mag)
    VREM/calibration/data/stations.json  station epochs + instrument sensitivity (counts per m/s)

For up to --max-events (default 25) events sorted by magnitude descending
(forcing inclusion of the anchor event 'us1000gez7'), downloads a
origin-30 s .. origin+180 s vertical (BHZ) waveform window for every station
from EarthScope fdsnws-dataselect, converts counts -> m/s using the epoch
sensitivity, and computes:

    PGV = max|v|                     (v = counts / sensitivity)
    PGA ~ max|dv/dt|                 (numerical differentiation, APPROXIMATE:
                                     no instrument deconvolution / no filtering
                                     beyond demean)

Writes
    VREM/calibration/data/pairs.csv  columns:
        event_id,time_iso,mag,mag_type,station,dist_epi_km,dist_hypo_km,
        pgv_ms,pga_ms2_approx,n_samples

    with dist_hypo_km = sqrt(dist_epi_km^2 + depth_km^2).

If the station's configured location code yields no data for the window
(HTTP 204 / empty body), the request is retried once under location code '10'
(the GSNN code for data logged outside the nominal channel config; e.g.
IU.SDV logged its 2015-2020 STS-1VBB era as IU.SDV.10.BHZ while station
metadata only advertises loc=00). The epoch sensitivity from stations.json is
applied either way.

Events without any usable waveform are skipped and every failure is counted
and reported in the end-of-run summary. HTTP requests are spaced ~1.2 s apart
to stay polite with the public EarthScope service.

Dependencies: stdlib + obspy (for miniSEED decoding; already installed in this
environment) + numpy (obspy dependency).
"""

from __future__ import annotations

import argparse
import csv
import io
import json
import math
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

import numpy as np

try:
    from obspy import read as _obspy_read
except ImportError:  # pragma: no cover - actionable message beats a traceback
    print(
        "ERROR: obspy is required to decode miniSEED waveforms. "
        "Install it with: python -m pip install obspy",
        file=sys.stderr,
    )
    raise SystemExit(2)

# ---------------------------------------------------------------- constants

BASE_DIR = Path(__file__).resolve().parent          # VREM/calibration
DATA_DIR = BASE_DIR / "data"
DEFAULT_CATALOG = DATA_DIR / "catalog.csv"
DEFAULT_STATIONS = DATA_DIR / "stations.json"
DEFAULT_OUTPUT = DATA_DIR / "pairs.csv"

DATASELECT_URL = "https://service.earthscope.org/fdsnws/dataselect/1/query"
USER_AGENT = "VREM-calibration/0.1 (python-urllib; community EEW research)"

PRE_WINDOW_S = 30.0    # window start: origin - 30 s (P arrives later than this)
POST_WINDOW_S = 180.0  # window end:   origin + 180 s (regional PGV rides the S wave)
MAX_EVENTS = 25
REQUIRED_EVENT = "us1000gez7"   # anchor event: always included if in the catalog

REQUEST_SLEEP_S = 1.2   # politeness gap between EarthScope requests
HTTP_TIMEOUT_S = 60.0
HTTP_RETRIES = 2        # extra attempts on 429/5xx/transport errors

EARTH_RADIUS_KM = 6371.0088
MIN_SAMPLES = 10        # below this the window is garbage, count as failure


class DownloadError(RuntimeError):
    """Raised when a waveform request ultimately fails (retries exhausted)."""


# ------------------------------------------------------------------ helpers

def parse_iso(ts: str) -> datetime:
    """Parse ISO-8601 timestamps like '2018-08-21T21:31:47.600Z' or
    '2018-07-06T14:00:00.0000' (epoch strings from stations.json)."""
    s = ts.strip().replace("Z", "+00:00")
    try:
        dt = datetime.fromisoformat(s)
    except ValueError:
        # some StationXML exports carry >6 fractional digits
        head, _, frac = s.partition(".")
        frac = "".join(ch for ch in frac if ch.isdigit())[:6]
        dt = datetime.fromisoformat(f"{head}.{frac}" if frac else head)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def fmt_iso(dt: datetime) -> str:
    """UTC ISO-8601 with milliseconds, e.g. 2018-08-21T21:31:17.600Z."""
    return dt.astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Great-circle epicentral distance in km."""
    rad = math.pi / 180.0
    p1, p2 = lat1 * rad, lat2 * rad
    dphi = (lat2 - lat1) * rad
    dlmb = (lon2 - lon1) * rad
    a = math.sin(dphi / 2.0) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dlmb / 2.0) ** 2
    return 2.0 * EARTH_RADIUS_KM * math.asin(math.sqrt(a))


# ------------------------------------------------------------------- inputs

def load_catalog(path: Path) -> list[dict]:
    rows = []
    with path.open(newline="", encoding="utf-8") as fh:
        for raw in csv.DictReader(fh):
            if not raw or not (raw.get("id") or "").strip():
                continue
            try:
                rows.append(
                    {
                        "id": raw["id"].strip(),
                        "time_iso": raw["time_iso"].strip(),
                        "time": parse_iso(raw["time_iso"]),
                        "lat": float(raw["lat"]),
                        "lon": float(raw["lon"]),
                        "depth_km": float(raw["depth_km"]),
                        "mag": float(raw["mag"]),
                        "mag_type": raw.get("mag_type", "").strip(),
                        "place": (raw.get("place") or "").strip(),
                    }
                )
            except (KeyError, ValueError) as exc:
                print(f"WARNING: skipping malformed catalog row {raw!r}: {exc}", file=sys.stderr)
    if not rows:
        raise SystemExit(f"ERROR: no usable rows in {path}")
    return rows


def select_events(rows: list[dict], max_events: int, required_id: str) -> list[dict]:
    """Sort by magnitude descending, keep at most max_events, but force-include
    the required anchor event (swapping out the last slot if necessary)."""
    ordered = sorted(rows, key=lambda r: r["mag"], reverse=True)  # stable for ties
    required = next((r for r in ordered if r["id"] == required_id), None)
    if required is None:
        raise SystemExit(
            f"ERROR: required anchor event '{required_id}' is not present in the catalog"
        )
    selected = ordered[:max_events]
    if all(r["id"] != required_id for r in selected):
        selected[-1] = required  # guarantee inclusion, keep list length <= max_events
    return selected


def load_stations(path: Path) -> dict[tuple[str, str], list[dict]]:
    """Group station epochs from stations.json by (net, sta).

    Each epoch carries the instrument sensitivity (counts per m/s) valid for
    [epoch_start, epoch_end) with a null epoch_end meaning open-ended."""
    doc = json.loads(path.read_text(encoding="utf-8"))
    by_sta: dict[tuple[str, str], list[dict]] = {}
    for ep in doc.get("stations", []):
        key = (ep["net"].strip(), ep["sta"].strip())
        end_raw = ep.get("epoch_end")
        by_sta.setdefault(key, []).append(
            {
                "loc": (ep.get("loc") or "").strip(),
                "cha": (ep.get("cha") or "BHZ").strip(),
                "lat": float(ep["lat"]),
                "lon": float(ep["lon"]),
                "start": parse_iso(ep["epoch_start"]),
                "end": parse_iso(end_raw) if end_raw else None,
                "gain": float(ep["sensitivity"]["value"]),  # counts per m/s
                "fs": float(ep.get("sample_rate_hz") or 0.0),
            }
        )
    for epochs in by_sta.values():
        epochs.sort(key=lambda e: e["start"])
    if not by_sta:
        raise SystemExit(f"ERROR: no stations found in {path}")
    return by_sta


def pick_epoch(epochs: list[dict], t: datetime) -> dict | None:
    """Return the epoch whose validity window covers event time t, else None."""
    for ep in epochs:
        if ep["start"] <= t and (ep["end"] is None or t < ep["end"]):
            return ep
    return None


# ---------------------------------------------------------------- downloads

def http_get(url: str) -> bytes:
    """GET with polite retries. 4xx (other than 429) means 'no data', which is
    a normal outcome, so we raise DownloadError with a clear reason instead of
    retrying. A 2xx response with an empty body (dataselect signals missing
    data this way, typically HTTP 204) is also treated as 'no data'."""
    last = "unknown error"
    for attempt in range(HTTP_RETRIES + 1):
        if attempt:
            time.sleep(min(60.0, 3.0 * attempt))  # gentle backoff: 3 s, 6 s
        try:
            req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
            with urllib.request.urlopen(req, timeout=HTTP_TIMEOUT_S) as resp:
                data = resp.read()
                if not data:
                    raise DownloadError(f"HTTP {resp.status} (empty body: no data)")
                return data
        except urllib.error.HTTPError as exc:
            if exc.code == 429 or exc.code >= 500:
                last = f"HTTP {exc.code}"
                continue
            raise DownloadError(f"HTTP {exc.code}") from exc
        except (urllib.error.URLError, TimeoutError, ConnectionError, OSError) as exc:
            last = f"transport error: {exc}"
            continue
    raise DownloadError(last)


def fetch_waveform(net: str, sta: str, locs: list[str], cha: str,
                   t0: datetime, t1: datetime) -> bytes:
    """Download the window trying each location code in order; return the
    first non-empty miniSEED payload or raise DownloadError summarising all
    attempts. Location code '10' is tried as a last resort because some GSN
    stations log off-nominal eras there (e.g. IU.SDV 2015-2020)."""
    errors: list[str] = []
    for i, loc in enumerate(locs):
        if i:
            time.sleep(REQUEST_SLEEP_S)  # politeness between loc attempts
        params = urllib.parse.urlencode(
            {
                "net": net,
                "sta": sta,
                "loc": loc,
                "cha": cha,
                "start": fmt_iso(t0),
                "end": fmt_iso(t1),
            }
        )
        try:
            return http_get(f"{DATASELECT_URL}?{params}")
        except DownloadError as exc:
            errors.append(f"loc={loc}: {exc}")
    raise DownloadError("; ".join(errors))


# -------------------------------------------------------------- measurement

def measure_waveform(raw: bytes, gain_counts_per_ms: float) -> tuple[float, float, int]:
    """Decode miniSEED, convert counts -> m/s, return (pgv_ms, pga_ms2_approx, n_samples).

    PGV is the max absolute velocity over all segments. PGA is a finite
    difference of the velocity trace (APPROXIMATE: no instrument response
    deconvolution), labelled as such everywhere it is written."""
    stream = _obspy_read(io.BytesIO(raw), format="MSEED")
    pgv = 0.0
    pga = 0.0
    n_total = 0
    for tr in stream:
        tr.detrend("demean")  # remove DC offset before scaling
        v = tr.data.astype(np.float64) / gain_counts_per_ms  # m/s
        if v.size == 0:
            continue
        pgv = max(pgv, float(np.max(np.abs(v))))
        fs = float(tr.stats.sampling_rate)
        if v.size >= 2 and fs > 0:
            accel = np.diff(v) * fs  # m/s^2, numerical derivative
            pga = max(pga, float(np.max(np.abs(accel))))
        n_total += int(v.size)
    return pgv, pga, n_total


# --------------------------------------------------------------------- main

def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--catalog", type=Path, default=DEFAULT_CATALOG)
    ap.add_argument("--stations", type=Path, default=DEFAULT_STATIONS)
    ap.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    ap.add_argument("--max-events", type=int, default=MAX_EVENTS)
    ap.add_argument("--required-event", default=REQUIRED_EVENT)
    ap.add_argument("--sleep", type=float, default=REQUEST_SLEEP_S,
                    help="seconds between EarthScope requests (politeness)")
    args = ap.parse_args(argv)

    catalog = load_catalog(args.catalog)
    stations = load_stations(args.stations)
    events = select_events(catalog, args.max_events, args.required_event)

    print(f"Catalog: {len(catalog)} events -> selected {len(events)} (max {args.max_events}, "
          f"sorted by mag desc, '{args.required_event}' forced)")
    for ev in events:
        print(f"  {ev['mag']:.1f} {ev['mag_type']:<4} {ev['id']}  {ev['time_iso']}")
    sta_names = ", ".join(f"{n}.{s}" for n, s in stations)
    print(f"Stations: {sta_names}")

    fields = [
        "event_id", "time_iso", "mag", "mag_type", "station",
        "dist_epi_km", "dist_hypo_km", "pgv_ms", "pga_ms2_approx", "n_samples",
    ]
    n_pairs = 0
    events_with_data = 0
    events_skipped = 0
    failures: list[tuple[str, str, str]] = []  # (event_id, station, reason)
    anchor_ok = False

    args.output.parent.mkdir(parents=True, exist_ok=True)
    with args.output.open("w", newline="", encoding="utf-8") as out:
        writer = csv.writer(out)
        writer.writerow(fields)

        for ev in events:
            event_pairs = 0
            for (net, sta), epochs in sorted(stations.items()):
                station = f"{net}.{sta}"
                ep = pick_epoch(epochs, ev["time"])
                if ep is None:
                    failures.append((ev["id"], station,
                                     f"no sensitivity epoch covering {ev['time_iso']}"))
                    continue

                locs = [ep["loc"]]
                if "10" not in locs:
                    locs.append("10")  # GSNN fallback for off-nominal eras
                t0 = ev["time"].timestamp() - PRE_WINDOW_S
                t1 = ev["time"].timestamp() + POST_WINDOW_S
                t0 = datetime.fromtimestamp(t0, tz=timezone.utc)
                t1 = datetime.fromtimestamp(t1, tz=timezone.utc)

                dist_epi = haversine_km(ev["lat"], ev["lon"], ep["lat"], ep["lon"])
                dist_hypo = math.hypot(dist_epi, ev["depth_km"])

                try:
                    raw = fetch_waveform(net, sta, locs, ep["cha"], t0, t1)
                except DownloadError as exc:
                    failures.append((ev["id"], station, str(exc)))
                except Exception as exc:  # never let one pair kill the run
                    failures.append((ev["id"], station, f"unexpected: {exc!r}"))
                else:
                    try:
                        pgv, pga, n = measure_waveform(raw, ep["gain"])
                        if n < MIN_SAMPLES:
                            failures.append((ev["id"], station,
                                             f"only {n} samples decoded (min {MIN_SAMPLES})"))
                        else:
                            writer.writerow([
                                ev["id"], ev["time_iso"], f"{ev['mag']:g}", ev["mag_type"],
                                station, f"{dist_epi:.3f}", f"{dist_hypo:.3f}",
                                f"{pgv:.6g}", f"{pga:.6g}", n,
                            ])
                            out.flush()
                            n_pairs += 1
                            event_pairs += 1
                            if ev["id"] == args.required_event:
                                anchor_ok = True
                            print(f"  OK  {ev['id']} {station} "
                                  f"d_epi={dist_epi:.0f} km pgv={pgv:.3e} m/s "
                                  f"pga~={pga:.3e} m/s^2 n={n}")
                    except Exception as exc:
                        failures.append((ev["id"], station,
                                         f"miniSEED decode failed: {exc!r}"))
                time.sleep(args.sleep)  # politeness gap after every request

            if event_pairs:
                events_with_data += 1
            else:
                events_skipped += 1
                print(f"  SKIP event {ev['id']} ({ev['time_iso']}): no usable waveform "
                      f"at any station")

    # ------------------------------------------------------------- summary
    print()
    print("=" * 62)
    print("SUMMARY")
    print("=" * 62)
    print(f"Events considered   : {len(events)} (of {len(catalog)} in catalog)")
    print(f"Stations            : {sta_names}")
    print(f"Pair attempts       : {len(events) * len(stations)}")
    print(f"Pairs written       : {n_pairs}  -> {args.output}")
    print(f"Events with data    : {events_with_data}")
    print(f"Events skipped      : {events_skipped} (no waveform at any station)")
    print(f"Failures            : {len(failures)}")
    reasons: dict[str, int] = {}
    for _, _, reason in failures:
        # stable grouping key: drop variable parts (timestamps, per-loc detail)
        key = reason.split(":")[0].split(" covering ")[0].strip()
        reasons[key] = reasons.get(key, 0) + 1
    for key, count in sorted(reasons.items(), key=lambda kv: -kv[1]):
        print(f"    {key}: {count}")
    if failures:
        print("Failure detail:")
        for ev_id, station, reason in failures:
            print(f"    {ev_id} {station}: {reason}")

    if not anchor_ok:
        print(f"\nWARNING: required anchor event '{args.required_event}' produced no pairs!")
    if n_pairs == 0:
        print("\nERROR: no pairs written; dataset build failed.")
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
