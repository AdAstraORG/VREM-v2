#!/usr/bin/env python3
"""Deterministic synthetic signals for the detection tests.

**Fixtures are generated, not stored.** A committed CSV hides how it was made;
a seeded generator *is* the provenance, and it makes the ground truth exact —
which matters here, because a detection test is worthless unless the answer is
known to the sample.

Stdlib only (runtime tier). Everything is seeded, so two runs agree bit for bit
and a failure is reproducible from the seed alone.

    python node/noise/fixtures/synthetic.py     # self-check

Two primitives, and one honest caveat about both:

  `band_limited_noise` — a sum of sinusoids spread across the passband. It is
  stationary and Gaussian-ish, which real building noise is not: the measured
  floor is bursty and bimodal (see `docs/noise-characterisation.md` §3). So the
  false-alarm rate on *synthetic* noise is a lower bound. The false-alarm rate
  that matters is the one measured on the real archive, and `test_detect.py`
  measures both and reports them separately.

  `wave_packet` — a decaying sinusoid. A real earthquake is broadband with a
  sharp P onset; this is one narrowband ring, which is *harder* to detect at
  the same peak amplitude because a band-pass only passes part of it. Again the
  conservative direction.
"""

from __future__ import annotations

import math
import random

G0 = 9.80665

#: The measured site floor, 3-axis vector, 0.5-10 Hz, in g. From
#: docs/noise-characterisation.md §5. The default amplitude for "a still phone".
SITE_FLOOR_G = 0.00383

#: The same floor in m/s^2. **Everything this module emits is in m/s^2**, which
#: is what `detect.Detector` expects and what the capture CSV schema uses.
#: An earlier revision emitted g and the detector divided by G0 anyway, which
#: made every amplitude 9.8x too small and every SNR threshold wrong by the
#: same factor. Units are in the argument names now, not just the docstring.
SITE_FLOOR_MS2 = SITE_FLOOR_G * G0


def band_limited_noise(n: int, fs: float, rms_ms2: float, seed: int = 0,
                       f_lo: float = 1.0, f_hi: float = 8.0,
                       components: int = 24) -> list[float]:
    """Zero-mean noise with a given RMS, band-limited to [f_lo, f_hi].

    Built from `components` sinusoids at deterministic pseudo-random
    frequencies with random phases, then scaled to hit `rms_ms2` exactly. Exact
    RMS matters: the tests express thresholds as multiples of the floor, so a
    generator that is 30% off would move the goalposts silently.
    """
    rnd = random.Random(seed)
    freqs = [f_lo + (f_hi - f_lo) * (i + rnd.random()) / components
             for i in range(components)]
    phases = [rnd.random() * 2.0 * math.pi for _ in range(components)]
    amps = [1.0 / math.sqrt(components)] * components
    out = []
    for i in range(n):
        t = i / fs
        out.append(sum(a * math.sin(2.0 * math.pi * f * t + p)
                       for a, f, p in zip(amps, freqs, phases)))
    # scale to the requested RMS
    mean = sum(out) / len(out)
    var = sum((v - mean) ** 2 for v in out) / len(out)
    rms = math.sqrt(var) if var > 0 else 1.0
    k = rms_ms2 / rms
    return [(v - mean) * k for v in out]


def wave_packet(n: int, fs: float, onset_s: float, peak_ms2: float,
                freq_hz: float = 3.0, decay_s: float = 3.0,
                rise_s: float = 0.2) -> list[float]:
    """A decaying sinusoid starting at `onset_s`, peaking at **exactly**
    `peak_ms2`.

    Normalised so the requested amplitude *is* the achieved amplitude. Without
    that, the rise envelope and the sine peak at different instants and the
    real peak lands ~33% low -- which would silently move every SNR threshold
    in the tests by a third.

    The rise is a raised-cosine over `rise_s` so the onset is not a step: a step
    has infinite bandwidth, and a detector that fires on the step is detecting
    the generator rather than the earthquake.
    """
    shape = [0.0] * n
    for i in range(n):
        u = i / fs - onset_s
        if u <= 0.0:
            continue
        rise = 1.0 if u >= rise_s else 0.5 * (1.0 - math.cos(math.pi * u / rise_s))
        shape[i] = rise * math.exp(-u / decay_s) * math.sin(
            2.0 * math.pi * freq_hz * u)
    m = max((abs(v) for v in shape), default=0.0)
    if m <= 0.0:
        return shape
    k = peak_ms2 / m
    return [v * k for v in shape]


def three_axis(n: int, fs: float, seed: int = 0,
               rms_ms2: float = SITE_FLOOR_MS2) -> list[tuple]:
    """A still phone: three independent noise axes, no motion.

    Yields `(t, ax, ay, az, lx, ly, lz, gx, gy, gz)` frames in the shape
    `detect.Detector.observe` takes.

    The static gain offset that a real phone reports is deliberately NOT added:
    it is a constant, and a constant is exactly what a detection test must not
    depend on. `with_offset=True` adds the measured 90 mg to prove the
    detector does not care -- see the test.
    """
    axes = [band_limited_noise(n, fs, rms_ms2 / math.sqrt(3.0), seed=seed + k)
            for k in range(3)]
    for i in range(n):
        yield (i / fs, 0.0, 0.0, 0.0,
               axes[0][i], axes[1][i], axes[2][i], 0.0, 0.0, 0.0)


def three_axis_with_offset(n: int, fs: float, seed: int = 0,
                           rms_ms2: float = SITE_FLOOR_MS2,
                           offset_g: float = 0.0898) -> list[tuple]:
    """As `three_axis`, but with the measured phantom offset on z.

    `offset_g = 0.0898` is the archive mean (+8.98 % accelerometer gain, see
    docs/noise-characterisation.md §1). This exists so a test can assert the
    detector is insensitive to it -- which is the whole reason the design uses a
    static high-pass instead of an adaptive baseline.
    """
    axes = [band_limited_noise(n, fs, rms_ms2 / math.sqrt(3.0), seed=seed + k)
            for k in range(3)]
    off = offset_g * G0
    for i in range(n):
        yield (i / fs, 0.0, 0.0, 0.0,
               axes[0][i], axes[1][i], axes[2][i] + off, 0.0, 0.0, 0.0)


def event_stream(n: int, fs: float, onset_s: float, peak_ms2: float,
                 seed: int = 0, rms_ms2: float = SITE_FLOOR_MS2,
                 freq_hz: float = 3.0, decay_s: float = 3.0,
                 axes_used=(0, 1, 2), offset_g: float = 0.0) -> list[tuple]:
    """A still phone with an earthquake superimposed at a known time."""
    noise = [band_limited_noise(n, fs, rms_ms2 / math.sqrt(3.0), seed=seed + k)
             for k in range(3)]
    wave = wave_packet(n, fs, onset_s, peak_ms2, freq_hz=freq_hz, decay_s=decay_s)
    for i in range(n):
        lin = [noise[k][i] for k in range(3)]
        for k in axes_used:
            lin[k] += wave[i]
        lin[2] += offset_g * G0
        yield (i / fs, 0.0, 0.0, 0.0, lin[0], lin[1], lin[2], 0.0, 0.0, 0.0)


def with_gaps(frames, gap_every_s: float, gap_len_s: float, fs: float):
    """Drop samples to simulate the archive's 87% coverage.

    Timestamps are preserved, so the stream keeps a real wall clock and the
    detector's time-based windows see the hole.
    """
    out = []
    t_next = gap_every_s
    for f in frames:
        if f[0] >= t_next:
            if f[0] < t_next + gap_len_s:
                continue
            t_next = f[0] + gap_every_s
        out.append(f)
    return out


def _self_check() -> int:
    fs = 20.0
    n = int(20 * 60)
    noise = band_limited_noise(n, fs, SITE_FLOOR_MS2, seed=1)
    rms = math.sqrt(sum(v * v for v in noise) / n)
    print(f"band_limited_noise: requested {SITE_FLOOR_MS2*1000:.4f} mm/s2, "
          f"got {rms*1000:.4f} mm/s2")
    assert abs(rms - SITE_FLOOR_MS2) < 1e-9, "RMS not exact"
    want = 0.05
    peak = max(abs(v) for v in wave_packet(n, fs, 10.0, want))
    print(f"wave_packet: peak {peak:.6f} for requested {want:.6f} m/s2")
    assert abs(peak - want) < 1e-6, "peak not exact"
    print("self-check OK")
    return 0


if __name__ == "__main__":
    raise SystemExit(_self_check())
