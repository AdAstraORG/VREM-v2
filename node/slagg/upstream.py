"""
Upstream ingest.

Two kinds of worker, both threads, both feeding the same Hub:

SeedLinkUpstream
    The normal case. Opens a TCP connection to a public SeedLink server, reads
    its inventory so the station list is known before any data arrives, then
    subscribes to everything and decodes packets until the socket drops. On any
    failure it backs off and reconnects; the hub keeps the station registry so
    clients never see the gap.

FdsnUpstream
    For networks that publish waveforms over FDSN dataselect but do not expose
    a reachable SeedLink port — Raspberry Shake being the important one here,
    because the only live station inside Venezuela is a Shake (AM.R1818,
    Caracas). This polls a rolling time window, splits the returned miniSEED
    into records and injects them into the same fan-out, so from a client's
    point of view they are indistinguishable from a real SeedLink feed.

    The tradeoff is latency: SeedLink is push, this is poll, so packets arrive
    up to one poll interval late. Fine for a station map, marginal for a
    countdown that needs the P-wave immediately.

---

Ported from `D:/dev/gq-countdown-cn/slagg/upstream.py` (AGPL-3.0, byte-identical
licence). Body unchanged; see `node/slagg/__init__.py` for what the VREM port
changes and why. Stdlib only — Python 3.9+.
"""

from __future__ import annotations

import threading
import time
import urllib.error
import urllib.parse
import urllib.request

from . import packet
from .hub import Hub, stream_id
from .net import Conn, parse_hello

DEFAULT_TIMEOUT = 15.0


def _no_proxy_opener() -> urllib.request.OpenerDirector:
    """HTTP opener that ignores the proxy environment variables."""
    return urllib.request.build_opener(urllib.request.ProxyHandler({}))


class BaseUpstream(threading.Thread):
    kind = "?"

    def __init__(self, hub: Hub, source_id: str, label: str):
        super().__init__(daemon=True, name=f"up-{source_id}")
        self.hub = hub
        self.source_id = source_id
        self.label = label
        self.stop = threading.Event()
        self.state = "starting"
        self.detail = ""
        self.packets = 0
        self.bytes = 0
        self.errors = 0
        self.stations = 0

    def _publish_state(self, **extra) -> None:
        self.hub.source_state(
            self.source_id,
            kind=self.kind,
            label=self.label,
            state=self.state,
            detail=self.detail,
            packets=self.packets,
            bytes=self.bytes,
            errors=self.errors,
            stations=self.stations,
            **extra,
        )

    def run(self) -> None:
        while not self.stop.is_set():
            ok = False
            try:
                self._session()
                ok = True
            except Exception as e:
                self.errors += 1
                self.state = "error"
                self.detail = f"{type(e).__name__}: {str(e)[:110]}"
                self._publish_state()
            delay = self._delay_after(ok)
            if delay > 0:
                self.stop.wait(delay)

    def _session(self) -> None:
        raise NotImplementedError

    def _delay_after(self, ok: bool) -> float:
        return 5.0


# ---------------------------------------------------------------------------
# SeedLink
# ---------------------------------------------------------------------------


class SeedLinkUpstream(BaseUpstream):
    kind = "seedlink"

    def __init__(self, hub: Hub, src: dict, timeout: float = DEFAULT_TIMEOUT,
                 station_pattern: str = "*", max_stations: int = 500):
        super().__init__(hub, src["id"], f"{src['host']}:{src['port']}")
        self.src = src
        self.timeout = timeout
        self.station_pattern = station_pattern
        self.max_stations = max_stations
        self.backoff = 5.0
        self.record_len = 512
        self.sproto = ""

    def _delay_after(self, ok: bool) -> float:
        if ok:
            self.backoff = 5.0
            return 0.0
        self.backoff = min(self.backoff * 1.6, 60.0)
        return self.backoff

    # -- inventory ------------------------------------------------------

    def _read_inventory(self, conn: Conn, v4: bool) -> None:
        """Ask for INFO STATIONS and register everything the server admits to."""
        conn.send_line("INFO STATIONS")
        if v4:
            _fmt, _sub, _seq, _sid, payload = packet.read_v4_from(conn)
            import json

            try:
                obj = json.loads(payload.decode("utf-8", "replace"))
            except ValueError:
                return
            for st in obj.get("station", []):
                sid = st.get("id")
                if sid:
                    self.hub.register_station(sid, self.source_id,
                                              st.get("description", ""))
        else:
            buf = conn.read_until_quiet(quiet=1.2, hard_timeout=40.0)
            pairs = packet.v3_stations(buf)
            for net, sta in pairs:
                self.hub.register_station(f"{net}_{sta}", self.source_id)
        self.stations = len(self.hub.stations)

    # -- session --------------------------------------------------------

    def _session(self) -> None:
        self.state = "connecting"
        self.detail = ""
        self._publish_state()

        conn = Conn.open(self.src["host"], self.src["port"], timeout=self.timeout)
        try:
            conn.send_line("HELLO")
            hello = parse_hello(conn.readline(self.timeout))
            conn.readline(self.timeout)  # description line
            v4 = any(v.startswith("4") for v in hello["sproto"])
            if v4:
                conn.send_line("SLPROTO 4.0")
                reply = conn.readline(self.timeout).strip().upper()
                if not reply.startswith("OK"):
                    v4 = False
            self.sproto = ("4" if v4 else "3") + f" ({hello['implementation']})"

            self.state = "inventory"
            self._publish_state()
            self._read_inventory(conn, v4)

            self.state = "subscribing"
            self._publish_state()
            conn.send_line(f"STATION {self.station_pattern}")
            reply = conn.readline(self.timeout).strip().upper()
            if not reply.startswith("OK"):
                # The gempa SeedLink 3.3 server (BGR, ORFEUS ODC, AusPass) will
                # not expand a wildcard unless it advertises NSWILDCARD, and it
                # also refuses STATION without an explicit network. The form it
                # does accept is `STATION <station> <network>` — station first.
                # So subscribe to the inventory one station at a time.
                #
                # Async handshaking is explicitly allowed, so the commands are
                # pipelined and the replies read afterwards; 200 round trips
                # would otherwise take longer than the first data.
                mine = [s for s in self.hub.stations.values()
                        if self.source_id in s["sources"]]
                if self.max_stations:
                    mine = mine[: self.max_stations]
                if not mine:
                    raise RuntimeError("wildcard refused and inventory is empty")
                for st in mine:
                    conn.send_line(f"STATION {st['station']} {st['network']}")
                buf = conn.read_until_quiet(quiet=1.5, hard_timeout=90.0)
                accepted = buf.upper().count(b"OK")
                self.detail = (f"per-station subscribe: {accepted}/{len(mine)} "
                               f"accepted")
                if accepted == 0:
                    raise RuntimeError(
                        "server accepted no STATION requests — data access is "
                        "probably restricted to authorised users")

            conn.send_line("DATA")
            conn.readline(self.timeout)
            conn.send_line("END")

            self.state = "streaming"
            self.detail = f"protocol {self.sproto}"
            self._publish_state()
            conn.set_timeout(90.0)

            if v4:
                self._stream_v4(conn)
            else:
                self._stream_v3(conn)
        finally:
            conn.close()

    def _stream_v4(self, conn: Conn) -> None:
        while not self.stop.is_set():
            fmt, subfmt, _seq, sid, payload = packet.read_v4_from(conn)
            if fmt == "J":
                continue  # an INFO reply interleaved into the stream
            if fmt not in ("2", "3") or not payload:
                continue
            ids = packet.mseed_ids(payload)
            if ids is None:
                continue
            net, sta, loc, cha = ids
            station_id = f"{net}_{sta}"
            if station_id not in self.hub.stations:
                self.hub.register_station(station_id, self.source_id)
            self.hub.publish(station_id, stream_id(loc, cha), cha, payload,
                             self.source_id)
            self.packets += 1
            self.bytes += len(payload)
            if self.packets % 200 == 0:
                self._publish_state()

    def _stream_v3(self, conn: Conn) -> None:
        while not self.stop.is_set():
            record = packet.read_v3_record(conn, self.record_len)
            ids = packet.mseed_ids(record)
            if ids is None:
                continue
            net, sta, loc, cha = ids
            station_id = f"{net}_{sta}"
            if station_id not in self.hub.stations:
                self.hub.register_station(station_id, self.source_id)
            self.hub.publish(station_id, stream_id(loc, cha), cha, record,
                             self.source_id)
            self.packets += 1
            self.bytes += len(record)
            if self.packets % 200 == 0:
                self._publish_state()


# ---------------------------------------------------------------------------
# FDSN dataselect polling
# ---------------------------------------------------------------------------


def _iso(t: float) -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(t))


class FdsnUpstream(BaseUpstream):
    """
    Poll an FDSN dataselect endpoint and inject the results.

    One request per (network, station) because that is the granularity that
    lets a single dead station fail without losing the batch.
    """

    kind = "fdsn"

    def __init__(self, hub: Hub, source_id: str, label: str, base_url: str,
                 stations: list[tuple[str, str]], channels: str = "EH?,HN?,BH?",
                 location: str = "*", window_s: float = 30.0, poll_s: float = 8.0,
                 timeout: float = 30.0, max_lag_s: float = 600.0,
                 auth: tuple[str, str] | None = None):
        super().__init__(hub, source_id, label)
        self.base_url = base_url
        self.targets = stations
        self.channels = channels
        self.location = location
        self.window_s = window_s
        self.poll_s = poll_s
        self.timeout = timeout
        self.max_lag_s = max_lag_s
        self.auth = auth
        self.opener = _no_proxy_opener()
        self.cursor = 0.0
        self.cycles = 0
        self.empty = 0

    def _delay_after(self, ok: bool) -> float:
        return self.poll_s

    def _get(self, net: str, sta: str, start: float, end: float) -> bytes:
        q = urllib.parse.urlencode({
            "net": net, "sta": sta, "loc": self.location, "cha": self.channels,
            "start": _iso(start), "end": _iso(end), "nodata": 204,
        })
        req = urllib.request.Request(f"{self.base_url}?{q}",
                                     headers={"User-Agent": "slagg/1.0"})
        if self.auth:
            import base64

            tok = base64.b64encode(f"{self.auth[0]}:{self.auth[1]}".encode()).decode()
            req.add_header("Authorization", f"Basic {tok}")
        try:
            with self.opener.open(req, timeout=self.timeout) as resp:
                return resp.read()
        except urllib.error.HTTPError as e:
            if e.code in (204, 404):  # no data in this window
                return b""
            raise
        except urllib.error.URLError:
            raise

    def _session(self) -> None:
        now = time.time()
        if self.cursor == 0.0:
            self.cursor = now - self.window_s
        # Never fall further behind than max_lag_s, so a long outage does not
        # turn into an unbounded backfill.
        if now - self.cursor > self.max_lag_s:
            self.cursor = now - self.window_s
        start, end = self.cursor, now
        self.cursor = end

        self.state = "polling"
        self._publish_state()

        got = 0
        for net, sta in self.targets:
            if self.stop.is_set():
                return
            try:
                blob = self._get(net, sta, start, end)
            except Exception as e:
                self.errors += 1
                self.detail = f"{net}_{sta}: {type(e).__name__}"
                continue
            if not blob:
                self.empty += 1
                continue
            station_id = f"{net}_{sta}"
            if station_id not in self.hub.stations:
                self.hub.register_station(station_id, self.source_id,
                                          "FDSN dataselect (polled)")
            for record in packet.split_mseed(blob):
                ids = packet.mseed_ids(record)
                if ids is None:
                    continue
                rnet, rsta, loc, cha = ids
                rid = f"{rnet}_{rsta}"
                if rid not in self.hub.stations:
                    self.hub.register_station(rid, self.source_id)
                self.hub.publish(rid, stream_id(loc, cha), cha, record, self.source_id)
                self.packets += 1
                self.bytes += len(record)
                got += 1

        self.cycles += 1
        self.state = "streaming"
        self.detail = (f"{len(self.targets)} stations polled, "
                       f"{got} records this cycle, {self.empty} empty")
        self.stations = len(self.hub.stations)
        self._publish_state()
