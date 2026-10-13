#!/usr/bin/env python3
"""
Sweep the SeedLink catalog and record what each server actually carries.

For every entry in slagg.catalog.SOURCES this opens a TCP connection, does a
real handshake, and asks for the station inventory. It handles both protocol
generations, because a server tells you which one it speaks in its HELLO reply
and a v3 server will reject SLPROTO 4.0:

    HELLO                      -> "SeedLink v4.0 (...) :: SLPROTO:3.1 SLPROTO:4.0"
    SLPROTO 4.0                -> OK        (v4 server) or ERROR UNSUPPORTED (v3)
    INFO STATIONS              -> JSON packet (v4) or framed XML (v3)

The point of the sweep is the original question: does *any* public SeedLink
server carry Venezuelan stations? So the report separates out

  * any station whose network code is VE  (FUNVISIS, the national network)
  * any station that is merely *located* in Venezuela under another network
    (IU_SDV is the GSN station at Santo Domingo, Venezuela)

Usage:
    python -m slagg.discover                 # sweep everything, write sources.json
    python -m slagg.discover --only earthscope geofon
    python -m slagg.discover --concurrency 16 --timeout 8

---

Ported from `D:/dev/gq-countdown-cn/slagg/discover.py` (AGPL-3.0, byte-identical
licence). Body unchanged; see `node/slagg/__init__.py` for what the VREM port
changes and why. Stdlib only — Python 3.9+.

**VREM note.** The sweep result this writes, `sources.json`, is deliberately
*not committed*. It is 200 KB, it is a measurement of one machine at one
moment, and every hostname in it rots. Run the sweep; do not trust a stale
copy. The finding that matters and does *not* rot is in the docstring above:
the `VE` network is on **none** of the public SeedLink servers, which is why
the aggregator exists and why the only live in-country waveforms come from
the `shake-ve` FDSN source in `catalog.py`.
"""

from __future__ import annotations

import argparse
import concurrent.futures as futures
import json
import socket
import sys
import time
from pathlib import Path

from . import catalog, packet
from .net import Conn, parse_hello

HERE = Path(__file__).resolve().parent
DEFAULT_OUT = HERE / "sources.json"

# Networks that sit in or on the edge of Venezuela. Anything here is a win.
VE_NETWORKS = {"VE"}
NEIGHBOUR_NETWORKS = {
    "CM",  # Colombia, Servicio Geologico Colombiano
    "CU",  # Caribbean, USGS
    "WI",  # West Indies, UWI Seismic Research Centre
    "PR",  # Puerto Rico, PRSN
    "TR",  # Trinidad and Tobago, UWI
    "NA",  # Netherlands Antilles
    "OV",  # Venezuelan temporary deployments (obs. network code)
    "BL",  # Brazil, short period
    "8V",  # temporary, often Caribbean
    "YV",  # temporary deployments, Venezuela
    "AM",  # Raspberry Shake, citizen network
}
# Stations that are physically in Venezuela but filed under a foreign network.
VE_LOCATED_STATIONS = {"IU_SDV"}


def probe(src: dict, timeout: float = 8.0, info_quiet: float = 1.5,
          info_hard: float = 45.0) -> dict:
    """Handshake with one server and collect its inventory."""
    res = {
        "id": src["id"],
        "host": src["host"],
        "port": src["port"],
        "tier": src.get("tier", "national"),
        "operator": src.get("operator", ""),
        "note": src.get("note", ""),
        "near_ve": bool(src.get("near_ve")),
        "reachable": False,
        "error": None,
        "software": None,
        "description": None,
        "sproto": [],
        "protocol": None,
        "stations": [],
        "networks": {},
        "ve_stations": [],
        "ve_located": [],
        "neighbour_stations": [],
        "elapsed_s": None,
    }

    t0 = time.monotonic()
    try:
        conn = Conn.open(src["host"], src["port"], timeout=timeout)
    except socket.gaierror as e:
        res["error"] = f"DNS failure ({e})"
        res["elapsed_s"] = round(time.monotonic() - t0, 2)
        return res
    except (socket.timeout, TimeoutError):
        res["error"] = "TCP timeout"
        res["elapsed_s"] = round(time.monotonic() - t0, 2)
        return res
    except ConnectionRefusedError:
        res["error"] = "connection refused"
        res["elapsed_s"] = round(time.monotonic() - t0, 2)
        return res
    except OSError as e:
        res["error"] = f"{type(e).__name__}: {e}"
        res["elapsed_s"] = round(time.monotonic() - t0, 2)
        return res

    res["reachable"] = True
    stations: list[str] = []
    try:
        conn.send_line("HELLO")
        hello_line = conn.readline(timeout)
        desc_line = conn.readline(timeout)
        hello = parse_hello(hello_line)
        res["software"] = hello["implementation"] or None
        res["sproto"] = hello["sproto"]
        res["description"] = desc_line.strip() or None

        # Ask for v4. A v3-only server rejects this, which is the signal to
        # fall back to the legacy inventory command.
        use_v4 = False
        try:
            conn.send_line("SLPROTO 4.0")
            reply = conn.readline(timeout).strip().upper()
            use_v4 = reply.startswith("OK")
        except (ConnectionError, OSError):
            use_v4 = False
        res["protocol"] = "4" if use_v4 else "3"

        conn.send_line("INFO STATIONS")
        buf = conn.read_until_quiet(quiet=info_quiet, hard_timeout=info_hard)

        if use_v4:
            obj = packet.v4_info_json(buf)
            if obj and "station" in obj:
                for st in obj["station"]:
                    sid = st.get("id")
                    if sid:
                        stations.append(sid)
                if not res["software"]:
                    res["software"] = obj.get("software")
                if not res["description"]:
                    res["description"] = obj.get("organization")
            elif obj and "error" in obj:
                res["error"] = f"INFO error: {obj['error'].get('code')}"
        else:
            pairs = packet.v3_stations(buf)
            stations = [f"{net}_{sta}" for net, sta in pairs]
            sw = packet.v3_software(buf)
            if sw:
                res["software"], res["description"] = sw
            if not stations and b"ERROR" in buf[:200]:
                res["error"] = buf[:200].decode("ascii", "replace").strip()

    except (ConnectionError, socket.timeout, TimeoutError, OSError) as e:
        res["error"] = f"{type(e).__name__}: {str(e)[:80]}"
    finally:
        conn.close()

    res["stations"] = sorted(set(stations))
    nets: dict[str, int] = {}
    for sid in res["stations"]:
        net = sid.split("_", 1)[0]
        nets[net] = nets.get(net, 0) + 1
    res["networks"] = dict(sorted(nets.items()))
    res["ve_stations"] = [s for s in res["stations"] if s.split("_", 1)[0] in VE_NETWORKS]
    res["ve_located"] = [s for s in res["stations"] if s in VE_LOCATED_STATIONS]
    res["neighbour_stations"] = [
        s for s in res["stations"] if s.split("_", 1)[0] in NEIGHBOUR_NETWORKS
    ]
    res["elapsed_s"] = round(time.monotonic() - t0, 2)
    return res


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Sweep public SeedLink servers for their inventory")
    ap.add_argument("--only", nargs="*", help="only these catalog ids")
    ap.add_argument("--concurrency", type=int, default=12)
    ap.add_argument("--timeout", type=float, default=8.0, help="TCP/handshake timeout")
    ap.add_argument("--info-quiet", type=float, default=1.5)
    ap.add_argument("--out", default=str(DEFAULT_OUT))
    args = ap.parse_args(argv)

    todo = catalog.SOURCES
    if args.only:
        wanted = set(args.only)
        todo = [s for s in catalog.SOURCES if s["id"] in wanted]
        missing = wanted - {s["id"] for s in todo}
        if missing:
            print(f"unknown catalog ids: {', '.join(sorted(missing))}", file=sys.stderr)
            return 2

    print(f"probing {len(todo)} SeedLink sources with {args.concurrency} workers...\n")
    results: list[dict] = []
    with futures.ThreadPoolExecutor(max_workers=args.concurrency) as pool:
        futs = {pool.submit(probe, s, args.timeout, args.info_quiet): s for s in todo}
        for fut in futures.as_completed(futs):
            src = futs[fut]
            try:
                r = fut.result()
            except Exception as e:  # never let one source kill the sweep
                r = {"id": src["id"], "host": src["host"], "port": src["port"],
                     "reachable": False, "error": f"probe crashed: {e}",
                     "stations": [], "networks": {}, "ve_stations": [],
                     "ve_located": [], "neighbour_stations": [], "sproto": [],
                     "software": None, "tier": src.get("tier"), "near_ve": False}
            results.append(r)
            if r["reachable"] and r.get("error") is None:
                print(f"  OK   {r['id']:<14} {r['host']:<32} "
                      f"v{r['protocol']}  {len(r['stations']):>5} stations  "
                      f"({len(r['networks'])} networks)")
            elif r["reachable"]:
                print(f"  WARN {r['id']:<14} {r['host']:<32} {r['error']}")
            else:
                print(f"  FAIL {r['id']:<14} {r['host']:<32} {r['error']}")

    results.sort(key=lambda r: (not r["reachable"], -len(r["stations"])))

    out = Path(args.out)
    out.write_text(json.dumps({
        "generated": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        "sources": results,
    }, indent=1), encoding="utf-8")

    # ---- summary ------------------------------------------------------
    good = [r for r in results if r["reachable"] and r.get("error") is None]
    total_stations = sum(len(r["stations"]) for r in good)
    all_nets: set[str] = set()
    for r in good:
        all_nets.update(r["networks"])
    ve = [(r["id"], r["ve_stations"]) for r in good if r["ve_stations"]]
    ve_loc = [(r["id"], r["ve_located"]) for r in good if r["ve_located"]]
    neigh = [(r["id"], r["neighbour_stations"]) for r in good if r["neighbour_stations"]]

    print("\n" + "=" * 78)
    print(f"reachable servers : {len(good)} / {len(results)}")
    print(f"stations announced: {total_stations} across {len(all_nets)} networks")
    print(f"distinct networks : {len(all_nets)}")
    print("=" * 78)

    print("\n-- VE network (FUNVISIS national) --")
    if ve:
        for sid, sts in ve:
            print(f"   {sid}: {len(sts)} stations -> {', '.join(sts[:12])}")
    else:
        print("   none. No reachable SeedLink server announces network VE.")

    print("\n-- stations physically in Venezuela under another network --")
    if ve_loc:
        for sid, sts in ve_loc:
            print(f"   {sid}: {', '.join(sts)}")
    else:
        print("   none found (looked for IU_SDV).")

    print("\n-- Venezuela / southern-Caribbean neighbours --")
    if neigh:
        for sid, sts in neigh:
            head = ", ".join(sts[:10])
            more = f" (+{len(sts) - 10} more)" if len(sts) > 10 else ""
            print(f"   {sid:<14} {len(sts):>4} stations: {head}{more}")
    else:
        print("   none.")

    print(f"\nwrote {out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
