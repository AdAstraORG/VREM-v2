"""
The SeedLink server clients connect to.

Speaks both protocol generations and picks per connection, the way the spec
intends: HELLO advertises SLPROTO:4.0, and a client that sends `SLPROTO 4.0`
gets v4 semantics (single NET_STA station patterns, JSON INFO packets, 64-bit
sequence numbers, variable-length records). A client that does not is served
the v3 way (CAT, `STATION <sta> [net]`, framed XML INFO, 8-byte SL headers).

Both are mandatory in practice. slinktool and recent libslink will take v4,
older tools will not, and a client that cannot parse the HELLO line simply
carries on in v3 — which is exactly the compatibility trick described in
Appendix C of the spec.

Handshake rules implemented here, from protocol.rst:

  * the server sends nothing until the client speaks first
  * every command replies OK, except HELLO, INFO, END and ENDFETCH
  * errors are `ERROR <CODE> <free text>` on one line
  * during the data phase only INFO and BYE are accepted
  * empty SELECT is an error in v4
  * STATION takes a single station pattern, and stations already matched by an
    earlier STATION are excluded from later ones

---

Ported from `D:/dev/gq-countdown-cn/slagg/server.py` (AGPL-3.0, byte-identical
licence). Body unchanged; see `node/slagg/__init__.py` for what the VREM port
changes and why. Stdlib only — Python 3.9+.

**VREM note.** `SeedLinkServer` is present and complete because VREM-NET is
itself a SeedLink client and needs something that speaks the protocol. It
binds **loopback by default** (`node/slagg/__main__.py`). Exposing it would
make VREM ship a public server that competes with VREM-NET rather than
feeding it. Do not "fix" the default bind address.
"""

from __future__ import annotations

import json
import queue
import select
import socket
import struct
import threading
import time

from . import packet
from .hub import Hub, Subscriber, sl_match

SERVER_SOFTWARE = "slagg/1.0.0"
V3_INFO_PAYLOAD = 456  # 512-byte record minus the 56-byte miniSEED header
V3_INFO_DATA_OFFSET = 56


def v3_info_frames(text: str) -> bytes:
    """
    Wrap a document in SeedLink 3 info packets the way libslink expects.

    This is the part that is easy to get wrong, and getting it wrong means
    ObsPy and slinktool simply cannot read the server. The payload is not sent
    as bare text: each 520-byte frame is

        bytes 0..7     "SLINFO " plus a marker — '*' means more frames follow,
                       a space marks the last one
        bytes 8..519   a complete, valid miniSEED 2.x record whose *data
                       samples are the document text*

    The record identifies itself as station "INFO", channel "INF", network
    "SL" — so a client that treats every SeedLink payload as miniSEED (which
    is what libslink does, and therefore what ObsPy does) parses it happily
    and hands back the bytes between the data offset and the sample count.

    Two details that matter:
      * the sample count is set to the *real* chunk length, not the 456-byte
        capacity, so the final short frame does not drag NUL padding into the
        reassembled document;
      * the marker byte is what tells the client it has the whole thing.

    Verified against link.geonet.org.nz, whose frames are laid out this way.
    """
    blob = text.encode("utf-8")
    out = bytearray()
    now = time.gmtime()
    seq = 0
    offset = 0
    while offset < len(blob) or seq == 0:
        chunk = blob[offset:offset + V3_INFO_PAYLOAD]
        offset += V3_INFO_PAYLOAD
        seq += 1
        last = offset >= len(blob)

        rec = bytearray(512)
        rec[0:6] = f"{seq:06d}".encode("ascii")   # record sequence
        rec[6] = ord("D")                          # quality indicator
        rec[7] = ord(" ")
        rec[8:13] = b"INFO "                       # station
        rec[13:15] = b"  "                         # location
        rec[15:18] = b"INF"                        # channel
        rec[18:20] = b"SL"                         # network
        rec[20:22] = struct.pack(">H", now.tm_year)
        rec[22:24] = struct.pack(">H", now.tm_yday)
        rec[24] = now.tm_hour
        rec[25] = now.tm_min
        rec[26] = now.tm_sec
        rec[27] = 0
        rec[28:30] = struct.pack(">H", 0)          # tenth-milliseconds
        rec[30:32] = struct.pack(">H", len(chunk))  # sample count = chunk size
        rec[32:36] = struct.pack(">hh", 0, 0)      # sample rate factor/mult
        rec[36:40] = b"\x00\x00\x00" + b"\x01"     # flags, 1 blockette follows
        rec[40:44] = b"\x00\x00\x00\x00"           # time correction
        rec[44:46] = struct.pack(">H", V3_INFO_DATA_OFFSET)  # beginning of data
        rec[46:48] = struct.pack(">H", 48)         # first blockette at offset 48

        # Blockette 1000. libslink calls msr_parse() with reclen=-1, meaning
        # "work the record length out from the record" — and it can only do
        # that from this blockette. Without it the parse fails outright, which
        # is the single reason ObsPy could not read the INFO reply.
        rec[48:50] = struct.pack(">H", 1000)       # blockette type
        rec[50:52] = struct.pack(">H", 0)          # next blockette: none
        rec[52] = 0                                # encoding: ASCII
        rec[53] = 1                                # word order: big endian
        rec[54] = 9                                # record length: 2^9 = 512
        rec[55] = 0                                # reserved

        rec[V3_INFO_DATA_OFFSET:V3_INFO_DATA_OFFSET + len(chunk)] = chunk

        out += b"SLINFO " + (b" " if last else b"*") + bytes(rec)
        if last:
            break
    return bytes(out)


def v3_cat_xml(hub: Hub, organization: str) -> str:
    """The v3 CAT / INFO STATIONS document."""
    rows = []
    for st in sorted(hub.inventory(), key=lambda s: s["id"]):
        net, _, sta = st["id"].partition("_")
        desc = (st["description"] or f"{net}_{sta}")[:80]
        desc = desc.replace("&", "+").replace("<", "(").replace(">", ")")
        desc = desc.replace(" ", "_")
        rows.append(
            f'<station name="{sta}" network="{net}" description="{desc}" '
            f'begin_seq="1" end_seq="{st["end_seq"]:X}" stream_check="enabled"/>'
        )
    return ('<?xml version="1.0"?><seedlink '
            f'software="SeedLink v3.3 (slagg/1.0.0)" organization="{organization}">'
            + "".join(rows) + "</seedlink>")


def v3_capabilities_xml() -> str:
    """
    The v3 INFO CAPABILITIES document.

    libslink (and therefore ObsPy) parses this to decide how to subscribe —
    without `multistation` it falls back to issuing one STATION command per
    station, which is far slower. So this is not cosmetic.
    """
    caps = ["multistation", "info:streams", "info:connections", "info:formats"]
    body = "".join(f'<capability name="{c}"/>' for c in caps)
    return ('<?xml version="1.0"?><capabilities>'
            + body + "</capabilities>")


def stream_parts(sid_stream: str) -> tuple[str, str]:
    """
    Undo `hub.stream_id()`: turn LOC_B_S_SS back into (location, channel).

        "_B_H_Z"    -> ("",   "BHZ")
        "12_H_H_1"  -> ("12", "HH1")
        "_BHZ"      -> ("",   "BHZ")   # the non-3-character fallback

    Needed because a SeedLink STREAMS document carries location and seedname
    as two separate attributes, while the hub keeps them fused into one key.
    """
    parts = sid_stream.split("_")
    if len(parts) == 4:
        return parts[0], parts[1] + parts[2] + parts[3]
    if len(parts) == 2:
        return parts[0], parts[1]
    return "", sid_stream


def _utc_stamp(epoch: float) -> str:
    return time.strftime("%Y-%m-%d %H:%M:%S", time.gmtime(epoch))


def v3_streams_xml(hub: Hub) -> str:
    """
    The v3 INFO STREAMS document, shaped the way RingServer emits it.

    The attribute set here is not cosmetic. GlobalQuake does not read this
    document the way slinktool does: `SeedlinkCommunicator.parseAvailability`
    pulls `location`, `seedname` and `end_time` off every <stream> with
    getNamedItem(...).getTextContent(), so a missing attribute is a
    NullPointerException that kills the whole station-database update. A
    document slinktool renders perfectly can therefore still be useless to
    GlobalQuake.

    `end_time` is also load-bearing rather than decorative — GlobalQuake
    computes now - end_time and silently skips any stream older than 24 hours,
    so a placeholder date would make every station look dead. Live stations use
    the time of their last record; stations that are registered but have not
    delivered yet are stamped now, which keeps them selectable (the client then
    simply receives nothing from them until data starts).

    Reference shape, straight off link.geonet.org.nz:

        <stream location="12" seedname="HH1" type="D"
                begin_time="2026-10-12 05:09:58" end_time="2026-10-12 05:52:07" />
    """
    now = time.time()
    rows = []
    for st in sorted(hub.inventory(), key=lambda s: s["id"]):
        net, _, sta = st["id"].partition("_")
        stamp = _utc_stamp(st["last_seen"] or now)
        streams = "".join(
            f'<stream location="{loc}" seedname="{cha}" type="D" '
            f'begin_time="{stamp}" end_time="{stamp}" />'
            for loc, cha in (stream_parts(sid) for sid in st["streams"])
        )
        rows.append(
            f'<station name="{sta}" network="{net}" '
            f'description="{net} {sta}" begin_seq="1" '
            f'end_seq="{st["end_seq"]:X}" stream_check="enabled">{streams}</station>'
        )
    return ('<?xml version="1.0"?><seedlink '
            f'software="SeedLink v3.3 ({SERVER_SOFTWARE})" '
            f'organization="slagg aggregator">'
            + "".join(rows) + "</seedlink>")


class SeedLinkServer(threading.Thread):
    def __init__(self, hub: Hub, host: str = "0.0.0.0", port: int = 18000,
                 organization: str = "slagg aggregator",
                 advertise_v4: bool = True, max_clients: int = 32,
                 read_timeout: float = 300.0):
        super().__init__(daemon=True, name="slagg-server")
        self.hub = hub
        self.host = host
        self.port = port
        self.organization = organization
        self.advertise_v4 = advertise_v4
        self.max_clients = max_clients
        self.read_timeout = read_timeout
        self.stop = threading.Event()
        self.sock: socket.socket | None = None
        self.clients: list[ClientHandler] = []

    # -- lifecycle ------------------------------------------------------

    def run(self) -> None:
        srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        srv.bind((self.host, self.port))
        srv.listen(64)
        srv.settimeout(0.5)
        self.sock = srv
        while not self.stop.is_set():
            try:
                conn, addr = srv.accept()
            except socket.timeout:
                continue
            except OSError:
                break
            if len(self.clients) >= self.max_clients:
                try:
                    conn.sendall(b"ERROR LIMIT too many clients\r\n")
                    conn.close()
                except OSError:
                    pass
                continue
            h = ClientHandler(self, conn, addr)
            self.clients.append(h)
            h.start()
        try:
            srv.close()
        except OSError:
            pass

    def shutdown(self) -> None:
        self.stop.set()
        for h in list(self.clients):
            h.stop.set()
            try:
                h.sock.close()
            except OSError:
                pass


class ClientHandler(threading.Thread):
    def __init__(self, server: SeedLinkServer, sock: socket.socket, addr):
        super().__init__(daemon=True, name=f"sl-client-{addr[0]}")
        from .net import Conn

        self.server = server
        self.hub = server.hub
        self.sock = sock
        self.addr = addr
        self.conn = Conn(sock)
        self.stop = threading.Event()
        self.sub = Subscriber(peer=f"{addr[0]}:{addr[1]}")
        # Waveform packets are small and latency matters for a countdown, so
        # do not let Nagle hold them back.
        try:
            sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        except OSError:
            pass

    # -- helpers --------------------------------------------------------

    def _ok(self) -> None:
        self.sock.sendall(b"OK\r\n")

    def _err(self, code: str, msg: str = "") -> None:
        line = f"ERROR {code} {msg}".rstrip() + "\r\n"
        self.sock.sendall(line.encode("ascii", "replace"))

    # -- entry point ----------------------------------------------------

    def run(self) -> None:
        self.hub.add_subscriber(self.sub)
        try:
            self.conn.set_timeout(self.server.read_timeout)
            self._handshake()
        except (ConnectionError, socket.timeout, TimeoutError, OSError, ValueError):
            pass
        finally:
            self.hub.remove_subscriber(self.sub)
            try:
                self.sock.close()
            except OSError:
                pass
            if self in self.server.clients:
                self.server.clients.remove(self)

    # -- handshake ------------------------------------------------------

    @staticmethod
    def _split_cmd(line: str) -> tuple[str, str]:
        """
        Split a command line into (COMMAND, arguments).

        Accepts both `INFO STATIONS` and the older `INFO:STATIONS` spelling
        that libslink still emits.
        """
        cmd, _, arg = line.partition(" ")
        cmd = cmd.strip().upper()
        arg = arg.strip()
        if ":" in cmd:
            head, _, tail = cmd.partition(":")
            if head == "INFO":
                cmd = "INFO"
                arg = (tail + " " + arg).strip()
        return cmd, arg

    def _handshake(self) -> None:
        while not self.stop.is_set():
            line = self.conn.readline(self.server.read_timeout)
            cmd, arg = self._split_cmd(line)

            if cmd == "HELLO":
                self._hello()
            elif cmd == "SLPROTO":
                want = arg.split()[0] if arg else ""
                self.sub.protocol = "4" if want.startswith("4") else "3"
                self._ok()
            elif cmd == "USERAGENT":
                self.sub.useragent = arg
                self._ok()
            elif cmd == "AUTH":
                self._err("UNSUPPORTED", "this aggregator is anonymous only")
            elif cmd == "INFO":
                self._info(arg)
            elif cmd == "CAT":
                self._cat()
            elif cmd == "STATION":
                # v4 sends one token, the combined NET_STA pattern.
                # v3 sends two, station first then network — that is what
                # libslink and ObsPy put on the wire.
                toks = arg.split()
                if not toks:
                    self._err("ARGUMENTS", "empty STATION pattern")
                else:
                    self.sub.add_station(toks[0], toks[1] if len(toks) > 1 else None)
                    self._ok()
            elif cmd == "SELECT":
                cur = self.sub.current()
                if cur is None:
                    self._err("UNEXPECTED", "SELECT before STATION")
                elif not arg:
                    self._err("ARGUMENTS", "empty SELECT is not allowed in v4")
                else:
                    for spec in arg.split():
                        cur.add_select(spec)
                    self._ok()
            elif cmd == "DATA":
                if not self.sub.groups:
                    self._err("ARGUMENTS", "DATA before STATION")
                else:
                    # Arm the selection so packets start queueing; the transfer
                    # itself begins at END, as the spec requires.
                    self.sub.started = True
                    self._ok()
            elif cmd in ("END", "ENDFETCH"):
                self.sub.started = True
                self._data_phase()
                return
            elif cmd == "TIME":
                self._ok()
                now = time.time()
                stamp = time.strftime("%Y/%m/%d %H:%M:%S", time.gmtime(now))
                ms = int((now % 1) * 10000)
                self.sock.sendall(f"{stamp}.{ms:04d}\r\n".encode("ascii"))
            elif cmd == "BYE":
                return
            else:
                self._err("UNSUPPORTED", f"unknown command {cmd}")

    def _hello(self) -> None:
        caps = []
        if self.server.advertise_v4:
            caps.append("SLPROTO:4.0")
        line1 = (f"SeedLink v{'4.0' if self.server.advertise_v4 else '3.1'} "
                 f"({SERVER_SOFTWARE}) :: SLPROTO:3.1")
        if caps:
            line1 += " " + " ".join(caps)
        # Both lines go out in ONE write. libslink reads the HELLO reply with a
        # single recv() and does not consume the second line separately, so if
        # the description lands in its own TCP segment it is still sitting in
        # the buffer when the next read happens, and gets misparsed as a packet
        # header. Real servers write the pair together for exactly this reason.
        reply = (line1.encode("ascii") + b"\r\n"
                 + self.server.organization.encode("ascii", "replace") + b"\r\n")
        self.sock.sendall(reply)

    # -- INFO -----------------------------------------------------------

    def _info(self, arg: str) -> None:
        parts = arg.split()
        item = parts[0].upper() if parts else ""
        sta_pat = parts[1] if len(parts) > 1 else "*"

        # A v3 client gets v3 documents. libslink parses XML here and will
        # abort the connection if handed a v4 JSON packet, so the dialect has
        # to be decided by what the client negotiated, not by what is easier.
        if self.sub.protocol == "3":
            xml = None
            if item == "STATIONS":
                xml = v3_cat_xml(self.hub, self.server.organization)
            elif item == "STREAMS":
                xml = v3_streams_xml(self.hub)
            elif item == "CAPABILITIES":
                xml = v3_capabilities_xml()
            elif item == "ID":
                xml = ('<?xml version="1.0"?><seedlink '
                       f'software="SeedLink v3.3 ({SERVER_SOFTWARE})" '
                       f'organization="{self.server.organization}"/>')
            if xml is not None:
                self.sock.sendall(v3_info_frames(xml))
            else:
                self._err("ARGUMENTS", f"unsupported INFO item {item!r}")
            return

        base = {"software": f"SeedLink v3.3 ({SERVER_SOFTWARE})",
                "organization": self.server.organization}

        if item == "STATIONS":
            rows = []
            for st in self.hub.inventory():
                if not sl_match(sta_pat, st["id"]):
                    continue
                rows.append({
                    "id": st["id"],
                    "description": st["description"] or st["network"],
                    "start_seq": st["start_seq"],
                    "end_seq": st["end_seq"],
                })
            self.sock.sendall(packet.v4_info_packet(0, {**base, "station": rows}))

        elif item == "STREAMS":
            rows = []
            for st in self.hub.inventory():
                if not sl_match(sta_pat, st["id"]):
                    continue
                rows.append({
                    "id": st["id"],
                    "description": st["description"] or st["network"],
                    "start_seq": st["start_seq"],
                    "end_seq": st["end_seq"],
                    "stream": [
                        {"id": sid, "format": "2D",
                         "start_seq": st["start_seq"], "end_seq": st["end_seq"]}
                        for sid in st["streams"]
                    ],
                })
            self.sock.sendall(packet.v4_info_packet(0, {**base, "station": rows}))

        elif item == "FORMATS":
            obj = {**base, "format": {"2": {
                "mimetype": "application/vnd.fdsn.mseed",
                "subformat": {"D": "data/generic"}}}}
            self.sock.sendall(packet.v4_info_packet(0, obj))

        elif item == "CAPABILITIES":
            caps = ["SLPROTO:3.1"]
            if self.server.advertise_v4:
                caps.append("SLPROTO:4.0")
            self.sock.sendall(packet.v4_info_packet(
                0, {**base, "capability": caps}))

        elif item == "ID":
            self.sock.sendall(packet.v4_info_packet(0, dict(base)))

        elif item == "CONNECTIONS":
            stats = self.hub.stats()
            obj = {**base, "connection": [
                {"id": str(s.id), "peer": s.peer, "protocol": s.protocol,
                 "sent": s.sent, "dropped": s.dropped}
                for s in list(self.hub.subscribers)
            ], "aggregate": stats}
            self.sock.sendall(packet.v4_info_packet(0, obj))

        else:
            self.sock.sendall(packet.v4_error_packet(
                0, "ARGUMENTS", f"unknown INFO item {item!r}"))

    def _cat(self) -> None:
        self.sock.sendall(v3_info_frames(
            v3_cat_xml(self.hub, self.server.organization)))

    # -- data phase -----------------------------------------------------

    def _data_phase(self) -> None:
        sub = self.sub
        while not self.stop.is_set() and not sub.closed:
            sent = 0
            while sent < 400:
                try:
                    seq, sid, record = sub.queue.get_nowait()
                except queue.Empty:
                    break
                if not self._send_packet(sub, seq, sid, record):
                    return
                sent += 1

            # Commands are still allowed here, but only INFO and BYE.
            if self.conn.has_line():
                if not self._handle_data_command():
                    return
                continue
            try:
                ready, _, _ = select.select([self.sock], [], [], 0.25 if sent else 0.6)
            except (OSError, ValueError):
                return
            if ready:
                if not self._handle_data_command():
                    return

    def _handle_data_command(self) -> bool:
        """Returns False when the connection should close."""
        try:
            line = self.conn.readline(2.0)
        except (ConnectionError, socket.timeout, TimeoutError, OSError):
            return False
        cmd, arg = self._split_cmd(line)
        if cmd == "INFO":
            self._info(arg)
            return True
        if cmd == "BYE":
            return False
        # Anything else in the data phase is ignored, per the spec.
        return True

    def _send_packet(self, sub: Subscriber, seq: int, sid: str, record: bytes) -> bool:
        if sub.protocol == "4":
            data = packet.v4_packet("2", "D", seq, sid, record)
        else:
            sub.v3_seq = (sub.v3_seq + 1) & 0xFFFFFF
            data = packet.v3_packet(sub.v3_seq, record)
        try:
            self.sock.sendall(data)
        except (BrokenPipeError, ConnectionResetError, OSError):
            return False
        sub.sent += 1
        sub.bytes_sent += len(data)
        return True
