#!/usr/bin/env python3
"""VREM on-site earthquake early warning picker (single-station).

**Ported** from `D:\\dev\\VREM\\tools\\onsite_eew.py` (`AGPL-3.0`, byte-identical
licence). The algorithm is untouched; see "What changed in the port" at the
bottom.

---

## What this is, and what it is not

This is **the only genuine early-warning algorithm in either estate.** Every
other module that renders as "EEW" — the whole of the legacy server, the app's
alert banners, the "early warning" catalogue replay — is *post-event*. It
reads a catalogue record after an earthquake has already happened and
broadcast the fact. The legacy `STATE.md` says so bluntly:

> EEW is not early warning. Nothing in TS or Rust picks P, solves for origin,
> or estimates magnitude.

This file picks P. That is the difference and it is not a branding one.

Wu & Kanamori (2005, 2008) on-site EEW: a **single** live station can flag a
possible earthquake *before* any regional association exists — the P-Alert
"blind-zone" model. For Venezuela, with a handful of real-time stations rather
than Japan's 4,000+, that is the only EEW geometry that works at all: there is
no network to wait for.

**Everything here runs on REAL streamed ground motion only.** It never invents
a waveform or an event. When the signal is quiet it stays silent, and every
output quantity (`Pd`, `τc`, `PGA`, `SNR`) is a physical measurement of the
samples that actually arrived.

## Pipeline, per station (vertical channel, physical acceleration in m/s²)

    1. high-pass @ 0.075 Hz          remove tilt / long-period noise
    2. STA/LTA trigger on |acc|     STA 1 s, LTA 30 s, ratio >= 4.0,
                                    refractory 45 s
    3. collect the first 3 s of the P-wave
    4. integrate to velocity and displacement:
         Pd    = peak displacement over 3 s        (cm)
         τc    = 2π·sqrt(Σv² / Σa²)                (s, characteristic period)
         PGA   = peak |acc|                        (gal)
         SNR   = max|acc| / LTA
    5. classify threat from Pd, estimate magnitude from τc

## On `uncalibrated: True`

`τc` is **distance-independent**, which is what makes a single station able to
say anything at all without knowing where the source is. But the relation
`M ≈ 3.09·log10(τc) + 5.3` comes from the on-site EEW literature and its
coefficients **vary by region and are not calibrated for Venezuela.** No local
station network has been fitted against a magnitude scale here.

So every detection carries `uncalibrated: True`, unconditionally, in the output
dictionary. It is not a warning flag that a downstream consumer may clear once
it feels confident. It is a fact about the estimator.

**Do not give this a Mercalli conversion.** It cannot justify one, and the
legacy estate is full of exactly that mistake — `magnitudeToIntensity =
round(1.5M − 1.2)` is an invented linear model, triplicated in three places
(`INGREDIENTS.md` §8.3). One uncalibrated number honestly labelled beats one
invented conversion confidently labelled. If this number ever appears in an
intensity field, the conversion did not happen here and should not be
believed.

## What changed in the port

- **Prose.** Every tunable now carries the reason for its value, because the
  value alone is not enough to justify changing it. The numbers are unchanged.
- **The module gained a `report()` helper** so the console output is one
  function, and that function re-encodes stdout to UTF-8. See below.
- **Nothing else.** Same class, same names, same defaults, same output keys.

### The UTF-8 detail, which is not cosmetic

The report prints `τc` and `π`. On Windows the default console codec is
**cp1252**, which cannot encode them, and the process dies partway through
with `UnicodeEncodeError` — *after* printing a partial report that looks like
it worked. The legacy suite was never in CI, so this was never noticed.

Python 3.14 on Windows is the environment here, and this matters today. Every
entry point that prints re-encodes `stdout`/`stderr` rather than relying on
the caller's `PYTHONIOENCODING`.

## Stdlib only

Python 3.9+, `math` only. No ObsPy, no numpy. That is what makes it unit
-testable offline, and it is the constraint `docs/phase1-decisions.md` D4 puts
on every node daemon: *a personal server should not need pip to serve a page.*
"""

from __future__ import annotations

import math
import sys
from typing import Dict, List, Optional


# ---------------------------------------------------------------------------
# Tunables
# ---------------------------------------------------------------------------
#
# Every one of these is a judgement call with a reason. They are grouped as a
# dict (not keyword-only args) because that is what the legacy signature was
# and the calling convention should not change for cosmetics.

DEFAULTS: Dict[str, float] = dict(
    # Corner of a one-pole high-pass. Removes tilt and long-period drift before
    # the ratio detector ever sees them. 0.075 Hz is a ~13 s period: below the
    # longest surface-wave period we care about, above the DC wander that would
    # otherwise sit inside the LTA window forever.
    hp_hz=0.075,

    # Short-term average window. One second is long enough to hold a P onset
    # and short enough to catch it before the front has passed.
    sta_s=1.0,

    # Long-term average window. 30 s is the classic background estimate, and
    # the ratio it forms with STA is what the 4.0 threshold below assumes.
    lta_s=30.0,

    # STA/LTA to declare a P arrival. The classic value, and it is a
    # false-alarm-rate knob: lower it and this station starts reporting the
    # microtremor that any coastal city has constantly.
    trigger_ratio=4.0,

    # Absolute STA floor (m/s^2) — reject digital zero-noise. Without it a
    # station sitting on a hard floor reports STA = LTA = 0, the ratio is
    # 0/0, and depending on the guard order that is either "never triggers"
    # (a dead node, silently) or "always triggers". This makes it the first.
    min_sta=1e-6,

    # P-wave window used for Pd/τc. Three seconds is long enough for Pd to stop
    # growing and short enough that a large event's later, larger S-arrival
    # does not contaminate the estimate.
    evt_s=3.0,

    # Ignore re-triggers this long after a detection. 45 s covers the coda and
    # the aftershock sequence's first minutes; without it one earthquake
    # produces a burst of alerts.
    refractory_s=45.0,

    # Drop detections below this Pd as noise (cm). This is the last line of
    # defence, after the ratio has already said yes.
    min_pd_cm=0.01,

    # τc → magnitude (distance-independent, generic/uncalibrated). Form
    # M ≈ a·log10(τc) + b from the on-site EEW literature; coefficients vary by
    # region and are NOT calibrated for Venezuela. See the module docstring:
    # every detection is flagged `uncalibrated: True` because of these two.
    tau_a=3.09,
    tau_b=5.3,

    # Clamp on the reported estimate. These are reportability bounds, not
    # physics: below 2.0 the τc ratio is dominated by noise and above 7.5 the
    # relation is far outside anything it was fitted on.
    mag_min=2.0,
    mag_max=7.5,
)

# Pd bands, in cm. Pd ≥ ~1 cm ⇒ strong shaking possible nearby. Exposed as a
# module constant so a caller can show the band alongside the number.
THREAT_BANDS = (("leve", 0.0), ("moderado", 0.2), ("fuerte", 1.0))


def _reconfigure_stdio() -> None:
    """Force UTF-8 on stdout/stderr.

    The report below prints Greek letters (`τc`). On Windows the default
    console codec is cp1252, which cannot encode them, and the process dies
    partway through having already printed most of a report — so it looks like
    it worked. Reconfigure rather than trusting the caller's
    `PYTHONIOENCODING`, because nobody sets it and the failure is late.
    """
    for name in ("stdout", "stderr"):
        stream = getattr(sys, name, None)
        if stream is None or not hasattr(stream, "reconfigure"):
            continue
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except (ValueError, OSError):
            # A stream already detached or already UTF-8 is fine. Never fatal.
            pass


def _highpass_alpha(sr, hp_hz):
    """Single-pole high-pass coefficient: y[n] = α·(y[n-1] + x[n] − x[n-1])."""
    dt = 1.0 / sr
    rc = 1.0 / (2.0 * math.pi * hp_hz)
    return rc / (rc + dt)


def _detrend(a):
    """Remove a linear fit so double integration does not drift."""
    n = len(a)
    if n < 3:
        return [0.0] * n
    sx = (n - 1) * n / 2.0
    sxx = (n - 1) * n * (2 * n - 1) / 6.0
    sy = sum(a)
    sxy = sum(i * v for i, v in enumerate(a))
    denom = n * sxx - sx * sx
    if denom == 0:
        m = 0.0
    else:
        m = (n * sxy - sx * sy) / denom
    b = (sy - m * sx) / n
    return [v - (m * i + b) for i, v in enumerate(a)]


def _integrate(a, sr):
    """Cumulative trapezoid of a (m/s^2) → velocity-like array (m/s), detrended."""
    dt = 1.0 / sr
    v = [0.0] * len(a)
    acc = 0.0
    for i in range(len(a)):
        acc += a[i] * dt
        v[i] = acc
    return _detrend(v)


def classify_threat(pd_cm):
    """Approximate Pd bands (cm). Pd ≥ ~1 cm ⇒ strong shaking possible nearby."""
    if pd_cm >= 1.0:
        return "fuerte"
    if pd_cm >= 0.2:
        return "moderado"
    return "leve"


class OnSitePicker:
    """Streaming single-station P-wave trigger + Pd/τc/PGA estimator."""

    def __init__(self, key, sr=100.0, **kw):
        self.key = key
        self.sr = sr or 100.0
        self.p = dict(DEFAULTS)
        self.p.update(kw)

        self.sta = 0.0
        self.lta = 0.0
        self.n = 0
        self.hp_x = 0.0
        self.hp_y = 0.0
        self.hp_alpha = _highpass_alpha(self.sr, self.p["hp_hz"])
        self.hp_first = True

        self.triggered = False
        self.evt: List[float] = []          # high-passed accel of the current event
        self.evt_start_ms: Optional[float] = None
        self.refractory_until = 0.0

        self.last_detection = None   # dict once a detection finalises

    # -- streaming ----------------------------------------------------------

    def feed(self, acc_samples, sr, t_last_ms):
        """Ingest a chunk of physical acceleration samples (m/s^2)."""
        if sr and sr != self.sr:
            self.sr = sr
            self.hp_alpha = _highpass_alpha(self.sr, self.p["hp_hz"])
        sr = self.sr
        nsta = max(1.0, self.p["sta_s"] * sr)
        nlta = max(1.0, self.p["lta_s"] * sr)
        evt_n = max(10, int(self.p["evt_s"] * sr))
        evt_s_ms = self.p["evt_s"] * 1000.0
        t = (t_last_ms or 0.0) - (len(acc_samples) - 1) * 1000.0 / sr

        for x in acc_samples:
            x = float(x)
            # high-pass
            if self.hp_first:
                self.hp_x, self.hp_y, self.hp_first = x, 0.0, False
                hp = 0.0
            else:
                hp = self.hp_alpha * (self.hp_y + x - self.hp_x)
                self.hp_x, self.hp_y = x, hp

            cf = abs(hp)
            self.sta += (cf - self.sta) / nsta
            self.lta += (cf - self.lta) / nlta
            self.n += 1

            if self.triggered:
                self.evt.append(hp)
                if len(self.evt) >= evt_n and self.evt_start_ms is not None:
                    if t - self.evt_start_ms >= evt_s_ms * 0.95:
                        self._finalize()
                    # else keep collecting until the window is long enough
            else:
                # Every guard is ANDed, not ORed. `n >= nlta` keeps the LTA
                # honest before it has actually seen a full window;
                # `min_sta` rejects a floor-mounted zero; the ratio does the
                # actual detection.
                armed = (
                    self.n >= nlta
                    and t >= self.refractory_until
                    and self.lta > 0.0
                    and self.sta > self.p["min_sta"]
                    and self.sta / self.lta >= self.p["trigger_ratio"]
                )
                if armed:
                    self.triggered = True
                    self.evt = [hp]
                    self.evt_start_ms = t
            t += 1000.0 / sr

    # -- result -------------------------------------------------------------

    def poll(self):
        """Return a finalised detection exactly once (consume), else None."""
        d = self.last_detection
        self.last_detection = None
        return d

    def _finalize(self):
        a = self.evt
        self.evt = []
        self.triggered = False
        self.refractory_until = (self.evt_start_ms or 0.0) + \
            self.p["refractory_s"] * 1000.0
        n = len(a)
        if n < 10:
            self.last_detection = None
            return
        sr = self.sr
        dt = 1.0 / sr

        v = _integrate(a, sr)          # m/s
        d = _integrate(v, sr)          # m
        pd_cm = max(abs(x) for x in d) * 100.0

        sum_v2 = sum(x * x for x in v)
        sum_a2 = sum(x * x for x in a)
        tau_c = (2.0 * math.pi * math.sqrt(sum_v2 / sum_a2)) if sum_a2 > 1e-30 else None

        pga_gal = max(abs(x) for x in a) * 100.0
        noise = self.lta if self.lta > 1e-12 else 1e-12
        snr = max(abs(x) for x in a) / noise

        if pd_cm < self.p["min_pd_cm"]:
            # Sub-threshold: treat as noise, do not report. Silence is a valid
            # answer and this is the answer.
            self.last_detection = None
            return

        mag_est = None
        if tau_c and tau_c > 0:
            mag_est = self.p["tau_a"] * math.log10(tau_c) + self.p["tau_b"]
            mag_est = max(self.p["mag_min"], min(self.p["mag_max"], mag_est))

        self.last_detection = {
            "station": self.key,
            "sr": round(sr, 3),
            "pd_cm": round(pd_cm, 3),
            "tau_c_s": round(tau_c, 3) if tau_c else None,
            "pga_gal": round(pga_gal, 3),
            "snr": round(snr, 1),
            "snr_db": round(20.0 * math.log10(snr), 1) if snr > 0 else None,
            "threat": classify_threat(pd_cm),
            "mag_est": round(mag_est, 1) if mag_est else None,
            # Unconditional. See the module docstring: this is a property of the
            # estimator, not a hint a downstream consumer may resolve.
            "uncalibrated": True,
            "event_ms": int(self.evt_start_ms or 0),
        }

    def reset(self):
        """Clear state (e.g. after a reconnect)."""
        self.sta = self.lta = 0.0
        self.n = 0
        self.hp_first = True
        self.triggered = False
        self.evt = []
        self.evt_start_ms = None


# ---------------------------------------------------------------------------
# Console reporting
# ---------------------------------------------------------------------------


def report(detection: dict) -> None:
    """Print one detection. Re-encodes stdout to UTF-8 first — see above."""
    _reconfigure_stdio()
    if detection is None:
        print("sin deteccion / no detection")
        return
    print(f"estacion / station : {detection['station']}")
    print(f"Pd                 : {detection['pd_cm']} cm   "
          f"(umbral / bands: {' < '.join(str(b[1]) for b in THREAT_BANDS)} cm)")
    print(f"τc                 : {detection['tau_c_s']} s")
    print(f"PGA                : {detection['pga_gal']} gal")
    print(f"SNR                : {detection['snr']}  ({detection['snr_db']} dB)")
    print(f"amenaza / threat   : {detection['threat']}")
    print(f"M aproximada       : {detection['mag_est']}   "
          f"[NO CALIBRADA / UNCALIBRATED — τc relation is not fitted for Venezuela]")
    print(f"τc formula         : M ≈ a·log10(τc) + b,  "
          f"a={DEFAULTS['tau_a']}, b={DEFAULTS['tau_b']}")
    print()


def _self_demo() -> None:
    """Feed a synthetic burst through a picker and report. No network."""
    _reconfigure_stdio()
    p = OnSitePicker("DEMO.ZZ", sr=100.0)
    sr = p.sr
    noise = [1e-6 * ((i * 2654435761 % 1000) / 500.0 - 1.0) for i in range(3500)]
    burst = [0.1 * math.sin(2 * math.pi * 0.5 * (i / sr))
             * math.exp(-(i / sr) / 1.5) for i in range(300)]

    def push(samples, t0):
        t = t0
        chunk = 40
        for i in range(0, len(samples), chunk):
            blk = samples[i:i + chunk]
            t += len(blk) * 1000.0 / sr
            p.feed(blk, sr, t)

    push(noise, 0.0)
    push(burst, 35000.0)
    det = p.poll()
    print("VREM on-site EEW — synthetic self-demo (no network, no real data)")
    print("=" * 62)
    report(det)
    print("This is a synthetic burst. It is a demonstration that the pipeline "
          "runs, not a detection.")


__all__ = ["DEFAULTS", "THREAT_BANDS", "OnSitePicker", "classify_threat", "report"]


if __name__ == "__main__":
    _self_demo()
