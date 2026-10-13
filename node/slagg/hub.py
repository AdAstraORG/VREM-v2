"""
The hub — the piece everything else talks to.

Upstream threads call publish() with raw miniSEED records. Downstream client
threads register a Subscriber and get offered whatever they asked for. The hub
sits in the middle and owns three things:

  * the station registry — which stations exist, who is feeding them, and how
    fast.  This is what INFO STATIONS and CAT are answered from.

  * duplicate suppression.  The catalog deliberately lists several hostnames
    for the same service (rtserve.earthscope.org and rtserve.iris.washington.edu
    are one machine; geofon.gfz.de, geofon.gfz-potsdam.de and eida.gfz-potsdam.de
    are one machine).  Without this every station would arrive two or three
    times and the client would see double.  Each station is owned by one source;
    a second source feeding it is dropped.  If the owner goes quiet for longer
    than FAILOVER_S the next source to deliver that station takes ownership, so
    losing a primary upstream degrades instead of stalling.

  * a short ring buffer per station, so DATA <seq> can resume and so a client
    that connects mid-stream has something to replay from if it asks.

Pattern matching follows the FDSN v4 spec: `*` and `?` wildcards, anchored at
both ends for station and stream IDs.

---

Ported from `D:/dev/gq-countdown-cn/slagg/hub.py` (AGPL-3.0, byte-identical
licence). Body unchanged; see `node/slagg/__init__.py` for what the VREM port
changes and why. Stdlib only — Python 3.9+.

**VREM note.** This fan-out has exactly one intended subscriber:
VREM-NET's waveform poller. `QUEUE_SIZE` and `RING_SIZE` are unchanged from
the measured legacy values — do not shrink them on the assumption that one
subscriber is cheap; the ring is what lets VREM-NET resume a sequence after
a reconnect, and the queue is what stops a stalled reader from blocking the
upstream threads.
"""

from __future__ import annotations

import collections
import queue
import re
import threading
import time

# How long a station's owner may go silent before another source may claim it.
FAILOVER_S = 30.0
# Packets held per station for replay.
RING_SIZE = 96
# Per-subscriber outbound queue. Bounded so one slow client cannot stall the
# upstream threads; overflow is counted and dropped rather than blocking.
QUEUE_SIZE = 4000


def sl_match(pattern: str, text: str) -> bool:
    """
    SeedLink pattern match: `*` matches any run, `?` one character, anchored
    at both ends. Case sensitive, as station and stream IDs are.
    """
    rx = "^" + "".join(
        ".*" if c == "*" else "." if c == "?" else re.escape(c) for c in pattern
    ) + "$"
    return re.match(rx, text) is not None


def stream_id(location: str, channel: str) -> str:
    """
    Build the SeedLink stream ID from SEED location and channel codes:
    LOC_B_S_SS, e.g. location "" channel "BHZ" -> "_B_H_Z".

    Falls back to LOC_CHANNEL for anything that is not a 3-character channel,
    so unusual codes still produce a stable, matchable identifier.
    """
    loc = location or ""
    cha = channel or ""
    if len(cha) == 3:
        return f"{loc}_{cha[0]}_{cha[1]}_{cha[2]}"
    return f"{loc}_{cha}"


class Selection:
    """
    One STATION command and the SELECT commands that followed it.

    Two dialects have to be served:

      v4    STATION NET_STA            a single pattern matched against the
                                       combined station ID
      v3    STATION <station> <net>    separate patterns, station first
                                       (this is what libslink and ObsPy send)

    and the SELECT pattern differs the same way:

      v4    *_E_H_?                    matched against the stream ID
      v3    EH?                        matched against the channel code

    Rather than pick one, a select pattern is matched against the stream ID,
    the bare channel code, and location+channel — which covers both without
    needing to know which dialect the client thinks it is speaking.

    The spec says a station belongs to the *first* pattern that matched it, so
    order matters and a station is never re-evaluated against later groups.
    """

    __slots__ = ("pattern", "net_pattern", "selects", "excludes", "filters")

    def __init__(self, pattern: str, net_pattern: str | None = None):
        self.pattern = pattern
        self.net_pattern = net_pattern
        self.selects: list[str] = []
        self.excludes: list[str] = []
        self.filters: dict[str, str] = {}

    def matches_station(self, sid: str) -> bool:
        if self.net_pattern is None:
            return sl_match(self.pattern, sid)
        net, _, sta = sid.partition("_")
        return sl_match(self.pattern, sta) and sl_match(self.net_pattern, net)

    def wants_stream(self, sid_stream: str, channel: str) -> bool:
        """All streams unless SELECT narrowed it; then include-minus-exclude."""
        if not self.selects:
            return True
        if not any(self._hits(p, sid_stream, channel) for p in self.selects):
            return False
        return not any(self._hits(p, sid_stream, channel) for p in self.excludes)

    @staticmethod
    def _hits(pattern: str, sid_stream: str, channel: str) -> bool:
        loc = sid_stream.split("_", 1)[0]
        return (sl_match(pattern, sid_stream)
                or sl_match(pattern, channel)
                or sl_match(pattern, loc + channel))

    def add_select(self, spec: str) -> None:
        """
        Parse one SELECT argument: [!]stream[.fmt][:filter]

        A leading '!' means exclude. The format-subformat suffix is accepted
        and ignored — everything this aggregator holds is miniSEED 2.x, and the
        spec forbids combining '!' with a filter.
        """
        if spec.startswith("!"):
            self.excludes.append(spec[1:].split(":")[0].split(".")[0])
            return
        core = spec.split(":", 1)[0]
        if ":" in spec:
            self.filters[core] = spec.split(":", 1)[1]
        self.selects.append(core.split(".")[0])


class Subscriber:
    """One connected downstream client, in its data phase or heading there."""

    _next_id = 1
    _lock = threading.Lock()

    def __init__(self, peer: str, protocol: str = "3"):
        with Subscriber._lock:
            self.id = Subscriber._next_id
            Subscriber._next_id += 1
        self.peer = peer
        self.protocol = protocol
        self.groups: list[Selection] = []
        self.started = False
        self.closed = False
        self.queue: queue.Queue = queue.Queue(maxsize=QUEUE_SIZE)
        self.sent = 0
        self.dropped = 0
        self.bytes_sent = 0
        self.useragent = ""
        self.since = time.time()
        self.v3_seq = 0

    # -- selection ------------------------------------------------------

    def add_station(self, pattern: str, net_pattern: str | None = None) -> Selection:
        sel = Selection(pattern, net_pattern)
        self.groups.append(sel)
        return sel

    def current(self) -> Selection | None:
        return self.groups[-1] if self.groups else None

    def wants(self, sid: str, sid_stream: str, channel: str) -> bool:
        for grp in self.groups:
            if grp.matches_station(sid):
                return grp.wants_stream(sid_stream, channel)
        return False

    # -- delivery -------------------------------------------------------

    def offer(self, seq: int, station_id: str, record: bytes) -> None:
        """Non-blocking hand-off from an upstream thread."""
        if self.closed or not self.started:
            return
        try:
            self.queue.put_nowait((seq, station_id, record))
        except queue.Full:
            self.dropped += 1

    def describe(self) -> str:
        return (f"#{self.id} {self.peer} v{self.protocol} "
                f"ua={self.useragent or '-'} sent={self.sent} drop={self.dropped}")


class Hub:
    """Station registry plus fan-out."""

    def __init__(self, ring_size: int = RING_SIZE, failover_s: float = FAILOVER_S,
                 networks: set[str] | None = None,
                 exclude_networks: set[str] | None = None):
        self.lock = threading.RLock()
        self.stations: dict[str, dict] = {}
        self.ring: dict[str, collections.deque] = {}
        self.subscribers: list[Subscriber] = []
        self.ring_size = ring_size
        self.failover_s = failover_s
        self.networks = networks
        self.exclude_networks = exclude_networks or set()
        self.sources: dict[str, dict] = {}
        self.published = 0
        self.deduped = 0
        self.unrouted = 0
        self.filtered = 0

    def network_ok(self, net: str) -> bool:
        if net in self.exclude_networks:
            return False
        if self.networks is not None and net not in self.networks:
            return False
        return True

    # -- registry -------------------------------------------------------

    def register_station(self, sid: str, source_id: str, description: str = "",
                         streams: set[str] | None = None) -> None:
        with self.lock:
            st = self.stations.get(sid)
            if st is None:
                net, _, sta = sid.partition("_")
                st = {
                    "id": sid,
                    "network": net,
                    "station": sta,
                    "description": description,
                    "owner": source_id,
                    "owner_seen": time.time(),
                    "first_seen": time.time(),
                    "last_seen": 0.0,
                    "packets": 0,
                    "bytes": 0,
                    "seq": 0,
                    "streams": set(streams or ()),
                    "sources": {source_id},
                }
                self.stations[sid] = st
                self.ring[sid] = collections.deque(maxlen=self.ring_size)
            else:
                st["sources"].add(source_id)
                if streams:
                    st["streams"] |= set(streams)

    def source_state(self, source_id: str, **fields) -> None:
        with self.lock:
            st = self.sources.setdefault(source_id, {})
            st.update(fields)
            st["updated"] = time.time()

    # -- data path ------------------------------------------------------

    def publish(self, sid: str, sid_stream: str, channel: str, record: bytes,
                source_id: str) -> None:
        """Called by every upstream thread for every record it decodes."""
        now = time.time()
        with self.lock:
            st = self.stations.get(sid)
            if st is None:
                self.unrouted += 1
                return
            if not self.network_ok(st["network"]):
                self.filtered += 1
                return

            owner = st["owner"]
            if owner == source_id:
                st["owner_seen"] = now
            elif now - st["owner_seen"] > self.failover_s:
                # the owner has gone quiet; take over
                st["owner"] = source_id
                st["owner_seen"] = now
            else:
                # a duplicate hostname for the same service — drop it
                self.deduped += 1
                return

            st["seq"] += 1
            seq = st["seq"]
            st["last_seen"] = now
            st["packets"] += 1
            st["bytes"] += len(record)
            if sid_stream not in st["streams"]:
                st["streams"].add(sid_stream)
            self.ring[sid].append((seq, record))
            self.published += 1

            subs = [s for s in self.subscribers if s.wants(sid, sid_stream, channel)]

        for sub in subs:
            sub.offer(seq, sid, record)

    def replay(self, sid: str, from_seq: int) -> list[tuple[int, str, bytes]]:
        with self.lock:
            buf = self.ring.get(sid)
            if not buf:
                return []
            return [(s, sid, r) for s, r in buf if s >= from_seq]

    # -- subscribers ----------------------------------------------------

    def add_subscriber(self, sub: Subscriber) -> None:
        with self.lock:
            self.subscribers.append(sub)

    def remove_subscriber(self, sub: Subscriber) -> None:
        with self.lock:
            sub.closed = True
            if sub in self.subscribers:
                self.subscribers.remove(sub)

    # -- reporting ------------------------------------------------------

    def inventory(self) -> list[dict]:
        """Station list for INFO STATIONS / CAT, newest-data first."""
        with self.lock:
            return [
                {
                    "id": st["id"],
                    "description": st["description"] or st["network"],
                    "start_seq": 1,
                    "end_seq": st["seq"] + 1,
                    "network": st["network"],
                    "owner": st["owner"],
                    "streams": sorted(st["streams"]),
                    "packets": st["packets"],
                    "last_seen": st["last_seen"],
                }
                for st in self.stations.values()
            ]

    def stats(self) -> dict:
        with self.lock:
            live = sum(1 for st in self.stations.values()
                       if st["last_seen"] and time.time() - st["last_seen"] < 120)
            nets: dict[str, int] = {}
            for st in self.stations.values():
                nets[st["network"]] = nets.get(st["network"], 0) + 1
            return {
                "stations_known": len(self.stations),
                "stations_live": live,
                "networks": len(nets),
                "packets_published": self.published,
                "packets_deduped": self.deduped,
                "packets_unrouted": self.unrouted,
                "packets_filtered": self.filtered,
                "subscribers": len(self.subscribers),
                "network_counts": dict(sorted(nets.items())),
            }
