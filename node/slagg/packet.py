"""
SeedLink packet codecs — both protocol generations.

A SeedLink "packet" is a small binary header followed by a payload, which in
practice is one miniSEED record. There are two on-the-wire layouts and a
server has to speak whichever the client asked for.

SeedLink 3 (what most deployed clients still default to)
--------------------------------------------------------
    0..1    "SL"
    2..7    6 ASCII hex digits, sequence number (24-bit, per connection)
    8..     miniSEED record, conventionally 512 bytes

    Total 520 bytes for a 512-byte record.  There is no station id in the
    header — it is recovered from the miniSEED record itself.

SeedLink 4 (FDSN spec, https://docs.fdsn.org/projects/seedlink/)
----------------------------------------------------------------
    0..1    "SE"
    2       data format code, ASCII  (2 = miniSEED 2.x, 3 = miniSEED 3.x,
                                     J = JSON, X = XML)
    3       subformat code, ASCII    (D = data, I = info, E = error)
    4..7    payload length, uint32 little endian
    8..15   sequence number, uint64 little endian
    16      station id length, uint8
    17..    station id, ASCII, "NET_STA"
    then    payload

The "SE" signature is what makes the two distinguishable on the wire: a v3
client never sends or expects anything but "SL".

Reference: FDSN/SeedLink protocol.rst, Appendix C, "Differences between
SeedLink 3 and SeedLink 4".

---

Ported from `D:/dev/gq-countdown-cn/slagg/packet.py` (AGPL-3.0, byte-identical
licence). Body unchanged; see `node/slagg/__init__.py` for what the VREM port
changes and why. Stdlib only — Python 3.9+.
"""

from __future__ import annotations

import json
import re
import struct

# --------------------------------------------------------------------------
# miniSEED 2.x
# --------------------------------------------------------------------------

MSEED_V2_HEADER = 48
V3_HEADER_LEN = 8
V4_FIXED_HEADER = 17  # up to and including the station-id length byte


def is_mseed_v3(record: bytes) -> bool:
    """miniSEED 3.x records start with the ASCII signature 'MS'."""
    return record[:2] == b"MS"


def mseed_ids(record: bytes) -> tuple[str, str, str, str] | None:
    """
    Pull (network, station, location, channel) out of a miniSEED 2.x record.

    Offsets per the SEED manual: station 8..12, location 13..14,
    channel 15..17, network 18..19. Returns None if the record is not
    miniSEED 2.x or carries no usable identifiers.
    """
    if len(record) < MSEED_V2_HEADER or is_mseed_v3(record):
        return None
    net = record[18:20].decode("ascii", "replace").strip()
    sta = record[8:13].decode("ascii", "replace").strip()
    loc = record[13:15].decode("ascii", "replace").strip()
    cha = record[15:18].decode("ascii", "replace").strip()
    if not (net or sta or cha):
        return None
    return net, sta, loc, cha


def mseed_station_id(record: bytes) -> str | None:
    ids = mseed_ids(record)
    if not ids:
        return None
    net, sta, _loc, _cha = ids
    if not net or not sta:
        return None
    return f"{net}_{sta}"


def mseed_start_time(record: bytes) -> tuple[int, int, int, int, int] | None:
    """
    Decode the BTIME field to (year, day_of_year, hour, minute, second).

    The 10-byte layout is year(2 BE) day(2 BE) hour min sec unused tenth_ms(2 BE).
    """
    if len(record) < 30 or is_mseed_v3(record):
        return None
    year, day, hour, minute, second, _unused, _tenths = struct.unpack(
        ">HHBBBBH", record[20:30]
    )
    return year, day, hour, minute, second


def mseed_sampling_rate(record: bytes) -> float | None:
    """
    Sample rate = factor * sign(multiplier), stored as two big-endian int16
    at offsets 32 and 34. A negative factor means the value is a period.
    """
    if len(record) < 36 or is_mseed_v3(record):
        return None
    factor, multiplier = struct.unpack(">hh", record[32:36])
    if factor == 0:
        return None
    if factor > 0:
        return float(factor * multiplier)
    if multiplier == 0:
        return None
    return -1.0 / float(factor * multiplier)


# --------------------------------------------------------------------------
# Encoding
# --------------------------------------------------------------------------


def v3_packet(seq: int, record: bytes) -> bytes:
    """Frame one miniSEED record for a SeedLink 3 client."""
    return b"SL" + f"{seq & 0xFFFFFF:06X}".encode("ascii") + record


def v4_packet(fmt: str, subfmt: str, seq: int, station_id: str, payload: bytes) -> bytes:
    """Frame one payload for a SeedLink 4 client."""
    sid = station_id.encode("ascii", "replace")
    if len(sid) > 255:
        raise ValueError("station id too long for SeedLink 4")
    return (
        b"SE"
        + fmt.encode("ascii")
        + subfmt.encode("ascii")
        + struct.pack("<I", len(payload))
        + struct.pack("<Q", seq & 0xFFFFFFFFFFFFFFFF)
        + bytes([len(sid)])
        + sid
        + payload
    )


def v4_info_packet(seq: int, obj: dict) -> bytes:
    """An INFO reply: format 'J' (JSON), subformat 'I' (info)."""
    payload = json.dumps(obj, separators=(",", ":")).encode("utf-8")
    return v4_packet("J", "I", seq, "", payload)


def v4_error_packet(seq: int, code: str, message: str) -> bytes:
    payload = json.dumps({"error": {"code": code, "message": message}}).encode("utf-8")
    return v4_packet("J", "E", seq, "", payload)


# --------------------------------------------------------------------------
# Decoding from a flat buffer
# --------------------------------------------------------------------------


def iter_v4_packets(buf: bytes):
    """
    Yield (fmt, subfmt, seq, station_id, payload, end_offset) for each whole
    SeedLink 4 packet in `buf`. Stops cleanly at a partial trailing packet.
    """
    off = 0
    n = len(buf)
    while off + V4_FIXED_HEADER <= n:
        if buf[off:off + 2] != b"SE":
            return
        fmt = chr(buf[off + 2])
        subfmt = chr(buf[off + 3])
        (plen,) = struct.unpack_from("<I", buf, off + 4)
        (seq,) = struct.unpack_from("<Q", buf, off + 8)
        sidlen = buf[off + 16]
        body = off + V4_FIXED_HEADER
        if body + sidlen + plen > n:
            return
        sid = buf[body:body + sidlen].decode("ascii", "replace")
        payload = buf[body + sidlen:body + sidlen + plen]
        off = body + sidlen + plen
        yield fmt, subfmt, seq, sid, payload, off


def v4_info_json(buf: bytes) -> dict | None:
    """First JSON info packet in `buf`, decoded, or None."""
    for fmt, subfmt, _seq, _sid, payload, _end in iter_v4_packets(buf):
        if fmt == "J" and subfmt in ("I", "E"):
            try:
                return json.loads(payload.decode("utf-8", "replace"))
            except ValueError:
                return None
    return None


# --------------------------------------------------------------------------
# SeedLink 3 legacy INFO framing
# --------------------------------------------------------------------------
#
# A v3 server answers INFO with an XML document chopped into fixed 520-byte
# chunks.  Each chunk is a normal SeedLink record whose 8-byte header is
# replaced by a 30-byte info header:
#
#   0..7    "SLINFO *"
#   8..13   6 ASCII hex digits, chunk sequence
#   14      'D'
#   15..22  8 spaces
#   23..25  "INF"
#   26..27  2 spaces
#   28..29  uint16 big endian, payload length
#   30..    payload, space-padded to 490 bytes
#
# The payload is sliced mid-token, so `<station name="TSN_St` can be followed
# by a header and then `ation_..."` — the chunks have to be concatenated
# before anything can be matched.

V3_INFO_HEADER = re.compile(rb"SLINFO \*?[0-9A-Fa-f]{0,6}D {8}INF {2}", re.S)
V3_INFO_TOTAL = 30
V3_FRAME = 520


def v3_info_chunk(frame: bytes) -> bytes:
    """
    Pull the document fragment out of one 520-byte info frame.

    There are two layouts in the wild and they are not compatible:

    RingServer (GeoNet, and what libslink expects)
        bytes 0..7    "SLINFO " + marker
        bytes 8..519  a valid miniSEED record whose data samples are the text
                      — sample count at record offset 30, data at record
                      offset 44

    gempa SeedLink 3.3 (BGR, ORFEUS ODC, AusPass)
        bytes 0..29   a 30-byte info header, length field at 28..29
        bytes 30..    the text, space padded

    The miniSEED reading is tried first and validated; if the numbers do not
    make sense the frame is treated as the gempa layout.
    """
    if len(frame) < V3_FRAME or frame[:6] != b"SLINFO":
        return b""
    rec = frame[8:V3_FRAME]
    count = int.from_bytes(rec[30:32], "big")
    doff = int.from_bytes(rec[44:46], "big")
    if 48 <= doff <= 512 and 0 < count <= V3_FRAME - 8 - doff:
        return rec[doff:doff + count]
    # gempa layout: 30-byte header, then text padded to the frame end
    return frame[V3_INFO_TOTAL:]


def v3_info_text(buf: bytes) -> str:
    """
    Reassemble a v3 INFO reply into text, whichever layout the server used.

    Chunks are cut mid-token, so `<station name="TSN_St` can be followed by a
    header and then `ation_..."` — the fragments have to be concatenated
    before anything can be matched.
    """
    out = bytearray()
    off = 0
    while off + V3_FRAME <= len(buf) and buf[off:off + 6] == b"SLINFO":
        out.extend(v3_info_chunk(buf[off:off + V3_FRAME]))
        off += V3_FRAME
    if not out:
        # Fallback for a build whose frames do not line up on 520 bytes.
        out = bytearray(V3_INFO_HEADER.sub(b"", buf))
    return out.decode("ascii", "replace")


V3_STATION_RE = re.compile(r'<station\s+name="([^"]*)"\s+network="([^"]*)"')
V3_SOFTWARE_RE = re.compile(r'<seedlink\s+software="([^"]*)"\s+organization="([^"]*)"')


def v3_stations(buf: bytes) -> list[tuple[str, str]]:
    """[(network, station), ...] from a v3 INFO STATIONS reply."""
    text = v3_info_text(buf)
    return [(net, sta) for sta, net in V3_STATION_RE.findall(text)]


def v3_software(buf: bytes) -> tuple[str, str] | None:
    m = V3_SOFTWARE_RE.search(v3_info_text(buf))
    return (m.group(1), m.group(2)) if m else None


# --------------------------------------------------------------------------
# Reading packets off a live connection
# --------------------------------------------------------------------------
#
# These take any object exposing read_exactly(n) — in practice net.Conn. They
# live here rather than in net.py because what they do is packet framing, not
# socket work.


def read_v4_from(conn) -> tuple[str, str, int, str, bytes]:
    """Read one SeedLink 4 packet: (format, subformat, seq, station_id, payload)."""
    head = conn.read_exactly(V4_FIXED_HEADER)
    if head[:2] != b"SE":
        raise ValueError(f"expected a SeedLink 4 packet, got {head[:2]!r}")
    fmt = chr(head[2])
    subfmt = chr(head[3])
    (plen,) = struct.unpack("<I", head[4:8])
    (seq,) = struct.unpack("<Q", head[8:16])
    sidlen = head[16]
    sid = conn.read_exactly(sidlen).decode("ascii", "replace") if sidlen else ""
    payload = conn.read_exactly(plen) if plen else b""
    return fmt, subfmt, seq, sid, payload


def _record_length_from_blockette(first_blockette: bytes) -> int | None:
    """
    miniSEED blockette 1000 carries log2 of the record length in its last byte
    of the header portion. Returns the record length, or None if this is not a
    1000 blockette.
    """
    if len(first_blockette) < 8:
        return None
    btype = int.from_bytes(first_blockette[0:2], "big")
    if btype != 1000:
        return None
    log2len = first_blockette[6]
    if not 1 <= log2len <= 20:
        return None
    return 1 << log2len


def read_v3_record(conn, default_len: int = 512) -> bytes:
    """
    Read one SeedLink 3 packet and return its miniSEED record.

    The 8-byte SeedLink header gives no length, so the record length has to
    come from miniSEED itself: the 48-byte fixed header points at the first
    blockette, and blockette 1000 states log2(record length). Servers that do
    not emit blockette 1000 are assumed to use `default_len`.
    """
    head = conn.read_exactly(V3_HEADER_LEN)
    if head[:2] != b"SL":
        raise ValueError(f"expected a SeedLink 3 packet, got {head[:2]!r}")
    fixed = conn.read_exactly(MSEED_V2_HEADER)
    rec_len = default_len
    if fixed[39]:  # number of blockettes
        blk = conn.read_exactly(8)
        guess = _record_length_from_blockette(blk)
        if guess:
            rec_len = guess
        rest = conn.read_exactly(max(0, rec_len - MSEED_V2_HEADER - 8))
        return fixed + blk + rest
    return fixed + conn.read_exactly(max(0, rec_len - MSEED_V2_HEADER))


# --------------------------------------------------------------------------
# Splitting a miniSEED blob into records
# --------------------------------------------------------------------------


def split_mseed(blob: bytes) -> list[bytes]:
    """
    Split a concatenated miniSEED stream into individual records.

    Used for FDSN dataselect responses, which are just records back to back
    with no framing. Length comes from blockette 1000 where present; otherwise
    the caller gets one big blob back, which is the safe failure mode because
    it is still valid miniSEED.
    """
    out: list[bytes] = []
    off = 0
    n = len(blob)
    while off + MSEED_V2_HEADER <= n:
        fixed = blob[off:off + MSEED_V2_HEADER]
        if is_mseed_v3(fixed):
            break  # miniSEED 3.x needs a different walk; not expected here
        rec_len = None
        if fixed[39]:
            boff = int.from_bytes(fixed[46:48], "big")
            if 48 <= boff < n - off:
                rec_len = _record_length_from_blockette(blob[off + boff:off + boff + 8])
        if not rec_len:
            # No blockette 1000. Fall back to consuming the rest as one record
            # rather than guessing a length and desynchronising.
            out.append(blob[off:])
            return out
        if off + rec_len > n:
            break  # truncated trailing record
        out.append(blob[off:off + rec_len])
        off += rec_len
    return out

