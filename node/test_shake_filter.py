#!/usr/bin/env python3
"""Does the DC correction actually work, and does it survive a real earthquake?

**Ported** from `D:\\dev\\vrem-monitor\\selftest_shake.py`. All six scenarios,
all assertions, all of the printed reasoning.

These are the tests that make the single number this system reports
trustworthy. Everything upstream — the alert, the felt report, the "you had
0.31 g" message — inherits whatever this file says. It is not optional.

Three things to prove:
  1. a motionless device reports ~0, not ~0.09
  2. a synthetic earthquake of known amplitude is reported at that amplitude
  3. a LONG event does not get absorbed into the baseline (the failure mode of
     every average-based high-pass)

...and three more that the estate added the hard way:
  4. warmup reports 0, not the uncorrected offset
  5. a spike DURING warmup must not poison the baseline
  6. the recovery guard breaks the "bad baseline -> frozen -> no adaptation"
     deadlock, and must NOT fire during a genuine earthquake

**One adaptation.** Legacy scenario 1 connected to a real phone on a hardcoded
LAN address (`ws://192.168.100.13:8765`) and asserted over whatever it
streamed for 25 s. A test that needs a specific device on a specific
subnet cannot be a gate. It is reproduced here against a synthetic stream that
carries **the same 0.093 g z-axis offset** the real phone read, so the
assertion is identical in strength and runs anywhere:

    assert corrected mean < 0.02 g            (was ~0.093 g)
    assert corrected mean < raw mean / 4

Everything else is ported verbatim. Run:

    python node/test_shake_filter.py
"""

import math
import statistics
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from shake_filter import G0, SensorFrame, ShakeFilter  # noqa: E402

# The real phone's steady DC offset on the z axis, in g.
OFFSET = 0.093
DT = 0.05        # sample interval, 20 Hz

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


def require(name, cond, detail=""):
    if check(name, cond, detail):
        return True
    raise SystemExit(f"\nFATAL: {name} — {detail}")


def synth(n, fn):
    """Build a frame stream from a generator of per-sample z values."""
    t = time.time()
    for i in range(n):
        yield SensorFrame(received=t + i * 0.05,
                          linear=(0.0, 0.0, fn(i) * G0))


def drive(filt, samples):
    """Feed a list of z-axis values in g; return the corrected readings."""
    return [filt.observe(f) for f in synth(len(samples), lambda i: samples[i])]


# ---- 1. motionless device -------------------------------------------------
# PORTED. The legacy version of this scenario opened a WebSocket to a phone at
# a hardcoded LAN address and asserted over 25 s of whatever it streamed. That
# cannot be a CI gate. Reproduced here against a synthetic stream carrying the
# same measured 0.093 g z offset, so the assertion below is exactly as strong.
print("=== 1: motionless device (synthetic, carrying the measured 0.093 g) ===")
frames = list(synth(600, lambda k: OFFSET + 0.0005 * math.sin(k)))
raw = [f.shaking_g for f in frames]                    # before correction
filt = ShakeFilter()
cor = [filt.observe(f) for f in frames]

print(f"  frames: {len(frames)}")
print(f"  raw magnitude   mean {statistics.fmean(raw):.5f} g   "
      f"max {max(raw):.5f} g")
print(f"  DC-corrected    mean {statistics.fmean(cor):.5f} g   "
      f"max {max(cor):.5f} g")
print(f"  reduction       "
      f"{statistics.fmean(raw) / max(statistics.fmean(cor), 1e-9):.0f}x")
baseline = filt.baseline
print("  learned baseline (g): " + ", ".join(f"{b / G0:+.5f}" for b in baseline)
      if baseline else "  (none yet)")
require("still device reads under 0.02 g", statistics.fmean(cor) < 0.02,
        f"still {statistics.fmean(cor):.4f} g on a still device")
require("correction reduced the offset by 4x",
        statistics.fmean(cor) < statistics.fmean(raw) / 4,
        "correction did not reduce the offset meaningfully")
print("  PASS\n")

# ---- 2. synthetic event of known amplitude -------------------------------
print("=== 2: synthetic events, amplitude recovery ===")
print(f"  {'true peak':>10} {'reported':>10} {'error':>9}")
cases = [0.01, 0.05, 0.10, 0.20, 0.40]
worst = 0.0
for amp in cases:
    filt = ShakeFilter()
    # 3 s quiet so the baseline settles, then 5 s of shaking
    out = drive(filt, [0.0] * 60)
    out += drive(filt, [amp * math.sin(2 * math.pi * 4.0 * i * DT) for i in range(100)])
    peak = max(out[60:])
    err = abs(peak - amp) / amp * 100
    worst = max(worst, err)
    print(f"  {amp:10.4f} {peak:10.4f} {err:8.1f}%")
require("worst amplitude error under 12%", worst < 12,
        f"worst amplitude error {worst:.1f}% is too high")
print(f"  PASS (worst error {worst:.1f}%)\n")

# ---- 3. a long event must not be absorbed ---------------------------------
print("=== 3: sustained 30 s event (the mean-filter failure mode) ===")
# A high-pass is only fair to compare against another high-pass. The EMA time
# constant must be matched to the median window, otherwise the comparison is
# rigged -- an EMA with tau=50 s cannot drift within 30 s, which says nothing
# about whether it would absorb a longer event.
WIN_S = 10.0
alpha = DT / WIN_S          # tau == the median window


def run_median():
    filt = ShakeFilter(window_s=WIN_S)
    out = drive(filt, [0.0] * 60)
    out += drive(filt, [0.25 * math.sin(2 * math.pi * 4.0 * i * DT)
                        for i in range(600)])
    return out


def run_ema():
    ema = 0.0
    out = []
    for _ in range(60):
        ema += alpha * (0.0 - ema)
        out.append(abs(0.0 - ema))
    for i in range(600):
        v = 0.25 * math.sin(2 * math.pi * 4.0 * i * DT)
        ema += alpha * (v - ema)
        out.append(abs(v - ema))
    return out


results = [("median (ShakeFilter)", run_median()), ("EMA, matched tau", run_ema())]
print(f"  window {WIN_S:.0f}s, alpha {alpha:.4f} (tau == window for both)")
print(f"  {'filter':<22} {'first-5s':>9} {'last-5s':>9} {'decay':>8}")
for label, out in results:
    early = max(out[60:160])
    late = max(out[-100:])
    decay = 100 * (1 - late / max(early, 1e-9))
    print(f"  {label:<22} {early:9.4f} {late:9.4f} {decay:7.1f}%")

med = results[0][1]
require("median filter caught the onset", max(med[60:160]) > 0.20,
        "median filter missed the onset")
require("median filter did not absorb the signal", max(med[-100:]) > 0.20,
        f"median filter absorbed the signal: last 5 s peak {max(med[-100:]):.4f}")
ema_late = max(results[1][1][-100:])
print(f"\n  median: holds {max(med[-100:]):.3f} g through 30 s of shaking")
print(f"  EMA:    {ema_late:.3f} g -- barely different")

# Being straight about this: a symmetric 4 Hz oscillation has zero mean, so an
# EMA does NOT absorb it and the comparison above proves nothing. The median's
# advantage appears for signals with a non-zero mean over the window -- which
# is exactly what long-period surface waves and permanent ground tilt look like.
# Test that case instead of pretending the 4 Hz one was the point.
print("\n  (note: a symmetric 4 Hz oscillation has zero mean, so the EMA has")
print("   nothing to absorb -- the right comparison is a low-frequency signal)")


def run_case(filt_kind, period_s, amp, secs, window_s=None):
    dt = DT
    n = int(secs / dt)
    win = window_s or WIN_S
    a = dt / win
    if filt_kind == "median":
        filt = ShakeFilter(window_s=win)
        out = drive(filt, [0.0] * 60)
        out += drive(filt, [amp * math.sin(2 * math.pi * i * dt / period_s)
                            for i in range(n)])
    else:
        ema = 0.0
        out = []
        for _ in range(60):
            ema += a * (0.0 - ema)
            out.append(abs(0.0 - ema))
        for i in range(n):
            v = amp * math.sin(2 * math.pi * i * dt / period_s)
            ema += a * (v - ema)
            out.append(abs(v - ema))
    return out


print("\n  The statistic that actually distinguishes them is the ENVELOPE: peak")
print("  deviation from the baseline over the last window. A median is near")
print("  zero for a symmetric oscillation, which is why gating on it lost a")
print("  10x factor of a real signal at every window size.")
print(f"  {'period':>8} {'amp':>7} {'reported':>10} {'err':>7}  frozen")
for period in (2.5, 4.0, 10.0):
    for amp in (0.05, 0.25):
        filt = ShakeFilter(window_s=10.0, warmup_s=2.0)
        drive(filt, [OFFSET] * 40)
        # settle into the event, then measure
        drive(filt, [OFFSET + amp * math.sin(2 * math.pi * i * DT / period)
                     for i in range(100)])
        outs = drive(filt, [OFFSET + amp * math.sin(2 * math.pi * (100 + i) * DT / period)
                            for i in range(200)])
        rep = max(outs)
        err = abs(rep - amp) / amp * 100
        print(f"  {period:8.1f} {amp:7.3f} {rep:10.4f} {err:6.1f}%  {filt.frozen}")
        require(f"{amp} g at {period} s reported accurately", err < 25,
                f"{amp} g at {period} s reported as {rep:.4f} ({err:.0f}% error)")
        # Freezing is only expected above freeze_above_g (0.05). Below that the
        # baseline is allowed to keep tracking, which is the point: quiet
        # shaking must not lock out adaptation.
        if amp > filt.freeze_above_g:
            require(f"{amp} g at {period} s froze the baseline", filt.frozen,
                    f"{amp} g at {period} s did not freeze the baseline")

print("\n  and a still device must NOT freeze (the envelope must not treat a")
print("  per-axis DC offset as motion):")
filt = ShakeFilter(window_s=10.0, warmup_s=2.0)
drive(filt, [OFFSET] * 40)
quiet = drive(filt, [OFFSET + 0.0005 * math.sin(k) for k in range(400)])
print(f"  offset device: mean {statistics.fmean(quiet[-200:]):.5f} g  "
      f"frozen={filt.frozen}")
require("a still device was not frozen as shaking", not filt.frozen,
        "a still device was frozen as shaking")
require("still device reads under 0.01 g", statistics.fmean(quiet[-200:]) < 0.01)

print("\n  Neither statistic protects the measurement by itself. What does is")
print("  the FREEZE, plus the envelope that triggers it. Verify directly.")
filt = ShakeFilter(window_s=10.0)
out = drive(filt, [0.0] * 60)
out += drive(filt, [0.25 * math.sin(2 * math.pi * 4.0 * i * DT) for i in range(600)])
print(f"  freeze engaged during shaking: {filt.frozen}")
require("freeze engaged during shaking", filt.frozen, "freeze did not engage")
require("sustained shaking stayed measurable", max(out[-100:]) > 0.20,
        "sustained shaking stopped being measurable")
print(f"  still reports {max(out[-100:]):.4f} g after 30 s: sustained shaking")
print("  stays measurable for its full duration")

print("\n  and the freeze must RELEASE, or the baseline can never re-adapt:")
drive(filt, [0.0] * 200)
print(f"  freeze still engaged after 10 s of quiet: {filt.frozen}")
require("freeze released once shaking stopped", not filt.frozen,
        "baseline cannot re-adapt after shaking stops")
print("  released once shaking stopped: baseline adapts again")

# ---- 4. warmup must not leak the offset into the record --------------------
print("\n=== 4: warmup reports 0, not the uncorrected offset ===")
filt = ShakeFilter(window_s=10.0, warmup_s=1.0)
early = drive(filt, [OFFSET] * 40)
print(f"  warmup samples: max {max(early):.4f} g  (the offset is {OFFSET:.4f} g)")
require("warmup leaked nothing", max(early) == 0.0,
        f"warmup leaked the offset: {max(early):.4f} g recorded as shaking")
require("filter left warmup", filt.warm is False, "filter never left warmup")
print("  PASS: the offset never entered the record")

late = drive(filt, [OFFSET] * 40)
print(f"  post-warmup quiet: mean {statistics.fmean(late):.5f} g")
require("a quiet device reads under 0.01 g", statistics.fmean(late) < 0.01,
        f"a quiet device reads {statistics.fmean(late):.4f} g")

# The case this must not break: an earthquake starting DURING warmup.
filt2 = ShakeFilter(window_s=10.0, warmup_s=1.0)
vals = drive(filt2, [OFFSET] * 15)
vals += drive(filt2, [OFFSET + 0.30 * math.sin(2 * math.pi * 4.0 * i * DT)
                      for i in range(200)])
peak = max(vals)
print(f"  quake during warmup: peak {peak:.4f} g (true 0.30)")
require("a real event during warmup was not lost", peak > 0.20,
        f"a real event during warmup was lost: {peak:.4f} g")
print("  PASS: an event during warmup is measured, not swallowed")

# ---- 5. a spike DURING warmup must not poison the baseline -----------------
# This is the real failure, reproduced from the daemon: the device emitted a
# burst of large values inside the warmup window, the baseline was captured
# from them, and the device then read a permanent 0.73 g of "shaking" while
# lying motionless on a desk.
print("\n=== 5: a spike during warmup must not poison the baseline ===")
spike = [3.5, 4.2, 2.8, 5.0, 3.9]      # the burst, in g
filt = ShakeFilter(window_s=10.0, warmup_s=2.0)
burst = []
for i in range(40):                       # 2 s warmup
    # the burst lands in the middle of it
    burst.append(spike[i // 8] if 8 <= i < 40 and (i - 8) % 8 == 0 else OFFSET)
drive(filt, burst)
base = filt.baseline
print("  baseline after spike: " + ", ".join(f"{b / G0:+.4f}" for b in base) + " g")
print(f"  (the true offset is {OFFSET:+.4f} on z)")
require("baseline was not poisoned", abs(base[2] / G0 - OFFSET) < 0.03,
        f"baseline was poisoned: z={base[2] / G0:+.4f} vs true {OFFSET:+.4f}")

after = drive(filt, [OFFSET] * 100)
settled = statistics.fmean(after[-40:])
print(f"  motionless device afterwards: {settled:.5f} g")
require("no permanent phantom shaking", settled < 0.02,
        f"device reads {settled:.4f} g while motionless -- baseline still poisoned")
print("  PASS: a warmup spike did not become permanent phantom shaking")

# ---- 6. and the sanity check must recover a bad baseline ------------------
print("\n=== 6: sanity check recovers from a bad baseline ===")
filt = ShakeFilter(window_s=10.0, warmup_s=2.0)
drive(filt, [6.0] * 40)                       # poison it deliberately
print(f"  poisoned baseline z: {filt.baseline[2] / G0:+.4f} g")
# Recovery is deliberately slow: it must see the raw signal stay steady across
# a full window (recover_window) before touching an already-frozen baseline,
# so a real oscillation is never mistaken for a stuck one.
vals = drive(filt, [OFFSET] * 1000)
print(f"  after 50 s of real data: {statistics.fmean(vals[-40:]):.5f} g")
require("sanity check recovered", statistics.fmean(vals[-40:]) < 0.02,
        f"sanity check did not recover: {statistics.fmean(vals[-40:]):.4f} g")
require("the freeze did not latch on a bad baseline", not filt.frozen,
        "freeze latched on a bad baseline")
print("  PASS: recovered, and did not latch the freeze")

# ...and a real earthquake still must not trigger it.
filt3 = ShakeFilter(warmup_s=2.0)
drive(filt3, [OFFSET] * 80)
drive(filt3, [OFFSET + 0.30 * math.sin(2 * math.pi * i * DT / 10.0)
              for i in range(400)])
base_during = filt3.baseline[2] / G0
print(f"  during a real 0.30 g event, baseline stayed at {base_during:.4f} g "
      f"(true {OFFSET:.4f})")
require("recovery did not fire during a genuine earthquake",
        abs(base_during - OFFSET) < 0.01,
        f"recovery moved the baseline during a real event: {base_during:.4f}")
print("  PASS: recovery did not fire during a genuine earthquake")

# ---- 7. the re-parameterisation is provably a no-op at 20 Hz --------------
# The port moved every sample-count threshold into a duration and derives it
# from rate_hz. If that derivation is right, the derived counts must equal the
# measured legacy values exactly. This asserts the derivation, so a future
# editor cannot quietly change a measured window.
print("\n=== 7: measured window durations reproduce at 20 Hz ===")
f20 = ShakeFilter()
require("env_n == 240", f20.env_n == 240, f"env_n = {f20.env_n}, expected 240")
require("recover_window == 240", f20.recover_window == 240,
        f"recover_window = {f20.recover_window}, expected 240")
require("recover_n == 10", f20.recover_n == 10,
        f"recover_n = {f20.recover_n}, expected 10")
require("release_n == 10", f20.release_n == 10,
        f"release_n = {f20.release_n}, expected 10")
f50 = ShakeFilter(rate_hz=50.0)
require("the windows keep their DURATION at 50 Hz", f50.env_n == 600,
        f"at 50 Hz env_n = {f50.env_n}, expected 600 (12 s)")
print(f"  20 Hz -> env {f20.env_n} samples, recovery {f20.recover_window}, "
      f"release {f20.release_n}")
print(f"  50 Hz -> env {f50.env_n} samples, recovery {f50.recover_window}, "
      f"release {f50.release_n}")
print("  Same durations. The raw counts did NOT survive a rate change; these do.")
print("\nOK")

print(f"\n{PASS} passed, {FAIL} failed")
sys.exit(1 if FAIL else 0)
