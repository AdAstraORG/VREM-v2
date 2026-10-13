# `node/noise/fixtures` — generated, not stored

There are no data files here on purpose. A committed CSV hides how it was made;
a seeded generator *is* the provenance, and it makes the ground truth exact —
which matters, because a detection test is worthless unless the answer is known
to the sample.

```
python node/noise/fixtures/synthetic.py     # self-check: exact RMS and peak
```

Everything is seeded, so two runs agree bit for bit and a failure is
reproducible from the seed alone.

| function | what it makes |
|---|---|
| `band_limited_noise` | zero-mean noise at an **exact** RMS, band-limited to the passband |
| `wave_packet` | a decaying sinusoid peaking at an **exact** amplitude |
| `three_axis` | a still phone, three independent axes |
| `three_axis_with_offset` | the same, plus the measured 90 mg phantom offset |
| `event_stream` | a still phone with an earthquake at a known time |
| `with_gaps` | the archive's ~87 % coverage, timestamps preserved |

## Units

**Everything this module emits is m/s²**, which is what `detect.Detector`
expects and what the capture CSV schema uses. `SITE_FLOOR_G` is in g and
`SITE_FLOOR_MS2` is the same number in m/s²; the arguments are named `*_ms2` so
the mistake cannot be made silently.

It was made silently once: this module emitted g while the detector divided by
G0 anyway, so every amplitude was 9.8× too small and every SNR threshold in the
tests was wrong by the same factor. The argument names are the fix.

## What the synthetic signals are not

- **`band_limited_noise` is stationary.** The measured floor is bursty and
  bimodal (`docs/noise-characterisation.md` §3). So a false-alarm rate measured
  on synthetic noise is a **lower bound**; the number to trust is the one
  measured on the real archive.
- **`wave_packet` is narrowband.** A real earthquake has a sharp, broadband P
  onset. A single 3 Hz ring is *harder* to detect at the same peak amplitude,
  because a 1–8 Hz band-pass only passes part of it. Again the conservative
  direction — but conservative by an unquantified amount, which is not the same
  as correct.

Both caveats push the same way, and neither is a substitute for a real event.
See `docs/detection-design.md` §7.
