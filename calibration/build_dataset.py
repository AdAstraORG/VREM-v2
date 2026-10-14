#!/usr/bin/env python3
"""Build the VREM calibration dataset (event x station ground-motion pairs).

WAVE 2: ALL catalog events are processed (wave 1 skipped the pre-2014/15
events because stations.json only advertised the modern sensitivity epochs),
and the instrument gain is resolved PER EVENT EPOCH from

    VREM/calibration/data/stations_history.json   (primary gain source)

which carries the full sensitivity history of each station back to the 1990s,
including per-location-code epochs (e.g. IU.SDV logs its 2015-2020 STS-2 era
under location code 10 while 00 keeps the STS-1VBB response, and CU.GRGR had
no location code before 2010).  When the history file has no epoch covering an
event time, resolution falls back to

    VREM/calibration/data/stations.json           (wave-1 fallback)

Epoch preference inside the history: location '00' first, then the empty
location code ('' = pre-location-code GSN eras), then any other code; among
same-class candidates the latest epoch start wins.  Station coordinates always
come from stations.json (the history file does not carry lat/lon).

For every event x station the script downloads the origin-30 s .. origin+180 s
vertical (BHZ) window from EarthScope fdsnws-dataselect, converts
counts -> m/s using the resolved epoch sensitivity, and computes:

    PGV = max|v|                     (v = counts / sensitivity)
    PGA ~ max|dv/dt|                 (numerical differentiation, APPROXIMATE:
                                     no instrument deconvolution / no filtering
                                     beyond demean)

Writes
    VREM/calibration/data/pairs.csv  columns (unchanged from wave 1):
        event_id,time_iso,mag,mag_type,station,dist_epi_km,dist_hypo_km,
        pgv_ms,pga_ms2_approx,n_samples

    with dist_hypo_km = sqrt(dist_epi_km^2 + depth_km^2) and strictly unique
    (event_id, station) keys.

Location codes are tried in order [resolved, '00', '', '10']: the resolved
epoch's own code first, then the two GSNN nominal codes.  The gain ALWAYS
belongs to the stream actually served: whichever location code returned the
waveform, its OWN epoch sensitivity is resolved for the event time, and a
pair is REJECTED when no such epoch exists (wave-3 fix, found by the
independent audit: the 2015-2020 IU.SDV windows return no 00/'' data and are
served from 10.BHZ (STS-2) -- scaling them with the loc-00 STS-1VBB
sensitivity inflated those PGVs by x5.83).

Events without any usable waveform are skipped and every failure is counted
with its reason and reported in the end-of-run summary.  HTTP requests are
spaced ~1.2 s apart to stay polite with the public EarthScope service.

Dependencies: stdlib + obspy (for miniSEED decoding) + numpy (obspy dep).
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
DEFAULT_STATIONS = DATA_DIR / "stations.json"              # wave-1 fallback
DEFAULT_STATIONS_HISTORY = DATA_DIR / "stations_history.json"  # primary gains
DEFAULT_OUTPUT = DATA_DIR / "pairs.csv"

DATASELECT_URL = "https://service.earthscope.org/fdsnws/dataselect/1/query"
USER_AGENT = "VREM-calibration/0.2 (python-urllib; community EEW research)"

PRE_WINDOW_S = 30.0    # window start: origin - 30 s (P arrives later than this)
POST_WINDOW_S = 180.0  # window end:   origin + 180 s (regional PGV rides the S wave)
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
    '2018-07-06T14:00:00.0000' (epoch strings from the station files)."""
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
    rows: list[dict] = []
    seen_ids: set[str] = set()
    with path.open(newline="", encoding="utf-8") as fh:
        for raw in csv.DictReader(fh):
            if not raw or not (raw.get("id") or "").strip():
                continue
            try:
                row = {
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
            except (KeyError, ValueError) as exc:
                print(f"WARNING: skipping malformed catalog row {raw!r}: {exc}", file=sys.stderr)
                continue
            if row["id"] in seen_ids:  # (event_id, station) uniqueness starts here
                print(f"WARNING: duplicate catalog event {row['id']} kept only once",
                      file=sys.stderr)
                continue
            seen_ids.add(row["id"])
            rows.append(row)
    if not rows:
        raise SystemExit(f"ERROR: no usable rows in {path}")
    return rows


def select_events(rows: list[dict], max_events: int | None, required_id: str) -> list[dict]:
    """Sort by magnitude descending (stable for ties), optionally keep at most
    max_events, but force-include the required anchor event (swapping out the
    last slot if necessary). max_events=None keeps the whole catalog."""
    ordered = sorted(rows, key=lambda r: r["mag"], reverse=True)
    required = next((r for r in ordered if r["id"] == required_id), None)
    if required is None:
        raise SystemExit(
            f"ERROR: required anchor event '{required_id}' is not present in the catalog"
        )
    selected = ordered if max_events is None else ordered[:max_events]
    if max_events is not None and all(r["id"] != required_id for r in selected):
        selected[-1] = required  # guarantee inclusion, keep list length <= max_events
    return selected


def _epoch_common(ep: dict) -> dict:
    return {
        "loc": (ep.get("loc") or "").strip(),
        "cha": (ep.get("cha") or "BHZ").strip(),
        "start": ep["start"],
        "end": ep["end"],
        "gain": float(ep["gain"]),  # counts per m/s
        "fs": float(ep.get("fs") or 0.0),
    }


def load_stations(path: Path) -> dict[tuple[str, str], list[dict]]:
    """Wave-1 fallback loader: group station epochs from stations.json by
    (net, sta).  Each epoch carries the instrument sensitivity (counts per
    m/s) valid for [epoch_start, epoch_end) with a null epoch_end meaning
    open-ended."""
    doc = json.loads(path.read_text(encoding="utf-8"))
    by_sta: dict[tuple[str, str], list[dict]] = {}
    for ep in doc.get("stations", []):
        end_raw = ep.get("epoch_end")
        rec = _epoch_common(
            {
                "loc": ep.get("loc"),
                "cha": ep.get("cha", "BHZ"),
                "start": parse_iso(ep["epoch_start"]),
                "end": parse_iso(end_raw) if end_raw else None,
                "gain": float(ep["sensitivity"]["value"]),
                "fs": ep.get("sample_rate_hz"),
                **{
                    k: ep[k]
                    for k in ("lat", "lon")
                    if k in ep
                },
            }
        )
        rec["lat"] = float(ep["lat"])
        rec["lon"] = float(ep["lon"])
        by_sta.setdefault((ep["net"].strip(), ep["sta"].strip()), []).append(rec)
    for epochs in by_sta.values():
        epochs.sort(key=lambda e: e["start"])
    if not by_sta:
        raise SystemExit(f"ERROR: no stations found in {path}")
    return by_sta


def load_stations_history(path: Path) -> dict[tuple[str, str], list[dict]]:
    """Primary gain source: sensitivity epochs from stations_history.json
    grouped by (net, sta).  Same record shape as load_stations() except
    lat/lon, which the history file does not carry; coordinates are filled
    from stations.json by the caller."""
    doc = json.loads(path.read_text(encoding="utf-8"))
    by_sta: dict[tuple[str, str], list[dict]] = {}
    for ep in doc:
        end_raw = ep.get("end")
        rec = _epoch_common(
            {
                "loc": ep.get("location_code"),
                "cha": "BHZ",
                "start": parse_iso(ep["start"]),
                "end": parse_iso(end_raw) if end_raw else None,
                "gain": ep["sensitivity_counts_per_ms"],
                "fs": None,
            }
        )
        by_sta.setdefault((ep["network"].strip(), ep["station"].strip()), []).append(rec)
    for epochs in by_sta.values():
        epochs.sort(key=lambda e: e["start"])
    return by_sta


def covers(ep: dict, t: datetime) -> bool:
    return ep["start"] <= t and (ep["end"] is None or t < ep["end"])


def pick_epoch(epochs: list[dict], t: datetime) -> dict | None:
    """Wave-1 selection: the first epoch (in start order) covering time t."""
    for ep in epochs:
        if covers(ep, t):
            return ep
    return None


def pick_history_epoch(epochs: list[dict] | None, t: datetime) -> dict | None:
    """History-file selection for time t, preferring location '00', then the
    empty location code (pre-location-code GSN eras), then any other code;
    the latest epoch start wins among same-class candidates."""
    if not epochs:
        return None
    covering = [ep for ep in epochs if covers(ep, t)]
    if not covering:
        return None

    def rank(ep: dict) -> tuple[int, float]:
        cls = 0 if ep["loc"] == "00" else (1 if ep["loc"] == "" else 2)
        return (cls, -ep["start"].timestamp())

    return sorted(covering, key=rank)[0]


def resolve_epoch(
    hist_epochs: list[dict] | None, fallback_epochs: list[dict], t: datetime
) -> tuple[dict | None, str]:
    """Resolve the gain epoch for event time t: history file first, wave-1
    stations.json as fallback.  Returns (epoch|None, source)."""
    ep = pick_history_epoch(hist_epochs, t)
    if ep is not None:
        return ep, "stations_history.json"
    ep = pick_epoch(fallback_epochs, t)
    if ep is not None:
        return ep, "stations.json"
    return None, "none"


def resolve_epoch_for_loc(
    hist_epochs: list[dict] | None, fallback_epochs: list[dict],
    served_loc: str, t: datetime,
) -> tuple[dict | None, str]:
    """Gain epoch for the location code that ACTUALLY served the waveform
    (wave-3 fix): a served stream is scaled by its own instrument's
    sensitivity, never by another location code's.  Returns (epoch|None,
    source)."""
    covering_hist = [ep for ep in (hist_epochs or [])
                     if ep.get("loc") == served_loc and covers(ep, t)]
    if covering_hist:
        latest = max(covering_hist, key=lambda ep: ep["start"].timestamp())
        return latest, "stations_history.json"
    covering_fb = [ep for ep in fallback_epochs
                   if ep.get("loc", "00") == served_loc and covers(ep, t)]
    if covering_fb:
        latest = max(covering_fb, key=lambda ep: ep["start"].timestamp())
        return latest, "stations.json"
    return None, "none"


def fetch_locs(primary: str) -> list[str]:
    """Location codes to try in order: the resolved epoch's own code first,
    then '00', '' (pre-location-code eras) and '10' (GSNN off-nominal eras)."""
    out: list[str] = []
    for loc in (primary, "00", "", "10"):
        if loc not in out:
            out.append(loc)
    return out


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
                   t0: datetime, t1: datetime) -> tuple[bytes, str]:
    """Download the window trying each location code in order; return
    (the first non-empty miniSEED payload, the location code that served it)
    or raise DownloadError summarising all attempts. Location code '10' is kept as a fallback because some GSN
    stations log off-nominal eras there (e.g. IU.SDV 2015-2020), and '' for
    the pre-location-code eras (e.g. CU.GRGR 2006-2010)."""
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
            return http_get(f"{DATASELECT_URL}?{params}"), loc
        except DownloadError as exc:
            errors.append(f"loc={loc!r}: {exc}")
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
    ap.add_argument("--stations", type=Path, default=DEFAULT_STATIONS,
                    help="wave-1 station file: coordinates + gain fallback")
    ap.add_argument("--stations-history", type=Path, default=DEFAULT_STATIONS_HISTORY,
                    help="primary per-epoch sensitivity history (empty string disables)")
    ap.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    ap.add_argument("--max-events", type=int, default=None,
                    help="cap on events processed (default: all catalog events)")
    ap.add_argument("--only-events", default="",
                    help="comma-separated event ids to process (debug aid)")
    ap.add_argument("--required-event", default=REQUIRED_EVENT)
    ap.add_argument("--sleep", type=float, default=REQUEST_SLEEP_S,
                    help="seconds between EarthScope requests (politeness)")
    args = ap.parse_args(argv)

    catalog = load_catalog(args.catalog)
    stations = load_stations(args.stations)  # coordinates + wave-1 gain fallback
    coords = {key: (eps[0]["lat"], eps[0]["lon"]) for key, eps in stations.items()}

    history: dict[tuple[str, str], list[dict]] = {}
    history_disabled = not args.stations_history or str(args.stations_history) in ("", ".")
    if not history_disabled:
        if args.stations_history.is_file():
            history = load_stations_history(args.stations_history)
            n_hist_epochs = sum(len(v) for v in history.values())
            print(f"Gain history : {args.stations_history.name} "
                  f"({len(history)} stations, {n_hist_epochs} epochs)")
        else:
            print(f"WARNING: history file {args.stations_history} not found; "
                  f"falling back to {args.stations.name} for all gains", file=sys.stderr)
    else:
        print(f"Gain history : disabled by flag; using {args.stations.name} for all gains")

    only = {s.strip() for s in args.only_events.split(",") if s.strip()}
    if only:
        unknown = only - {r["id"] for r in catalog}
        if unknown:
            raise SystemExit(f"ERROR: --only-events ids not in catalog: {sorted(unknown)}")
        events = [r for r in sorted(catalog, key=lambda r: r["mag"], reverse=True)
                  if r["id"] in only]
    else:
        events = select_events(catalog, args.max_events, args.required_event)

    print(f"Catalog: {len(catalog)} events -> selected {len(events)} "
          + (f"(only-events filter: {sorted(only)})" if only
             else "(all catalog events, sorted by mag desc)"))
    for ev in events:
        print(f"  {ev['mag']:.1f} {ev['mag_type']:<4} {ev['id']}  {ev['time_iso']}")
    sta_names = ", ".join(f"{n}.{s}" for n, s in stations)
    print(f"Stations: {sta_names}")

    fields = [
        "event_id", "time_iso", "mag", "mag_type", "station",
        "dist_epi_km", "dist_hypo_km", "pgv_ms", "pga_ms2_approx", "n_samples",
        "loc_served",
    ]
    n_pairs = 0
    events_with_data = 0
    events_skipped = 0
    pairs_from_history = 0
    pairs_from_fallback = 0
    seen_pair_keys: set[tuple[str, str]] = set()
    failures: list[tuple[str, str, str]] = []  # (event_id, station, reason)
    anchor_ok = False

    args.output.parent.mkdir(parents=True, exist_ok=True)
    with args.output.open("w", newline="", encoding="utf-8") as out:
        writer = csv.writer(out)
        writer.writerow(fields)

        for ev in events:
            event_pairs = 0
            for (net, sta), fallback_epochs in sorted(stations.items()):
                station = f"{net}.{sta}"
                key = (net, sta)
                pair_key = (ev["id"], station)
                if pair_key in seen_pair_keys:  # guard the uniqueness contract
                    failures.append((ev["id"], station,
                                     "duplicate (event_id,station) suppressed"))
                    continue

                ep, gain_source = resolve_epoch(history.get(key), fallback_epochs,
                                                ev["time"])
                if ep is None:
                    failures.append((ev["id"], station,
                                     f"no sensitivity epoch covering {ev['time_iso']}"))
                    continue

                lat, lon = ep.get("lat"), ep.get("lon")
                if lat is None or lon is None:
                    lat, lon = coords.get(key, (None, None))
                if lat is None or lon is None:
                    failures.append((ev["id"], station,
                                     "no station coordinates available"))
                    continue

                locs = fetch_locs(ep["loc"])
                t0 = ev["time"].timestamp() - PRE_WINDOW_S
                t1 = ev["time"].timestamp() + POST_WINDOW_S
                t0 = datetime.fromtimestamp(t0, tz=timezone.utc)
                t1 = datetime.fromtimestamp(t1, tz=timezone.utc)

                dist_epi = haversine_km(ev["lat"], ev["lon"], lat, lon)
                dist_hypo = math.hypot(dist_epi, ev["depth_km"])

                try:
                    raw, served_loc = fetch_waveform(net, sta, locs, ep["cha"], t0, t1)
                except DownloadError as exc:
                    failures.append((ev["id"], station, str(exc)))
                except Exception as exc:  # never let one pair kill the run
                    failures.append((ev["id"], station, f"unexpected: {exc!r}"))
                else:
                    # Wave-3 rule: the gain belongs to the stream actually
                    # served. A served loc without its own covering epoch is a
                    # REJECTED pair, not a licence to borrow another loc's gain.
                    ep_gain, gain_source = resolve_epoch_for_loc(
                        history.get(key), fallback_epochs, served_loc, ev["time"])
                    if ep_gain is None:
                        failures.append((ev["id"], station,
                                         f"served loc={served_loc!r} has no sensitivity "
                                         f"epoch covering {ev['time_iso']}; refusing to "
                                         f"scale with another location code's gain"))
                        time.sleep(args.sleep)
                        continue
                    try:
                        pgv, pga, n = measure_waveform(raw, ep_gain["gain"])
                        if n < MIN_SAMPLES:
                            failures.append((ev["id"], station,
                                             f"only {n} samples decoded (min {MIN_SAMPLES})"))
                        else:
                            writer.writerow([
                                ev["id"], ev["time_iso"], f"{ev['mag']:g}", ev["mag_type"],
                                station, f"{dist_epi:.3f}", f"{dist_hypo:.3f}",
                                f"{pgv:.6g}", f"{pga:.6g}", n, served_loc,
                            ])
                            out.flush()
                            seen_pair_keys.add(pair_key)
                            n_pairs += 1
                            event_pairs += 1
                            if gain_source == "stations_history.json":
                                pairs_from_history += 1
                            else:
                                pairs_from_fallback += 1
                            if ev["id"] == args.required_event:
                                anchor_ok = True
                            print(f"  OK  {ev['id']} {station} "
                                  f"d_epi={dist_epi:.0f} km loc={served_loc!r} "
                                  f"gain={ep_gain['gain']:.4g} "
                                  f"({gain_source}) pgv={pgv:.3e} m/s "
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
    print(f"  unique (event_id,station) : {len(seen_pair_keys)}")
    print(f"  gain from history/fallback: {pairs_from_history} / {pairs_from_fallback}")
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

    if not anchor_ok and not only:
        print(f"\nWARNING: required anchor event '{args.required_event}' produced no pairs!")
    if n_pairs == 0:
        print("\nERROR: no pairs written; dataset build failed.")
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
