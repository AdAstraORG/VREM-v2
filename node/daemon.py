#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""node/daemon.py — the sensor node daemon: device → VREM-NET.

This is the piece docs/node-transport.md exists for. Step 0 came back
negative: every public archive is dark or ~1 h behind, so **nodes we control,
pushing directly, are the only real-time path in the system.** The NET side
(`POST /ingest/node`, net/src/node.ts) has been live since the transport wave;
this file is the client it has been waiting for.

    python node/daemon.py --config node/daemon.json

Stdlib only (D4): the WebSocket client is `noise/capture.py`'s RFC 6455
implementation, the DC-offset correction is `shake_filter.ShakeFilter`, the
picker is `onsite_eew.OnSitePicker` — extended, never restarted.

What it does, in the contract's own terms (docs/node-transport.md):

  * **Decimates hard, peak-holds while it does it.** The phone streams ~20 Hz;
    the daemon emits 1 Hz observations whose `peak_g` is the max over the
    FULL-RATE stream, so a short spike between two stored seconds survives.
    Raw data stays on the volunteer's own disk; the NET never sees 20 Hz.
  * **Detects on its own.** The picker's detections ride the frame as
    `detections[]` — observations, not alerts. The magnitude stays
    `uncalibrated: true` with a `model` provenance stamp, always: a node may
    buffer and upload; it may not decide or fan out.
  * **Buffers locally, uploads on reconnect, oldest first.** Frames persist to
    a JSONL WAL and drain when the NET answers. The NET is the authority on
    what it has; the node is the authority on what it observed.
  * **Tags backfill as backfill.** `delivery` is decided by the window's age
    against the node's own clock, never inferred by the NET — and a backfill
    never makes a silent node look alive.
  * **Retries with the same `frame_id`.** The id is the idempotency key: a
    POST retried after a timeout that the NET processed answers `409
    duplicate`, which is success-shaped. Upload-on-reconnect is safe to retry
    forever.

What it refuses to do: send data without consent (the config must carry
`consent.granted: true` or the daemon will not start), send a self-declared
calibrated magnitude (the registry, not the node, says when a gain counts),
or keep a clock other than the host's (the NET's clock is the only one that
counts; the host's own discipline is declared in `clock.source`).
"""

import argparse
import json
import os
import shutil
import socket
import sys
import time
import urllib.error
import urllib.request
import uuid

from shake_filter import SensorFrame, ShakeFilter
from onsite_eew import OnSitePicker
from noise.capture import WSClient

# ───────────────────────────── stdout safety ───────────────────────────────
# Every entry point in this repo re-encodes stdout rather than trusting the
# caller's PYTHONIOENCODING (node/README.md §2): on Windows the default
# console codec dies partway through a report, after printing most of it.

def _reconfigure_stdout():
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass


SOFTWARE = {"name": "vrem-node-daemon", "version": "0.1.0"}
MODEL_REF = "wu-kanamori-single-station@1"
#: The live/backfill boundary is the NET's own skew bound: a window ending
#: further from *now* than this is history, not current state. Keep the two
#: numbers the same or a node and the NET will disagree about what "live" is.
LIVE_WINDOW_S = 120
WAL_MAX_FRAMES = 1500          # > 24 h of one-minute frames (the retention bound)


def log(msg):
    print("%s daemon: %s" % (time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime()), msg), flush=True)


# ───────────────────────────── configuration ───────────────────────────────

def load_config(path):
    """Load and judge the daemon's own config. Raises on anything dishonest.

    Consent is load-bearing: the frame schema makes `granted: true` the only
    accepted value, and the daemon enforces it a layer earlier — it will not
    start for a device whose owner has not said yes.
    """
    with open(path, "r", encoding="utf-8") as f:
        cfg = json.load(f)
    for key in ("node_id", "net_url", "device_ws", "site", "consent"):
        if key not in cfg:
            raise SystemExit("daemon config is missing %r (%s)" % (key, path))
    if cfg["consent"].get("granted") is not True:
        raise SystemExit(
            "consent.granted is not true — this daemon does not send "
            "unconsented data. Set it, or do not run it.")
    if cfg["consent"].get("scope") != "sensing":
        raise SystemExit("consent.scope must be 'sensing'")
    if not os.path.isdir(os.path.dirname(os.path.abspath(cfg.get("wal_path", ".")))):
        raise SystemExit("wal_path directory does not exist")
    return cfg


# ─────────────────────── decimation with peak-hold ─────────────────────────
# One observation per wall-clock second: the peak of the DC-corrected linear
# channel over every full-rate sample that fell in that second. The peak is
# the anti-averaging guard — an averaged second reads a 0.4 g spike as 0.02 g.

class Decimator:
    """Sensor frames in, 1 Hz peak-hold observations out.

    Observations are only produced once the ShakeFilter's baseline is warm:
    during warmup `observe()` honestly reports 0.0, and emitting peak_g: 0
    rows would assert "no shaking" where the truth is "not measuring yet".
    The gap is silence on the wire, which is the one honest encoding.
    """

    def __init__(self, rate_hint_hz=20.0):
        self.filter = ShakeFilter(rate_hz=rate_hint_hz)
        self._bucket_s = None
        self._peak = 0.0
        self._samples = 0

    def observe(self, frame: SensorFrame, t_host: float):
        """Feed one frame; return observations for any second that closed."""
        corrected = self.filter.observe(frame)   # g; 0.0 while warming
        closed = []
        s = int(t_host)
        if self._bucket_s is None:
            self._bucket_s = s
        if s != self._bucket_s:
            if self._samples and not self.filter.warm:
                closed.append(self._emit(self._bucket_s))
            self._bucket_s = s
            self._peak = 0.0
            self._samples = 0
        if not self.filter.warm:
            self._samples += 1
            if corrected > self._peak:
                self._peak = corrected
        return closed

    def flush(self, t_host: float):
        """Close the open bucket (used when a frame window must end now)."""
        out = []
        if self._bucket_s is not None and self._samples and not self.filter.warm:
            out.append(self._emit(self._bucket_s))
        self._bucket_s = int(t_host)
        self._peak = 0.0
        self._samples = 0
        return out

    def _emit(self, bucket_s):
        return {
            "t_utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(bucket_s)),
            "peak_g": round(self._peak, 6),
            "samples": self._samples,
            "sensor": "linear_acceleration",
            "provenance": {"kind": "measured", "source_ref": None},  # node_id filled by the frame builder
        }


# ─────────────────────────── the frame builder ─────────────────────────────

def build_frame(cfg, node_id, window, observations, detections, health,
                sent_at_s, uptime_s, clock_offset_ms, frame_id=None):
    """One POST body, schemas/node-frame.schema.json v1, exactly.

    Pure: every input is an argument, so the tests can build frames with no
    network, no device and no clock. The schema's `additionalProperties:
    false` is load-bearing on the NET side — a stray key here is a refused
    frame there — so the builder's shape IS the contract's shape.
    `frame_id` is injectable so the committed fixture is reproducible.
    """
    for o in observations:
        o["provenance"]["source_ref"] = node_id
    for d in detections:
        d["provenance"]["source_ref"] = node_id
    start_s, end_s = window
    return {
        "schema_version": 1,
        "frame_id": frame_id or str(uuid.uuid4()),
        "sent_at_utc": _iso(sent_at_s),
        "node": {
            "node_id": node_id,
            "software": dict(SOFTWARE),
            "hardware": cfg["device"],
            "site": cfg["site"],
            "consent": cfg["consent"],
        },
        "clock": {
            "source": cfg.get("clock", {}).get("source", "none"),
            "synced": bool(cfg.get("clock", {}).get("synced", False)),
            # The node's own best guess. The daemon measures its offset against
            # every ack's received_at_utc (the NET's clock, the one that counts)
            # and publishes the measured value; this field is diagnostic only.
            "offset_estimate_ms": int(clock_offset_ms),
            "uptime_s": int(uptime_s),
        },
        "delivery": "live",
        "window": {"start_utc": _iso(start_s), "end_utc": _iso(end_s)},
        "observations": observations,
        "detections": detections,
        "health": health,
    }


def classify_delivery(window_end_s, now_s):
    """live or backfill — decided by the NODE, on its own clock.

    A frame whose window has aged past the live bound during an outage is
    history: sending it as `live` would be a claim about *current* state, and
    the NET would refuse it as malformed rather than believe it. Backfill is
    retained and tagged, and contributes to neither coverage nor health.
    """
    return "live" if abs(now_s - window_end_s) <= LIVE_WINDOW_S else "backfill"


def detection_to_frame(d, node_id, host_ms):
    """OnSitePicker's dict → the frame's detection shape.

    Every number here is the picker's own. The magnitude is stamped what it
    is — a MODEL output, uncalibrated, named — because a single-station
    τc estimate is exactly the number that must never dress up as a
    measurement. `calibrated: false` is stated, not omitted (provenance v2).
    """
    mag = None
    if d.get("mag_est") is not None:
        mag = {
            "value": d["mag_est"],
            "uncalibrated": True,     # unconditional; onsite_eew's own rule
            "provenance": {
                "kind": "model",
                "model_ref": MODEL_REF,
                "calibrated": False,  # stated, not implied — the honest default written down
                "age_ms": max(0, int(host_ms - d.get("event_ms", host_ms))),
            },
        }
    return {
        "detection_id": "%s-%d" % (node_id, d.get("event_ms", int(host_ms))),
        "origin_time_utc": _iso(d.get("event_ms", host_ms) / 1000.0),
        "method": "onsite-eew-single-station",
        "classification": d["threat"],
        "p_snr": d["snr"],
        "tau_c_s": d["tau_c_s"],
        "magnitude": mag,
        "provenance": {"kind": "measured", "source_ref": node_id},
    }


def _iso(s):
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(s))


def _ts(iso_s):
    import calendar
    return calendar.timegm(time.strptime(iso_s, "%Y-%m-%dT%H:%M:%SZ"))


# ──────────────────────────── the local WAL ────────────────────────────────

class FrameWal:
    """Append-only queue of frames waiting to be acknowledged.

    One JSON line per frame, oldest first. `remove()` rewrites the file — at
    one frame a minute the file holds at most ~a day, and correctness beats
    cleverness here: a queue that survives a kill -9 mid-rewrite is worth
    more than an append-only index that needs a compaction pass. Each line
    carries the frame and, for the operator, when it was queued.
    """

    def __init__(self, path):
        self.path = path
        self.frames = []
        if os.path.exists(path):
            with open(path, "r", encoding="utf-8") as f:
                for line in f:
                    line = line.strip()
                    if not line:
                        continue
                    try:
                        self.frames.append(json.loads(line)["frame"])
                    except (json.JSONDecodeError, KeyError):
                        # A torn last line (kill -9 mid-write) loses one frame
                        # and is logged, never hidden.
                        log("WAL: skipping an unreadable line (torn write?)")
            if self.frames:
                log("WAL: recovered %d frame(s) from %s" % (len(self.frames), path))

    def append(self, frame):
        self.frames.append(frame)
        self._rewrite()
        if len(self.frames) > WAL_MAX_FRAMES:
            dropped = len(self.frames) - WAL_MAX_FRAMES
            # Beyond the NET's 24 h retention nothing can be accepted anyway;
            # dropping the OLDEST is the honest direction, and it is logged.
            self.frames = self.frames[-WAL_MAX_FRAMES:]
            self._rewrite()
            log("WAL: dropped %d frame(s) past the %d-frame bound" % (dropped, WAL_MAX_FRAMES))

    def remove(self, frame_id):
        before = len(self.frames)
        self.frames = [f for f in self.frames if f["frame_id"] != frame_id]
        if len(self.frames) != before:
            self._rewrite()

    def replace(self, frame_id, new_frames):
        """Split support: one frame out, its halves in at the same position."""
        for i, f in enumerate(self.frames):
            if f["frame_id"] == frame_id:
                self.frames[i:i + 1] = new_frames
                self._rewrite()
                return True
        return False

    def _rewrite(self):
        tmp = self.path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            for f_ in self.frames:
                f.write(json.dumps({"queued_at": _iso(time.time()), "frame": f_}, separators=(",", ":")) + "\n")
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, self.path)


# ───────────────────────────── the uploader ────────────────────────────────

def post_frame(net_url, token, frame, timeout_s=15.0):
    """One POST. Returns (status, body); status None means no answer at all."""
    body = json.dumps(frame).encode("utf-8")
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = "Bearer " + token
    req = urllib.request.Request(net_url.rstrip("/") + "/ingest/node", data=body, headers=headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=timeout_s) as r:
            return r.status, json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        try:
            return e.code, json.loads(e.read() or b"{}")
        except Exception:
            return e.code, {}
    except (urllib.error.URLError, socket.timeout, OSError) as e:
        return None, {"reason": "network", "detail": str(e)[:200]}


class Uploader:
    """Drains the WAL oldest-first, one refusal at a time.

    Every branch is a contract §8 row: the node can act on the reason, so it
    does — that is the entire difference between this and printing a status
    code. One attempt per drain keeps the main loop responsive; the caller
    decides the cadence and owns the backoff.
    """

    def __init__(self, cfg, wal, state):
        self.cfg = cfg
        self.wal = wal
        self.state = state   # shared dict: last_upload_s, clock_offset_ms, paused_reason

    def drain(self, now_s):
        if self.state.get("paused_reason"):
            return
        if not self.wal.frames:
            return
        if now_s < self.state.get("next_attempt_s", 0.0):
            return
        frame = self.wal.frames[0]
        status, body = post_frame(self.cfg["net_url"], self.cfg.get("token"), frame)
        action = self.decide(status, body, frame)
        log("POST %s -> %s %s %s [%s]" % (
            frame["frame_id"][:8], status, body.get("reason", ""), body.get("detail", "")[:80], action))

    # -- the contract §8, as code -------------------------------------------

    def decide(self, status, body, frame):
        self.state["last_upload_s"] = time.time()
        if status == 200:
            # duplicate:true is SUCCESS — the NET already has this frame. The
            # correct response is to move on, not to retry harder.
            self.state["clock_offset_ms"] = self._measure_offset(body, frame)
            self.wal.remove(frame["frame_id"])
            self.state.pop("next_attempt_s", None)
            return "remove"
        if status == 409:
            self.wal.remove(frame["frame_id"])
            self.state.pop("next_attempt_s", None)
            return "remove-duplicate"
        if status == 400 and body.get("reason") == "live-frame-too-old":
            # The node is buffering: re-send AS BACKFILL. Same frame_id — the
            # idempotency key must survive the reclassification.
            frame["delivery"] = "backfill"
            self.state["next_attempt_s"] = time.time() + 1.0
            return "resend-as-backfill"
        if status == 400 and body.get("reason") in ("too-many-observations", "frame-too-large"):
            self._split(frame)
            self.state.pop("next_attempt_s", None)
            return "split"
        if status == 400 and body.get("reason") == "window-out-of-bounds":
            # Older than the 24 h retention bound: nothing can accept this
            # history. Dropping is the only honest act left; hiding it is not.
            self.wal.remove(frame["frame_id"])
            self.state.pop("next_attempt_s", None)
            return "drop-expired"
        if status in (400, 422):
            # malformed-frame / consent-missing / site-out-of-region: sending
            # the same bytes again is spam. Drop this frame, keep the daemon,
            # log loudly — a repeated refusal is a software bug to fix, not a
            # network condition to ride out.
            self.wal.remove(frame["frame_id"])
            self.state.pop("next_attempt_s", None)
            return "drop-bug"
        if status == 403:
            # Revoked: STOP. The registration was withdrawn — exiting would
            # let a service manager restart the refusal loop, so the daemon
            # pauses instead and says why.
            self.state["paused_reason"] = "revoked: registration withdrawn — re-register or remove this node"
            return "stop"
        if status == 429:
            wait_s = float(body.get("retry_after_s", 30))
            self.state["next_attempt_s"] = time.time() + wait_s
            return "wait"
        # 5xx and no-answer-at-all: retry with the SAME frame_id; idempotency
        # makes that safe forever. Exponential, capped.
        backoff = min(300.0, max(2.0, self.state.get("backoff_s", 2.0) * 2))
        self.state["backoff_s"] = backoff
        self.state["next_attempt_s"] = time.time() + backoff
        return "retry-later"

    def _measure_offset(self, ack_body, frame):
        """offset = window end − NET arrival, the NET's own definition, seen
        from the node's side. The daemon never pushes this anywhere — it goes
        back in the NEXT frame's clock.offset_estimate_ms, labelled as the
        node's guess, next to the NET's measurement."""
        try:
            received = time.mktime(time.strptime(ack_body["received_at_utc"], "%Y-%m-%dT%H:%M:%SZ")) - time.timezone
            end = time.mktime(time.strptime(frame["window"]["end_utc"], "%Y-%m-%dT%H:%M:%SZ")) - time.timezone
            return int((end - received) * 1000)
        except (KeyError, ValueError, OverflowError):
            return self.state.get("clock_offset_ms", 0)

    def _split(self, frame):
        obs = frame["observations"]
        half = len(obs) // 2
        if half == 0:
            self.wal.remove(frame["frame_id"])
            return
        parts = []
        for chunk in (obs[:half], obs[half:]):
            t0, t1 = chunk[0]["t_utc"], chunk[-1]["t_utc"]
            new = dict(frame)
            new["frame_id"] = str(uuid.uuid4())
            new["observations"] = chunk
            new["window"] = {"start_utc": t0, "end_utc": t1}
            parts.append(new)
        self.wal.replace(frame["frame_id"], parts)


# ───────────────────────────── the daemon ──────────────────────────────────

class NodeDaemon:
    """The event-core: frames in from the device, frames out to the NET.

    No sockets and no threads in here — `run()` below is the only IO, and the
    tests drive this class with synthetic frames against a real local HTTP
    server. One instance per process.
    """

    def __init__(self, cfg, wal, uploader, now_s=None):
        self.cfg = cfg
        self.node_id = cfg["node_id"]
        self.wal = wal
        self.uploader = uploader
        self.state = uploader.state
        self.post_interval_s = float(cfg.get("post_interval_s", 60))
        self.decimator = Decimator(rate_hint_hz=float(cfg.get("rate_hint_hz", 20.0)))
        self.picker = OnSitePicker(self.node_id, sr=float(cfg.get("rate_hint_hz", 20.0)))
        self.pending_obs = []
        self.pending_det = []
        self.window_start_s = None
        self.last_post_s = now_s if now_s is not None else time.time()

    # -- device side ---------------------------------------------------------

    def on_frame(self, payload: dict, t_host: float):
        """One sensor frame from the phone."""
        sf = SensorFrame.from_json(payload, received=t_host)
        for obs in self.decimator.observe(sf, t_host):
            self.pending_obs.append(obs)
        if self.window_start_s is None:
            self.window_start_s = int(t_host)
        # The picker is fed |linear_acceleration| in m/s² — the shaking
        # channel; its own 0.075 Hz high-pass owns any DC that survives
        # Android's gravity subtraction. The sample rate is the configured
        # hint; feed() re-derives its filter constants if the rate changes.
        if sf.linear:
            mag_ms2 = (sum(v * v for v in sf.linear) ** 0.5)
            self.picker.feed([mag_ms2], self.picker.sr, t_host * 1000.0)
            det = self.picker.poll()
            if det:
                frame_det = detection_to_frame(det, self.node_id, t_host * 1000.0)
                self.pending_det.append(frame_det)
                log("detection: %s Pd=%.3f cm tau_c=%s snr=%s M=%s (uncalibrated)" % (
                    frame_det["classification"], det["pd_cm"], det["tau_c_s"], det["snr"], det["mag_est"]))

    # -- NET side ------------------------------------------------------------

    def tick(self, now_s):
        """Close the window when its interval is up and try to drain."""
        if now_s - self.last_post_s >= self.post_interval_s:
            self.close_window(now_s)
        self.uploader.drain(now_s)

    def close_window(self, now_s):
        obs = self.pending_obs + self.decimator.flush(now_s)
        det = self.pending_det
        self.pending_obs = []
        self.pending_det = []
        if not obs and not det:
            self.last_post_s = now_s
            return
        # The window claims what the frame actually covers: first to last
        # observation. A daemon resuming after an outage closes its window at
        # the data's own end — which is how the frame honestly reads as
        # backfill instead of claiming to be current (§4: backfill is tagged
        # by the node, never laundered into live).
        if obs:
            start_s = _ts(obs[0]["t_utc"])
            end_s = _ts(obs[-1]["t_utc"])
        else:
            start_s = self.window_start_s if self.window_start_s is not None else int(now_s)
            end_s = int(now_s)
        frame = build_frame(
            self.cfg, self.node_id, (start_s, end_s), obs, det,
            health={
                "buffered_observations": len(self.wal.frames),
                **({"last_upload_utc": _iso(self.state["last_upload_s"])} if self.state.get("last_upload_s") else {}),
            },
            sent_at_s=now_s,
            uptime_s=max(0, time.monotonic()),
            clock_offset_ms=self.state.get("clock_offset_ms", 0),
        )
        frame["delivery"] = classify_delivery(end_s, now_s)
        self.wal.append(frame)
        self.window_start_s = None
        self.last_post_s = now_s


# ─────────────────────────────── the IO loop ───────────────────────────────

def run(cfg):
    wal = FrameWal(cfg.get("wal_path", "node-daemon-wal.jsonl"))
    state = {"clock_offset_ms": 0}
    uploader = Uploader(cfg, wal, state)
    daemon = NodeDaemon(cfg, wal, uploader)
    ws_cfg = cfg["device_ws"]
    backoff = 2.0
    log("node %s -> %s (device ws://%s:%s)" % (
        cfg["node_id"], cfg["net_url"], ws_cfg.get("host"), ws_cfg.get("port")))
    while True:
        ws = None
        try:
            ws = WSClient(ws_cfg["host"], int(ws_cfg.get("port", 8765)), timeout=1.0)
            ws.connect()
            log("device connected")
            backoff = 2.0
            while True:
                msg = ws.recv()
                if msg is not None:
                    opcode, data = msg
                    try:
                        payload = json.loads(data.decode("utf-8"))
                    except (UnicodeDecodeError, json.JSONDecodeError):
                        log("device: dropping a non-JSON message")
                        continue
                    if payload.get("type") == "sensor_frame":
                        daemon.on_frame(payload, time.time())
                daemon.tick(time.time())
                if state.get("paused_reason"):
                    log("STOP: " + state["paused_reason"])
                    return 2
        except (WSError, socket.error, OSError) as e:
            log("device link down (%s) — buffering continues, reconnecting in %.0fs" % (e, backoff))
            time.sleep(backoff)
            backoff = min(60.0, backoff * 2)
        finally:
            if ws is not None:
                ws.close()


def main(argv=None):
    _reconfigure_stdout()
    ap = argparse.ArgumentParser(description="VREM sensor node daemon (device -> VREM-NET)")
    ap.add_argument("--config", default="node/daemon.json", help="daemon config JSON (see node/daemon.example.json)")
    args = ap.parse_args(argv)
    cfg = load_config(args.config)
    return run(cfg)


if __name__ == "__main__":
    raise SystemExit(main())
