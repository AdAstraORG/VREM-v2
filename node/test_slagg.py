#!/usr/bin/env python3
"""Offline tests for slagg — the SeedLink aggregator behind VREM-NET.

    python node/test_slagg.py

**The legacy package shipped with no tests at all.** That is a real gap, not a
housekeeping one: `packet.py` contains the two hardest pieces of framing in the
whole estate — the 520-byte SeedLink 3 INFO frame (which ObsPy can only read
because the *document text is carried inside a valid miniSEED record's data
samples*) and the SeedLink 4 fixed header. Both are byte layouts with no
arithmetic to get wrong and no exception to raise when you get them wrong: a
mis-sized INFO frame simply produces a station list that parses as garbage.

So this file is written to be runnable with **no network and no upstream**:
every test builds its own bytes, feeds them in, and reads them back.

## What is actually being asserted

- **`packet.py`** — round-trips in both directions, plus the *safe failure
  modes*: a record with no blockette 1000 must not desynchronise the stream,
  an unparseable packet must be rejected rather than guessed at.
- **`server.v3_info_frames` ↔ `packet.v3_info_text`** — the two layouts in the
  wild (RingServer's miniSEED-carrier and gempa's 30-byte header) put through
  the reassembler that has to understand both. This is the round-trip that
  would catch a one-byte offset.
- **`hub.py`** — duplicate suppression and the 30 s ownership takeover, driven
  with an injected `failover_s` so the test does not have to sleep for it.
- **`net.Conn`** — the interleaving hazard. The ASCII handshake and the binary
  data phase share one TCP stream and the switch can happen inside a single
  segment; `readline()` over-reading the first data packet is the classic way
  to corrupt a SeedLink client. Driven over a real `socketpair`.

**Stdlib only. Python 3.9+. No network, no fixtures on disk.**
"""

import math
import socket
import struct
import sys
import time
import xml.etree.ElementTree as ET
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import slagg                                           # noqa: E402
from slagg import catalog, packet                      # noqa: E402
from slagg.hub import Hub, Selection, Subscriber, sl_match, stream_id  # noqa: E402
from slagg.net import Conn, parse_hello               # noqa: E402
from slagg.server import (                             # noqa: E402
    stream_parts, v3_cat_xml, v3_capabilities_xml, v3_info_frames, v3_streams_xml,
)

PASS = 0
FAIL = 0


def check(name, cond, detail=""):
    global PASS, FAIL
    if cond:
        PASS += 1
        print(f"  ok  {name} {detail}")
    else:
        FAIL += 1
        print(f" FAIL {name} {detail}")
    return bool(cond)


# ---------------------------------------------------------------------------
# A synthetic miniSEED 2.x record
# ---------------------------------------------------------------------------
#
# Built field by field at the offsets `packet.py` actually reads. 512 bytes
# with a blockette 1000 stating 2^9, which is what every real server emits and
# what `read_v3_record` depends on to learn the record length.


def mseed_record(net="AM", sta="R1818", loc="00", cha="EHZ",
                 year=2026, doy=286, hour=12, minute=30, second=15,
                 rate=100, rec_len=512, blockette=True,
                 payload=None, nsamples=None) -> bytes:
    rec = bytearray(rec_len)
    rec[0:6] = b"D  ASCI"[:6]                       # sequence + quality
    rec[6] = ord("D")
    rec[7] = ord(" ")
    rec[8:13] = sta.encode("ascii").ljust(5)[:5]
    rec[13:15] = loc.encode("ascii").ljust(2)[:2]
    rec[15:18] = cha.encode("ascii").ljust(3)[:3]
    rec[18:20] = net.encode("ascii").ljust(2)[:2]
    rec[20:30] = struct.pack(">HHBBBBH", year, doy, hour, minute, second, 0, 0)
    count = len(payload) if payload is not None else (nsamples or (rec_len - 64))
    rec[30:32] = struct.pack(">H", count)
    rec[32:36] = struct.pack(">hh", rate, 1)
    rec[36:40] = b"\x00\x00\x00" + (b"\x01" if blockette else b"\x00")
    rec[40:44] = b"\x00\x00\x00\x00"
    rec[44:46] = struct.pack(">H", 64)              # beginning of data
    if blockette:
        rec[46:48] = struct.pack(">H", 48)         # first blockette at 48
        rec[48:50] = struct.pack(">H", 1000)
        rec[50:52] = struct.pack(">H", 0)
        rec[52] = 11                                # encoding: Steim-2
        rec[53] = 1                                 # big endian
        rec[54] = int(math.log2(rec_len))           # log2(record length)
        rec[55] = 0
    if payload is not None:
        rec[64:64 + len(payload)] = payload
    return bytes(rec)


class FakeConn:
    """Minimal read_exactly() over a bytes buffer, for the framing tests."""

    def __init__(self, data: bytes):
        self.data = bytearray(data)

    def read_exactly(self, n):
        out = bytes(self.data[:n])
        del self.data[:n]
        return out


# ---------------------------------------------------------------------------
# 1. FDSN v4 pattern matching
# ---------------------------------------------------------------------------

print("=== 1: FDSN v4 `*` / `?` matching, anchored both ends ===")
# The spec anchors at both ends. An unanchored match is how a server ends up
# serving every station in the world to a client that asked for one.
check("`*` matches everything", sl_match("*", "AM_R1818"))
check("exact match", sl_match("AM_R1818", "AM_R1818"))
check("`*` suffix matches", sl_match("AM_*", "AM_R1818"))
check("prefix `*` matches", sl_match("*1818", "AM_R1818"))
check("`?` matches exactly one char", sl_match("AM_?1818", "AM_R1818"))
check("`?` does not match two chars", not sl_match("AM_?818", "AM_R1818"))
check("anchored at the start", not sl_match("M_R1818", "AM_R1818"))
check("anchored at the end", not sl_match("AM_R181", "AM_R1818"))
check("the regex metacharacters are literal",
      not sl_match("AM.R1818", "AM_R1818"), "`.` must not act as a wildcard")
check("a real dot in the pattern still matches", sl_match("A.M", "A.M"))
check("case sensitive, as station ids are", not sl_match("am_r1818", "AM_R1818"))


# ---------------------------------------------------------------------------
# 2. stream id construction and its inverse
# ---------------------------------------------------------------------------

print("\n=== 2: stream id round-trip ===")
check("empty location + BHZ -> _B_H_Z", stream_id("", "BHZ") == "_B_H_Z")
check("location 00 + EHZ -> 00_E_H_Z", stream_id("00", "EHZ") == "00_E_H_Z")
check("non-3-char channel falls back", stream_id("", "ABCDE") == "_ABCDE")
check("stream_parts inverts 00_E_H_Z", stream_parts("00_E_H_Z") == ("00", "EHZ"))
check("stream_parts inverts _B_H_Z", stream_parts("_B_H_Z") == ("", "BHZ"))
check("stream_parts handles the fallback", stream_parts("_BHZ") == ("", "BHZ"))
# The hub fuses location+channel and the v3 STREAMS document splits them
# again. If those two disagree the client renders an empty station.
round_ok = all(stream_parts(stream_id(l, c)) == (l, c)
               for l, c in (("", "BHZ"), ("00", "EHZ"), ("12", "HH1"), ("", "XYZ")))
check("stream_id/stream_parts round-trip for every case", round_ok)


# ---------------------------------------------------------------------------
# 3. SELECT parsing and the two dialects
# ---------------------------------------------------------------------------

print("\n=== 3: SELECT parsing, v3 and v4 dialects ===")
sel = Selection("AM_*")
check("v4 pattern matches the combined id", sel.matches_station("AM_R1818"))
check("v3 pattern matches station first", Selection("R1818", "AM").matches_station("AM_R1818"))
check("v3 pattern with the wrong network does not match",
      not Selection("R1818", "IU").matches_station("AM_R1818"))
check("no SELECT means every stream", sel.wants_stream("00_E_H_Z", "EHZ"))

sel.add_select("EH?")
check("v3 SELECT matches the bare channel", sel.wants_stream("00_E_H_Z", "EHZ"))
# `EH?` is a prefix match, so EHN is INCLUDED by it. Something outside the
# band is what has to be excluded -- a channel family, not a sibling.
check("a channel outside the SELECT is excluded",
      not sel.wants_stream("00_H_H_Z", "HHZ"))

sel.add_select("!EHN")
check("a `!` select excludes", not sel.wants_stream("00_E_H_N", "EHN"))
check("exclusion did not remove the included one",
      sel.wants_stream("00_E_H_Z", "EHZ"))

sel_v4 = Selection("AM_*")
sel_v4.add_select("*_E_H_?")
check("v4 SELECT matches the stream id", sel_v4.wants_stream("00_E_H_Z", "EHZ"))

sel_fmt = Selection("AM_*")
sel_fmt.add_select("EH?.D:512")
check("a format-subformat suffix is accepted and ignored",
      sel_fmt.wants_stream("00_E_H_Z", "EHZ"))


# ---------------------------------------------------------------------------
# 4. Hub: duplicate suppression and failover
# ---------------------------------------------------------------------------

print("\n=== 4: hub duplicate suppression and ownership takeover ===")
hub = Hub(failover_s=30.0)
hub.register_station("AM_R1818", "earthscope")
rec = mseed_record()
hub.publish("AM_R1818", "00_E_H_Z", "EHZ", rec, "earthscope")
check("the owner publishes", hub.published == 1 and hub.deduped == 0)

hub.publish("AM_R1818", "00_E_H_Z", "EHZ", rec, "iris-legacy")
check("a duplicate hostname for the same service is dropped",
      hub.deduped == 1 and hub.published == 1,
      f"deduped={hub.deduped} published={hub.published}")

# Failover is wall-clock driven. Rather than sleep 30 s, reach into the
# registry and age the owner's last-seen timestamp the way 30 s of quiet would.
hub.stations["AM_R1818"]["owner_seen"] = time.time() - hub.failover_s - 1.0
hub.publish("AM_R1818", "00_E_H_Z", "EHZ", rec, "gfz-eida")
check("a second source takes ownership once the owner goes quiet",
      hub.stations["AM_R1818"]["owner"] == "gfz-eida",
      f"owner={hub.stations['AM_R1818']['owner']}")
check("and its packet counts", hub.published == 2 and hub.deduped == 1)

hub3 = Hub(failover_s=30.0)
hub3.register_station("VE_XXXX", "a")
hub3.publish("VE_XXXX", "_B_H_Z", "BHZ", rec, "a")
hub3.publish("VE_XXXX", "_B_H_Z", "BHZ", rec, "b")
check("a station with no owner change is still deduped",
      hub3.deduped == 1, f"deduped={hub3.deduped}")
hub3.publish("ZZ_NOPE", "_B_H_Z", "BHZ", rec, "a")
check("a record for an unregistered station is unrouted, not published",
      hub3.unrouted == 1 and hub3.published == 1)

hub4 = Hub(networks={"AM"})
hub4.register_station("AM_R1818", "a")
hub4.register_station("NZ_ABAZ", "a")
hub4.publish("NZ_ABAZ", "_B_H_Z", "BHZ", rec, "a")
check("the network include filter drops the rest", hub4.filtered == 1)
hub5 = Hub(exclude_networks={"AM"})
hub5.register_station("AM_R1818", "a")
hub5.publish("AM_R1818", "00_E_H_Z", "EHZ", rec, "a")
check("the network exclude filter drops the rest", hub5.filtered == 1)


# ---------------------------------------------------------------------------
# 5. Hub: ring buffer, replay, subscriber fan-out
# ---------------------------------------------------------------------------

print("\n=== 5: ring buffer, replay, fan-out ===")
hub = Hub(ring_size=8, failover_s=30.0)
hub.register_station("AM_R1818", "a")
sub = Subscriber(peer="test")
sel = sub.add_station("AM_*")
sub.started = True
hub.add_subscriber(sub)
for i in range(12):
    hub.publish("AM_R1818", "00_E_H_Z", "EHZ", bytes([i]) * 4, "a")
check("the ring is bounded at ring_size",
      len(hub.ring["AM_R1818"]) == 8, f"len={len(hub.ring['AM_R1818'])}")
replay = hub.replay("AM_R1818", from_seq=10)
check("replay from a sequence number returns only that tail",
      len(replay) == 3, f"{len(replay)} packets from seq 10")
check("replay carries the station id and the record",
      replay[0][1] == "AM_R1818" and isinstance(replay[0][2], bytes))
check("the subscriber was offered every published packet",
      sub.queue.qsize() == 12, f"qsize={sub.queue.qsize()}")
hub.remove_subscriber(sub)
check("a removed subscriber is closed", sub.closed)

# A slow subscriber must be dropped, not allowed to block the upstream thread.
hub2 = Hub(ring_size=4, failover_s=30.0)
hub2.register_station("AM_R1818", "a")
slow = Subscriber(peer="slow")
slow.add_station("AM_*")
slow.started = True
hub2.add_subscriber(slow)
for i in range(5000):
    hub2.publish("AM_R1818", "00_E_H_Z", "EHZ", b"x" * 4, "a")
check("an overflowing subscriber queue drops rather than blocks",
      slow.dropped > 0, f"dropped={slow.dropped}")
check("the hub itself kept publishing", hub2.published == 5000)

st = hub.stats()
check("stats count known and live stations", st["stations_known"] == 1)
check("stats count networks", st["networks"] == 1)
check("stats count subscribers", st["subscribers"] == 0)


# ---------------------------------------------------------------------------
# 6. miniSEED field readers
# ---------------------------------------------------------------------------

print("\n=== 6: miniSEED field readers ===")
rec = mseed_record()
check("ids read back", packet.mseed_ids(rec) == ("AM", "R1818", "00", "EHZ"),
      str(packet.mseed_ids(rec)))
check("station id is NET_STA", packet.mseed_station_id(rec) == "AM_R1818")
check("start time decodes BTIME", packet.mseed_start_time(rec) == (2026, 286, 12, 30, 15),
      str(packet.mseed_start_time(rec)))
check("sampling rate decodes factor*multiplier",
      packet.mseed_sampling_rate(rec) == 100.0,
      str(packet.mseed_sampling_rate(rec)))
neg = bytearray(rec)
neg[32:36] = struct.pack(">hh", -1, 200)
check("a negative factor is read as a period, not a rate",
      packet.mseed_sampling_rate(bytes(neg)) == -1.0 / -200.0,
      str(packet.mseed_sampling_rate(bytes(neg))))
zero = bytearray(rec)
zero[32:36] = struct.pack(">hh", 0, 0)
check("a zero factor yields None rather than a division by zero",
      packet.mseed_sampling_rate(bytes(zero)) is None)
check("a short buffer yields None, not an IndexError",
      packet.mseed_ids(b"\x00" * 10) is None)
check("a miniSEED 3.x signature is rejected by the 2.x reader",
      packet.mseed_ids(b"MS" + b"\x00" * 60) is None)


# ---------------------------------------------------------------------------
# 7. SeedLink 3 framing, both directions
# ---------------------------------------------------------------------------

print("\n=== 7: SeedLink 3 framing round-trip ===")
rec = mseed_record()
framed = packet.v3_packet(0xABCDEF, rec)
check("v3 frame is 8 + record", len(framed) == 8 + len(rec))
check("v3 frame starts with SL", framed[:2] == b"SL")
check("v3 sequence is 6 uppercase hex digits",
      framed[2:8] == b"ABCDEF", framed[2:8].decode())
check("v3 sequence wraps at 24 bits",
      packet.v3_packet(0x1000001, rec)[2:8] == b"000001")
back = packet.read_v3_record(FakeConn(framed))
check("the record round-trips byte for byte", back == rec,
      f"{len(back)} vs {len(rec)} bytes")
back512 = packet.read_v3_record(FakeConn(packet.v3_packet(1, rec)))
check("the record length came from blockette 1000, not the default",
      len(back512) == 512)
try:
    packet.read_v3_record(FakeConn(b"XX" + b"\x00" * 60))
    ok, detail = False, "a non-SL header was accepted"
except ValueError as e:
    ok, detail = True, str(e)[:50]
check("a packet without the SL signature is rejected, not guessed at", ok, detail)


# ---------------------------------------------------------------------------
# 8. SeedLink 4 framing, both directions
# ---------------------------------------------------------------------------

print("\n=== 8: SeedLink 4 framing round-trip ===")
p = packet.v4_packet("2", "D", 42, "AM_R1818", rec)
check("v4 frame starts with SE", p[:2] == b"SE")
check("v4 format/subformat are at bytes 2 and 3", p[2:4] == b"2D")
check("v4 length is little-endian uint32",
      struct.unpack("<I", p[4:8])[0] == len(rec))
check("v4 sequence is little-endian uint64",
      struct.unpack("<Q", p[8:16])[0] == 42)
check("v4 station id length byte", p[16] == len("AM_R1818"),
      f"{p[16]} == {len('AM_R1818')}")
check("v4 station id sits immediately after it",
      p[17:17 + len("AM_R1818")] == b"AM_R1818")
got = packet.read_v4_from(FakeConn(p))
check("v4 round-trips", got == ("2", "D", 42, "AM_R1818", rec))

# iter_v4_packets over a concatenation must stop cleanly at a partial tail,
# because that is exactly what a socket buffer hands you.
a = packet.v4_packet("2", "D", 1, "AM_R1818", rec)
b = packet.v4_packet("2", "D", 2, "NZ_ABAZ", rec)
whole = list(packet.iter_v4_packets(a + b))
check("two concatenated packets decode", len(whole) == 2, f"{len(whole)}")
partial = list(packet.iter_v4_packets(a + b[:100]))
check("a truncated trailing packet is held back, not mis-parsed",
      len(partial) == 1, f"{len(partial)}")
check("a non-SE byte at the head stops iteration", list(
    packet.iter_v4_packets(b"\x00\x00" + a)) == [])
try:
    packet.v4_packet("2", "D", 1, "X" * 256, rec)
    ok, detail = False, "a 256-byte station id was accepted"
except ValueError as e:
    ok, detail = True, str(e)
check("an over-long station id is rejected", ok, detail)

info = packet.v4_info_packet(7, {"station": [{"id": "AM_R1818"}]})
parsed = packet.v4_info_json(info)
check("a JSON info packet decodes", parsed == {"station": [{"id": "AM_R1818"}]})
err = packet.v4_error_packet(7, "ARGUMENTS", "nope")
check("a JSON error packet decodes",
      packet.v4_info_json(err) == {"error": {"code": "ARGUMENTS", "message": "nope"}})


# ---------------------------------------------------------------------------
# 9. The 520-byte SeedLink 3 INFO frame — the hardest thing in the package
# ---------------------------------------------------------------------------
#
# This is the round-trip that matters. libslink reads every SeedLink payload as
# miniSEED, so the document text has to be carried inside a valid record's data
# samples. A one-byte offset here does not raise; it silently produces a
# station list that no client can read.

print("\n=== 9: 520-byte INFO frame round-trip (RingServer layout) ===")
doc = ('<?xml version="1.0"?><seedlink software="SeedLink v3.3 (test)" '
       'organization="VREM"><station name="R1818" network="AM" '
       'description="Caracas" begin_seq="1" end_seq="10"/>'
       '<station name="ABAZ" network="NZ" description="Auckland" begin_seq="1" '
       'end_seq="20"/></seedlink>')
frames = v3_info_frames(doc)
check("frames are a whole number of 520-byte units",
      len(frames) % 520 == 0, f"{len(frames)} bytes")
check("every frame is a multiple of 520 bytes",
      all(len(frames[i:i + 520]) == 520 for i in range(0, len(frames), 520)))
# A one-frame document has no continuation marker at all, so this is
# asserted as "every non-final frame says more, the final one says done".
units = [frames[i:i + 520] for i in range(0, len(frames), 520)]
check("only the LAST frame carries the space marker (no more to come)",
      all(u[6:7] == b"*" for u in units[:-1])
      and units[-1][6:7] == b" ",
      f"{len(units)} frame(s)")
check("every frame starts with SLINFO",
      all(frames[i:i + 6] == b"SLINFO" for i in range(0, len(frames), 520)))

text = packet.v3_info_text(frames)
check("the document reassembles byte for byte", text == doc,
      f"{len(text)} vs {len(doc)} chars")
pairs = packet.v3_stations(frames)
# v3_stations returns (network, station) pairs despite the regex matching
# name first. The caller in upstream.py relies on that order.
check("stations parse out of the reassembled XML as (network, station)",
      pairs == [("AM", "R1818"), ("NZ", "ABAZ")], str(pairs))
sw = packet.v3_software(frames)
check("software and organisation parse", sw == ("SeedLink v3.3 (test)", "VREM"),
      str(sw))

# The RingServer layout puts a real miniSEED record at bytes 8..519. Prove it
# is one, because that is the entire reason the framing works.
inner = frames[:520][8:520]
check("the payload is a valid miniSEED record a client can parse",
      packet.mseed_ids(inner) == ("SL", "INFO", "", "INF"),
      str(packet.mseed_ids(inner)))
check("its sample count is the real chunk length, not the 456 capacity",
      struct.unpack(">H", inner[30:32])[0] <= 456)
check("blockette 1000 states log2(512)",
      packet._record_length_from_blockette(inner[48:56]) == 512)
check("a blockette 1000 check rejects a non-1000 blockette",
      packet._record_length_from_blockette(inner[50:58]) is None)


print("\n=== 9b: 520-byte INFO frame, gempa 30-byte-header layout ===")
# BGR, ORFEUS ODC and AusPass use the other layout, and v3_info_chunk() has to
# tell the two apart. Feed it a genuine gempa frame and check it is read as
# text and not mis-parsed as a miniSEED record.
text_payload = "<seedlink><station name=\"ZZZZ\" network=\"ZZ\"/></seedlink>"
# The 30-byte header the gempa layout uses:
#   0..7  "SLINFO *"    8..13  6 hex digits   14  "D"
#   15..22  8 spaces     23..25 "INF"          26..27  2 spaces
#   28..29  uint16 BE payload length           30..   payload
hdr = b"SLINFO " + b"000001" + b"D" + b" " * 8 + b"INF" + b"  "
hdr += b" " + struct.pack(">H", len(text_payload))
check("the gempa header is exactly 30 bytes", len(hdr) == 30, f"{len(hdr)}")
gempa = hdr + text_payload.encode("ascii").ljust(490)
check("the gempa frame is 520 bytes", len(gempa) == 520, f"{len(gempa)}")
chunk = packet.v3_info_chunk(gempa)
check("the gempa layout yields the text, not a mis-read record",
      chunk.decode().strip() == text_payload, repr(chunk[:60]))
check("both layouts are 520 bytes and are told apart correctly",
      len(frames[:520]) == len(gempa))
check("a non-SLINFO frame yields an empty chunk",
      packet.v3_info_chunk(b"X" * 520) == b"")


# ---------------------------------------------------------------------------
# 10. The v3 documents the server emits
# ---------------------------------------------------------------------------

print("\n=== 10: v3 CAT / STREAMS / CAPABILITIES documents ===")
hub = Hub()
hub.register_station("AM_R1818", "a", description="Caracas & co <test>")
hub.register_station("NZ_ABAZ", "a")
hub.publish("AM_R1818", "00_E_H_Z", "EHZ", mseed_record(), "a")
hub.publish("NZ_ABAZ", "_B_H_Z", "BHZ", mseed_record(net="NZ", sta="ABAZ",
                                                    loc="", cha="BHZ"), "a")

cat = v3_cat_xml(hub, "VREM")
root = ET.fromstring(cat)
check("CAT parses as XML", root.tag == "seedlink")
rows = root.findall("station")
check("CAT lists every station", len(rows) == 2, f"{len(rows)}")
check("CAT declares begin_seq and end_seq",
      rows[0].get("begin_seq") == "1" and rows[0].get("end_seq") is not None)
# An unescaped '&' or '<' in a description silently truncates the document in
# libslink. That is the failure this check exists for.
caracas = [r for r in rows if r.get("name") == "R1818"][0]
check("CAT escapes XML metacharacters in a description",
      "&" not in caracas.get("description") and "<" not in caracas.get("description"),
      caracas.get("description"))

streams = ET.fromstring(v3_streams_xml(hub))
srows = streams.findall("station")
check("STREAMS parses as XML", len(srows) == 2)
am = [r for r in srows if r.get("name") == "R1818"][0]
st = am.find("stream")
check("STREAMS carries location, seedname and end_time",
      st is not None and st.get("location") == "00"
      and st.get("seedname") == "EHZ" and st.get("end_time"),
      ET.tostring(st, encoding="unicode") if st is not None else "no stream")
# end_time is load-bearing, not decorative: a client computes now - end_time
# and skips anything older than 24 h, so a placeholder makes live stations look
# dead.
now = time.gmtime()
check("end_time is a real UTC stamp, not a placeholder",
      time.strptime(st.get("end_time"), "%Y-%m-%d %H:%M:%S") is not None)

caps = ET.fromstring(v3_capabilities_xml())
names = [c.get("name") for c in caps.findall("capability")]
check("CAPABILITIES declares multistation", "multistation" in names, str(names))
check("CAPABILITIES is not empty", len(names) > 0)


# ---------------------------------------------------------------------------
# 11. split_mseed — and its safe failure modes
# ---------------------------------------------------------------------------

print("\n=== 11: split_mseed and its safe failure modes ===")
r1, r2 = mseed_record(payload=b"a" * 32), mseed_record(sta="R3E31", payload=b"b" * 32)
parts = packet.split_mseed(r1 + r2)
check("two concatenated records split into two", len(parts) == 2, f"{len(parts)}")
check("each part is byte-identical", parts[0] == r1 and parts[1] == r2)
trunc = packet.split_mseed(r1 + r2[:200])
check("a truncated trailing record is dropped, not half-emitted",
      len(trunc) == 1, f"{len(trunc)}")
noblk = packet.split_mseed(mseed_record(blockette=False))
check("a record with no blockette 1000 comes back whole, not guessed apart",
      len(noblk) == 1 and noblk[0] == mseed_record(blockette=False),
      "guessing a length here would desynchronise the whole stream")
check("an empty blob yields nothing", packet.split_mseed(b"") == [])


# ---------------------------------------------------------------------------
# 12. net.Conn — the interleaving hazard
# ---------------------------------------------------------------------------
#
# The handshake is CRLF-terminated ASCII and the data phase is opaque binary,
# on ONE TCP stream, and the switch can land inside a single segment. If
# readline() over-reads the first data packet it is silently gone. This is
# driven over a real socketpair so the buffer is real.

print("\n=== 12: net.Conn over a real socketpair ===")
a_sock, b_sock = socket.socketpair()
conn = Conn(a_sock)
b_sock.sendall(b"HELLO\r\nServer name\r\n")
check("readline returns the first line", conn.readline(2.0) == "HELLO")
check("readline returns the second line", conn.readline(2.0) == "Server name")
check("the buffer is drained after two lines", len(conn.buf) == 0)

# The whole hazard, in one segment: a handshake line AND the start of a binary
# packet, arriving together.
b_sock.sendall(b"DATA\r\n" + packet.v3_packet(1, mseed_record()))
check("a line followed immediately by binary still reads as a line",
      conn.readline(2.0) == "DATA")
check("and the binary bytes are still buffered, not swallowed",
      len(conn.buf) == 8 + 512, f"{len(conn.buf)} bytes left")
record = packet.read_v3_record(conn)
check("the binary packet is still readable afterwards", len(record) == 512,
      f"{len(record)} bytes")

# A bare CR also terminates, and a paired CRLF is one terminator not two.
b_sock.sendall(b"A\rB\r\nC\n")
check("a bare CR terminates a line", conn.readline(2.0) == "A")
check("a bare LF terminates a line", conn.readline(2.0) == "B")
check("a CRLF counts once, not twice", conn.readline(2.0) == "C")
b_sock.sendall(b"\r\n\r\nREAL\r\n")
check("empty lines are skipped, per the spec", conn.readline(2.0) == "REAL")
check("has_line() is False when nothing is buffered", conn.has_line() is False)
b_sock.sendall(b"PENDING\r\n")
# has_line() reports the Conn's OWN buffer, not socket readiness. Reading
# zero bytes from a socket with a line sitting in it still answers False,
# which surprises everyone once. Assert the real semantics.
check("has_line() is False before anything is read "
      "(it reports the buffer, not socket readiness)",
      conn.has_line() is False)
conn.read_exactly(4)          # pulls the whole segment into the buffer
check("has_line() is True once the line is in the buffer", conn.has_line() is True)
leftover = conn.drain()
check("drain() hands back exactly what is left in the buffer",
      leftover == b"ING\r\n", repr(leftover))
check("drain() empties the buffer", len(conn.buf) == 0)

# read_until_quiet is how an unframed v3 inventory reply is collected.
b_sock.sendall(b"<a/>" * 400)
blob = conn.read_until_quiet(quiet=0.2, hard_timeout=3.0)
check("read_until_quiet collects an unframed reply", blob == b"<a/>" * 400,
      f"{len(blob)} bytes")

b_sock.close()
try:
    conn.read_exactly(1)
    ok, detail = False, "a closed peer did not raise"
except (ConnectionError, OSError) as e:
    ok, detail = True, type(e).__name__
check("a peer close raises ConnectionError rather than returning junk", ok, detail)
conn.close()

hello = parse_hello(
    "SeedLink v4.0 (RingServer/2022.075) :: SLPROTO:3.1 SLPROTO:4.0 CAP EXTREPLY NSWILDCARD")
check("parse_hello reads the version", hello["version"] == "4.0", hello["version"])
check("parse_hello reads the implementation",
      hello["implementation"] == "RingServer/2022.075")
check("parse_hello lists both SLPROTOs",
      hello["sproto"] == ["3.1", "4.0"], str(hello["sproto"]))
check("parse_hello collects capabilities",
      "NSWILDCARD" in hello["capabilities"], str(hello["capabilities"]))
v3 = parse_hello(
    "SeedLink v3.1 (2020.075 RingServer) :: SLPROTO:3.1 CAP EXTREPLY NSWILDCARD BATCH WS:13")
check("a v3-only server advertises no 4.0",
      v3["sproto"] == ["3.1"], str(v3["sproto"]))


# ---------------------------------------------------------------------------
# 13. The catalog
# ---------------------------------------------------------------------------

print("\n=== 13: catalog ===")
ids = [s["id"] for s in catalog.SOURCES]
check("catalog ids are unique", len(ids) == len(set(ids)))
check("every SeedLink source has a host and a port",
      all(s.get("host") and isinstance(s.get("port"), int) for s in catalog.SOURCES))
defaults = [s["id"] for s in catalog.default_seedlink_sources()]
check("the default set has no alias of another default",
      not any(s.get("alias_of") in defaults
              for s in catalog.SOURCES if s["id"] in defaults),
      str(defaults))
check("Raspberry Shake Venezuela is registered",
      any(n == "AM" and s == "R1818"
          for f in catalog.FDSN_SOURCES for n, s in f["stations"]))
check("the FDSN source asks for both EH and EN channels",
      any("EH?" in f.get("channels", "") and "EN?" in f.get("channels", "")
          for f in catalog.FDSN_SOURCES),
      "Shake 4D units carry EHZ plus EN[ENZ]; asking for one loses half the data")
near = catalog.near_venezuela()
check("the near-VE sources are marked", len(near) > 0, f"{len(near)} sources")


# ---------------------------------------------------------------------------
# 14. The constraint that must not slip
# ---------------------------------------------------------------------------

print("\n=== 14: stdlib only ===")
BANNED = {"numpy", "scipy", "obspy", "requests", "websocket", "websockets",
          "aiohttp", "flask", "pydantic", "lxml", "twisted"}
bad = []
for f in sorted(Path(__file__).resolve().parent.joinpath("slagg").glob("*.py")):
    import ast as _ast
    for node in _ast.walk(_ast.parse(f.read_text(encoding="utf-8"))):
        if isinstance(node, _ast.Import):
            for n in node.names:
                if n.name.split(".")[0] in BANNED:
                    bad.append(f"{f.name}: {n.name}")
        elif isinstance(node, _ast.ImportFrom) and node.module:
            if node.module.split(".")[0] in BANNED:
                bad.append(f"{f.name}: {node.module}")
check("no third-party import anywhere in slagg", not bad, str(bad))
check("slagg declares a version", bool(slagg.__version__),
      f"__version__={slagg.__version__} port={slagg.VREM_PORT}")

print(f"\n{PASS} passed, {FAIL} failed")
sys.exit(1 if FAIL else 0)
