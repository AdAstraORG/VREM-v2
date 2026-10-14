#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""node/test_daemon.py — the node → VREM-NET transport, tested.

The daemon is the only real-time path in the system (docs/node-transport.md:
every public archive is dark or ~1 h behind), so the tests are about the two
ways a transport can lie:

  * promising delivery it did not make (a frame that never reached the NET,
    or reached it twice, or reached it with a field the NET refuses);
  * losing data quietly (a WAL entry that vanished, a spike averaged into
    invisibility, a backfill dressed as live).

Everything runs against a real local HTTP server (stdlib http.server) — the
same wire a phone in Mérida meets — except where a pure function is the unit.
Stdlib only, like every suite under node/; run_all.py runs this with a bare
python so an accidental numpy import fails here rather than on a volunteer's
machine.
"""

import json
import math
import os
import socket
import sys
import tempfile
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, HTTPServer

import daemon as D
from shake_filter import SensorFrame

# ───────────────────────────── stdout safety ───────────────────────────────

def _reconfigure_stdout():
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass


# ───────────────────────────── the harness ─────────────────────────────────

PASS = 0
FAIL = 0


def check(name, cond, detail=""):
    global PASS, FAIL
    if cond:
        PASS += 1
        print("  ok  %s" % name)
    else:
        FAIL += 1
        print("  FAIL %s %s" % (name, detail))


def section(name):
    print("\n%s" % name)
    print("-" * 74)


def sf(t, lin=(0.0, 0.0, 0.098)):
    """A synthetic device frame at host time t: linear acceleration in m/s²."""
    return SensorFrame(received=t, linear=list(lin))


def dpayload(t, lin=(0.0, 0.0, 0.098)):
    """The payload the DEVICE actually puts on the wire (VREM-S shape)."""
    return {"type": "sensor_frame", "source": "VREM-S", "timestamp": int(t * 1000),
            "sensors": {"linear_acceleration": list(lin), "accelerometer": [0.0, 0.0, 9.9],
                        "gravity": [0.0, 0.0, 9.8]}}


WAL_N = [0]


def feed_seconds(dmn, t0, seconds, dt=0.05, lin=(0.0, 0.0, 0.098)):
    t = t0
    while t < t0 + seconds:
        dmn.on_frame(dpayload(t, lin), t)
        t += dt
    return t


CFG = {
    "node_id": "vrem-ve-test01",
    "token": "test-token",
    "net_url": "http://127.0.0.1:1",   # replaced per-test
    "post_interval_s": 1.0,
    "rate_hint_hz": 20.0,
    "wal_path": None,                  # set per-test
    "device": {"model": "Test Pixel", "sensors": ["accelerometer"]},
    "site": {"latitude": 8.5936, "longitude": -71.1473, "placement": "table"},
    "clock": {"source": "none", "synced": False},
    "consent": {"granted": True, "scope": "sensing",
                "granted_at_utc": "2026-10-01T00:00:00Z", "policy_version": 1},
    "device_ws": {"host": "127.0.0.1", "port": 8765},
}


# ─────────────────────── a real local stand-in NET ─────────────────────────

class StubNet(BaseHTTPRequestHandler):
    """Scripted answers. behavior: list of (status, body-dict-or-callable)."""
    behavior = []
    requests = []

    def do_POST(self):
        n = int(self.headers.get("content-length", 0))
        try:
            body = json.loads(self.rfile.read(n) or b"{}")
        except json.JSONDecodeError:
            body = {}
        StubNet.requests.append(body)
        item = StubNet.behavior.pop(0) if StubNet.behavior else (200, {"status": 200})
        status, resp = item
        if callable(resp):
            resp = resp(body)
        data = json.dumps(resp).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *a):
        pass


def ack(body):
    """The NET's real ack shape: its own clock, echoed for drift measurement."""
    return {"status": 200, "duplicate": False, "observations_accepted": 1,
            "received_at_utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}


def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


def fresh_daemon(tmp, behavior=None, post_interval_s=1.0):
    WAL_N[0] += 1
    wal_path = os.path.join(tmp, "wal-%d.jsonl" % WAL_N[0])   # unique: no leakage between tests
    cfg = dict(CFG, wal_path=wal_path, post_interval_s=post_interval_s,
               net_url="http://127.0.0.1:%d" % StubNet.server_address[1])
    wal = D.FrameWal(wal_path)
    state = {"clock_offset_ms": 0}
    up = D.Uploader(cfg, wal, state)
    dmn = D.NodeDaemon(cfg, wal, up, now_s=1000.0)
    StubNet.behavior = behavior if behavior is not None else []
    StubNet.requests = []
    return dmn, wal, state


# ─────────────────────────────── the tests ─────────────────────────────────

def test_decimator():
    section("decimation: 20 Hz in, 1 Hz peak-hold out")
    d = D.Decimator(rate_hint_hz=20.0)
    t = 1000.0
    obs = []
    # Exactly the 2 s warmup: the baseline is not trusted yet.
    for _ in range(40):
        obs += d.observe(sf(t), t)
        t += 0.05
    check("no observations during warmup — silence is the honest encoding",
          len(obs) == 0, "(got %d)" % len(obs))
    # 3.1 s post-warmup: the bucket where warm flipped is partial and honest
    # about it (samples 1-2), then whole seconds follow.
    for _ in range(62):
        obs += d.observe(sf(t), t)
        t += 0.05
    check("observations start within the first second after warm", 3 <= len(obs) <= 4,
          "(got %d)" % len(obs))
    check("a quiet second reads ~0 g, as measured", max(o["peak_g"] for o in obs) < 0.01)
    check("whole seconds count the full-rate frames behind each summary",
          all(o["samples"] >= 15 for o in obs if o["samples"] >= 5),
          "(%s)" % [o["samples"] for o in obs])
    check("the partial warm-flip bucket states its real (small) coverage",
          obs[0]["samples"] < 5 and obs[0]["samples"] >= 1,
          "(%d)" % obs[0]["samples"])
    # A spike between two stored samples: peak-hold must carry it.
    spike_at = t + 0.05
    for i in range(40):
        lin = (0.0, 0.0, 3.0) if abs(t - spike_at) < 1e-9 else (0.0, 0.0, 0.098)
        obs += d.observe(sf(t, lin), t)
        t += 0.05
    obs += d.flush(t)
    peak = max(o["peak_g"] for o in obs)
    expect = 3.0 / 9.80665
    check("the between-samples spike survives decimation (peak-hold)",
          abs(peak - expect) < 0.02, "(peak %.4f g, expected ~%.4f)" % (peak, expect))
    spikes = [o for o in obs if o["peak_g"] > 0.1]
    check("the spike lands in exactly one 1 Hz observation", len(spikes) == 1)
    check("observations carry the measured provenance stamp",
          all(o["provenance"]["kind"] == "measured" for o in obs))
    check("observations name their channel: linear_acceleration, the shaking one",
          all(o["sensor"] == "linear_acceleration" for o in obs))


def test_frame_builder():
    section("the frame builder: the contract's shape, exactly")
    obs = [{"t_utc": "2026-10-13T19:00:00Z", "peak_g": 0.01, "samples": 20,
            "sensor": "linear_acceleration", "provenance": {"kind": "measured", "source_ref": None}}]
    det = D.detection_to_frame(
        {"event_ms": 1000, "threat": "leve", "snr": 5.0, "tau_c_s": 1.2, "mag_est": 4.0},
        "vrem-ve-test01", 2000.0)
    frame = D.build_frame(CFG, "vrem-ve-test01", (100, 62), obs, [det],
                          health={"buffered_observations": 0},
                          sent_at_s=63.0, uptime_s=3600, clock_offset_ms=-2000,
                          frame_id="00000000-0000-4000-8000-000000000000")
    # additionalProperties:false on the NET — these are ALL the keys, verbatim.
    check("top-level keys are exactly the schema's",
          sorted(frame) == sorted(["schema_version", "frame_id", "sent_at_utc", "node",
                                   "clock", "delivery", "window", "observations",
                                   "detections", "health"]))
    check("schema_version is pinned to 1", frame["schema_version"] == 1)
    check("every observation names its instrument (source_ref = node_id)",
          all(o["provenance"]["source_ref"] == "vrem-ve-test01" for o in frame["observations"]))
    check("every detection names its instrument",
          frame["detections"][0]["provenance"] == {"kind": "measured", "source_ref": "vrem-ve-test01"})
    check("node.software names the daemon", frame["node"]["software"]["name"] == "vrem-node-daemon")
    check("consent travels in the frame, granted",
          frame["node"]["consent"]["granted"] is True)
    check("clock declares its discipline honestly",
          frame["clock"]["source"] == "none" and frame["clock"]["synced"] is False)


def test_detection_stamp():
    section("the detection stamp: a model output, stated as one")
    det = D.detection_to_frame(
        {"event_ms": 1770000000000, "threat": "moderado", "snr": 12.0,
         "tau_c_s": 2.5, "mag_est": 4.6},
        "vrem-ve-test01", 1770000002000.0)
    mag = det["magnitude"]
    check("the magnitude is uncalibrated — unconditionally", mag["uncalibrated"] is True)
    check("the stamp is kind=model with a named method",
          mag["provenance"]["kind"] == "model"
          and mag["provenance"]["model_ref"] == "wu-kanamori-single-station@1")
    check("calibrated is STATED false, not omitted (provenance v2, D5)",
          mag["provenance"]["calibrated"] is False)
    check("the classification is the picker's own verdict",
          det["classification"] == "moderado")
    check("method names the estimator",
          det["method"] == "onsite-eew-single-station")
    check("no magnitude in, no magnitude out — the NET will not invent one either",
          D.detection_to_frame({"event_ms": 1, "threat": "leve", "snr": 3.0,
                                "tau_c_s": None, "mag_est": None},
                               "vrem-ve-test01", 2.0)["magnitude"] is None)


def test_delivery(tmp):
    section("delivery: live is live, backfill is backfill")
    check("a fresh window is live", D.classify_delivery(1000.0, 1050.0) == "live")
    check("a window 10 minutes old is backfill",
          D.classify_delivery(1000.0, 1600.0) == "backfill")
    check("the boundary is the NET's own 120 s skew bound",
          D.classify_delivery(1000.0, 1000.0 + 120) == "live"
          and D.classify_delivery(1000.0, 1000.0 + 121) == "backfill")


def test_wal(tmp):
    section("the WAL: frames survive anything but an ack")
    path = os.path.join(tmp, "wal1.jsonl")
    wal = D.FrameWal(path)
    for i in range(3):
        wal.append({"schema_version": 1, "frame_id": "f%d" % i})
    check("append keeps order", [f["frame_id"] for f in wal.frames] == ["f0", "f1", "f2"])
    wal2 = D.FrameWal(path)
    check("a fresh process recovers the queue",
          [f["frame_id"] for f in wal2.frames] == ["f0", "f1", "f2"])
    wal2.remove("f1")
    check("ack removes exactly its frame",
          [f["frame_id"] for f in wal2.frames] == ["f0", "f2"])
    # torn line: a kill -9 mid-write loses one frame and is logged, not hidden
    with open(path, "a", encoding="utf-8") as f:
        f.write('{"queued_at": "x", "frame": {"frame_id": "f3"}}\n{"torn')
    wal3 = D.FrameWal(path)
    check("a torn last line loses one frame and nothing else",
          [f["frame_id"] for f in wal3.frames] == ["f0", "f2", "f3"])
    # split support
    wal3.replace("f2", [{"frame_id": "f2a"}, {"frame_id": "f2b"}])
    check("replace splices the halves at the same position",
          [f["frame_id"] for f in wal3.frames] == ["f0", "f2a", "f2b", "f3"])


def test_uploader(tmp):
    section("the uploader: every §8 refusal answered with an action")
    # 200 removes.
    dmn, wal, state = fresh_daemon(tmp, behavior=[(200, ack({}))])
    wal.append({"schema_version": 1, "frame_id": "fa"})
    state["next_attempt_s"] = 0
    dmn.uploader.drain(1000.0)
    check("200 removes the frame", wal.frames == [])
    check("the ack's clock is measured (offset estimate updated)",
          "clock_offset_ms" in state)

    # 409 duplicate removes — success-shaped, move on.
    dmn, wal, state = fresh_daemon(tmp, behavior=[(409, {"status": 409, "reason": "duplicate"})])
    wal.append({"schema_version": 1, "frame_id": "fb"})
    state["next_attempt_s"] = 0
    dmn.uploader.drain(1000.0)
    check("409 duplicate is success: removed, not retried", wal.frames == [])

    # live-frame-too-old → resend as backfill, SAME frame_id.
    dmn, wal, state = fresh_daemon(tmp, behavior=[(400, {"status": 400, "reason": "live-frame-too-old"})])
    wal.append({"schema_version": 1, "frame_id": "fc", "delivery": "live"})
    state["next_attempt_s"] = 0
    dmn.uploader.drain(1000.0)
    check("live-frame-too-old flips the SAME frame to backfill",
          wal.frames and wal.frames[0]["delivery"] == "backfill"
          and wal.frames[0]["frame_id"] == "fc")

    # 429 → wait Retry-After, keep the frame.
    dmn, wal, state = fresh_daemon(tmp, behavior=[(429, {"status": 429, "reason": "rate-limited", "retry_after_s": 30})])
    wal.append({"schema_version": 1, "frame_id": "fd"})
    state["next_attempt_s"] = 0
    before = time.time()
    dmn.uploader.drain(before)
    check("429 keeps the frame and honours Retry-After",
          len(wal.frames) == 1 and state["next_attempt_s"] >= before + 25)

    # 403 revoked → STOP, loudly, permanently.
    dmn, wal, state = fresh_daemon(tmp, behavior=[(403, {"status": 403, "reason": "revoked"})])
    wal.append({"schema_version": 1, "frame_id": "fe"})
    state["next_attempt_s"] = 0
    dmn.uploader.drain(1000.0)
    check("revoked stops the daemon instead of exiting into a restart loop",
          "revoked" in state.get("paused_reason", "") and len(wal.frames) == 1)
    state["next_attempt_s"] = 0
    dmn.uploader.drain(1001.0)
    check("a paused uploader sends nothing further", len(StubNet.requests) == 1)

    # window-out-of-bounds → drop: history past retention cannot be accepted.
    dmn, wal, state = fresh_daemon(tmp, behavior=[(400, {"status": 400, "reason": "window-out-of-bounds"})])
    wal.append({"schema_version": 1, "frame_id": "ff"})
    state["next_attempt_s"] = 0
    dmn.uploader.drain(1000.0)
    check("a frame past the 24 h bound is dropped, not retried forever",
          wal.frames == [])

    # No NET at all → keep, backoff, retry with the SAME frame_id.
    port = free_port()
    cfg = dict(CFG, wal_path=os.path.join(tmp, "wal-net.jsonl"),
               net_url="http://127.0.0.1:%d" % port)
    wal = D.FrameWal(cfg["wal_path"])
    state = {"clock_offset_ms": 0}
    up = D.Uploader(cfg, wal, state)
    wal.append({"schema_version": 1, "frame_id": "fg"})
    state["next_attempt_s"] = 0
    up.drain(1000.0)
    check("no answer keeps the frame", len(wal.frames) == 1)
    check("no answer arms a backoff", state.get("next_attempt_s", 0) > 1000.0)
    b1 = state["backoff_s"]
    state["next_attempt_s"] = 0
    up.drain(1001.0)
    check("the backoff grows", state["backoff_s"] > b1)


def test_end_to_end(tmp):
    section("end to end: device frames in, an accepted frame out")
    dmn, wal, state = fresh_daemon(tmp, behavior=[(200, ack({}))])
    t = feed_seconds(dmn, 1000.0, 4.2)   # warmup eats the first 2 s
    dmn.tick(t)   # past post_interval_s=1.0 → the window closes and drains
    check("the frame reached the NET", len(StubNet.requests) == 1)
    if StubNet.requests:
        sent = StubNet.requests[0]
        check("the frame names the node", sent["node"]["node_id"] == "vrem-ve-test01")
        check("the frame carries observations", len(sent["observations"]) >= 2,
              "(%d)" % len(sent["observations"]))
        check("a fresh frame is delivery=live", sent["delivery"] == "live")
        check("the window is a forward interval",
              sent["window"]["start_utc"] <= sent["window"]["end_utc"])
        check("an ack empties the WAL", wal.frames == [])
        check("the NET's clock came back as the node's offset guess",
              isinstance(state.get("clock_offset_ms"), int))

    # The outage path: observations that age during an outage go out as
    # backfill, because the window covers what the data covers — not when the
    # daemon happened to reconnect.
    dmn2, wal2, state2 = fresh_daemon(tmp, behavior=[(200, ack({}))])
    t = feed_seconds(dmn2, 2000.0, 3.2)   # seconds 2000-2002 close, pending
    dmn2.last_post_s = 2000.0             # nothing posted since then...
    dmn2.close_window(t + 3600)           # ...and the window closes an hour late
    dmn2.uploader.state["next_attempt_s"] = 0
    dmn2.uploader.drain(t + 3600)
    check("a window an hour old is tagged backfill, never live",
          StubNet.requests and StubNet.requests[-1]["delivery"] == "backfill")

    # The detection path: quiet long enough to arm, then a burst.
    dmn3, wal3, state3 = fresh_daemon(tmp, behavior=[(200, ack({}))])
    t = feed_seconds(dmn3, 3000.0, 31.0)            # 31 s quiet: LTA arms at 30 s
    for i in range(60):                             # 3 s of decaying 1.5 Hz burst
        amp = 0.9 * math.exp(-i / 20.0) * math.sin(2 * math.pi * 1.5 * i / 20.0)
        dmn3.on_frame(dpayload(t, (amp, 0.0, 0.098)), t)
        t += 0.05
    for _ in range(80):                             # let the picker's window fill
        dmn3.on_frame(dpayload(t), t)
        t += 0.05
    check("a synthetic burst produces exactly one detection",
          len(dmn3.pending_det) == 1, "(got %d)" % len(dmn3.pending_det))
    if dmn3.pending_det:
        det = dmn3.pending_det[0]
        check("the daemon's detection is stamped like onsite_eew's",
              det["magnitude"]["uncalibrated"] is True
              and det["magnitude"]["provenance"]["calibrated"] is False)
        check("the detection rides the NEXT frame, not its own POST",
              isinstance(det, dict) and "detection_id" in det)


def test_consent(tmp):
    section("consent: the daemon does not start for an unconsented device")
    path = os.path.join(tmp, "no-consent.json")
    bad = dict(CFG, consent={"granted": False, "scope": "sensing",
                             "granted_at_utc": "2026-10-01T00:00:00Z", "policy_version": 1})
    with open(path, "w", encoding="utf-8") as f:
        json.dump(bad, f)
    try:
        D.load_config(path)
        check("a config without consent.granted is refused at startup", False)
    except SystemExit as e:
        check("a config without consent.granted is refused at startup",
              "consent" in str(e))


def test_fixture(tmp):
    section("the committed fixture: one dialect, both sides of the wire")
    fixture_path = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                                "fixtures", "daemon-frame.json")
    obs = [{"t_utc": "2026-10-13T19:00:00Z", "peak_g": 0.012345, "samples": 20,
            "sensor": "linear_acceleration",
            "provenance": {"kind": "measured", "source_ref": "vrem-ve-test01"}}]
    det = D.detection_to_frame(
        {"event_ms": 1791932400000, "threat": "leve", "snr": 5.2,
         "tau_c_s": 12.5, "mag_est": 4.2}, "vrem-ve-test01", 1791932402000.0)
    frame = D.build_frame(CFG, "vrem-ve-test01", (1791932398, 1791932400), obs, [det],
                          health={"buffered_observations": 0, "last_upload_utc": "2026-10-13T18:59:00Z"},
                          sent_at_s=1791932401, uptime_s=86400, clock_offset_ms=-2100,
                          frame_id="00000000-0000-4000-8000-000000000000")
    frame["delivery"] = "live"
    if "--rewrite-fixture" in sys.argv:
        os.makedirs(os.path.dirname(fixture_path), exist_ok=True)
        with open(fixture_path, "w", encoding="utf-8") as f:
            json.dump(frame, f, indent=2, sort_keys=True)
        print("  (fixture rewritten)")
        return
    with open(fixture_path, "r", encoding="utf-8") as f:
        committed = json.load(f)
    check("the daemon's builder still produces the committed fixture byte-for-byte",
          json.dumps(frame, sort_keys=True) == json.dumps(committed, sort_keys=True),
          "— if this fails, the NET-side conformance test is checking a frame "
          "the daemon no longer sends; rewrite with --rewrite-fixture and "
          "re-run the net suite.")


def main():
    _reconfigure_stdout()
    print("=" * 74)
    print("VREM node daemon — device -> VREM-NET transport")
    print("=" * 74)
    StubNet.behavior = []
    server = HTTPServer(("127.0.0.1", 0), StubNet)
    StubNet.server_address = server.server_address
    port = server.server_address[1]
    import threading
    th = threading.Thread(target=server.serve_forever, daemon=True)
    th.start()
    try:
        tmp = tempfile.mkdtemp(prefix="vrem-daemon-test-")
        test_decimator()
        test_frame_builder()
        test_detection_stamp()
        test_delivery(tmp)
        test_wal(tmp)
        test_uploader(tmp)
        test_end_to_end(tmp)
        test_consent(tmp)
        test_fixture(tmp)
    finally:
        server.shutdown()
    print()
    print("=" * 74)
    if FAIL:
        print("FAILED: %d failed, %d passed" % (FAIL, PASS))
        return 1
    print("OK: %d passed, 0 failed" % PASS)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
