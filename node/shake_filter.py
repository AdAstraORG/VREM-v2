#!/usr/bin/env python3
"""`ShakeFilter` — make a phone accelerometer a usable PGA sensor.

**Ported** from `D:\\dev\\vrem-monitor\\vrem_ingest\\models.py`
(`AGPL-3.0`, byte-identical licence — see `INGREDIENTS.md` §1). The port
changes *nothing* about the algorithm; see "What changed in the port" at the
bottom for the three edits and why each was necessary.

---

## Why this exists

Android's `linear_acceleration` is *not* gravity-free. It is derived by
subtracting a low-pass estimate of gravity, and that estimate does not track
perfectly. On the device this was tuned against, a **motionless phone lying on
a desk read a steady +0.092 g on the z axis.**

That is not a rounding error. A magnitude-5 at 50 km produces about **0.08 g**.
So any shaking threshold set below that value fires continuously, and any peak
recorded from an un-corrected channel is meaningless. Removing that offset is
the whole difference between a phone being a *usable* sensor and a phone being
a noise source that keeps the operator awake.

Four things carry the measurement, and all four are load-bearing:

1. **Trimmed-median baseline** over a trailing window (15 % trimmed from each
   side) — robust to the burst that poisoned a real deployment.
2. **Freeze** — once shaking is detected the baseline stops adapting, so a
   sustained event cannot pull the estimate up toward its own value and report
   itself as quieter the longer it lasts. And it *must* release, or the
   baseline is stuck forever.
3. **Envelope gating, not instantaneous** — the median of an oscillation is
   near zero, so deciding on one sample lets the baseline track the waveform
   and under-report a real event by ~10x at every window size.
4. **A recovery guard** that can override the freeze — because the freeze
   creates a deadlock: *bad baseline → phantom motion → frozen baseline → no
   adaptation*. Recovery is the only thing that breaks it.

Every threshold below is a **measured** value and the measurement is written
next to it. That is deliberate: these numbers are not tunable-by-feel, and
anyone who changes one without re-running `test_shake_filter.py` is about to
find out why they were measured.

---

## Generality — read this before trusting the defaults

The legacy thresholds are class attributes **tuned to one specific 20 Hz MEMS
phone**. They are not claimed to be universal. The two that would break first
on different hardware are the **sample-count** ones (`env_n`, `recover_window`,
`recover_n`, `release_n`): they encode a *duration*, and a duration expressed
as a raw sample count silently changes meaning the moment the sample rate does.

So all four are now declared **in seconds** and derived from `rate_hz`. At
20 Hz the derived counts are identical to the measured legacy values — 240 /
240 / 10 / 10 — so this is a pure re-parameterisation, not a retune. If you
mount a node on a 50 Hz sensor, the windows stay 12 s / 12 s / 0.5 s / 0.5 s
and the filter keeps behaving, which the raw counts would not.

The g-valued thresholds (`freeze_above_g`, `baseline_trust_g`, `recover_at_g`,
`steady_g`, `recover_excursion_g`) are in **physical units**, so they carry
across hardware unchanged — but they were still chosen against this device's
noise floor. A quieter sensor (a modern geophone-grade MEMS part) may sit well
under `steady_g = 0.02 g`, which is the honest direction to be wrong in: it
would make recovery fire more readily, not less.

## What changed in the port

Three edits, all mechanical, none behavioural:

- **Thresholds moved from class attributes to constructor parameters**, with
  the measured values as defaults. See above.
- **The sample-count thresholds are expressed in seconds** and derived from
  `rate_hz`. At 20 Hz they reproduce the legacy counts exactly.
- **One dead `return corrected` removed.** The legacy `observe()` ends with
  the statement twice. The second was unreachable; removing it changes nothing.

Everything else — the algorithm, the constants, the comments explaining why
each constant has the value it has — is carried across verbatim. If you are
comparing against the legacy file, `diff` should show comments moving, not
logic.

**Stdlib only. Python 3.9+. No `pip`, by design** (`docs/phase1-decisions.md`
D4: *node daemons must run on a volunteer's machine with no dependency
install*).
"""

from __future__ import annotations

import math
import time
from dataclasses import dataclass, field
from typing import Optional, Sequence, Tuple

Vec3 = Tuple[float, float, float]

G0 = 9.80665  # standard gravity, m/s^2


# ---------------------------------------------------------------------------
# Measured defaults
# ---------------------------------------------------------------------------
#
# Every entry here is a value somebody measured on a real device, and the
# comment is the measurement. Do not "tidy" these into round numbers.

DEFAULTS = {
    # -- sample rates ----------------------------------------------------
    # The device this was tuned against broadcasts at 20 Hz. It is a parameter
    # because the g-valued thresholds are physical, but the *seconds*-valued
    # ones below are what actually have to survive a rate change.
    "rate_hz": 20.0,
    # Trailing baseline window. Must be LONGER than the slowest motion it is
    # meant to measure, or the baseline absorbs it: at a 10 s window a 10 s
    # period oscillation fits entirely inside it and was reported at 0.48 g for
    # a true 0.25 g. 30 s comfortably exceeds the longest period that matters
    # here -- long-period surface waves top out around 10-12 s.
    "window_s": 30.0,
    # Samples before a baseline is trusted at all. Short on purpose: a long
    # warmup is a long window during which the device reports nothing.
    "warmup_s": 2.0,

    # -- g-valued gates (physical, rate-independent) --------------------
    # Enter "shaking" mode above this.
    "freeze_above_g": 0.05,
    # ... and leave it below this. The gap between the two is the hysteresis
    # that stops a marginal signal flapping the freeze on and off.
    "freeze_below_g": 0.02,
    # If the baseline is further than this from the live reading, assume the
    # baseline was captured during a spike rather than that the ground moved.
    # Set well above any plausible real shaking so recovery triggers on a
    # moderately-drifted baseline, not only a wildly wrong one: after a burst
    # the offset error was 0.198 g, which is below a 0.30 threshold and so
    # left the device permanently reading phantom motion.
    "baseline_trust_g": 0.08,
    # Recovery only triggers above this. Set well above any real shaking so a
    # genuine event can never trigger it: the stuck state being recovered from
    # reported ~0.2-0.7 g of phantom motion. Measured at 0.08 g this fired
    # during a genuine 10 s-period event, because part of a slow swing looks
    # as steady as a static offset.
    "recover_at_g": 0.15,
    # Once the raw signal is confirmed steady this long, a recovery may be
    # attempted. Long enough to span a real oscillation's cycle so shaking
    # never looks steady, short enough that a stuck sensor is corrected in a
    # few seconds.
    "stable_s": 4.0,
    # Once the raw signal is confirmed steady, this bounds how far the old
    # baseline may sit from the live data for a recovery to be attempted. It is
    # looser than steady_g because the old baseline can be arbitrarily wrong --
    # that is the situation being recovered from.
    "recover_excursion_g": 1.0,
    # If every recent sample sits this close to its own window median while the
    # reported value is large, the baseline is the thing that is wrong: a real
    # earthquake is never that steady.
    "steady_g": 0.02,

    # -- window durations (measured, expressed in seconds) ---------------
    # Samples used to decide the motion has stopped and the freeze can lift.
    # Deliberately short, unlike every other window here.
    "release_s": 0.5,
    # Samples needed before a recovery is attempted.
    "recover_s": 0.5,
    # Window for both the steadiness test and the recovery candidate. Must span
    # a full cycle of the slowest motion measured (12 s of long-period surface
    # wave), or a window sitting inside one trough reads a partial swing as a
    # steady offset. At 2.5 s this let a 25 s-period, 0.25 g event be reported
    # as 0.50 g; 12 s fixes it.
    "recover_window_s": 12.0,
    # Samples used for the envelope test. Must span at least one full cycle of
    # the slowest motion measured (~12 s of long-period surface wave). A 1 s
    # window can only ever see part of a 10 s swing, so at its troughs the
    # envelope reads as near-zero, the freeze releases, and the baseline is
    # rebuilt from a partial cycle -- which reported a 0.25 g, 10 s-period
    # signal as anything between 0.03 and 0.48 g depending on phase.
    "env_s": 12.0,

    # -- baseline estimator ----------------------------------------------
    # Fraction trimmed from each tail before taking the median.
    "trim": 0.15,
}


def _median(values: Sequence[float]) -> float:
    s = sorted(values)
    n = len(s)
    if not n:
        return 0.0
    mid = n // 2
    return s[mid] if n % 2 else (s[mid - 1] + s[mid]) / 2.0


def _trimmed_median(values: Sequence[float], trim: float = 0.15) -> float:
    """Median with the tails removed, so one spike cannot set the baseline.

    A plain median is already fairly robust, but not against the case that
    actually happened here: the warmup window was 2 s, the device sent a burst
    of large values inside it, and the median of that window landed far from
    the resting value. The running result was a baseline of [0.25, 0.65, 0.29] g
    against a true offset of [-0.002, -0.001, 0.098] -- which then turned a
    motionless device into a permanent 0.73 g of "shaking".

    Dropping the outer `trim` fraction on each side before taking the median
    rejects those outright. The loss for a clean signal is small: the median of
    a symmetric distribution is barely affected by discarding its own tails.
    """
    n = len(values)
    if n < 5:
        return _median(values)
    cut = int(n * trim)
    if n - 2 * cut < 1:
        return _median(values)
    return _median(sorted(values)[cut:n - cut])


@dataclass
class SensorFrame:
    """One device reading. Acceleration in m/s^2, gyroscope in rad/s.

    Deliberately *only* the sensor shape. The legacy `models.py` also carried
    `Event` and `Health`, which belong to the server that used to own this
    file; `legacy-fit.md` §2.2 sends those to VREM-NET and drops the rest of
    that daemon. What is left is what a filter needs to eat.
    """

    received: float = 0.0
    device_ts_ms: Optional[int] = None
    accel: Optional[Vec3] = None
    gravity: Optional[Vec3] = None
    linear: Optional[Vec3] = None
    gyro: Optional[Vec3] = None
    rotation: Optional[Vec3] = None
    extra: dict = field(default_factory=dict)

    # Set once ShakeFilter has removed the DC offset. When present this wins
    # over the self-computed value, so every consumer (store, alerts, API,
    # dashboard) sees the same corrected number.
    shaking_g_override: Optional[float] = None

    def __post_init__(self) -> None:
        if not self.received:
            self.received = time.time()

    @property
    def shaking_g(self) -> float:
        """Gravity-free acceleration in g, WITHOUT the DC offset.

        The raw accelerometer always reads about 1 g because gravity is in it,
        so its magnitude is meaningless as a shaking metric.

        `linear_acceleration` is the gravity-removed channel and it is the right
        one -- but it is not gravity-free in practice (see the module
        docstring). Passing zero for the baseline falls back to the
        un-corrected magnitude, which is why ShakeFilter exists.
        """
        if self.shaking_g_override is not None:
            return self.shaking_g_override
        if self.linear:
            mean = sum(self.linear) / len(self.linear)
            return math.sqrt(sum((v - mean) ** 2 for v in self.linear)) / G0
        if self.accel:
            return abs(math.sqrt(sum(v * v for v in self.accel)) / G0 - 1.0)
        return 0.0

    def shaking_g_corrected(self, baseline: Optional[Vec3]) -> float:
        """Magnitude of the linear channel after removing a per-axis DC offset."""
        if not self.linear:
            return self.shaking_g
        if baseline is None or len(baseline) < len(self.linear):
            return self.shaking_g
        return math.sqrt(sum((v - b) ** 2
                             for v, b in zip(self.linear, baseline))) / G0

    @property
    def accel_g(self) -> float:
        return math.sqrt(sum(v * v for v in self.accel)) / G0 if self.accel else 0.0

    @property
    def gyro_dps(self) -> float:
        """Gyroscope magnitude in degrees/s.

        A phone being *carried* rotates; a building does not. The legacy alert
        engine used 0.8 deg/s as a handling discriminator — see
        `INGREDIENTS.md` §7, where the probe that produced it is reference-only
        but the conclusion is promoted. This module does not make that call
        (a filter has no business deciding), so the number is merely exposed.
        """
        return math.degrees(math.sqrt(sum(v * v for v in self.gyro))) if self.gyro else 0.0

    @staticmethod
    def _vec(value):
        if not isinstance(value, list):
            return None
        nums = [float(v) for v in value
                if isinstance(v, (int, float)) and not isinstance(v, bool)]
        return tuple(nums) if nums else None

    @classmethod
    def from_json(cls, payload: dict, received: Optional[float] = None) -> "SensorFrame":
        """Parse the VREM-S Android app's sensor frame.

        **Scope note.** This is the shape the *phone app itself* puts on the
        wire (`{"timestamp", "sensors": {...}}`) and it is what the filter is fed
        locally. It is emphatically *not* the node -> VREM-NET transport
        contract; that is a separate document and it is not invented here.
        """
        received = time.time() if received is None else received
        sensors = payload.get("sensors") or {}
        ts = payload.get("timestamp")
        return cls(
            received=received,
            device_ts_ms=int(ts) if isinstance(ts, (int, float)) else None,
            accel=cls._vec(sensors.get("accelerometer")),
            gravity=cls._vec(sensors.get("gravity")),
            linear=cls._vec(sensors.get("linear_acceleration")),
            gyro=cls._vec(sensors.get("gyroscope")),
            rotation=cls._vec(sensors.get("rotation_vector")),
            extra={k: v for k, v in payload.items()
                   if k not in ("type", "source", "timestamp", "sensors") and v is not None},
        )


class ShakeFilter:
    """Per-axis DC-offset tracker for the linear acceleration channel.

    Android's gravity estimate is imperfect, so `linear_acceleration` carries a
    slow-moving offset that has nothing to do with shaking. Removing it is what
    turns the raw channel into a usable PGA.

    The estimator is a **median over a trailing window**, but the median is not
    the load-bearing part -- measured against a mean and an EMA of matched time
    constant, it barely differs. What actually protects the measurement is the
    **freeze**: once shaking is detected the baseline stops adapting, so a
    sustained event cannot pull the estimate up toward its own value and report
    itself as quieter the longer it lasts. That is also why the freeze must
    release once shaking stops, or the baseline is stuck forever.

    The window is long enough to estimate a constant and short enough to track
    real drift. It is a median rather than a mean so that occasional spikes and
    handling bumps do not drag the baseline with them -- a cheap robustness win,
    not the correctness argument.
    """

    def __init__(self,
                 window_s: Optional[float] = None,
                 rate_hz: Optional[float] = None,
                 warmup_s: Optional[float] = None,
                 **overrides) -> None:
        cfg = dict(DEFAULTS)
        cfg["window_s"] = window_s if window_s is not None else cfg["window_s"]
        cfg["rate_hz"] = rate_hz if rate_hz is not None else cfg["rate_hz"]
        cfg["warmup_s"] = warmup_s if warmup_s is not None else cfg["warmup_s"]

        unknown = sorted(set(overrides) - set(cfg))
        if unknown:
            raise TypeError(
                f"unknown ShakeFilter parameter(s): {', '.join(unknown)}. "
                f"Known: {', '.join(sorted(cfg))}")

        cfg.update(overrides)
        self._cfg = cfg

        self.window_s = cfg["window_s"]
        self.trim = cfg["trim"]

        self._rate = max(1.0, cfg["rate_hz"])
        self.rate_hz = cfg["rate_hz"]
        self.warmup_s = cfg["warmup_s"]
        self._warmup_n = max(1, int(self.warmup_s * cfg["rate_hz"]))

        # The four sample-count windows, expressed in seconds in DEFAULTS and
        # derived here. At the measured 20 Hz these are exactly the legacy
        # counts 240 / 240 / 10 / 10; at any other rate they keep their
        # durations, which is the entire point of the re-parameterisation.
        self.env_n = max(1, int(cfg["env_s"] * cfg["rate_hz"]))
        self.recover_window = max(1, int(cfg["recover_window_s"] * cfg["rate_hz"]))
        self.recover_n = max(1, int(cfg["recover_s"] * cfg["rate_hz"]))
        self.release_n = max(1, int(cfg["release_s"] * cfg["rate_hz"]))

        # g-valued gates, kept as attributes so they read the same at the call
        # site as the legacy class attributes did.
        self.freeze_above_g = cfg["freeze_above_g"]
        self.freeze_below_g = cfg["freeze_below_g"]
        self.baseline_trust_g = cfg["baseline_trust_g"]
        self.recover_at_g = cfg["recover_at_g"]
        self.stable_s = cfg["stable_s"]
        self.recover_excursion_g = cfg["recover_excursion_g"]
        self.steady_g = cfg["steady_g"]

        self._seen = 0
        self._buf: list[list[float]] = [[], [], []]   # per axis
        # Post-warmup samples only. The baseline sanity check rebuilds from
        # these, because reusing _buf would just rebuild the bad baseline.
        self._recent: list[list[float]] = [[], [], []]
        self._base: Optional[Vec3] = None
        self._frozen = False
        self._recover_votes = 0
        self.peak_g = 0.0

    def reset(self) -> None:
        self._seen = 0
        self._buf = [[], [], []]
        self._recent = [[], [], []]
        self._base = None
        self._frozen = False
        self._recover_votes = 0
        self.peak_g = 0.0

    @property
    def warm(self) -> bool:
        """True until enough samples have arrived to trust the baseline."""
        return self._base is None or self._seen < self._warmup_n

    @property
    def baseline(self) -> Optional[Vec3]:
        return self._base

    @property
    def frozen(self) -> bool:
        return self._frozen

    def _stable_for(self) -> float:
        """Seconds the RAW signal has stayed inside `steady_g` of its own centre.

        This is the only reliable way to tell a poisoned baseline from a real
        earthquake on a single station. A bad baseline makes a motionless device
        look like it is moving, but the raw channel is still sitting still.
        During real shaking the raw channel swings through the full excursion
        every cycle and never is.

        The window must span a full cycle, and the test is peak deviation from
        the window's own median -- NOT a per-sample step. A 10 s period at 0.25 g
        changes only 0.0078 g between consecutive 20 Hz samples, so a
        sample-to-sample test called a genuine earthquake "steady" for 6 s and
        recovery fired mid-event (measured: baseline moved onto the peak, and a
        0.25 g event reported as 0.48 g).

        Deciding on the *corrected* value cannot work either: with a baseline at
        0.093 g, the corrected value exceeds the recovery threshold each time
        the signal nears its peak.
        """
        n = self.recover_window
        if len(self._recent[0]) < n:
            return 0.0
        devs = []
        for a in range(3):
            window = self._recent[a][-n:]
            if not window:
                return 0.0
            mid = _trimmed_median(window, self.trim)
            devs.append(max(abs(v - mid) for v in window) / G0)
        spread = math.sqrt(sum(d * d for d in devs))
        return self.stable_s if spread < self.steady_g else 0.0

    def observe(self, frame: SensorFrame) -> float:
        """Feed one frame; returns the DC-corrected shaking in g.

        During warmup -- before a baseline exists -- this reports 0.0 rather
        than the raw magnitude. Reporting the uncorrected value would put the
        whole DC offset (~0.09 g, and up to 0.7 g transiently) into the database
        as if it were shaking, which is worse than reporting nothing.
        """
        if not frame.linear:
            return frame.shaking_g

        if self.warm:
            self._seen += 1
            # still fill the buffer so a baseline exists as soon as possible
            for axis, value in zip(range(3), frame.linear):
                self._buf[axis].append(value)
                cap = int(self.window_s * self._rate)
                if len(self._buf[axis]) > cap:
                    del self._buf[axis][0]
            if self._seen >= self._warmup_n:
                self._base = tuple(
                    _trimmed_median(self._buf[a], self.trim) if self._buf[a] else 0.0
                    for a in range(3)
                )
            return 0.0

        # Feed the post-warmup buffer BEFORE the sanity check, so recovery has
        # enough recent data to work from on the very first sample after warmup.
        for axis, value in zip(range(3), frame.linear):
            self._recent[axis].append(value)
            # _recent must be at least as long as the longest window it feeds.
            # If it were capped shorter, the steadiness test could never fill
            # its window and would report "not steady" forever -- which silently
            # disables recovery exactly when it is needed. Measured: a 10 s
            # window capped _recent at 200 samples while the test wanted 240.
            cap = max(int(self.window_s * self._rate), self.env_n,
                      self.recover_window)
            if len(self._recent[axis]) > cap:
                del self._recent[axis][0]

        corrected = frame.shaking_g_corrected(self._base)
        # Sanity-check the baseline against the live reading. A baseline should
        # sit near the current value; if it is wildly far, it was captured
        # during a spike and is worthless. Trusting it would leave the device
        # permanently reporting motion that is not there -- and the freeze below
        # would then lock that in for the rest of the session.
        #
        # The candidate replacement is built from RECENT samples only. Reusing
        # the old buffer would rebuild the same poisoned baseline, which is
        # exactly the failure this is meant to fix.
        if (self._base is not None and corrected > self.recover_at_g
                and self._stable_for() >= self.stable_s):
            # Recovery is allowed to override the freeze. That combination is
            # the stuck state this whole check exists to break: a bad baseline
            # reports motion, the motion freezes the baseline, and the freeze
            # stops the very adaptation that would fix it.
            recent = self._recent[0]
            if len(recent) >= self.recover_n:
                # Use a window long enough to contain at least one full cycle of
                # the slowest thing we care about (~2 s). A short window can sit
                # entirely inside a trough of a real oscillation, where the
                # signal looks as steady as a static offset, and recovering
                # there halves the reported amplitude (0.25 g read as 0.154 g).
                window = max(self.recover_n, self.recover_window)
                fresh = tuple(_trimmed_median(
                    (self._recent[a][-window:] + [frame.linear[a]])
                    if self._recent[a] else [frame.linear[a]], self.trim
                ) for a in range(3))
                excursion = math.sqrt(sum(
                    (max(abs(v - fresh[a])
                         for v in (self._recent[a][-window:] + [frame.linear[a]]))
                     / G0) ** 2 for a in range(3)))
                # The steadiness test in _stable_for() has already done this
                # job over the same window, and doing it twice with different
                # thresholds made them contradict each other: the excursion
                # check saw the poisoned samples still inside the window and
                # blocked recovery forever. One guard, one threshold.
                if excursion < self.recover_excursion_g:
                    self._base = fresh
                    self._frozen = False
                    self._recover_votes = 0
                    corrected = frame.shaking_g_corrected(self._base)
                    # Anything the bad baseline inflated is not a real peak, so
                    # drop it rather than leaving a phantom high-water mark.
                    self.peak_g = corrected
        self.peak_g = max(self.peak_g, corrected)

        # Gate the baseline on the ENVELOPE, not the instantaneous value.
        #
        # A median of an oscillating signal sits near zero, so an oscillation
        # around the true offset cannot be told apart from DC by looking at one
        # sample: every other sample is small. Deciding on the instantaneous
        # value therefore lets the baseline track the oscillation and report a
        # 2.5 s-period, 0.25 g signal as 0.025 g -- a 10x under-report at every
        # window size. The peak of the same signal about its own median, over
        # the last `env_s`, is 0.25 g and does not care where in the cycle we
        # are.
        #
        # _recent ONLY. _buf deliberately stops growing while the baseline is
        # frozen, so including it would make the envelope window shrink -- and a
        # window that happens to be half a cycle long reads a partial swing as
        # a steady offset, which is what let the baseline ride up to a peak of
        # the oscillation (a 0.25 g, 10 s-period event reported as 0.48 g).
        envelope = 0.0
        windows = [self._recent[a][-self.env_n:] for a in range(3)]
        if windows[0]:
            devs = []
            for a in range(3):
                if windows[a]:
                    devs.append(max(abs(v - self._base[a])
                                    for v in windows[a]) / G0)
            envelope = math.sqrt(sum(d * d for d in devs)) if devs else 0.0
        elif self._base is not None:
            # Before any post-warmup samples exist there is no envelope to speak
            # of, so fall back to the deviation of this sample alone. Without
            # this the baseline tracks the opening second of an event and ends
            # up sitting at a peak of it, which doubles the reported amplitude.
            envelope = math.sqrt(sum(
                ((v - self._base[a]) / G0) ** 2
                for a, v in enumerate(frame.linear)))

        # React to BOTH the instantaneous value and the envelope, and react to
        # the instantaneous value immediately. The envelope needs a full window
        # of samples to build, and if the baseline is allowed to track during
        # that time it drifts to a peak of the oscillation: measured 0.093 ->
        # 0.331 g before the freeze engaged, which then reported a 0.25 g
        # signal as 0.49 g. The instantaneous check costs nothing and closes
        # that window.
        shaking_now = self._frozen or envelope > self.freeze_above_g \
            or corrected > self.freeze_above_g
        if shaking_now:
            # Do NOT let the window grow while frozen. Filling it with event
            # samples is what let the baseline ride up to a peak of the
            # oscillation and report a 0.25 g signal as 0.48 g: once the buffer
            # is all-shaking, the next median over it is not the DC level at
            # all. Holding the window frozen in time is the whole point.
            self._frozen = True
        else:
            drift = max(abs(v - self._base[a])
                        for a, v in enumerate(frame.linear))
            if drift <= self.baseline_trust_g:
                for axis, value in zip(range(3), frame.linear):
                    self._buf[axis].append(value)
                    cap = int(self.window_s * self._rate)
                    if len(self._buf[axis]) > cap:
                        del self._buf[axis][0]
                self._base = tuple(
                    _trimmed_median(self._buf[a], self.trim) if self._buf[a] else 0.0
                    for a in range(3)
                )
        # Release the freeze once the signal drops back below a lower bar, so a
        # long event does not permanently stop the baseline from adapting.
        #
        # "Below the bar" is not the same as "small". The trap this avoids: a
        # burst lifts the baseline partway (0.093 -> 0.291 g), the freeze then
        # locks that in, and the device now sits at a permanent 0.198 g of
        # phantom shaking that never gets small enough to release. Real shaking
        # also fluctuates; a *steady* offset with small scatter means the
        # baseline is wrong, not the ground.
        if self._frozen:
            # Release on a SHORT window, not the envelope. The envelope spans a
            # full cycle precisely so it cannot be fooled by one trough, which
            # also means it still holds the event for `env_s` after the ground
            # stops -- so gating release on it left the baseline frozen
            # indefinitely after an earthquake. Release needs the opposite: a
            # short window that empties quickly once motion actually stops.
            devs = []
            for a in range(3):
                window = self._recent[a][-self.release_n:]
                if not window:
                    return corrected
                mid = _trimmed_median(window, self.trim)
                devs.append(max(abs(v - mid) for v in window) / G0)
            if math.sqrt(sum(d * d for d in devs)) < self.freeze_below_g:
                self._frozen = False
        return corrected


__all__ = ["G0", "DEFAULTS", "SensorFrame", "ShakeFilter"]


if __name__ == "__main__":  # pragma: no cover - trivial self-description
    f = ShakeFilter()
    print(f"ShakeFilter @ {f.rate_hz:g} Hz")
    print(f"  baseline window   {f.window_s:g} s  ({int(f.window_s * f._rate)} samples)")
    print(f"  warmup            {f.warmup_s:g} s  ({f._warmup_n} samples)")
    print(f"  envelope          {f.env_s:g} s  ({f.env_n} samples)")
    print(f"  recovery window   {f.recover_window_s:g} s  ({f.recover_window} samples)")
    print(f"  release           {f.release_s:g} s  ({f.release_n} samples)")
    print(f"  freeze on/off     {f.freeze_above_g:g} g / {f.freeze_below_g:g} g")
    print()
    print("Thresholds are MEASURED on one 20 Hz MEMS phone. They are not claimed")
    print("to be universal. The seconds-valued windows now survive a rate change;")
    print("the g-valued ones are physical but were still chosen against this")
    print("device's noise floor.")
