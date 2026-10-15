#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Generate golden vectors that pin the Kotlin calibration port to Python.

    python apps/android/golden/gen_golden.py          # from the repo root

Writes into apps/android/app/src/test/resources/golden/, three files per run and
one per scenario, none of them JSON -- the JVM unit tests must not depend on
org.json, which android.jar stubs out:

    index.properties                    scenarios=<name>,check_scenarios=<name>
    <name>.samples.csv                  t,ax,ay,az,lx,ly,lz,gx,gy,gz
    <name>.expected.properties          the verdict, key=value (empty = null)
    <name>.check.csv                    t,ax,ay,az,calibrated_mean
    <name>.check.expected.properties    fired,off_pct,held_s

The expected values ARE the reference implementation's
(`node/noise/calibrate.py`): for each deterministic scenario, the exact sample
sequence and the exact verdict it produces. The Kotlin test
(`GoldenParityTest.kt`) feeds the same samples to the port and asserts the same
verdict to within float tolerance.

The contract: if this generator's expected values and the Kotlin port ever
disagree, one of the two implementations has drifted — and the port's numbers
are the ones that must move, because the Python module is the one the archive's
published results (gain 0.918, floor 3.8 mg, expiry ~1.5 days) were measured
with. Regenerating the vectors to "fix" a failing test is a decision that
belongs in the test record, not a keystroke.

Stdlib only. The scenarios are deliberately placed AWAY from every threshold
boundary (spread 0.00 vs 0.001, 4 windows vs 5), so float-tolerance noise can
never flip a confidence rung and mask a real drift.
"""

import json
import math
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
sys.path.insert(0, os.path.join(ROOT, "node", "noise"))

from calibrate import Calibrator, DRIFT_ALERT_FRAC, DRIFT_ALERT_S  # noqa: E402

G0 = 9.80665
FS = 20.0
DT = 1.0 / FS

#: Rounding applied to every sample BEFORE it reaches either implementation,
#: so both sides consume byte-identical inputs.
ROUND = 6


class Lcg:
    """Deterministic noise. Any PRNG works — the samples are baked into the
    JSON, so both implementations see literally the same bytes."""

    def __init__(self, seed):
        self.x = seed & 0x7FFFFFFF

    def uniform(self):
        self.x = (self.x * 1103515245 + 12345) & 0x7FFFFFFF
        return self.x / 0x7FFFFFFF * 2.0 - 1.0


def unit(v):
    m = math.sqrt(sum(c * c for c in v))
    return [c / m for c in v]


def rot_axis(from_v, to_v, frac):
    """Point on the great circle between two attitudes (for smooth moves)."""
    dot = sum(a * b for a, b in zip(from_v, to_v))
    omega = math.acos(max(-1.0, min(1.0, dot)))
    if omega < 1e-9:
        return list(from_v)
    s0 = math.sin((1 - frac) * omega) / math.sin(omega)
    s1 = math.sin(frac * omega) / math.sin(omega)
    return [s0 * a + s1 * b for a, b in zip(from_v, to_v)]


class Scene:
    """One scenario under construction."""

    def __init__(self, name, seed):
        self.name = name
        self.rng = Lcg(seed)
        self.samples = []          # (t, ax, ay, az, lx, ly, lz, gx, gy, gz)
        self.t = 0.0

    def rest(self, seconds, g_dir, k=1.0, bias=None, gyro_dps=0.3,
             noise_mg=0.3, accel_noise_mg=0.0):
        """`seconds` of stillness at attitude `g_dir`.

        accel = k * G0 * g_dir (+ accel noise) + bias  — k is the scale error
        (k*G0 is what |accel| reads), bias is a FIXED-frame offset (the
        fixed-bias signature). linear = small zero-mean noise; gyro quiet.
        """
        n = int(seconds * FS)
        for _ in range(n):
            lin = [self.rng.uniform() * noise_mg * 1e-3 * G0 for _ in range(3)]
            acc = [k * G0 * g_dir[i] + lin[i] * 0.05 for i in range(3)]
            if accel_noise_mg:
                acc = [acc[i] + self.rng.uniform() * accel_noise_mg * 1e-3 * G0 for i in range(3)]
            if bias is not None:
                acc = [acc[i] + bias[i] for i in range(3)]
            g = gyro_dps / 57.29577951308232
            self.samples.append((self.t, acc, lin, [g, g * 0.5, -g * 0.25]))
            self.t += DT

    def burst(self, seconds=2.0, amp_g=0.05):
        """Motion that breaks the stillness gate: a decaying sine on linear."""
        n = int(seconds * FS)
        for i in range(n):
            a = amp_g * G0 * math.sin(2 * math.pi * 3.0 * i / FS) * math.exp(-i / FS)
            lin = [a * math.cos(i), a * math.sin(i * 0.7), a * 0.3]
            g_dir = [0.0, 0.0, 1.0]
            acc = [G0 * g_dir[j] + lin[j] for j in range(3)]
            self.samples.append((self.t, acc, lin, [0.0, 0.0, 0.0]))
            self.t += DT

    def jump(self, seconds):
        """Silence: no samples at all (the phone was moved / the day passed)."""
        self.t += seconds

    def gyro_alternating(self, seconds, quiet_dps=0.3, loud_dps=4.0, half=5.0):
        """Forced gyro bimodality while otherwise at rest."""
        n = int(seconds * FS)
        for i in range(n):
            dps = quiet_dps if int(self.t / half) % 2 == 0 else loud_dps
            g = dps / 57.29577951308232
            lin = [self.rng.uniform() * 0.3e-3 * G0 for _ in range(3)]
            acc = [0.918 * G0 * [0.0, 0.0, 1.0][j] + lin[j] * 0.05 for j in range(3)]
            self.samples.append((self.t, acc, lin, [g, g * 0.3, 0.0]))
            self.t += DT


#: Message prefix -> stable D6 code. Verbatim from `calibrate.py`'s
#: `_CODE_BY_PREFIX`, the reference side of that contract; keep the two in
#: lockstep, and with Calibration.kt's docstring. Two copies exist that no
#: code reads against each other, so this one drifting from the reference is
#: silent until a scenario lands on an unmapped message and raises below.
_MAPPING = [
    ("no rest window", "no-rest-window"),
    ("implied gain", "gain-implausible"),
    ("|accel| varied", "gain-unstable"),
    ("orientation-independence was NOT", "single-attitude"),
    ("the gain differs by", "fixed-bias-signature"),
    ("gyro spent", "gyro-indeterminate"),
    ("a mg/day drift rate was NOT measured", "drift-span-too-short"),
]


def _codes_of(messages):
    """The stable codes for `messages`, in order, or a loud failure.

    This is the only place a message becomes a code, and BOTH columns of the
    D6 split call it with their own list. That is what makes the split real.
    The first cut (bdce83d) split the KEYS but not the LOOKUP: it built a
    shim object whose `.refused` was empty and handed it to a function that
    reads only `.refused`, so `caveat_codes` was hard-wired to return [].
    Measured consequence -- gyro-bimodal really carries two caveats
    (`gyro-indeterminate`, `single-attitude`) and the vectors recorded none
    of them, while still printing `caveat_codes=`: the column was "always
    written" and always empty, which is how a dropped fact looks like a
    passing check.
    """
    codes = []
    for msg in messages:
        for prefix, code in _MAPPING:
            if msg.startswith(prefix) or prefix in msg:
                codes.append(code)
                break
        else:
            raise SystemExit("unmapped refusal/caveat message: %r" % msg[:60])
    return codes


def refusal_codes(py_cal):
    """The reference's `refused` column, and nothing else.

    D6: EXCLUSIVELY the refused column. Caveats map through the same table
    into `caveat_codes` (separate key, always written, empty when none). An
    earlier draft put the UNION here under a comment claiming the parity test
    asserted the split routing -- Space Bunny's audit showed that assertion
    vacuous: a union cannot catch a calibrated record carrying a refusal
    code, which is exactly the D6 violation the split exists to make visible.
    Refused column here; caveat column in caveat_codes; the consumer asserts
    them separately.
    """
    return _codes_of(py_cal.refused)


def caveat_codes(py_cal):
    """Codes for the reference's `caveats` alone (D6's scoping reasons).

    Empty list when there are none, never an absent key: the consumer asserts
    both columns, and an absent key would let a column that was never measured
    read as a column that passed -- the exact silence `bdce83d` shipped.
    """
    return _codes_of(py_cal.caveats)


def write_vector(scene_obj, name, samples, expected):
    """One scenario = two files, both parseable with the JDK alone (the JVM
    unit tests must not depend on org.json — android.jar stubs it out):

      <name>.samples.csv       header + one line per sample
      <name>.expected.properties   key=value, empty = null
    """
    dest = os.path.join(ROOT, "apps", "android", "app", "src", "test", "resources", "golden")
    os.makedirs(dest, exist_ok=True)
    with open(os.path.join(dest, name + ".samples.csv"), "w", encoding="utf-8") as f:
        f.write("t,ax,ay,az,lx,ly,lz,gx,gy,gz\n")
        for row in samples:
            f.write(",".join(repr(v) for v in row) + "\n")
    with open(os.path.join(dest, name + ".expected.properties"), "w", encoding="utf-8") as f:
        for k, v in expected.items():
            if isinstance(v, list):
                f.write("%s=%s\n" % (k, ",".join(str(x) for x in v)))
            else:
                f.write("%s=%s\n" % (k, "" if v is None else v))


def build(name, scene, cal=None):
    cal = cal or Calibrator("vrem-ve-golden", rate_hz=FS)
    rows = []
    for (t, acc, lin, gyro) in scene.samples:
        row = [round(v, ROUND) for v in [t] + list(acc) + list(lin) + list(gyro)]
        rows.append(row)
        cal.observe(row[0], row[1], row[2], row[3], row[4], row[5], row[6], row[7], row[8], row[9])
    c = cal.result()
    expected = {
        "accel_gain": c.accel_gain,
        "accel_magnitude_mean": c.accel_magnitude_mean,
        "accel_gain_spread_frac": c.accel_gain_spread_frac,
        "gyro_state": c.gyro_state,
        "gyro_floor_dps": c.gyro_floor_dps,
        "site_floor_mg": c.site_floor_mg,
        "drift_mg_per_day": c.drift_mg_per_day,
        "recalibrate_after_days": c.recalibrate_after_days,
        "orientation_spread_deg": c.orientation_spread_deg,
        "confidence": c.confidence,
        "rest_windows": c.rest_windows,
        # N26: seen beside kept, so the vectors can say whether a short run was
        # a short run or a fragmented one. Pinned by the parity test like any
        # other measured value.
        "windows_seen": c.windows_seen,
        "rest_seconds": round(c.rest_seconds, ROUND),
        "usable": "true" if c.usable else "false",
        "measured_at": round(c.measured_at, ROUND) if c.measured_at is not None else None,
        "refusal_codes": refusal_codes(c),
        "caveat_codes": caveat_codes(c),
        "status": "calibrated" if c.usable else "refused",
    }
    write_vector(scene, name, rows, expected)
    return {"name": name, "expected": expected}


# --- check(): the drift alarm ------------------------------------------------
#
# `check()` is the cheap half of the protocol and the half the background
# re-calibration leans on hardest: it is the alarm for "the device changed under
# us", and a re-fit that cannot notice is fitting a different device. So it
# gets vectors from its first commit, not after the retrofit.
#
# The traces run at 1 Hz -- the rate the daemon's decimator closes windows at,
# and the rate Phase 2 calls this at. The alarm's two constants are a fraction
# (1 %) and a duration (30 s); at 1 Hz every timing decision lands on an exact
# binary fraction, so the fire indices below are exact on both sides rather than
# resting on a tolerance wide enough to hide a rounding difference.
#
# The traces are placed AWAY from the 1 % bar (0.5 %, 2.5 %, 3 %, 5 % -- never
# 1.0 %), so float noise cannot flip a bar and turn a pass into a silence.

#: |accel| at rest on the archive phone: the gain 0.918 the published numbers
#: were measured with, expressed back as a magnitude.
CALIBRATED_MEAN = 0.918 * G0

#: The reference's own alarm sentence, as a shape. Parsed rather than
#: re-derived: if the reference rewords it, this raises instead of quietly
#: pinning numbers against a message that no longer says them.
_ALERT_RE = re.compile(
    r"\|accel\| has been ([0-9.]+)% from the calibrated ([0-9.]+) m/s\^2 for ([0-9.]+)s"
)


def check_trace(mag_fn, seconds=120):
    """A deterministic |accel| trace at 1 Hz. The magnitude rides z and x/y
    stay 0, so the 3-vector has exactly one reading."""
    return [(t, 0.0, 0.0, mag_fn(t)) for t in range(seconds)]


def build_check(name, rows, calibrated_mean):
    """One check() scenario: samples in, the reference's firings out.

    `calibrated_mean` None is written as an empty CSV field -- the same
    "empty = null" convention the expected-properties files use -- so the port
    and the reference read byte-identical inputs. As everywhere else in this
    generator, the expected values ARE the reference's output: if the port and
    this table disagree, the port moves.
    """
    rounded = [[round(t, ROUND), ax, ay, round(az, ROUND)] for (t, ax, ay, az) in rows]
    cal = Calibrator("vrem-ve-golden", rate_hz=FS)
    fire_t, off_pct, held_s, shown = [], [], [], None
    for (t, ax, ay, az) in rounded:
        reason = cal.check(t, ax, ay, az, calibrated_mean)
        if not reason:
            continue
        m = _ALERT_RE.search(reason)
        if not m:
            raise SystemExit("check() message shape changed: %r" % reason[:90])
        fire_t.append(t)
        off_pct.append(float(m.group(1)))
        held_s.append(float(m.group(3)))
        shown = m.group(2)
    dest = os.path.join(ROOT, "apps", "android", "app", "src", "test", "resources", "golden")
    with open(os.path.join(dest, name + ".check.csv"), "w", encoding="utf-8") as f:
        f.write("t,ax,ay,az,calibrated_mean\n")
        for row in rounded:
            tail = "" if calibrated_mean is None else ",%r" % calibrated_mean
            f.write(",".join(repr(v) for v in row) + tail + "\n")
    with open(os.path.join(dest, name + ".check.expected.properties"), "w", encoding="utf-8") as f:
        f.write("samples=%d\n" % len(rounded))
        f.write("fires=%d\n" % len(fire_t))
        f.write("fire_t=%s\n" % ",".join(repr(v) for v in fire_t))
        f.write("fire_off_pct=%s\n" % ",".join(repr(v) for v in off_pct))
        f.write("fire_held_s=%s\n" % ",".join(repr(v) for v in held_s))
        f.write("calibrated_shown=%s\n" % (shown or ""))
    return {"name": name, "fires": len(fire_t), "fire_t": fire_t}


def build_checks():
    """The check() scenarios.

    Each one exists to make a specific decision legible, so none of them is a
    variation of another:

      no-baseline     no calibrated mean is nothing to check against, so a 5%
                      drift that would otherwise be a screaming alarm is
                      silence -- and silence is not a verdict.
      steady          scatter inside the bar never accumulates into a hold.
      sustained       the hold, and the re-arm: three fires 30 s apart from one
                      uninterrupted deviation.
      reset           a deviation that falls back inside the bar RESETS the
                      hold. Its fires are at 65/95 s, not 40/70 s -- a port
                      that forgot the reset fires on the interrupted run's
                      clock and is caught by the index, not by a tolerance.
    """
    out = []
    out.append(build_check(
        "check-no-baseline",
        check_trace(lambda t: CALIBRATED_MEAN * (1.05 if t >= 20 else 1.0)),
        None))
    out.append(build_check(
        "check-steady",
        check_trace(lambda t: CALIBRATED_MEAN * (1.004 if t % 2 else 0.995)),
        CALIBRATED_MEAN))
    out.append(build_check(
        "check-sustained",
        check_trace(lambda t: CALIBRATED_MEAN * (1.025 if t >= 20 else 1.0)),
        CALIBRATED_MEAN))
    out.append(build_check(
        "check-reset",
        check_trace(lambda t: CALIBRATED_MEAN * (
            1.0 if t < 10 or 30 <= t < 35 else 1.03)),
        CALIBRATED_MEAN))
    return out


def main():
    out = []

    # 1. One attitude only: the honest low. The archive's own situation —
    #    gain measured, orientation-independence NOT earned, confidence capped.
    s = Scene("single-attitude-low", seed=1)
    s.rest(150.0, [0.0, 0.0, 1.0], k=0.918)
    out.append(build("single-attitude-low", s))

    # 2. Two-plus attitudes, pure scale error: the claim earned -> medium.
    up = [0.0, 0.0, 1.0]
    a2 = unit([math.sin(math.radians(55.0)), 0.0, math.cos(math.radians(55.0))])
    a3 = unit([0.0, math.sin(math.radians(60.0)), math.cos(math.radians(60.0))])
    s = Scene("two-attitude-medium", seed=2)
    s.rest(60.0, up, k=0.918)
    s.burst()
    s.rest(60.0, a2, k=0.918)
    s.burst()
    s.rest(60.0, a3, k=0.918)
    out.append(build("two-attitude-medium", s))

    # 3. Never demonstrably still: refusal, nothing said.
    s = Scene("never-rest", seed=3)
    for _ in range(12):
        s.rest(8.0, [0.0, 0.0, 1.0], k=0.918)
        s.burst(1.5)
    out.append(build("never-rest", s))

    # 4. Fixed bias: gain differs BETWEEN attitudes — the signature refusal.
    #    The bias must project differently enough to cross the 1% stability
    #    threshold: |bias| ~2% of G0 does that; 0.6% does not (measured — the
    #    first draft's smaller bias produced a clean pass and no signature).
    s = Scene("fixed-bias-signature", seed=4)
    bias = [0.35, 0.15, 0.0]  # fixed in the device frame, ~4% of G0
    s.rest(60.0, up, k=0.918, bias=bias)
    s.burst()
    s.rest(60.0, a2, k=0.918, bias=bias)
    s.burst()
    s.rest(60.0, a3, k=0.918, bias=bias)
    out.append(build("fixed-bias-signature", s))

    # 5. Drift across days: the measured expiry.
    s = Scene("drift-expiry", seed=5)
    for day in range(4):
        s.rest(60.0, [0.0, 0.0, 1.0], k=0.918 + 0.001 * day)
        s.burst()
        s.jump(86400.0 - 62.0)
    out.append(build("drift-expiry", s))

    # 5b. N27 -- a drift rate that IS fitted, and IS published, and is too small
    #     to support an expiry. `drift-expiry` above fits 1.0 mg/day, well over
    #     the 0.05 mg/day significance gate, so the corpus never touched the
    #     branch where the slope is measured and the expiry is withheld -- the
    #     one place the protocol could quietly DELETE a measurement to keep a
    #     derived claim tidy. The creep here is 0.00002/day, i.e. 0.02 mg/day:
    #     a real fitted number, twenty times under the gate.
    #     Same shape as drift-expiry (rest, burst to break stillness, jump), so
    #     the windows stay separate and the span clears one day.
    #     The rests carry NO noise here, deliberately. This vector exists to pin
    #     a THRESHOLD -- fitted slope versus the 0.05 mg/day gate -- and a noise
    #     draw decides which side of that threshold it lands on: measured, 4
    #     days at noise 0.3 fitted 0.172 mg/day, and 6 days at noise 0.05 still
    #     fitted 0.090, both from window scatter rather than the 0.02 mg/day
    #     creep being injected. A vector that could fall either side of the
    #     gate it exists to test is not a pin, it is a coin toss. So the
    #     injected creep is the only signal, and the arithmetic is exact.
    #     ...and the injected creep is halved again for MARGIN: at 180 s rests
    #     the first attempt fitted 0.0450 mg/day against a 0.05 gate -- correct
    #     but only 10% clear of the very threshold this vector exists to sit
    #     under, which would make it a coin toss rather than a pin. Halving the
    #     creep lands it near 0.035, comfortably on one side.
    s = Scene("drift-subthreshold", seed=8)
    for day in range(6):
        s.rest(180.0, [0.0, 0.0, 1.0], k=0.918 + 0.00001 * day, noise_mg=0.0)
        s.burst()
        s.jump(86400.0 - 182.0)
    out.append(build("drift-subthreshold", s))

    # 6. Gyro bimodality: the dead-band refusal, gain still measured.
    s = Scene("gyro-bimodal", seed=6)
    s.gyro_alternating(120.0)
    out.append(build("gyro-bimodal", s))

    # 7. Five attitudes, 300 s: the full high rung, nothing capped.
    attitudes = [up,
                 unit([math.sin(math.radians(35.0)), 0.0, math.cos(math.radians(35.0))]),
                 unit([0.0, math.sin(math.radians(70.0)), math.cos(math.radians(70.0))]),
                 unit([math.sin(math.radians(120.0)), math.sin(math.radians(40.0)), math.cos(math.radians(120.0))]),
                 unit([math.sin(math.radians(200.0)), 0.0, math.cos(math.radians(200.0))])]
    s = Scene("five-attitude-high", seed=7)
    for i, a in enumerate(attitudes):
        s.rest(60.0, a, k=0.918)
        if i < len(attitudes) - 1:
            s.burst()
    out.append(build("five-attitude-high", s))

    dest_dir = os.path.join(ROOT, "apps", "android", "app", "src", "test", "resources", "golden")
    checks = build_checks()
    names = [sc["name"] for sc in out]
    with open(os.path.join(dest_dir, "index.properties"), "w", encoding="utf-8") as f:
        f.write("scenarios=%s\n" % ",".join(names))
        f.write("check_scenarios=%s\n" % ",".join(sc["name"] for sc in checks))
    kb = sum(os.path.getsize(os.path.join(dest_dir, n + sfx))
             for n in names for sfx in (".samples.csv", ".expected.properties")) // 1024
    print("wrote %d scenarios (%d KB) to %s" % (len(out), kb, dest_dir))
    for sc in out:
        e = sc["expected"]
        print("  %-24s conf=%-6s windows=%d gain=%s floor=%.3f mg drift=%s codes=%s" % (
            sc["name"], e["confidence"], e["rest_windows"],
            ("%.5f" % e["accel_gain"]) if e["accel_gain"] else "None",
            e["site_floor_mg"] or 0.0,
            ("%.3f" % e["drift_mg_per_day"]) if e["drift_mg_per_day"] is not None else "None",
            e["refusal_codes"]))
    print("wrote %d check() scenarios (bar %.0f%% held %.0fs)" % (
        len(checks), DRIFT_ALERT_FRAC * 100, DRIFT_ALERT_S))
    for sc in checks:
        print("  %-20s fires=%d at t=%s" % (
            sc["name"], sc["fires"], ",".join("%.0f" % t for t in sc["fire_t"]) or "-"))


if __name__ == "__main__":
    main()
