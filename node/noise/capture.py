#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""node/noise/capture.py — record a VREM sensor stream to a CSV.

Stdlib only, deliberately.  Everything under `node/` runs on a student's phone
with no install step and no package index, so the capture path is held to the
same rule as the detector: **no numpy, no scipy, no obspy.**  See
`node/README.md` and `docs/phase1-decisions.md` D4.  numpy belongs in
`characterise.py`, which is offline analysis and never shipped to a node.

The WebSocket client below is written from scratch (RFC 6455 §4 client
requirements) because the legacy estate reached for the optional `websockets`
package instead, and because a node must not need it.

Capture discipline (NOISE-BRIEF.md §"Live-capture discipline"):  the device is
shared by three agents.  This script therefore takes an advisory lock file
before it opens a socket, so a second agent that obeys the same convention
waits instead of corrupting the measurement.  A dropped stream on a shared
device is indistinguishable from a sensor fault.

    python node/noise/capture.py --seconds 900 \
        --out node/noise/data/baseline-floor.csv

Provenance is the point of this file.  A CSV with no header comment is a
rumour; the sidecar JSON written next to it records the endpoint, the device
clock, the wall-clock window, the achieved rate and the payload hash, so any
number derived from the CSV can be traced to what the phone actually sent.
"""

import argparse
import base64
import csv
import hashlib
import json
import os
import socket
import struct
import sys
import time

# ── the documented endpoint (NOISE-BRIEF.md §"The device") ──────────────────
DEFAULT_URL = "ws://192.168.100.13:8765/"
DEFAULT_LOCK = r"D:\AdAstraORG\.capture.lock"

G0 = 9.80665  # standard gravity, m/s^2.  The number 1 g means this.


# ───────────────────────────── stdout safety ───────────────────────────────
# Every entry point in this repo re-encodes stdout rather than trusting the
# caller's PYTHONIOENCODING: on Windows the default console codec cannot
# encode tau_c / pi and the process dies partway through a report, *after*
# printing most of it, so it looks like it worked.  (node/README.md §2.)

def _reconfigure_stdout():
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass


# ───────────────────── minimal RFC 6455 client ─────────────────────────────

class WSError(Exception):
    pass


class WSClient:
    """Just enough RFC 6455 to read a JSON sensor stream from a phone.

    Client-to-server frames MUST be masked (RFC 6455 §5.3); server-to-client
    MUST NOT be.  We only ever send ping/close, and we handle fragmentation on
    the way in because a 20 Hz JSON payload can straddle a TCP segment.
    """

    def __init__(self, host, port, path="/", timeout=10.0):
        self.host, self.port, self.path = host, port, path
        self.timeout = timeout
        self.sock = None
        self._buf = b""
        self._frag_op = None
        self._frag = bytearray()

    # -- lifecycle ---------------------------------------------------------

    def connect(self):
        self.sock = socket.create_connection((self.host, self.port), self.timeout)
        self.sock.settimeout(self.timeout)
        key = base64.b64encode(os.urandom(16)).decode("ascii")
        req = (
            "GET %s HTTP/1.1\r\n"
            "Host: %s:%d\r\n"
            "Upgrade: websocket\r\n"
            "Connection: Upgrade\r\n"
            "Sec-WebSocket-Key: %s\r\n"
            "Sec-WebSocket-Version: 13\r\n"
            "\r\n" % (self.path, self.host, self.port, key)
        )
        self.sock.sendall(req.encode("ascii"))

        head = b""
        while b"\r\n\r\n" not in head:
            chunk = self.sock.recv(4096)
            if not chunk:
                raise WSError("connection closed during handshake")
            head += chunk
            if len(head) > 65536:
                raise WSError("handshake header too large")
        head, _, rest = head.partition(b"\r\n\r\n")
        status = head.split(b"\r\n", 1)[0].decode("latin-1")
        if "101" not in status:
            raise WSError("handshake refused: %s" % status)
        self._buf = rest
        return status

    def close(self):
        try:
            self._send_frame(0x8, struct.pack("!H", 1000))
        except Exception:
            pass
        try:
            self.sock.close()
        except Exception:
            pass

    # -- framing -----------------------------------------------------------

    def _send_frame(self, opcode, payload=b""):
        mask = os.urandom(4)
        masked = bytes(b ^ mask[i & 3] for i, b in enumerate(payload))
        n = len(payload)
        if n < 126:
            hdr = struct.pack("!BB", 0x80 | opcode, 0x80 | n)
        elif n < (1 << 16):
            hdr = struct.pack("!BBH", 0x80 | opcode, 0x80 | 126, n)
        else:
            hdr = struct.pack("!BBQ", 0x80 | opcode, 0x80 | 127, n)
        self.sock.sendall(hdr + mask + masked)

    def _read(self, n):
        while len(self._buf) < n:
            try:
                chunk = self.sock.recv(65536)
            except socket.timeout:
                raise
            if not chunk:
                raise WSError("connection closed")
            self._buf += chunk
        out, self._buf = self._buf[:n], self._buf[n:]
        return out

    def recv(self):
        """Return the next complete text/binary message, or None on timeout."""
        while True:
            b0, b1 = self._read(2)
            fin, opcode = b0 & 0x80, b0 & 0x0F
            masked, ln = b1 & 0x80, b1 & 0x7F
            if ln == 126:
                ln = struct.unpack("!H", self._read(2))[0]
            elif ln == 127:
                ln = struct.unpack("!Q", self._read(8))[0]
            if ln > (1 << 22):  # 4 MiB ceiling: a 20 Hz sensor frame is ~400 B
                raise WSError("frame too large: %d" % ln)
            mask = self._read(4) if masked else None
            data = self._read(ln) if ln else b""
            if mask:
                data = bytes(b ^ mask[i & 3] for i, b in enumerate(data))

            if opcode == 0x9:                       # ping -> pong
                self._send_frame(0xA, data)
                continue
            if opcode == 0xA:                       # pong
                continue
            if opcode == 0x8:                       # close
                raise WSError("server sent close: %r" % data[:64])
            if opcode in (0x1, 0x2):
                if not fin:
                    self._frag_op, self._frag = opcode, bytearray(data)
                    continue
                return opcode, bytes(data)
            if opcode == 0x0:                       # continuation
                self._frag += data
                if fin:
                    out = (self._frag_op, bytes(self._frag))
                    self._frag_op, self._frag = None, bytearray()
                    return out
                continue
            # 0x3-0x7, 0xB-0xF are reserved/undefined: RFC 6455 §5.2 says fail.

# ─────────────────────────────── the lock ──────────────────────────────────


class CaptureLock:
    """Advisory, non-blocking.  Present == someone else is streaming."""

    def __init__(self, path):
        self.path = path
        self.held = False

    def acquire(self, wait_s=0.0):
        deadline = time.time() + wait_s
        while True:
            try:
                fd = os.open(self.path, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
                os.write(fd, ("%s pid=%d %s\n" % (
                    time.strftime("%Y-%m-%dT%H:%M:%S"),
                    os.getpid(), " ".join(sys.argv[1:]))).encode("utf-8"))
                os.close(fd)
                self.held = True
                return True
            except FileExistsError:
                if time.time() >= deadline:
                    return False
                time.sleep(1.0)

    def release(self):
        if self.held:
            try:
                os.remove(self.path)
            except OSError:
                pass
            self.held = False


# ─────────────────────────────── the capture ───────────────────────────────

COLUMNS = [
    "t", "device_ts",                 # wall clock (s) and the phone's own clock (ms)
    "ax", "ay", "az",                 # accelerometer        m/s^2
    "lx", "ly", "lz",                 # linear_acceleration  m/s^2
    "gx", "gy", "gz",                 # GYROSCOPE            rad/s
    "grx", "gry", "grz",              # gravity              m/s^2
]
# `gx..gz` is the GYROSCOPE, matching `raw_frames` in the legacy archive so a
# capture can be pooled with it.  The device's own gravity vector is written to
# `gr*` instead, because `raw_frames` has no gravity column (it is derived as
# accel - linear) and reusing `g` for two different physical quantities across
# two datasets is exactly the silent mismatch this project exists to avoid.
# An earlier revision of this file wrote gravity as `gx..gz` and the gyroscope
# as `wx..wz`; that is why the columns are spelled out here.


def _num(v, default=""):
    if isinstance(v, (int, float)) and not isinstance(v, bool):
        # repr() round-trips exactly; %g would silently quantise the archive.
        return repr(float(v))
    return default


def _triple(v):
    """A 3-element numeric list, or None when the payload is malformed.

    Returns None instead of raising: a node streams for hours unattended, and
    one bad frame must not kill the capture.  The caller counts it and goes on,
    so the loss is visible in the sidecar rather than fatal.
    """
    if not isinstance(v, list) or len(v) != 3:
        return None
    if not all(isinstance(x, (int, float)) and not isinstance(x, bool)
               for x in v):
        return None
    return tuple(float(x) for x in v)


def capture(url, seconds, out_csv, lock_path, wait_lock_s, progress_s):
    parsed = url.split("://", 1)[-1].split("/", 1)
    hostport = parsed[0]
    path = "/" + parsed[1] if len(parsed) > 1 and parsed[1] else "/"
    host, _, port = hostport.partition(":")
    port = int(port or 80)

    lock = CaptureLock(lock_path)
    if not lock.acquire(wait_lock_s):
        raise SystemExit(
            "capture lock %s is held by another agent.\n"
            "Per NOISE-BRIEF.md, only A1 takes long captures; if the lock is\n"
            "stale (>30 min) delete it by hand.  Working from the archive is\n"
            "always an acceptable alternative." % lock_path)
    try:
        ws = WSClient(host, port, path)
        status = ws.connect()
        started = time.time()
        deadline = started + seconds
        os.makedirs(os.path.dirname(os.path.abspath(out_csv)) or ".", exist_ok=True)

        n = 0
        t_first = t_last = None
        dev_first = dev_last = None
        types = {}
        extra_keys = set()
        sha = hashlib.sha256()
        malformed = 0
        next_report = progress_s

        with open(out_csv, "w", newline="", encoding="utf-8") as fh:
            w = csv.writer(fh, lineterminator="\n")
            w.writerow(COLUMNS)
            while time.time() < deadline:
                try:
                    _op, raw = ws.recv()
                except socket.timeout:
                    continue
                except WSError as e:
                    print("stream ended: %s" % e, file=sys.stderr)
                    break
                t_recv = time.time()
                try:
                    msg = json.loads(raw.decode("utf-8", "replace"))
                except Exception:
                    continue
                types[msg.get("type", "?")] = types.get(msg.get("type", "?"), 0) + 1
                if msg.get("type") != "sensor_frame":
                    continue
                s = msg.get("sensors") or {}
                acc = _triple(s.get("accelerometer"))
                lin = _triple(s.get("linear_acceleration"))
                grv = _triple(s.get("gravity"))
                gyr = _triple(s.get("gyroscope"))
                if acc is None or lin is None or grv is None or gyr is None:
                    malformed += 1
                    continue
                dev = msg.get("timestamp")
                row = [repr(t_recv), str(dev if dev is not None else ""),
                       _num(acc[0]), _num(acc[1]), _num(acc[2]),
                       _num(lin[0]), _num(lin[1]), _num(lin[2]),
                       _num(gyr[0]), _num(gyr[1]), _num(gyr[2]),
                       _num(grv[0]), _num(grv[1]), _num(grv[2])]
                w.writerow(row)
                sha.update(("%d|%s\n" % (n, ",".join(row))).encode("utf-8"))
                n += 1
                if t_first is None:
                    t_first = t_recv
                    dev_first = dev
                t_last, dev_last = t_recv, dev
                if msg.get("last_event") is not None:
                    extra_keys.add("last_event")
                if progress_s and time.time() >= next_report:
                    el = t_last - t_first if t_first else 0.0
                    print("  %6.0fs  %7d frames  %.2f Hz" %
                          (time.time() - started, n, (n - 1) / el if el > 0 else 0),
                          file=sys.stderr)
                    next_report = time.time() + progress_s
        ws.close()

        dur = (t_last - t_first) if (t_first and t_last) else 0.0
        meta = {
            "provenance": {
                "captured_by": "node/noise/capture.py",
                "handshake": status,
                "endpoint": url,
                "purpose": "noise baseline, device at rest, phone on the floor",
                "requested_seconds": seconds,
                "placement": "residential building, 11th floor, phone on the floor",
            },
            "clock": {
                "t_wall_first": t_first, "t_wall_last": t_last,
                "device_ts_first": dev_first, "device_ts_last": dev_last,
                "utc_first": (time.strftime("%Y-%m-%dT%H:%M:%SZ",
                                             time.gmtime(t_first)) if t_first else None),
                "utc_last": (time.strftime("%Y-%m-%dT%H:%M:%SZ",
                                            time.gmtime(t_last)) if t_last else None),
                "device_clock_offset_s": (dev_first / 1000.0 - t_first)
                                         if (dev_first and t_first) else None,
            },
            "frames": {
                "n": n,
                "duration_s": dur,
                "mean_rate_hz": (n - 1) / dur if dur > 0 else None,
                "message_types": types,
                "malformed_sensor_triples": malformed,
                "extra_payload_keys": sorted(extra_keys),
            },
            "units": {
                "ax..az": "m/s^2", "lx..lz": "m/s^2",
                "gx..gz": "rad/s (gyroscope)", "grx..grz": "m/s^2 (gravity)",
                "t": "unix seconds", "device_ts": "unix ms",
            },
            "integrity": {"sha256_of_row_stream": sha.hexdigest(),
                          "csv": os.path.basename(out_csv)},
        }
        side = os.path.splitext(out_csv)[0] + ".meta.json"
        with open(side, "w", encoding="utf-8") as fh:
            json.dump(meta, fh, indent=2, sort_keys=True)
            fh.write("\n")
        return meta
    finally:
        # Released in `finally` and nowhere else: a crash, a Ctrl-C or a dead
        # socket must not leave a lock file that blocks the other two agents.
        lock.release()


def main(argv=None):
    _reconfigure_stdout()
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--url", default=DEFAULT_URL)
    ap.add_argument("--seconds", type=float, default=600.0)
    ap.add_argument("--out", required=True)
    ap.add_argument("--lock", default=DEFAULT_LOCK)
    ap.add_argument("--wait-lock-s", type=float, default=0.0)
    ap.add_argument("--progress-s", type=float, default=30.0)
    a = ap.parse_args(argv)
    meta = capture(a.url, a.seconds, a.out, a.lock, a.wait_lock_s, a.progress_s)
    f, fr = meta["frames"], meta["clock"]
    print("captured %d frames in %.1f s (%.3f Hz) -> %s" %
          (f["n"], f["duration_s"], f["mean_rate_hz"] or 0.0, a.out))
    print("  window (device clock): %s .. %s  (offset %+.3f s vs wall)" %
          (fr["utc_first"], fr["utc_last"], fr["device_clock_offset_s"] or 0.0))
    print("  message types: %s" % f["message_types"])
    return 0


if __name__ == "__main__":
    sys.exit(main())