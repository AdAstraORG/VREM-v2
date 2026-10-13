"""
Socket plumbing for SeedLink — one connection, buffered.

Both the handshake dialogue (CRLF-terminated ASCII lines) and the data phase
(opaque binary packets) share a single TCP stream, and the switch between the
two happens inside the same segment. So the connection has to own one buffer
and serve both, otherwise the first bytes of data get swallowed by a
line-oriented read that happened to over-read.

Raw sockets are used throughout rather than urllib/requests, which also has
the useful side effect of ignoring the HTTP proxy environment variables this
machine sets — a proxy cannot tunnel SeedLink anyway.

---

Ported from `D:/dev/gq-countdown-cn/slagg/net.py` (AGPL-3.0, byte-identical
licence). Body unchanged; see `node/slagg/__init__.py` for what the VREM port
changes and why. Stdlib only — Python 3.9+.
"""

from __future__ import annotations

import socket


class Conn:
    """A buffered SeedLink connection."""

    def __init__(self, sock: socket.socket):
        self.sock = sock
        self.buf = bytearray()
        self.eof = False

    # -- lifecycle ------------------------------------------------------

    @classmethod
    def open(cls, host: str, port: int, timeout: float = 10.0) -> "Conn":
        sock = socket.create_connection((host, port), timeout=timeout)
        sock.settimeout(timeout)
        try:
            sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        except OSError:
            pass
        return cls(sock)

    def close(self) -> None:
        try:
            self.sock.close()
        except OSError:
            pass

    def __enter__(self) -> "Conn":
        return self

    def __exit__(self, *exc) -> None:
        self.close()

    # -- reading --------------------------------------------------------

    def _fill(self) -> None:
        chunk = self.sock.recv(65536)
        if not chunk:
            self.eof = True
            raise ConnectionError("connection closed by peer")
        self.buf.extend(chunk)

    def read_exactly(self, n: int) -> bytes:
        while len(self.buf) < n:
            self._fill()
        out = bytes(self.buf[:n])
        del self.buf[:n]
        return out

    def readline(self, timeout: float | None = None) -> str:
        """
        Read one handshake line, excluding the terminator.

        A bare <cr> or <lf> both terminate, per the spec, and an empty line is
        skipped rather than returned.
        """
        if timeout is not None:
            self.sock.settimeout(timeout)
        while True:
            idx = None
            for i, b in enumerate(self.buf):
                if b in (13, 10):
                    idx = i
                    break
            if idx is None:
                self._fill()
                continue
            term = self.buf[idx]
            line = bytes(self.buf[:idx])
            skip = 1
            # consume a paired CRLF as a single terminator
            if idx + 1 < len(self.buf) and self.buf[idx + 1] in (13, 10) \
                    and self.buf[idx + 1] != term:
                skip = 2
            del self.buf[: idx + skip]
            if not line:
                continue  # empty lines are ignored by the protocol
            return line.decode("ascii", "replace")

    def read_until_quiet(self, quiet: float = 2.0, max_bytes: int = 32 << 20,
                         hard_timeout: float = 60.0) -> bytes:
        """
        Slurp everything until the peer goes silent for `quiet` seconds.

        Used for inventory replies whose total size is not announced up front.
        """
        import time

        start = time.monotonic()
        last = start
        out = bytearray()
        # Anything a previous readline() over-read is part of the reply.
        if self.buf:
            out.extend(self.buf)
            self.buf.clear()
        while len(out) < max_bytes:
            if time.monotonic() - start > hard_timeout:
                break
            remaining = quiet - (time.monotonic() - last)
            self.sock.settimeout(max(0.2, min(remaining, 5.0)))
            try:
                chunk = self.sock.recv(65536)
            except socket.timeout:
                if time.monotonic() - last >= quiet:
                    break
                continue
            except OSError:
                break
            if not chunk:
                break
            out.extend(chunk)
            last = time.monotonic()
        return bytes(out)

    def has_line(self) -> bool:
        """True if a complete line is already sitting in the buffer."""
        return any(b in (13, 10) for b in self.buf)

    def drain(self) -> bytes:
        """Everything buffered but not yet consumed."""
        out = bytes(self.buf)
        self.buf.clear()
        return out

    # -- writing --------------------------------------------------------

    def send_line(self, line: str) -> None:
        self.sock.sendall(line.encode("ascii", "replace") + b"\r\n")

    def send_raw(self, data: bytes) -> None:
        self.sock.sendall(data)

    def set_timeout(self, timeout: float | None) -> None:
        self.sock.settimeout(timeout)


def parse_hello(line: str) -> dict:
    """
    Parse the first HELLO line, e.g.

        SeedLink v4.0 (RingServer/2022.075) :: SLPROTO:3.1 SLPROTO:4.0 CAP ...

    Returns {"version": "4.0", "implementation": "RingServer/2022.075",
             "sproto": ["3.1", "4.0"], "capabilities": [...]}
    """
    out = {"version": "", "implementation": "", "sproto": [], "capabilities": []}
    m = None
    import re

    m = re.search(r"SeedLink\s+v([\d.]+)\s*\(([^)]*)\)", line)
    if m:
        out["version"] = m.group(1)
        out["implementation"] = m.group(2)
    after = line.split("::", 1)[1] if "::" in line else line
    for tok in after.split():
        if tok.upper().startswith("SLPROTO:"):
            out["sproto"].append(tok.split(":", 1)[1])
        elif tok.upper().startswith("SLPROTO") and ":" not in tok:
            continue
        else:
            out["capabilities"].append(tok)
    return out
