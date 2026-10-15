#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Generate golden vectors that pin the Kotlin calibration port to Python.

    python apps/android/golden/gen_golden.py          # from the repo root

Emits apps/android/app/src/test/resources/golden/scenarios.json: for each
deterministic scenario, the exact sample sequence and the exact verdict the
reference implementation (`node/noise/calibrate.py`) produces on it. The Kotlin
test (`GoldenParityTest.kt`) feeds the same samples to the port and asserts the
same verdict to within float tolerance.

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
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
sys.path.insert(0, os.path.join(ROOT, "node", "noise"))

from calibrate import Calibrator  # noqa: E402  (path set above)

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


def refusal_codes(py_cal):
    """Map the Python refusal messages to the stable codes the Kotlin port
    emits. Keep this table in lockstep with Calibration.kt's docstring."""
    mapping = [
        ("no rest window", "no-rest-window"),
        ("implied gain", "gain-implausible"),
        ("|accel| varied", "gain-unstable"),
        ("orientation-independence was NOT", "single-attitude"),
        ("the gain differs by", "fixed-bias-signature"),
        ("gyro spent", "gyro-indeterminate"),
        ("a mg/day drift rate was NOT measured", "drift-span-too-short"),
    ]
    # D6: the reference splits its reasons - refusals and caveats. The vectors
    # carry the UNION (the Kotlin parity test asserts the split routing against
    # the D6 table) plus the caveat codes separately.
    codes = []
    for msg in list(py_cal.refused) + list(py_cal.caveats):
        for prefix, code in mapping:
            if msg.startswith(prefix) or prefix in msg:
                codes.append(code)
                break
        else:
            raise SystemExit("unmapped refusal message: %r" % msg[:60])
    return codes


def caveat_codes(py_cal):
    """Codes for the reference's caveat list alone (D6's scoping reasons)."""
    return refusal_codes(type("C", (), {"refused": [], "caveats": py_cal.caveats})())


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
        "rest_seconds": round(c.rest_seconds, ROUND),
        "usable": "true" if c.usable else "false",
        "measured_at": round(c.measured_at, ROUND) if c.measured_at is not None else None,
        "refusal_codes": refusal_codes(c),
        "caveat_codes": refusal_codes(type("C", (), {"refused": [], "caveats": c.caveats})()),
        "status": "calibrated" if c.usable else "refused",
    }
    write_vector(scene, name, rows, expected)
    return {"name": name, "expected": expected}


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
    names = [sc["name"] for sc in out]
    with open(os.path.join(dest_dir, "index.properties"), "w", encoding="utf-8") as f:
        f.write("scenarios=%s\n" % ",".join(names))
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


if __name__ == "__main__":
    main()
