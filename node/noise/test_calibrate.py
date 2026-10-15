#!/usr/bin/env python3
"""Does the calibration protocol measure what it claims, and refuse when it cannot?

    python node/noise/test_calibrate.py

Stdlib only, no pytest — the estate's convention.

The protocol has two failure modes and this file tests both:

  * **It measures the wrong thing and says so confidently.** A gain fitted on a
    phone that was being carried, or on a mis-scaled sensor, would be a number
    with the authority of having been measured. So the tests inject a *known*
    gain and assert it comes back, and inject a *broken* gain and assert it is
    refused rather than reported.
  * **It cannot tell, and pretends otherwise.** "I cannot tell" is a first-class
    answer here, so it is a first-class test: several tests assert that the
    protocol declines, and assert that the decline is *specific* — the refusal
    text has to name the reason, because a bare `confidence: none` is
    indistinguishable from a bug.

The claim the whole protocol rests on is orientation-independence: a phone at
rest must read `|accel| == G0` however it is lying. That is tested directly, by
feeding the same device in three different orientations and requiring one gain
out of all three.

**Units.** Frames are `(t, ax,ay,az, lx,ly,lz, gx,gy,gz)`, accelerations in
m/s^2 and gyro in **rad/s** — the archive's convention, which is why the
calibrator applies `math.degrees` before comparing against a dps threshold.
Everything in `detect` and `fixtures/synthetic.py` is m/s^2 for the same reason.
"""

import json
import os
import re
import math
import sys

_REPO_ROOT = os.path.dirname(os.path.dirname(os.path.dirname(
    os.path.abspath(__file__))))
if _REPO_ROOT + os.sep + "apps" + os.sep + "android" + os.sep + "golden" not in sys.path:
    sys.path.insert(0, os.path.join(_REPO_ROOT, "apps", "android", "golden"))
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE / "fixtures"))

from calibrate import (GAIN_PLAUSIBLE, ORIENTATION_MIN_SPREAD_DEG,  # noqa: E402
                       WINDOW_MAX, Calibration, Calibrator, schema_gap)
import calibrate as C  # noqa: E402
import synthetic as S  # noqa: E402

FS = 20.0
DAY = 86400.0
G0 = S.G0
FLOOR = S.SITE_FLOOR_MS2          # 3.83 mg in m/s^2

#: The archive's measured accelerometer gain. A device that over-reads by
#: +8.98% must come back as this number, not as 1.0.
TRUE_GAIN = 0.9176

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


def section(title):
    print(f"\n--- {title} ---")


# ---------------------------------------------------------------------------
# a synthetic phone -- the ground truth this file measures against
# ---------------------------------------------------------------------------

def _unit(v):
    m = math.sqrt(sum(c * c for c in v))
    return tuple(c / m for c in v)


def rest_window(gain=1.0, seconds=60.0, fs=FS, orientation=(0.0, 0.0, 1.0),
                rms_ms2=FLOOR, seed=0, gyro_dps=0.0, t0=0.0,
                bias_ms2=(0.0, 0.0, 0.0)):
    """A phone lying still, reporting through an accelerometer of known gain.

    `gain` is the device's error: the sensor reports `gravity / gain`, so a
    perfect sensor is `gain = 1.0` and this device is `gain = 0.9176`. The
    linear channel is computed as `accel - gravity`, exactly as Android does,
    which means the phantom offset appears here for free and for the right
    reason -- a gain error, not a filter artefact.

    `bias_ms2` adds a **fixed offset in the device frame**, which is the other
    thing that produces a phantom offset. It is deliberately a separate
    parameter: the two models are indistinguishable at one attitude, and the
    only way to test that the protocol tells them apart is to be able to build
    both.
    """
    n = int(round(seconds * fs))
    u = _unit(orientation)
    grav = tuple(G0 * c for c in u)
    noise = [S.band_limited_noise(n, fs, rms_ms2 / math.sqrt(3.0), seed=seed + k)
             for k in range(3)]
    g_rad = math.radians(gyro_dps)
    out = []
    for i in range(n):
        acc = tuple(grav[k] / gain + bias_ms2[k] + noise[k][i] for k in range(3))
        lin = tuple(acc[k] - grav[k] for k in range(3))
        out.append((t0 + i / fs, acc[0], acc[1], acc[2],
                    lin[0], lin[1], lin[2], g_rad, 0.0, 0.0))
    return out


def shake_window(seconds=15.0, fs=FS, rms_ms2=40 * FLOOR, seed=100,
                 gain=1.0, t0=0.0):
    """The phone being handled: the same device, the same gravity, more motion.

    Note that `|accel|` is unchanged -- a handling shake is zero-mean, so the
    *mean* magnitude still reads the device's gain. The window is rejected by
    the envelope, not by the gain, which is the point: handling invalidates a
    *rest* window, it does not corrupt the device constant.
    """
    n = int(round(seconds * fs))
    grav = (0.0, 0.0, G0)
    noise = [S.band_limited_noise(n, fs, FLOOR / math.sqrt(3.0), seed=seed + k)
             for k in range(3)]
    mot = [S.band_limited_noise(n, fs, rms_ms2 / math.sqrt(3.0), seed=seed + 7 + k)
           for k in range(3)]
    out = []
    for i in range(n):
        lin = tuple(noise[k][i] + mot[k][i] for k in range(3))
        acc = tuple(grav[k] / gain + lin[k] for k in range(3))
        out.append((t0 + i / fs, acc[0], acc[1], acc[2],
                    lin[0], lin[1], lin[2], 0.0, 0.0, 0.0))
    return out


def concat(*parts):
    """Join frame lists and re-stamp the clock so it is continuous."""
    out = []
    t = 0.0
    dt = 1.0 / FS
    for part in parts:
        for f in part:
            out.append((t,) + tuple(f[1:]))
            t += dt
    return out


def toggle_periods(periods, seconds_each=2.0, fs=FS, gain=TRUE_GAIN,
                   motion_ms2=40 * FLOOR):
    """Cheap alternating still / shaking periods, for the memory test.

    Deliberately not built on `band_limited_noise`: 1200 periods of 3-axis
    generated noise is ~10 million operations and this test is about a `deque`
    bound, not about signal realism. A 3 Hz tone is enough to lift the envelope
    above the gate and end a window.
    """
    out = []
    t = 0.0
    n = int(seconds_each * fs)
    for p in range(periods):
        for i in range(n):
            if p % 2 == 0:
                lin = (0.0, 0.0, 0.0)
            else:
                v = motion_ms2 * math.sin(2.0 * math.pi * 3.0 * i / fs)
                lin = (v, v, v)
            acc = (lin[0], lin[1], G0 / gain + lin[2])
            out.append((t, acc[0], acc[1], acc[2],
                        lin[0], lin[1], lin[2], 0.0, 0.0, 0.0))
            t += 1.0 / fs
    return out


def shift(frames, dt):
    """Move a frame list forward in wall-clock time."""
    return [(f[0] + dt,) + tuple(f[1:]) for f in frames]


def run(frames, **kw):
    cal = Calibrator(**kw)
    for f in frames:
        cal.observe(*f)
    return cal.result(), cal


# ---------------------------------------------------------------------------

def test_gain_is_recovered():
    section("the device gain comes back out")

    cal, _ = run(rest_window(gain=TRUE_GAIN, seconds=120.0, seed=1),
                 node_id="VREM-T")
    check("a 120 s rest window calibrates", cal.accel_gain is not None,
          f"(confidence {cal.confidence})")
    if cal.accel_gain is not None:
        err = abs(cal.accel_gain - TRUE_GAIN) / TRUE_GAIN
        check("the recovered gain matches the injected gain",
              err < 1e-4, f"({cal.accel_gain:.6f} vs {TRUE_GAIN}, "
                          f"error {err*1e6:.1f} ppm)")
    check("the mean |accel| is the over-reading value",
          cal.accel_magnitude_mean is not None
          and abs(cal.accel_magnitude_mean - G0 / TRUE_GAIN) < 1e-3,
          f"({cal.accel_magnitude_mean:.5f} m/s^2 vs "
          f"{G0/TRUE_GAIN:.5f} expected)")

    perfect, _ = run(rest_window(gain=1.0, seconds=120.0, seed=2))
    check("a perfect sensor calibrates to 1.0",
          perfect.accel_gain is not None
          and abs(perfect.accel_gain - 1.0) < 1e-4,
          f"({perfect.accel_gain:.6f})")


def test_orientation_independence():
    section("orientation-independence -- the claim the protocol rests on")

    # the same device, three different attitudes, motion in between
    frames = concat(
        rest_window(gain=TRUE_GAIN, seconds=60.0, seed=11,
                    orientation=(0.0, 0.0, 1.0)),          # face up
        shake_window(seconds=15.0, seed=12),
        rest_window(gain=TRUE_GAIN, seconds=60.0, seed=13,
                    orientation=(0.0, 1.0, 0.0)),          # on its side
        shake_window(seconds=15.0, seed=14),
        rest_window(gain=TRUE_GAIN, seconds=60.0, seed=15,
                    orientation=(0.5, 0.5, 0.7071)),       # leaning
    )
    cal, c = run(frames)

    check("three separate rest windows were found", cal.rest_windows == 3,
          f"({cal.rest_windows} windows, {c.windows_seen} periods seen)")
    check("the gain is the injected gain despite three orientations",
          cal.accel_gain is not None
          and abs(cal.accel_gain - TRUE_GAIN) / TRUE_GAIN < 1e-3,
          f"({cal.accel_gain})")
    check("the windows agree, so the gain is a device constant",
          cal.accel_gain_spread_frac is not None
          and cal.accel_gain_spread_frac < 0.001,
          f"(spread {cal.accel_gain_spread_frac*100:.4f}%)")
    check("the protocol SAW that the attitudes differed",
          cal.orientation_spread_deg is not None
          and cal.orientation_spread_deg > ORIENTATION_MIN_SPREAD_DEG,
          f"({cal.orientation_spread_deg:.1f} deg spread)")
    check("...so it does not refuse the orientation claim",
          not any("orientation-independence" in r for r in cal.refused))
    check("three windows of 60 s reach MEDIUM, not HIGH",
          cal.confidence == "medium",
          f"(confidence {cal.confidence} -- HIGH needs >=5 windows)")


def test_one_attitude_is_not_enough():
    section("one attitude is not orientation-independence")

    # Six windows, all at the same attitude. The gain agrees beautifully --
    # and that agreement proves nothing about orientation, because a scale
    # error and a fixed bias are indistinguishable at a single attitude.
    same = concat(*[
        p for i in range(6)
        for p in (rest_window(gain=TRUE_GAIN, seconds=60.0, seed=120 + i,
                              orientation=(0.0, 0.0, 1.0)),
                  shake_window(seconds=12.0, seed=140 + i))
    ])
    cal, _ = run(same)
    check("six windows at one attitude agree to 0.001%",
          cal.accel_gain_spread_frac is not None
          and cal.accel_gain_spread_frac < 1e-4,
          f"(spread {cal.accel_gain_spread_frac*100:.5f}%)")
    check("...and the measured attitude spread is ~0",
          cal.orientation_spread_deg is not None
          and cal.orientation_spread_deg < ORIENTATION_MIN_SPREAD_DEG,
          f"({cal.orientation_spread_deg:.2f} deg)")
    check("...so the protocol REFUSES the orientation claim",
          any("orientation-independence" in r for r in cal.caveats),
          f"({[r[:70] for r in cal.caveats]})")
    check("...and the caveat explains what would settle it",
          any("picking the phone up" in r for r in cal.caveats))
    check("D6: the usable record is status calibrated, no refusals, caveats coded",
          cal.to_record().get("status") == "calibrated"
          and "refused" not in cal.to_record()
          and any(c.startswith("single-attitude:") for c in cal.to_record().get("caveats", [])))
    check("...and confidence is capped at LOW despite the tight spread",
          cal.confidence == "low",
          f"({cal.confidence} -- a tight spread at one attitude is not evidence)")

    # the same six windows, at six attitudes, earn the claim
    orients = [(0.0, 0.0, 1.0), (0.3, 0.0, 0.954), (0.6, 0.0, 0.8),
               (0.0, 0.3, 0.954), (0.0, 0.6, 0.8), (0.5, 0.5, 0.7071)]
    varied = concat(*[
        p for i, o in enumerate(orients)
        for p in (rest_window(gain=TRUE_GAIN, seconds=60.0, seed=160 + i,
                              orientation=o),
                  shake_window(seconds=12.0, seed=180 + i))
    ])
    v, _ = run(varied)
    check("six windows at six attitudes reach HIGH",
          v.confidence == "high",
          f"({v.confidence}, spread {v.accel_gain_spread_frac*100:.5f}%, "
          f"attitude spread {v.orientation_spread_deg:.1f} deg)")
    check("...and no orientation refusal is raised",
          not any("orientation-independence" in r for r in v.refused))


def test_expiry():
    section("the calibration measures its own expiry date")

    # three windows two days apart, the device's gain creeping 0.1% per day.
    # The shake sits immediately BEFORE each time jump so the jump lands on a
    # fresh rest window rather than stretching one across two days.
    creeping = (
        shift(rest_window(gain=0.9180, seconds=60.0, seed=300), 0.0)
        + shift(shake_window(seconds=12.0, seed=301), 60.0)
        + shift(rest_window(gain=0.9175, seconds=60.0, seed=302), DAY)
        + shift(shake_window(seconds=12.0, seed=303), DAY + 60.0)
        + shift(rest_window(gain=0.9170, seconds=60.0, seed=304), 2 * DAY)
    )
    cal, c = run(creeping)
    check("three windows across two days were found", cal.rest_windows == 3,
          f"({cal.rest_windows} windows, {c.windows_seen} periods)")
    check("the drift rate is measured", cal.drift_mg_per_day is not None,
          f"({cal.drift_mg_per_day} mg/day)")
    if cal.drift_mg_per_day is not None:
        check("...and it is positive and about 0.6 mg/day",
              0.3 <= cal.drift_mg_per_day <= 1.0,
              f"({cal.drift_mg_per_day:.3f} mg/day)")
    check("an expiry date is derived from it",
          cal.recalibrate_after_days is not None
          and cal.recalibrate_after_days > 0.0,
          f"(recalibrate after {cal.recalibrate_after_days} days)")
    check("...and the expiry is reported in the record",
          "expiry" in cal.to_record()
          and cal.to_record()["expiry"]["recalibrate_after_days"] is not None)

    # a device whose gain genuinely does not move must not be given a fake date
    steady = (
        shift(rest_window(gain=TRUE_GAIN, seconds=60.0, seed=310), 0.0)
        + shift(shake_window(seconds=12.0, seed=311), 60.0)
        + shift(rest_window(gain=TRUE_GAIN, seconds=60.0, seed=312), DAY)
        + shift(shake_window(seconds=12.0, seed=313), DAY + 60.0)
        + shift(rest_window(gain=TRUE_GAIN, seconds=60.0, seed=314), 2 * DAY)
    )
    s, _ = run(steady)
    check("a device that does not drift reports no expiry",
          s.recalibrate_after_days is None,
          f"(drift {s.drift_mg_per_day} mg/day -> "
          f"{s.recalibrate_after_days})")
    check("...and no expiry is invented in the record",
          s.to_record().get("expiry", {}).get("recalibrate_after_days") is None)

    # one window is one point: a rate cannot be fitted to it
    one, _ = run(rest_window(gain=TRUE_GAIN, seconds=300.0, seed=320))
    check("one window yields no drift rate, rather than a guessed one",
          one.drift_mg_per_day is None and one.recalibrate_after_days is None,
          "a single point is not a trend")

    # N25: and the absence is STATED, not silent. A one- or two-window run is an
    # ordinary outcome -- the archive's guided sessions land here, and run 5 of
    # the A9 Pro landed on two -- and before N25 the guard skipped the whole
    # expiry block in silence, so a two-window record carried a bare omission of
    # the expiry where a three-window record carried the reason. Same defect as
    # the round that killed "a reason that vanishes", one level deeper: this
    # reason was never generated at all.
    check("...and the absence is STATED, not silent (N25)",
          any("mg/day drift rate was NOT measured" in r for r in one.caveats),
          f"({[r[:60] for r in one.caveats]})")
    check("...naming the cause: too few windows, not a span too short",
          any("only 1 rest window was retained" in r and "fewer than the 3" in r
              for r in one.caveats))
    check("...routed to the cause-agnostic expiry code, not a refusal",
          any(c.startswith("drift-span-too-short:")
              for c in one.to_record().get("caveats", []))
          and not any("drift" in r for r in one.refused))

    # two windows is a line with no residual to check: still too few, still
    # stated. This is the exact shape run 5 of the A9 Pro had.
    two, _ = run(
        shift(rest_window(gain=TRUE_GAIN, seconds=60.0, seed=321), 0.0)
        + shift(shake_window(seconds=12.0, seed=322), 60.0)
        + shift(rest_window(gain=TRUE_GAIN, seconds=60.0, seed=323), 120.0))
    check("two windows still cannot fit a per-day rate", two.rest_windows == 2,
          f"({two.rest_windows} windows)")
    check("...and a two-window run states the same reason, not silence",
          any("mg/day drift rate was NOT measured" in r
              and "2 rest windows" in r for r in two.caveats),
          f"({[r[:60] for r in two.caveats]})")


def test_expiry_withholds_the_claim_but_never_deletes_the_measurement():
    section("a sub-threshold drift slope is PUBLISHED; only the expiry is withheld")

    # N27. Three windows a day apart -- so the fit RUNS (N25's span guard is
    # satisfied and says nothing) -- with a slope of -0.02 mg/day, below the
    # 0.05 mg/day significance gate. The gate used to be the only thing
    # standing between a fitted number and the record, so the ruling had to
    # choose: publish the slope, or let the gate swallow it.
    #
    # Measured on this scenario, and the governing principle already holds in
    # both producers: the SLOPE survives into the record and only the DERIVED
    # expiry is withheld. So this is the "affirm and close" branch -- pinned
    # here so a later, tidier-looking move of `drift_mg_per_day = slope` inside
    # the `if` cannot quietly start deleting measurements.
    DAY = 86400.0
    sitting = (
        shift(rest_window(gain=0.99900, seconds=120.0, seed=901), 0.0)
        + shift(shake_window(seconds=12.0, seed=910), 120.0)
        + shift(rest_window(gain=0.99902, seconds=120.0, seed=902), DAY)
        + shift(shake_window(seconds=12.0, seed=911), DAY + 120.0)
        + shift(rest_window(gain=0.99904, seconds=120.0, seed=903), 2 * DAY)
    )
    s, c = run(sitting)
    wins = c.windows()
    span_d = (max(w["t_start"] for w in wins) - min(w["t_start"] for w in wins)) / DAY

    check("the scenario really does span more than a day, so the fit runs",
          span_d >= C.DRIFT_MIN_SPAN_DAYS,
          f"({span_d:.2f} days)")
    check("and the slope really is below the 0.05 mg/day gate",
          s.drift_mg_per_day is not None and abs(s.drift_mg_per_day) <= 0.05,
          f"({s.drift_mg_per_day} mg/day)")
    check("THE MEASUREMENT IS PUBLISHED -- a fitted number is never deleted",
          s.drift_mg_per_day is not None
          and s.to_record().get("expiry", {}).get("drift_mg_per_day")
              == s.drift_mg_per_day,
          f"(record carries {s.to_record().get('expiry', {}).get('drift_mg_per_day')})")
    check("but only the DERIVED claim is withheld",
          s.recalibrate_after_days is None
          and "recalibrate_after_days" not in s.to_record().get("expiry", {}),
          f"({s.recalibrate_after_days})")
    check("and the withheld expiry is derivable from what the record keeps",
          bool(s.site_floor_mg) and s.drift_mg_per_day is not None,
          f"(floor {s.site_floor_mg} mg, slope {s.drift_mg_per_day} -- the "
          f"expiry is derivable only while the slope is published)")
    check("no caveat is added: the slope's presence already explains the absence",
          not any("drift" in r for r in s.caveats),
          f"({[r[:50] for r in s.caveats]})")


def test_expiry_refuses_a_span_it_cannot_support():
    section("a per-day rate is refused on a span measured in minutes")

    # Reproduced from the field, 2026-10-14: a real A9 Pro, three rest windows
    # inside one guided sitting, published -8624 mg/day and an expiry of
    # 0.00027 days -- "recalibrate 23 seconds after you calibrated". The gain
    # creeping here is deliberately similar in *rate* to the archive's 3.25
    # mg/day, so the only thing wrong with the old answer was the interval it
    # was divided by: minutes, labelled as days.
    MIN = 60.0
    sitting = (
        shift(rest_window(gain=0.9180, seconds=60.0, seed=330), 0.0)
        + shift(shake_window(seconds=12.0, seed=331), 60.0)
        + shift(rest_window(gain=0.91793, seconds=60.0, seed=332), 2 * MIN)
        + shift(shake_window(seconds=12.0, seed=333), 2 * MIN + 60.0)
        + shift(rest_window(gain=0.91786, seconds=60.0, seed=334), 4 * MIN)
    )
    s, c = run(sitting)
    check("the six-minute sitting does produce three rest windows",
          s.rest_windows == 3, f"({s.rest_windows} windows)")
    wins = c.windows()
    span_s = max(w["t_start"] for w in wins) - min(w["t_start"] for w in wins)
    check("...and those windows really do span minutes, not a day",
          0 < span_s < C.DRIFT_MIN_SPAN_DAYS * DAY,
          f"(first to last window is {span_s/60:.1f} min; the floor is "
          f"{C.DRIFT_MIN_SPAN_DAYS:.0f} day)")
    check("NO drift rate is published from a span of minutes",
          s.drift_mg_per_day is None, f"({s.drift_mg_per_day})")
    check("...and therefore no expiry date",
          s.recalibrate_after_days is None, f"({s.recalibrate_after_days})")
    check("...and the record carries neither",
          s.to_record().get("expiry", {}).get("drift_mg_per_day") is None
          and s.to_record().get("expiry", {}).get("recalibrate_after_days") is None)
    check("the caveat is explicit, not a silent null",
          any("mg/day drift rate was NOT measured" in r for r in s.caveats),
          f"({[r[:60] for r in s.caveats]})")
    check("...and it says how short the span was and what was needed",
          any(f"{span_s/60:.0f} min, less than the 1 day" in r
              and "overnight" in r for r in s.caveats),
          f"(the reason -- {span_s/60:.0f} min -- and what would measure it)")
    check("...and refusing the expiry does not spoil the gain",
          s.accel_gain is not None and s.usable,
          f"(gain {s.accel_gain}, confidence {s.confidence}) -- the expiry "
          f"is a separate claim from the calibration")

    # the threshold itself: the same device, the same creep, one day apart.
    # Just under the floor refuses and just over it publishes -- so the gate
    # is the span, not the size of the answer.
    def creeping_over(days, seed):
        step = 0.00007 * days
        return (shift(rest_window(gain=0.9180, seconds=60.0, seed=seed), 0.0)
                + shift(shake_window(seconds=12.0, seed=seed + 1), 60.0)
                + shift(rest_window(gain=0.9180 - step, seconds=60.0,
                                    seed=seed + 2), days * DAY)
                + shift(shake_window(seconds=12.0, seed=seed + 3),
                        days * DAY + 60.0)
                + shift(rest_window(gain=0.9180 - 2 * step, seconds=60.0,
                                    seed=seed + 4), 2 * days * DAY))

    under, _ = run(creeping_over(0.45, 340))
    check("a span of 21 h is still under a day, and still refuses",
          under.drift_mg_per_day is None
          and under.recalibrate_after_days is None
          and any("was NOT measured" in r for r in under.caveats),
          f"(windows 0 to {0.45*DAY:.0f}s)")

    over, _ = run(creeping_over(0.55, 350))
    check("...and a span of 26 h crosses the floor and publishes",
          over.drift_mg_per_day is not None
          and abs(over.drift_mg_per_day) > 0.05,
          f"(windows 0 to {1.1*DAY:.0f}s -> "
          f"{over.drift_mg_per_day:.3f} mg/day)")
    check("...with no refusal once the span supports it",
          not any("mg/day drift rate" in r for r in over.refused),
          f"({over.refused})")

    # Fewer than three windows is a different absence: not "the span was too
    # short" -- here the two windows are FIVE DAYS apart, so the span is ample
    # -- but "too few points to fit a per-day rate". N25: and it is STATED, not
    # silent. The belief this case used to carry ("there was never a trend to
    # decline, so silence") is what N25 overturned: a two-window run is an
    # ordinary outcome (the shape run 5 of the A9 Pro landed on), and before
    # N25 it carried a bare omission of the expiry where a three-window run
    # carried a reason. The cause is named as the WINDOW COUNT precisely
    # because it is not the span -- a slope fitted to two points has no
    # residual to check, whatever the span.
    two, _ = run(concat(
        shift(rest_window(gain=TRUE_GAIN, seconds=60.0, seed=360), 0.0),
        shift(shake_window(seconds=12.0, seed=361), 60.0),
        shift(rest_window(gain=TRUE_GAIN, seconds=60.0, seed=362), 5 * DAY),
    ))
    check("two windows across five days publish no rate and raise no refusal",
          two.drift_mg_per_day is None
          and not any("mg/day" in r for r in two.refused),
          f"({two.rest_windows} windows -- one point is not a trend)")
    drift_caveats = [r for r in two.caveats if "mg/day drift rate" in r]
    check("...and the reason names the WINDOW count, not a span too short",
          len(drift_caveats) == 1
          and "only 2 rest windows" in drift_caveats[0]
          and "span" not in drift_caveats[0],
          f"({[r[:80] for r in drift_caveats]})")


def test_bias_signature():
    section("a scale error and a fixed bias are told apart -- at two attitudes")

    # Model A: a scale error. The offset is `gravity * (1/gain - 1)`, so it
    # ROTATES with the phone and |accel| is the same at every attitude.
    scale = concat(*[
        p for i, o in enumerate([(0.0, 0.0, 1.0), (0.0, 1.0, 0.0),
                                 (1.0, 0.0, 0.0)])
        for p in (rest_window(gain=TRUE_GAIN, seconds=60.0, seed=200 + i,
                              orientation=o),
                  shake_window(seconds=12.0, seed=220 + i))
    ])
    a, _ = run(scale)
    check("a scale error gives one gain at three attitudes",
          a.accel_gain_spread_frac is not None
          and a.accel_gain_spread_frac < 1e-4,
          f"(spread {a.accel_gain_spread_frac*100:.5f}%, "
          f"attitude spread {a.orientation_spread_deg:.0f} deg)")
    check("...and no bias signature is raised",
          not any("fixed bias" in r for r in a.refused),
          f"({[r[:50] for r in a.refused]})")

    # Model B: a fixed offset in the DEVICE frame -- the measured 89 mg, along
    # the device's own z. It does not rotate with the phone, so only its
    # projection onto gravity reaches |accel|, and that projection changes when
    # the phone is turned.
    bias = (0.0, 0.0, 0.873103)
    fixed = concat(*[
        p for i, o in enumerate([(0.0, 0.0, 1.0), (0.0, 1.0, 0.0),
                                 (1.0, 0.0, 0.0)])
        for p in (rest_window(gain=1.0, seconds=60.0, seed=240 + i,
                              orientation=o, bias_ms2=bias),
                  shake_window(seconds=12.0, seed=260 + i))
    ])
    b, _ = run(fixed)
    check("a fixed bias gives a DIFFERENT gain at each attitude",
          b.accel_gain_spread_frac is not None
          and b.accel_gain_spread_frac > 0.003,
          f"(spread {b.accel_gain_spread_frac*100:.3f}% across "
          f"{b.orientation_spread_deg:.0f} deg)")
    check("...and the protocol NAMES the signature",
          any("fixed bias" in r for r in b.refused),
          f"({[r[:60] for r in b.refused]})")
    check("...and says what to do about it",
          any("re-measure" in r for r in b.refused))
    check("...and refuses to call the gain a device constant",
          b.confidence in ("none", "low"),
          f"(confidence {b.confidence} -- not a device constant)")
    check("...while the scale-error case is NOT misdiagnosed the same way",
          not any("fixed bias" in r for r in a.refused))


def test_confidence_ladder():
    section("confidence rises with evidence, and only with evidence")

    one, _ = run(rest_window(gain=TRUE_GAIN, seconds=300.0, seed=21))
    check("one long window is only LOW confidence", one.confidence == "low",
          f"({one.confidence} -- a single window cannot show the gain is stable)")
    check("...but the gain is still measured", one.accel_gain is not None)
    check("...and it refuses the orientation claim it cannot support",
          any("orientation-independence" in r for r in one.caveats),
          f"({[r[:60] for r in one.caveats]})")


def test_code_lockstep():
    """The FOUR copies of the D6 routing table agree: calibrate.py's
    `_CODE_BY_PREFIX` (the reference), gen_golden.py's `_MAPPING`, the table
    in Calibration.kt's docstring, and the code literals the RUNNING Kotlin
    calibrator emits at its Refusal sites (Calibrator.kt, extracted
    read-only). Nothing else compares them, and nothing makes a drifted copy
    loud -- this test is that comparison. A failure names the divergent
    source; fix THAT source (the docstring row is documentation; the emitted
    literals and the code columns are behavior)."""
    section("the four code tables are in lockstep")

    import gen_golden

    ref = dict(C._CODE_BY_PREFIX)
    gen = dict(gen_golden._MAPPING)

    kt_path = os.path.join(_REPO_ROOT, "apps", "android", "app", "src",
                           "main", "java", "org", "vrem", "sensor",
                           "calibrate", "Calibration.kt")
    with open(kt_path, encoding="utf-8") as f:
        kt_text = f.read()
    kt_rows = re.findall(r'\*\s+"[^"]*"\s*->\s*([a-z0-9-]+)', kt_text)
    kt = set(kt_rows)

    check("the generator's table is verbatim the reference's",
          gen == ref,
          f"(gen_golden extra: {sorted(set(gen) - set(ref))}; "
          f"missing: {sorted(set(ref) - set(gen))})")
    check("the reference has seven codes, no aliasing",
          len(ref) == 7 and len(set(ref.values())) == 7,
          f"({len(ref)} prefixes, {len(set(ref.values()))} codes)")

    ref_codes = set(ref.values())
    gen_codes = set(gen.values())
    check("the generator's codes match the reference set",
          gen_codes == ref_codes,
          f"(extra: {sorted(gen_codes - ref_codes)}; "
          f"missing: {sorted(ref_codes - gen_codes)})")
    check("the Kotlin docstring's codes match the reference set",
          kt == ref_codes,
          f"(Calibration.kt extra: {sorted(kt - ref_codes)}; "
          f"missing: {sorted(ref_codes - kt)} -- "
          "add the missing row to Calibration.kt's docstring table; "
          "its routing code is behavior and is not touched here)")

    # Fourth source: the codes the RUNNING calibrator actually emits, read
    # from Calibrator.kt's Refusal sites. Read-only -- Space Bunny owns the
    # file; if this drifts from the reference, the port's routing moved and
    # the port moves (house rule), never the vectors and never the reference.
    cal_kt_path = os.path.join(_REPO_ROOT, "apps", "android", "app", "src",
                               "main", "java", "org", "vrem", "sensor",
                               "calibrate", "Calibrator.kt")
    with open(cal_kt_path, encoding="utf-8") as f:
        cal_kt_text = f.read()
    cal_kt = set(re.findall(r'Refusal\(\s*"([a-z0-9-]+)"', cal_kt_text))
    check("the running Kotlin calibrator's emitted codes match the reference set",
          cal_kt == ref_codes,
          f"(Calibrator.kt extra: {sorted(cal_kt - ref_codes)}; "
          f"missing: {sorted(ref_codes - cal_kt)})")
    check("the Kotlin docstring table covers every code its calibrator emits",
          cal_kt <= kt,
          f"(emitted but undocumented in Calibration.kt: {sorted(cal_kt - kt)})")


def test_cannot_tell():
    section("'I cannot tell' is a first-class answer, and a specific one")

    # a phone in a lift lobby: never still, so never measurable
    moving = concat(*[shake_window(seconds=20.0, seed=70 + i)
                      for i in range(5)])
    cal, c = run(moving)
    check("a phone that never rests returns cannot_tell", cal.cannot_tell)
    check("...with confidence none", cal.confidence == "none",
          f"({cal.confidence})")
    check("...and no gain, rather than a guess", cal.accel_gain is None,
          f"({cal.accel_gain})")
    check("...and it is not 'usable'", cal.usable is False)
    check("the refusal names the reason",
          any("never demonstrably still" in r for r in cal.refused),
          f"({cal.refused})")
    check("the refusal is not an exception -- the run completed normally",
          c.samples > 0, f"({c.samples:,} samples)")

    # still, but never for long enough
    fidgety = concat(*[
        p for i in range(8)
        for p in (rest_window(gain=TRUE_GAIN, seconds=5.0, seed=80 + i),
                  shake_window(seconds=5.0, seed=90 + i))
    ])
    short, sc = run(fidgety)
    check("8 x 5 s of stillness is not 30 s of stillness",
          short.cannot_tell and sc.windows_seen >= 8,
          f"({sc.windows_seen} periods, {short.rest_windows} qualifying)")
    check("the refusal counts the short windows it saw",
          any("shorter windows" in r for r in short.refused),
          f"({short.refused})")


def test_broken_sensor_is_refused():
    section("a broken sensor is refused, not reported")

    broken, _ = run(rest_window(gain=0.30, seconds=120.0, seed=41))
    check("a gain of 3.3x is outside the plausible range",
          not (GAIN_PLAUSIBLE[0] <= 0.30 <= GAIN_PLAUSIBLE[1]),
          f"(range {GAIN_PLAUSIBLE})")
    check("...so no gain is reported at all", broken.accel_gain is None,
          f"({broken.accel_gain})")
    check("...and the record carries no device object at all: absence, never null",
          "device" not in broken.to_record())
    check("...and the refusal says why",
          any("plausible range" in r for r in broken.refused),
          f"({broken.refused})")
    check("...and the device is not usable", broken.usable is False)

    # a sensor that wanders between windows is not a constant
    wandering = concat(
        rest_window(gain=0.90, seconds=60.0, seed=51),
        shake_window(seconds=12.0, seed=52),
        rest_window(gain=0.99, seconds=60.0, seed=53),
        shake_window(seconds=12.0, seed=54),
        rest_window(gain=1.08, seconds=60.0, seed=55),
    )
    w, _ = run(wandering)
    check("windows disagreeing by >1% are refused",
          any("varied by" in r for r in w.refused), f"({w.refused})")
    check("...and confidence collapses to none", w.confidence == "none",
          f"({w.confidence}, spread "
          f"{(w.accel_gain_spread_frac or 0)*100:.2f}%)")
    check("...and the device is not usable", w.usable is False)


def test_gyro_state():
    section("the gyro is a device property, and it has two states")

    quiet, _ = run(rest_window(gain=TRUE_GAIN, seconds=120.0, seed=61,
                               gyro_dps=0.2))
    check("a gyro that is quiet all the time reports 'quiet'",
          quiet.gyro_state == "quiet", f"({quiet.gyro_state})")
    check("...and the gyro floor is reported", quiet.gyro_floor_dps is not None,
          f"({quiet.gyro_floor_dps:.3f} dps)")

    loud, _ = run(rest_window(gain=TRUE_GAIN, seconds=120.0, seed=62,
                              gyro_dps=6.0))
    check("a gyro that is loud all the time reports 'loud'",
          loud.gyro_state == "loud", f"({loud.gyro_state})")

    # the real device: bimodal, and never cleanly in either state. The archive
    # measured 19% quiet, so the test uses a similar split.
    mixed = concat(
        rest_window(gain=TRUE_GAIN, seconds=30.0, seed=63, gyro_dps=0.2),
        rest_window(gain=TRUE_GAIN, seconds=90.0, seed=64, gyro_dps=6.0),
    )
    m, _ = run(mixed)
    check("a gyro in neither state cleanly reports 'unknown'",
          m.gyro_state == "unknown", f"({m.gyro_state})")
    check("...and refuses a gyro-based conclusion in words",
          any("quiet state" in r for r in m.caveats), f"({m.caveats})")
    check("...while still measuring the gain", m.accel_gain is not None,
          "a gyro ambiguity must not block the accelerometer")
    check("a bare majority of quiet is NOT enough to call a gyro quiet",
          m.gyro_state != "quiet",
          "51% quiet is a gyro that alternates, not a quiet gyro")


def test_drift_invalidation():
    section("the calibration knows when it has gone stale")

    cal, _ = run(rest_window(gain=TRUE_GAIN, seconds=120.0, seed=71))
    mean = cal.accel_magnitude_mean

    c = Calibrator(node_id="VREM-T")
    check("no alert when |accel| is unchanged",
          c.check(0.0, 0.0, 0.0, mean, calibrated_mean=mean) is None)

    # a ground motion does NOT invalidate the calibration: the phone is still
    # lying there and gravity is still 1 g. 400 mg is 0.4% of G0 -- under the
    # 1% drift threshold -- so an earthquake cannot trip this alarm.
    ev = math.sqrt(mean ** 2 + (0.400 / 1000 * G0) ** 2)
    check("a 400 mg earthquake does not trip the drift alarm",
          c.check(1.0, 0.0, 0.0, ev, calibrated_mean=mean) is None,
          f"(|accel| moved {(ev/mean-1)*100:.3f}%)")

    # but a 3% change in the sensor's own scale is exactly what it is for
    c2 = Calibrator(node_id="VREM-T")
    shifted = mean * 1.03
    r1 = c2.check(0.0, 0.0, 0.0, shifted, calibrated_mean=mean)
    r2 = c2.check(5.0, 0.0, 0.0, shifted, calibrated_mean=mean)
    r3 = c2.check(31.0, 0.0, 0.0, shifted, calibrated_mean=mean)
    check("a brief deviation does not alert", r1 is None and r2 is None,
          f"({r2})")
    check("a sustained deviation does alert",
          r3 is not None and "recalibrate" in r3, f"({r3})")
    r4 = c2.check(32.0, 0.0, 0.0, shifted, calibrated_mean=mean)
    check("...and it re-arms rather than repeating every sample",
          r4 is None, "one alert per window, not 20 per second")

    c3 = Calibrator(node_id="VREM-T")
    check("no alert is possible before a calibration exists",
          c3.check(0.0, 0.0, 0.0, mean, calibrated_mean=None) is None)


def test_record_shape():
    section("the record cannot be misread")

    cal, _ = run(rest_window(gain=TRUE_GAIN, seconds=120.0, seed=81),
                 node_id="VREM-T")
    rec = cal.to_record()
    dump = cal.to_diagnostic()

    check("device and site are separate objects",
          isinstance(rec.get("device"), dict) and isinstance(rec.get("site"), dict))
    check("the gain lives under device, not site",
          "accel_gain" in rec["device"] and "accel_gain" not in rec["site"])
    check("the noise floor lives under site, not device",
          "noise_floor_mg" in rec["site"] and "noise_floor_mg" not in rec["device"])
    check("the dump is honest about usability in single fields",
          dump.get("usable") is True and dump.get("cannot_tell") is False)
    check("the confidence travels with the number",
          rec.get("confidence") in ("low", "medium", "high"))

    blob = json.dumps(rec)
    keys = set()

    def _keys(obj):
        if isinstance(obj, dict):
            for k, v in obj.items():
                keys.add(k)
                _keys(v)
        elif isinstance(obj, list):
            for v in obj:
                _keys(v)

    _keys(rec)
    check("no magnitude key anywhere in the record", "magnitude" not in keys,
          f"({sorted(keys)})")
    check("|accel| is present in the operator dump, because it is a measurement",
          "accel_magnitude_mean" in set(dump["device"]))
    check("the record round-trips as JSON",
          json.loads(cal.to_json())["device"]["accel_gain"] == cal.accel_gain)
    check("the evidence says how it was measured",
          dump["evidence"].get("method") and dump["evidence"].get("band_hz"),
          f"({dump['evidence'].get('band_hz')} Hz)")
    check("the evidence carries the attitude spread, so a reader can see "
          "whether orientation-independence was earned",
          "orientation_spread_deg" in dump["evidence"],
          f"({dump['evidence'].get('orientation_spread_deg')} deg)")
    check("the orientation claim is stated as conditional, not as fact",
          "Demonstrated only when" in dump["evidence"].get("orientation_claim", ""),
          "the claim travels with the condition that earns it")
    check("the site floor is declared in-band, not broadband",
          "1-8 Hz" in dump["evidence"].get("site_floor_is", ""),
          "otherwise it would be silently compared against A1's 3.83 mg")
    # D6/acceptance discipline, MEASURED against the schema file itself:
    # acceptance prose has been wrong before (section 8, schema_gap()).
    schema_path = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                               "..", "..", "schemas", "node-frame.schema.json")
    with open(schema_path, encoding="utf-8") as _sf:
        _cr = json.load(_sf)["$defs"]["calibrationRecord"]
    _props = set(_cr["properties"])
    _got = set(rec)
    check("every record key is a schema property (measured, not asserted)",
          _got <= _props, f"(extra: {sorted(_got - _props)})")
    if cal.usable:
        check("a calibrated record carries every required key",
              set(_cr["required"]) <= _got,
              f"(missing: {sorted(set(_cr['required']) - _got)})")
        check("a calibrated record carries no refused key (D6)",
              "refused" not in _got)
        check("a calibrated record carries the attitude block",
              isinstance(rec.get("attitude"), dict)
              and len(rec["attitude"]["reference_g"]) == 3)
    check("device keys stay inside the schema's device vocabulary",
          set(rec.get("device", {})) <= set(_cr["properties"]["device"]["properties"]))
    check("nothing in the record asserts a network-level decision",
          "calibrated" not in keys,
          "that is a human act recorded in config/nodes.json, not a device claim")

    # -- N26: the windows that were dropped are visible ---------------------
    #
    # Measured across the corpus after this landed: never-rest keeps 0 of the
    # 14 windows it saw, drift-expiry keeps 4 of 5. Before the field existed
    # both reported only the retained count, so a run that was still twice and
    # a run whose stillness was fragmented by jitter looked identical.
    check("the evidence publishes the windows SEEN beside the ones kept",
          dump["evidence"].get("windows_seen") is not None
          and dump["evidence"].get("windows_seen") >= dump["evidence"].get("rest_windows", 0),
          f"(seen={dump['evidence'].get('windows_seen')}, "
          f"kept={dump['evidence'].get('rest_windows')})")
    check("a dropped window is data, not a refusal, so it is not a caveat code",
          not any(c.startswith("window") or c.startswith("dropped")
                  for c in cal.to_record().get("caveats", [])),
          "the routing table stays at seven codes; seen>retained is arithmetic")

    # -- N22: an object that measured nothing has NO record -----------------
    #
    # Measured: at zero observations this used to emit {status, measured_by,
    # confidence, refused} -- something that looks like a record and that the
    # schema REFUSES, missing the required measured_at_utc. Absence is the
    # encoding the schema already documents in `status`.
    zero = Calibrator(node_id="VREM-T").result()
    check("a calibrator that observed nothing has no measured_at",
          zero.measured_at is None)
    check("and therefore produces NO RECORD at all (N22)",
          zero.to_record() == {},
          f"(got {sorted(zero.to_record())})")
    check("the empty record satisfies none of the schema's required keys, so it "
          "can never be pasted into a registry as a record",
          not set(_cr["required"]) <= set({}),
          f"(required: {sorted(_cr['required'])}) -- full validation of this is "
          f"the gate suite's job, which has jsonschema")
    # The discriminator must be `is None`, never truthiness: the first
    # observation lands at 0.0, which is falsy and IS a measurement.
    one = Calibrator(node_id="VREM-T")
    one.observe(0.0, 0.0, 0.0, 9.80665, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0)
    first = one.result()
    check("a single observation at t=0 IS a measurement, not an absence",
          first.measured_at == 0.0 and first.to_record() != {},
          f"(measured_at={first.measured_at})")
    check("and that record carries a real timestamp",
          bool(first.to_record().get("measured_at_utc")))


def test_schema_gap():
    section("the schema gap is reported, not patched")

    gap = schema_gap()
    check("the gap is non-empty and specific", len(gap) >= 3,
          f"({len(gap)} items)")
    joined = " ".join(gap)
    check("it names the bare boolean", "boolean" in joined
          and "calibrated" in joined)
    check("it names the missing per-device gain", "accel_gain" in joined)
    check("it names the device/site conflation", "SITE" in joined)
    check("it names the missing refusal", "REFUSAL" in joined)

    # the module must not have written to schemas/ -- report, do not patch
    import inspect
    src = inspect.getsource(C)
    for pat in ("open(", ".write(", "json.dump(", "shutil", "os.remove",
                "os.rename", "sqlite3.connect"):
        check(f"the module contains no {pat!r}", pat not in src,
              "it reads a stream and returns a record; it persists nothing")
    check("it names schemas/ only to say the gap is reported, not patched",
          "schemas/" in src, "the finding is recorded in words, in schema_gap()")


def test_bounded_and_runtime_tier():
    section("bounded memory, and the runtime tier")

    # many more rest periods than WINDOW_MAX. 1200 periods = 600 still ones,
    # comfortably past the 512 the deque is allowed to hold.
    frames = toggle_periods(1200, seconds_each=2.0)
    cal, c = run(frames, min_rest_s=0.5)
    check("windows_seen counts every period",
          c.windows_seen > WINDOW_MAX, f"({c.windows_seen} > {WINDOW_MAX})")
    check("retained windows are bounded", len(c._windows) <= WINDOW_MAX,
          f"({len(c._windows)} <= {WINDOW_MAX})")
    check("the verdict is still produced after a long run",
          cal.accel_gain is not None or cal.cannot_tell,
          f"(confidence {cal.confidence})")

    check("numpy is not imported -- runtime tier is stdlib only",
          "numpy" not in sys.modules)
    check("...nor is scipy or obspy",
          "scipy" not in sys.modules and "obspy" not in sys.modules)
    check("the calibrator reuses the detector's filters rather than "
          "reimplementing them",
          isinstance(Calibrator()._hp[0], C.Biquad),
          "so calibration and detection cannot disagree about the band")


def test_real_data_if_present():
    section("real data (owned by A1; runs when present)")

    path = HERE / "data" / "quiet-20hz-10min.csv.gz"
    if not path.exists():
        print(f"  skip  {path.name} not present -- A1 owns node/noise/data")
        print("        regenerate with: python node/noise/make_dataset.py")
        check("real-data test is a documented no-op when the data is absent",
              True)
        return

    from detect import iter_csv
    cal, c = run(iter_csv(str(path)), node_id="VREM-S")
    check("10 min of real quiet archive data calibrates", cal.accel_gain is not None,
          f"(confidence {cal.confidence})")
    if cal.accel_gain is not None:
        # A1 derived 0.9168 and 0.9176 by two other routes
        check("the real device reproduces A1's independent gain",
              abs(cal.accel_gain - 0.9176) < 0.002,
              f"({cal.accel_gain:.5f} vs A1's 0.9168 / 0.9176)")
    check("the in-band floor is below A1's broadband floor",
          cal.site_floor_mg is not None and cal.site_floor_mg < 3.83,
          f"({cal.site_floor_mg:.2f} mg in-band vs 3.83 mg broadband)")


def main() -> int:
    print("=" * 74)
    print("VREM node — calibration protocol tests")
    print("=" * 74)
    test_gain_is_recovered()
    test_orientation_independence()
    test_one_attitude_is_not_enough()
    test_expiry()
    test_expiry_withholds_the_claim_but_never_deletes_the_measurement()
    test_expiry_refuses_a_span_it_cannot_support()
    test_bias_signature()
    test_confidence_ladder()
    test_code_lockstep()
    test_cannot_tell()
    test_broken_sensor_is_refused()
    test_gyro_state()
    test_drift_invalidation()
    test_record_shape()
    test_schema_gap()
    test_bounded_and_runtime_tier()
    test_real_data_if_present()
    print()
    print("=" * 74)
    print(f"{PASS} passed, {FAIL} failed")
    return 1 if FAIL else 0


if __name__ == "__main__":
    raise SystemExit(main())
