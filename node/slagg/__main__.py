#!/usr/bin/env python3
"""
Run the aggregator.

    python -m slagg                      # default sources + the Venezuela Shakes
    python -m slagg --list               # show what is in the catalog
    python -m slagg --all-sources        # include duplicate hostnames too
    python -m slagg --sources earthscope geofon
    python -m slagg --no-fdsn            # SeedLink only
    python -m slagg --duration 120       # run for two minutes and report

**VREM: the bind address defaults to 127.0.0.1 and must stay there.**
slagg runs *behind* VREM-NET. The single intended subscriber is VREM-NET's
waveform poller. Binding 0.0.0.0 makes this a second, competing backbone the
public can reach without choosing to, which is exactly what D1 exists to
prevent and what legacy-fit.md 2.3 warns about. Passing --host 0.0.0.0 prints
a warning for that reason.

    VREM-NET connects to 127.0.0.1:18000 — the same address shape as any
    public SeedLink server, so anything that speaks the protocol works
    unmodified:

    slinktool -S "VE_*" localhost:18000
    obspy: Client("SL", host="127.0.0.1", port=18000)

    slagg ships its own verifier, written straight from the FDSN protocol.rst
    rather than from the server code above. It is the fastest way to see what
    is really on the wire:

    python -m slagg.verify --host 127.0.0.1 --port 18000 --seconds 20
    python -m slagg.verify --control   # asserts a fake station is silent

    Startup order matters a little: the server binds first so VREM-NET can
    attach while the upstreams are still doing their inventories, it simply
    sees the station list grow.

---

Ported from `D:/dev/gq-countdown-cn/slagg/__main__.py` (AGPL-3.0, byte-identical
licence). Body unchanged; see `node/slagg/__init__.py` for what the VREM port
changes and why. Stdlib only — Python 3.9+.
"""

from __future__ import annotations

import argparse
import json
import signal
import sys
import threading
import time
from pathlib import Path

from . import catalog
from .hub import Hub
from .server import SeedLinkServer
from .upstream import FdsnUpstream, SeedLinkUpstream

HERE = Path(__file__).resolve().parent
SOURCES_JSON = HERE / "sources.json"


def load_reachable() -> set[str]:
    """Ids that discover.py found actually answering, if it has been run."""
    if not SOURCES_JSON.exists():
        return set()
    try:
        data = json.loads(SOURCES_JSON.read_text(encoding="utf-8"))
    except (ValueError, OSError):
        return set()
    return {s["id"] for s in data.get("sources", [])
            if s.get("reachable") and not s.get("error")}


def human(n: float) -> str:
    for unit in ("B", "K", "M", "G"):
        if n < 1024:
            return f"{n:.0f}{unit}"
        n /= 1024
    return f"{n:.1f}T"


def show_catalog() -> None:
    print(f"{'id':<14} {'host':<32} {'tier':<9} {'default':<8} operator")
    print("-" * 100)
    for s in catalog.SOURCES:
        default = "yes" if s.get("default") else (
            f"alias->{s['alias_of']}" if s.get("alias_of") else "no")
        print(f"{s['id']:<14} {s['host']:<32} {s.get('tier',''):<9} "
              f"{default:<8} {s.get('operator','')}")
    print()
    for f in catalog.FDSN_SOURCES:
        print(f"{f['id']:<14} {f['base'][:60]:<32} fdsn      yes      "
              f"{len(f['stations'])} stations — {f['label']}")


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(
        description="Local SeedLink aggregator — many upstreams, one endpoint")
    # Loopback, not 0.0.0.0. slagg runs behind VREM-NET; the only intended
    # subscriber is VREM-NET. See the module docstring.
    ap.add_argument("--host", default="127.0.0.1", help="bind address (default 127.0.0.1, loopback only)")
    ap.add_argument("--port", type=int, default=18000)
    ap.add_argument("--sources", nargs="*", help="catalog ids to pull from")
    ap.add_argument("--all-sources", action="store_true",
                    help="include duplicate hostnames and non-default entries")
    ap.add_argument("--no-fdsn", action="store_true",
                    help="disable the FDSN dataselect sources")
    ap.add_argument("--fdsn-only", action="store_true",
                    help="only run the FDSN dataselect sources")
    ap.add_argument("--include-net", nargs="*", help="only keep these network codes")
    ap.add_argument("--exclude-net", nargs="*", help="drop these network codes")
    ap.add_argument("--timeout", type=float, default=15.0, help="upstream socket timeout")
    ap.add_argument("--max-stations", type=int, default=500,
                    help="cap on per-station subscriptions for servers that "
                         "refuse a wildcard STATION (default 500)")
    ap.add_argument("--status-every", type=float, default=20.0)
    ap.add_argument("--duration", type=float, default=0.0,
                    help="stop after this many seconds (0 = run until Ctrl-C)")
    ap.add_argument("--list", action="store_true", help="print the catalog and exit")
    ap.add_argument("--organization", default="VREM-NET waveform aggregator")
    args = ap.parse_args(argv)

    if args.list:
        show_catalog()
        return 0

    # ---- which sources -------------------------------------------------
    if args.sources:
        chosen = []
        for sid in args.sources:
            s = catalog.by_id(sid)
            if s is None:
                print(f"unknown source id: {sid}", file=sys.stderr)
                return 2
            chosen.append(s)
    elif args.all_sources:
        # "Everything" means everything that answers: intersect the catalog
        # with the discovery sweep's reachable list when one exists, otherwise
        # the 33 dead hostnames each burn a 15 s timeout on every start.
        reachable = load_reachable()
        if reachable:
            chosen = [s for s in catalog.SOURCES if s["id"] in reachable]
        else:
            chosen = list(catalog.SOURCES)
    else:
        chosen = catalog.default_seedlink_sources()
        reachable = load_reachable()
        if reachable:
            chosen = [s for s in chosen if s["id"] in reachable]

    fdsn = [] if args.no_fdsn else list(catalog.FDSN_SOURCES)
    if args.fdsn_only:
        chosen = []
    if args.fdsn_only and args.no_fdsn:
        print("--fdsn-only and --no-fdsn are contradictory", file=sys.stderr)
        return 2

    hub = Hub(networks=set(args.include_net) if args.include_net else None,
              exclude_networks=set(args.exclude_net) if args.exclude_net else None)

    # ---- server first, so clients can attach while we fill up ----------
    server = SeedLinkServer(hub, host=args.host, port=args.port,
                            organization=args.organization)
    server.start()

    print("=" * 78)
    print(f"slagg — local SeedLink aggregator on {args.host}:{args.port}")
    if args.host not in ("127.0.0.1", "::1", "localhost"):
        print("  WARNING: bound to a non-loopback address. slagg runs BEHIND")
        print("  VREM-NET — clients must never connect to it directly. A public bind")
        print("  makes it a second backbone (D1). Bind loopback unless you have a")
        print("  specific reason and a firewall.")
    print("=" * 78)
    print(f"  SeedLink upstreams : {', '.join(s['id'] for s in chosen) or '(none)'}")
    print(f"  FDSN upstreams     : {', '.join(f['id'] for f in fdsn) or '(none)'}")
    if args.include_net:
        print(f"  keeping networks   : {', '.join(args.include_net)}")
    if args.exclude_net:
        print(f"  dropping networks  : {', '.join(args.exclude_net)}")
    print()

    threads: list[threading.Thread] = []
    for src in chosen:
        t = SeedLinkUpstream(hub, src, timeout=args.timeout,
                             max_stations=args.max_stations)
        t.start()
        threads.append(t)
        print(f"  [up] seedlink  {src['id']:<12} {src['host']}:{src['port']}")

    for f in fdsn:
        t = FdsnUpstream(hub, f["id"], f["label"], f["base"], f["stations"],
                         channels=f.get("channels", "EH?,HN?,BH?"),
                         location=f.get("location", "*"))
        t.start()
        threads.append(t)
        print(f"  [up] fdsn      {f['id']:<12} {len(f['stations'])} stations "
              f"({f['label']})")

    print()

    stop = threading.Event()

    def _sig(_signo, _frame):
        stop.set()

    for s in (signal.SIGINT, signal.SIGTERM):
        try:
            signal.signal(s, _sig)
        except (ValueError, OSError):
            pass

    started = time.time()
    last_bytes = 0
    last_t = started
    try:
        while not stop.is_set():
            if args.duration and time.time() - started >= args.duration:
                break
            stop.wait(min(args.status_every, 2.0))
            if stop.is_set():
                break
            if time.time() - last_t < args.status_every:
                continue

            st = hub.stats()
            total_bytes = sum(s.get("bytes", 0) for s in hub.sources.values())
            rate = (total_bytes - last_bytes) / max(0.001, time.time() - last_t)
            last_bytes, last_t = total_bytes, time.time()

            live_up = sum(1 for s in hub.sources.values()
                          if s.get("state") == "streaming")
            print(f"[{time.strftime('%H:%M:%S')}] "
                  f"stations {st['stations_known']} known / {st['stations_live']} live  "
                  f"networks {st['networks']}  "
                  f"packets {st['packets_published']} "
                  f"(dedup {st['packets_deduped']}, drop {st['packets_filtered']})  "
                  f"in {human(rate)}/s  "
                  f"clients {st['subscribers']}  "
                  f"upstreams {live_up}/{len(threads)}")

            if live_up < len(threads):
                for sid, s in sorted(hub.sources.items()):
                    if s.get("state") != "streaming":
                        print(f"          ! {sid:<12} {s.get('state','?'):<10} "
                              f"{str(s.get('detail',''))[:70]}")
    finally:
        print("\nshutting down...")
        for t in threads:
            t.stop.set()
        server.shutdown()
        time.sleep(0.4)

        st = hub.stats()
        print("=" * 78)
        print("final")
        print("=" * 78)
        print(f"  stations known   : {st['stations_known']}")
        print(f"  stations live    : {st['stations_live']}")
        print(f"  networks         : {st['networks']}")
        print(f"  packets published: {st['packets_published']}")
        print(f"  packets deduped  : {st['packets_deduped']}  (duplicate hostnames)")
        print(f"  packets filtered : {st['packets_filtered']}  (network filter)")
        print()
        print("  per upstream:")
        for sid, s in sorted(hub.sources.items()):
            print(f"    {sid:<12} {s.get('kind',''):<9} {s.get('state','?'):<10} "
                  f"pkts={s.get('packets',0):<8} {human(s.get('bytes',0)):>8}  "
                  f"errs={s.get('errors',0)}  {str(s.get('detail',''))[:44]}")

        print("  Subscriber: VREM-NET, on 127.0.0.1. Nobody else.")
    print("  Verify what is actually on the wire:")
    print("    python -m slagg.verify --host 127.0.0.1 --port 18000 --seconds 20")

    if "--dump-networks" in (argv or []):
            print()
            for net, n in st["network_counts"].items():
                print(f"    {net}: {n}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
