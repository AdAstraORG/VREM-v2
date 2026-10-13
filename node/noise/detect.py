#!/usr/bin/env python3
"""Detection: decide whether the ground moved, on one consumer phone.

**Runtime tier — stdlib only.** This module is imported by the node daemon and
must run on a volunteer's phone with Python 3.9+ and nothing installed. No
numpy, no scipy, no obspy. Every filter below is written out longhand for that
reason, and every stage is O(1) per sample with bounded memory.

    python node/noise/detect.py --db <archive.db> --hours 4
    python node/noise/detect.py --csv node/noise/data/quiet-20hz-10min.csv.gz

Design, and why it is shaped this way
-------------------------------------

`docs/noise-characterisation.md` measured two things that decide the design:

1. **The 90 mg phantom offset is static** — an uncalibrated accelerometer gain,
   wandering only 1.4 mg over 3.9 days. A *static* filter therefore removes it.
   There is no need for the adaptive baseline / freeze / recovery machinery a
   wandering offset would require. A 1 Hz high-pass does the whole job, and it
   cannot be dragged upward by a long event the way an adaptive baseline can.
2. **The site floor is 4.7 mg RMS, broadband, peaking at 2-5 Hz.** So the
   passband is 1-8 Hz: below 1 Hz is tilt and building sway, above 8 Hz is
   sensor noise and the phone's own rattle.

Consequence worth stating plainly: **detection does not need the gain
calibration.** The band-pass removes the offset whatever its size. The
calibration matters for *amplitude* — for reporting how hard it shook — not for
deciding that it shook. Those are separate problems and this module keeps them
separate.

The detector must not be tuned by raising its threshold
-------------------------------------------------------

A threshold that trades false alarms for missed events does so invisibly: the
trade only becomes visible when a real earthquake arrives and does not. So the
threshold here is not a free parameter to be turned until the test passes. It
is set from the measured floor, and the thing that is published is the
**operating point**: detections per hour of quiet, and the smallest motion that
is detected reliably. `docs/detection-design.md` carries the numbers.

Stages, in order
----------------

    frame -> band-pass 1-8 Hz -> envelope -> STA/LTA -> coherence -> decision

Each stage is individually switchable so the ablation in `test_detect.py` can
measure what each one actually buys. A stage that does not pay for itself is
removed rather than kept for decoration.
"""

from __future__ import annotations

import math
from collections import deque
from dataclasses import dataclass, field

G0 = 9.80665

# ---------------------------------------------------------------------------
# measured constants -- every one of these traces to docs/noise-characterisation.md
# ---------------------------------------------------------------------------

#: Nominal sample rate. The device publishes at 20 Hz but achieves 17.4 Hz over
#: 3.9 days because of gaps; the detector measures its own dt and does not trust
#: this except as a starting point.
NOMINAL_HZ = 20.0

#: Site floor, broadband, 3-axis, from the quietest window. mg.
SITE_FLOOR_MG = 3.83

#: Passband. Below 1 Hz: tilt, building sway, and the static gain offset.
#: Above 8 Hz: sensor noise. The floor peaks at 2-5 Hz, inside this band.
BAND_LOW_HZ = 1.0
BAND_HIGH_HZ = 8.0

#: A sample arriving later than this many nominal periods after the last one is
#: a GAP, not a slow sample. Filters are re-primed rather than stepped across
#: it: a 30 s hole in the stream is a step function, and stepping a high-pass
#: through a step manufactures a detection out of nothing.
GAP_FACTOR = 3.0

#: Envelope smoothing. Short enough to resolve a P onset, long enough that one
#: bad sample cannot trigger.
ENVELOPE_TAU_S = 0.25

#: STA/LTA windows. 1 s is the classic short window for a local onset; 30 s is
#: long enough that a single event does not dominate its own LTA (the reason the
#: legacy `onsite_eew.py` chose the same pair).
STA_S = 1.0
LTA_S = 30.0

#: Refractory period after a detection. An earthquake is one event, not one
#: event per second; without this a 40 s event is reported 40 times.
REFRACTORY_S = 30.0

#: An event ends when the ratio has stayed below 1.5 for this long.
RELEASE_S = 5.0


# ---------------------------------------------------------------------------
# primitives -- all O(1), all stdlib
# ---------------------------------------------------------------------------

class Biquad:
    """Second-order IIR section (RBJ cookbook), transposed direct form II.

    Used as a band-pass built from a high-pass and a low-pass in series rather
    than as a single peaking section: two cascaded Butterworth-ish sections give
    a flatter passband, which matters because the floor is broadband and a
    resonant peak would colour it.
    """

    def __init__(self, kind: str, f0: float, fs: float, q: float = 0.7071):
        w0 = 2.0 * math.pi * f0 / fs
        cw, sw = math.cos(w0), math.sin(w0)
        alpha = sw / (2.0 * q)
        if kind == "lowpass":
            b0 = (1.0 - cw) / 2.0
            b1, b2 = 1.0 - cw, (1.0 - cw) / 2.0
            a0, a1, a2 = 1.0 + alpha, -2.0 * cw, 1.0 - alpha
        elif kind == "highpass":
            b0 = (1.0 + cw) / 2.0
            b1, b2 = -(1.0 + cw), (1.0 + cw) / 2.0
            a0, a1, a2 = 1.0 + alpha, -2.0 * cw, 1.0 - alpha
        else:
            raise ValueError(f"unknown kind {kind!r}")
        self.b0, self.b1, self.b2 = b0 / a0, b1 / a0, b2 / a0
        self.a1, self.a2 = a1 / a0, a2 / a0
        self.z1 = self.z2 = 0.0

    def step(self, x: float) -> float:
        y = self.b0 * x + self.z1
        self.z1 = self.b1 * x - self.a1 * y + self.z2
        self.z2 = self.b2 * x - self.a2 * y
        return y

    def reset(self) -> None:
        self.z1 = self.z2 = 0.0


class Envelope:
    """Rectify, then one-pole low-pass. The 'energy' the STA/LTA runs on."""

    def __init__(self, tau_s: float, fs: float):
        self.a = math.exp(-1.0 / max(tau_s * fs, 1e-9))
        self.y = 0.0

    def step(self, x: float) -> float:
        self.y = (1.0 - self.a) * abs(x) + self.a * self.y
        return self.y

    def reset(self) -> None:
        self.y = 0.0


class StaLta:
    """Short-term / long-term average ratio over **time**, not sample count.

    O(1) amortised per sample: two `deque`s of `(t, value)` with running sums,
    popped from the left once they fall out of their window.

    Time-based windows are what make gaps free. A sample-count window silently
    measures a different span of wall time whenever the stream is irregular --
    and this stream is irregular, 17.4 Hz effective against a 20 Hz nominal. An
    earlier revision used `maxlen` and reset on every gap; because the archive
    has a gap roughly every 17 s, the 30 s long-term window never filled and the
    detector returned *nothing at all* for the whole handling window. Resetting
    also injected the transient it was trying to avoid: zeroing a high-pass's
    state on a signal that carries a DC offset makes its next output a step.

    With time windows there is nothing to reset. A three-hour hole empties the
    deques by itself and they refill.

    The ratio is `None` until the long window actually spans enough wall time.
    Returning a large number instead would make the detector fire on its own
    startup, which is the bug the legacy `AlertEngine` shipped.
    """

    def __init__(self, sta_s: float, lta_s: float):
        self.sta_s = sta_s
        self.lta_s = lta_s
        self._sta: deque = deque()
        self._lta: deque = deque()
        self._sta_sum = 0.0
        self._lta_sum = 0.0
        self._t0: float | None = None
        #: A long window is "ready" once it holds this fraction of its span.
        #: Not 1.0: at 87% archive coverage a strict test would never pass.
        self.min_fill = 0.5

    def step(self, t: float, x: float):
        if self._t0 is None:
            self._t0 = t
        self._sta.append((t, x))
        self._sta_sum += x
        self._lta.append((t, x))
        self._lta_sum += x
        cut = t - self.sta_s
        while self._sta and self._sta[0][0] < cut:
            self._sta_sum -= self._sta.popleft()[1]
        cut = t - self.lta_s
        while self._lta and self._lta[0][0] < cut:
            self._lta_sum -= self._lta.popleft()[1]

        if self._t0 is None or (t - self._t0) < self.lta_s * self.min_fill:
            return None
        if not self._sta or not self._lta:
            return None
        if (t - self._lta[0][0]) < self.lta_s * self.min_fill:
            return None
        sta = self._sta_sum / len(self._sta)
        lta = self._lta_sum / len(self._lta)
        if lta <= 0.0:
            return None
        return sta / lta

    def reset(self) -> None:
        self._sta.clear()
        self._lta.clear()
        self._sta_sum = self._lta_sum = 0.0
        self._t0 = None


# ---------------------------------------------------------------------------
# the detector
# ---------------------------------------------------------------------------

@dataclass
class Detection:
    """One reported event. Deliberately carries no magnitude."""

    t_start: float
    t_end: float
    duration_s: float
    peak_g: float
    peak_ratio: float
    axes: tuple[float, float, float]
    coherent: bool
    #: Always True. A single station cannot give a magnitude; anything that
    #: reports one here is guessing. Kept as a field so it is impossible for a
    #: consumer to miss it.
    uncalibrated: bool = True

    @property
    def magnitude(self):
        return None


@dataclass
class DetectorConfig:
    rate_hz: float = NOMINAL_HZ
    band_low: float = BAND_LOW_HZ
    band_high: float = BAND_HIGH_HZ
    envelope_tau: float = ENVELOPE_TAU_S
    sta_s: float = STA_S
    lta_s: float = LTA_S
    refractory_s: float = REFRACTORY_S
    release_s: float = RELEASE_S
    gap_factor: float = GAP_FACTOR
    #: STA/LTA ratio at which an event opens.
    ratio_on: float = 4.0
    #: Ratio below which an event is over.
    ratio_off: float = 1.5
    #: Absolute gate, in g. The ratio alone will fire on a quiet-enough LTA:
    #: if the ground is still, a tiny fluctuation is a large ratio. This is the
    #: stage that makes "still phone, no alerts" true, and it is set from the
    #: measured floor rather than chosen.
    floor_gate_g: float = SITE_FLOOR_MG / 1000.0 * 2.0
    #: Suppress events whose motion sits on a single axis. A knock or a cable
    #: tug is one axis; ground motion on a flat phone is not.
    #:
    #: **OFF by default, and that is a measured decision, not a default.**
    #: Two things were measured against the real archive: (a) the false alarms
    #: this site actually produces are *handling*, and handling shakes all three
    #: axes at once -- the large real detection reports `coherent=True` -- so the
    #: gate buys nothing against the failure that exists; and (b) requiring two
    #: axes rejects a vertically-polarised P onset on a phone lying flat, which
    #: is a *missed real event*, the expensive kind of error.
    #:
    #: This is POLICY. `Detection.coherent` is the MEASUREMENT and is computed
    #: either way -- an earlier revision conflated the two, so `coherent` read
    #: True for a strictly single-axis event whenever the gate was off.
    require_coherence: bool = False
    #: Fraction of the strongest axis an axis must reach to count as coherent.
    coherence_frac: float = 0.25
    #: Optional gyroscope handling rejection. OFF by default: A1 measured that
    #: 78.8% of samples on a still phone exceed the legacy 0.8 dps threshold and
    #: that the gyro separates the loudest 0.5% of seconds from the quietest 50%
    #: by only 1.06x. It cannot discriminate here. The stage is kept so the
    #: ablation can show that, and so a future device that can use it has a
    #: place to do so.
    use_gyro: bool = False
    gyro_dps: float = 0.8


class Detector:
    """Feed it frames; it returns a Detection when the ground moved.

    `observe` is O(1) and allocates nothing per sample.
    """

    def __init__(self, config: DetectorConfig | None = None):
        self.cfg = c = config or DetectorConfig()
        fs = max(c.rate_hz, 1.0)
        self._hp = [Biquad("highpass", c.band_low, fs) for _ in range(3)]
        self._lp = [Biquad("lowpass", c.band_high, fs) for _ in range(3)]
        self._env = [Envelope(c.envelope_tau, fs) for _ in range(3)]
        self._stalta = StaLta(c.sta_s, c.lta_s)
        self._nominal_dt = 1.0 / fs
        self._last_t: float | None = None
        self._t_open: float | None = None
        self._t_last_above: float | None = None
        self._peak_g = 0.0
        self._peak_ratio = 0.0
        self._peak_axes = [0.0, 0.0, 0.0]
        self._refractory_until = -math.inf
        self.samples = 0
        self.gaps = 0
        self.suppressed = 0
        self.resets = 0  # kept for API stability; nothing resets any more

    # -- internals ---------------------------------------------------------

    def _note_gap(self, t: float) -> None:
        """Count a gap. Nothing is reset -- see the class docstring.

        Resetting the biquads here would be actively harmful: zeroing a
        high-pass's state on a signal carrying a DC offset turns the next
        output into a step, so the "safety" reset manufactures the very
        transient it is meant to suppress. Because the offset is static
        (characterised at 1.4 mg of wander), stepping a filter across a hole
        produces almost nothing. Time-based STA/LTA windows handle the rest.
        """
        self.gaps += 1

    def _close(self, t_end: float) -> Detection:
        return Detection(
            t_start=self._t_open,
            t_end=t_end,
            duration_s=t_end - self._t_open,
            peak_g=self._peak_g,
            peak_ratio=self._peak_ratio,
            axes=(self._peak_axes[0], self._peak_axes[1], self._peak_axes[2]),
            # Judged at the PEAK, not at the open. Deciding at the first sample
            # above the gate evaluates the event at the one moment it carries
            # the least information: the wave has not built up yet, so all
            # three axes are still just noise and every event looks coherent.
            # Measured: a strictly single-axis event was reported coherent
            # because its opening sample had not yet risen above the others.
            coherent=self._is_coherent(self._peak_axes),
        )

    # -- public ------------------------------------------------------------

    def observe(self, t: float, ax: float, ay: float, az: float,
                lx: float, ly: float, lz: float,
                gx: float = 0.0, gy: float = 0.0, gz: float = 0.0):
        """One sample. Returns a Detection if this sample closed an event.

        The linear channel is used, not the raw accelerometer: it is already
        gravity-free, so the band-pass only has to remove the static gain
        offset rather than 1 g of gravity as well. If `linear` is missing the
        caller should pass accel and let the high-pass do more work.
        """
        c = self.cfg
        self.samples += 1

        if self._last_t is not None and (t - self._last_t) > c.gap_factor * self._nominal_dt:
            self._note_gap(t)
        self._last_t = t

        vec = (lx, ly, lz)
        bands = []
        for i in range(3):
            bands.append(self._lp[i].step(self._hp[i].step(vec[i])))
        envs = [self._env[i].step(bands[i]) for i in range(3)]
        # the vector envelope: magnitude of the three smoothed axes
        env = math.sqrt(envs[0] ** 2 + envs[1] ** 2 + envs[2] ** 2)

        ratio = self._stalta.step(t, env)
        if ratio is None:
            return None

        env_g = env / G0
        above = ratio >= c.ratio_on and env_g >= c.floor_gate_g

        if c.use_gyro and above:
            dps = math.degrees(math.sqrt(gx * gx + gy * gy + gz * gz))
            if dps > c.gyro_dps:
                above = False

        if self._t_open is None:
            if above and t >= self._refractory_until:
                self._t_open = t
                self._t_last_above = t
                self._peak_g = env_g
                self._peak_ratio = ratio
                self._peak_axes = list(envs)
            return None

        # an event is open
        self._t_last_above = t if above else self._t_last_above
        if env_g > self._peak_g:
            self._peak_g = env_g
            self._peak_axes = list(envs)
        self._peak_ratio = max(self._peak_ratio, ratio)

        if (t - self._t_last_above) >= c.release_s:
            det = self._close(self._t_last_above)
            self._t_open = None
            self._refractory_until = t + c.refractory_s
            return self._gate(det)
        return None

    def _gate(self, det):
        """Apply the coherence gate at CLOSE, not at open.

        Requiring coherence on the first sample would reject an event whose
        onset is dominated by one axis, which is exactly what a P wave looks
        like on a phone lying flat. Judging the whole event is both more robust
        and more honest about what was actually measured.
        """
        if self.cfg.require_coherence and not det.coherent:
            self.suppressed += 1
            return None
        return det

    def _is_coherent(self, envs) -> bool:
        """MEASUREMENT: is the motion present on more than one axis?

        Independent of `require_coherence` on purpose -- the field reports what
        the sensor saw, the config decides what to do about it.
        """
        top = max(envs)
        if top <= 0.0:
            return False
        return sum(1 for e in envs
                   if e >= self.cfg.coherence_frac * top) >= 2

    def flush(self, t: float):
        """Close an event still open at end-of-stream."""
        if self._t_open is not None:
            det = self._close(self._t_last_above or t)
            self._t_open = None
            return self._gate(det)
        return None


# ---------------------------------------------------------------------------
# stream helpers (also used by the tests)
# ---------------------------------------------------------------------------

def iter_csv(path: str):
    """Yield (t, ax,ay,az, lx,ly,lz, gx,gy,gz) from a capture CSV or .csv.gz.

    Reads the schema `capture.py` writes. A `#` comment line is skipped.
    """
    import csv
    import gzip
    opener = gzip.open if path.endswith(".gz") else open
    with opener(path, "rt", newline="", encoding="utf-8") as fh:
        rows = (ln for ln in fh if not ln.startswith("#"))
        for rec in csv.DictReader(rows):
            try:
                yield (float(rec["t"]),
                       float(rec["ax"]), float(rec["ay"]), float(rec["az"]),
                       float(rec["lx"]), float(rec["ly"]), float(rec["lz"]),
                       float(rec["gx"]), float(rec["gy"]), float(rec["gz"]))
            except (KeyError, TypeError, ValueError):
                continue


def iter_db(path: str, t0: float | None = None, t1: float | None = None,
            immutable: bool = False):
    """Yield frames from a `raw_frames` archive, read-only."""
    import sqlite3
    uri = f"file:{path}?mode=ro" + ("&immutable=1" if immutable else "")
    con = sqlite3.connect(uri, uri=True, timeout=30)
    sql = ("SELECT t, ax,ay,az, lx,ly,lz, gx,gy,gz FROM raw_frames")
    args: list = []
    where = []
    if t0 is not None:
        where.append("t >= ?"); args.append(t0)
    if t1 is not None:
        where.append("t < ?"); args.append(t1)
    if where:
        sql += " WHERE " + " AND ".join(where)
    sql += " ORDER BY t"
    cur = con.execute(sql, args)
    try:
        while True:
            rows = cur.fetchmany(20000)
            if not rows:
                break
            for r in rows:
                yield (r[0], r[1], r[2], r[3], r[4], r[5], r[6],
                       r[7], r[8], r[9])
    finally:
        con.close()


def run(stream, config: DetectorConfig | None = None):
    """Run a detector over a frame iterable; return (detections, detector)."""
    det = Detector(config)
    out = []
    last_t = None
    for f in stream:
        last_t = f[0]
        d = det.observe(*f)
        if d is not None:
            out.append(d)
    d = det.flush(last_t) if last_t is not None else None
    if d is not None:
        out.append(d)
    return out, det


def main(argv=None) -> int:
    import argparse
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    src = ap.add_mutually_exclusive_group(required=True)
    src.add_argument("--csv", help="capture CSV or .csv.gz")
    src.add_argument("--db", help="raw_frames sqlite archive")
    ap.add_argument("--immutable", action="store_true")
    ap.add_argument("--hours", type=float, help="limit a --db run")
    ap.add_argument("--ratio-on", type=float, default=DetectorConfig.ratio_on)
    ap.add_argument("--floor-mg", type=float,
                    default=DetectorConfig.floor_gate_g * 1000.0)
    args = ap.parse_args(argv)

    cfg = DetectorConfig(ratio_on=args.ratio_on,
                         floor_gate_g=args.floor_mg / 1000.0)
    if args.csv:
        stream = iter_csv(args.csv)
    else:
        stream = iter_db(args.db, immutable=args.immutable)
    if args.hours and args.db:
        import sqlite3
        con = sqlite3.connect(
            f"file:{args.db}?mode=ro" + ("&immutable=1" if args.immutable else ""),
            uri=True, timeout=30)
        t0, t1 = con.execute("SELECT MIN(t), MAX(t) FROM raw_frames").fetchone()
        con.close()
        t1 = min(t1, t0 + args.hours * 3600.0)
        stream = iter_db(args.db, t0, t1, immutable=args.immutable)

    dets, det = run(stream, cfg)
    span = None
    print(f"samples {det.samples:,}  gaps {det.gaps}  resets {det.resets}")
    print(f"detections: {len(dets)}")
    for d in dets:
        print(f"  t={d.t_start:.1f}  dur {d.duration_s:6.1f}s  "
              f"peak {d.peak_g*1000:8.3f} mg  ratio {d.peak_ratio:6.2f}  "
              f"coherent={d.coherent}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
