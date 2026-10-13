#!/usr/bin/env python3
"""
Verify a SeedLink server by acting as a client.

Deliberately written straight from protocol.rst rather than reusing the
server's own code, so it is an independent check of what actually goes out on
the wire. Point it at the local aggregator (or at any public server) and it
will handshake, ask for the inventory, subscribe, and report every distinct
(network, station, channel) it really received — plus whether the miniSEED
records inside are structurally sound.

    python -m slagg.verify --host 127.0.0.1 --port 18000 --seconds 20
    python -m slagg.verify --host 127.0.0.1 --port 18000 --station "VE_*"
    python -m slagg.verify --host geofon.gfz.de --v4

The --control flag subscribes to a station that cannot exist and asserts that
nothing arrives. That is the check that catches a server which ignores the
selection and just streams everything — a failure mode that makes byte counts
meaningless.

---

Ported from `D:/dev/gq-countdown-cn/slagg/verify.py` (AGPL-3.0, byte-identical
licence). Body unchanged; see `node/slagg/__init__.py` for what the VREM port
changes and why. Stdlib only — Python 3.9+.
"""

from __future__ import annotations

import argparse
import collections
import socket
import time

from . import packet
from .net import Conn, parse_hello


def run(host: str, port: int, station_pattern: str, seconds: float,
        force_v4: bool, control: bool, select: str | None,
        timeout: float) -> int:
    print(f"connecting to {host}:{port} ...")
    conn = Conn.open(host, port, timeout=timeout)

    conn.send_line("HELLO")
    line1 = conn.readline(timeout)
    line2 = conn.readline(timeout)
    hello = parse_hello(line1)
    print(f"  HELLO   : {line1}")
    print(f"  server  : {line2}")
    print(f"  software: {hello['implementation'] or '(not stated)'}")
    print(f"  SLPROTO : {', '.join(hello['sproto']) or '(none advertised)'}")

    v4 = force_v4 or any(v.startswith("4") for v in hello["sproto"])
    if v4:
        conn.send_line("SLPROTO 4.0")
        reply = conn.readline(timeout).strip()
        print(f"  SLPROTO 4.0 -> {reply}")
        if not reply.upper().startswith("OK"):
            print("  server refused v4; falling back to v3")
            v4 = False
    print(f"  mode    : SeedLink {'4' if v4 else '3'}\n")

    # ---- inventory ----------------------------------------------------
    conn.send_line("INFO STATIONS")
    if v4:
        fmt, sub, _seq, _sid, payload = packet.read_v4_from(conn)
        import json

        try:
            obj = json.loads(payload.decode("utf-8", "replace"))
            stations = obj.get("station", [])
            print(f"  INFO STATIONS (format {fmt}{sub}) -> {len(stations)} stations")
            nets = collections.Counter(s["id"].split("_", 1)[0] for s in stations)
            print(f"  {len(nets)} networks, largest: "
                  + ", ".join(f"{n}={c}" for n, c in nets.most_common(8)))
        except ValueError:
            print(f"  INFO STATIONS -> unparseable payload ({len(payload)} bytes)")
    else:
        buf = conn.read_until_quiet(quiet=1.5, hard_timeout=60.0)
        pairs = packet.v3_stations(buf)
        print(f"  INFO STATIONS (framed XML) -> {len(pairs)} stations")
        nets = collections.Counter(net for net, _ in pairs)
        if nets:
            print(f"  {len(nets)} networks, largest: "
                  + ", ".join(f"{n}={c}" for n, c in nets.most_common(8)))

    # ---- subscribe ----------------------------------------------------
    target = "ZZ_ZZZZ" if control else station_pattern
    print(f"\n  STATION {target}")
    conn.send_line(f"STATION {target}")
    reply = conn.readline(timeout).strip()
    print(f"    -> {reply}")
    if not reply.upper().startswith("OK"):
        print("  subscription refused; stopping")
        conn.close()
        return 1

    if select:
        conn.send_line(f"SELECT {select}")
        print(f"  SELECT {select} -> {conn.readline(timeout).strip()}")

    conn.send_line("DATA")
    print(f"  DATA -> {conn.readline(timeout).strip()}")
    conn.send_line("END")

    # ---- receive ------------------------------------------------------
    print(f"\n  receiving for {seconds:.0f}s ...")
    conn.set_timeout(3.0)
    stations_seen: dict[str, dict] = {}
    channels: collections.Counter = collections.Counter()
    networks: collections.Counter = collections.Counter()
    packets_seen = 0
    bytes_seen = 0
    bad = 0
    newest = 0
    oldest = 9e9
    deadline = time.time() + seconds

    while time.time() < deadline:
        try:
            if v4:
                fmt, sub, _seq, sid, payload = packet.read_v4_from(conn)
                if fmt not in ("2", "3") or not payload:
                    continue
                record = payload
            else:
                record = packet.read_v3_record(conn)
        except socket.timeout:
            continue
        except (ConnectionError, ValueError, OSError) as e:
            print(f"  stream ended: {type(e).__name__}: {e}")
            break

        packets_seen += 1
        bytes_seen += len(record)
        ids = packet.mseed_ids(record)
        if ids is None:
            bad += 1
            continue
        net, sta, loc, cha = ids
        sid = f"{net}_{sta}"
        entry = stations_seen.setdefault(sid, {"channels": set(), "n": 0,
                                               "rate": None, "t": None})
        entry["channels"].add(cha)
        entry["n"] += 1
        sr = packet.mseed_sampling_rate(record)
        if sr:
            entry["rate"] = sr
        t = packet.mseed_start_time(record)
        if t:
            year, doy, hh, mm, ss = t
            entry["t"] = f"{year}-{doy:03d} {hh:02d}:{mm:02d}:{ss:02d}"
        channels[cha] += 1
        networks[net] += 1

    # ---- report -------------------------------------------------------
    print()
    print("=" * 74)
    print(f"packets received : {packets_seen}")
    print(f"bytes received   : {bytes_seen:,}")
    print(f"unparseable      : {bad}")
    print(f"distinct stations: {len(stations_seen)}")
    print(f"distinct networks: {len(networks)}")
    print(f"channels         : {', '.join(f'{c}({n})' for c, n in channels.most_common(10))}")
    print("=" * 74)

    if control:
        if packets_seen == 0:
            print("\nCONTROL PASSED — a station that cannot exist produced nothing,")
            print("so the server is honouring the selection.")
            conn.close()
            return 0
        print(f"\nCONTROL FAILED — {packets_seen} packets arrived for ZZ_ZZZZ.")
        print("This server ignores STATION and streams regardless, which means")
        print("byte counts alone prove nothing about what is being served.")
        conn.close()
        return 1

    if not stations_seen:
        print("\nNothing arrived. Either the selection matched no live station,")
        print("or the upstream feeding it has no data right now.")
        conn.close()
        return 1

    print("\nfirst 25 stations received:")
    print(f"  {'station':<12} {'pkts':>6}  {'rate':>8}  {'channels':<16} last sample (UTC)")
    for sid, e in sorted(stations_seen.items(), key=lambda kv: -kv[1]["n"])[:25]:
        rate = f"{e['rate']:.1f}" if e["rate"] else "?"
        print(f"  {sid:<12} {e['n']:>6}  {rate:>8}  "
              f"{','.join(sorted(e['channels'])):<16} {e['t'] or '?'}")

    print("\nsanity: the sample times above should be within the last few minutes.")
    conn.close()
    return 0


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Verify a SeedLink server as a client")
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=18000)
    ap.add_argument("--station", default="*", help="station pattern to subscribe to")
    ap.add_argument("--select", default=None, help="optional SELECT pattern")
    ap.add_argument("--seconds", type=float, default=20.0)
    ap.add_argument("--v4", action="store_true", help="insist on SeedLink 4")
    ap.add_argument("--control", action="store_true",
                    help="subscribe to ZZ_ZZZZ and assert nothing arrives")
    ap.add_argument("--timeout", type=float, default=15.0)
    args = ap.parse_args(argv)
    return run(args.host, args.port, args.station, args.seconds, args.v4,
               args.control, args.select, args.timeout)


if __name__ == "__main__":
    raise SystemExit(main())
