# Sensor & station inventory

Verified **2026-10-13** by querying FDSN web services directly. The rule this
file exists to enforce: **registered ≠ transmitting.** Every entry is marked by
whether data actually came back, because a catalogue listing is not evidence.

---

## Live and streaming

| Station | Where | Distance to Caracas | Sensors | Rate | Public latency |
|---|---|---|---|---|---|
| **AM.R1818** | Greater Caracas (10.4775, −66.8276, 850 m) | **~8.3 km** | vertical geophone (velocity) + 3-component MEMS accelerometer | 100 Hz | **~55–60 min** |
| **AM.R3E31** | Trinidad (10.5045, −61.3814) | ~550 km | citizen Raspberry Shake | 100 Hz | not measured |

### AM.R1818 — Raspberry Shake 4D

- **Live since 2026-09-19**, currently active, no end date.
- **Channels:** `EHZ` (velocity, vertical geophone, 4.5 Hz) and `ENE` / `ENN` /
  `ENZ` (acceleration, M/S\*\*2, 3-component MEMS). **Location code `00`** —
  querying with the blank location `--` returns 404 at every window and
  fakes a dead station.
- **Data verified:** 861,184 bytes for 14:00–15:00 UTC — a full hour at 100 Hz.
- **Latency measured: ~55–60 min.** At 15:55 UTC the freshest window available
  ended at 15:00 UTC.
- **Latency CONFIRMED by the tail probe (2026-10-13).** `tool/probe-r1818-latency.py`
  polls dataselect for rolling recent windows and logs what comes back
  (`../../probes/r1818-latency.csv`). Result: **0 bytes at every window ≤15 min
  old; ~72 kB present at ~50–55 min**, consistently across cycles. This was
  the open question of `INGREDIENTS.md` §2.1: an aggregator that polls the
  stream *tail* does **not** beat the wall — the latency is a property of the
  public archive's publication path, not an artefact of how we probed it. Only
  a different delivery path (the host's own stream) could change it.
  **Probe closed 2026-10-13** (T5, coordinator's call) after **63 cycles**
  (16:37–18:52 UTC) — every single one read the same, so the question is
  answered and further samples would not sharpen ~70 kB/50–55 min into
  anything more useful. The CSV stays in `../../probes/` as the record.
- **Not ours.** Hosted by a third party. We consume it **read-only** from the
  public FDSN service and make no claim about its continuity.
- **Verdict:** excellent for **verification, magnitude estimation, calibration
  and replay**. **Unusable for real-time alerting** — EEW needs seconds; this
  delivers roughly an hour.

The RS4D is the right sensor class for EEW (accelerometer for the near field,
geophone for weak motion — Raspberry Shake itself markets it "Full EEW
Compatible"). The problem is the *delivery path*, not the instrument.

### AM.R3E31

Trinidad, ~550 km from Caracas. Live, but too far to warn the Venezuelan
mainland.

---

## Registered but silent

Registered inside Venezuela's bounding box, but **zero bytes** returned for a
recent window:

```
R2BD1  R60C6  R9360  RA71B  RCC21  R9076  R8691
R8D3E  R7676  R20CF  R421B  R5D04  R9802  SA9FA
```

Historical / dead: `R6136` (2019), `R9BA4` (15 minutes in 2023), `R860B`.

About fourteen of these cluster around **Mérida and the Andes** (7.1–7.8 °N,
−73.4 to −72.6 °W) — the same region as IU.SDV. People there are clearly
interested in seismology, and their hardware is registered. It is simply not
publishing. That is a **dormant mesh**, and a dormant mesh is a far shorter path
to coverage than a greenfield one: someone only has to reconnect a device.

---

## Ours — real-time capable

| Asset | Where | Sensor | Notes |
|---|---|---|---|
| **Phone on the floor** | Caracas (local) | 3-axis MEMS accelerometer | Taped to the floor; transmits accelerometer data. **Low latency — currently our only real-time-capable sensor.** |

**Prior art, not novelty.** **MyShake** (UC Berkeley) established that phone
accelerometers can detect earthquakes — 93 % accuracy separating quakes from
human vibration (*Science Advances*, 2016) — and it now underpins California's
statewide EEW alerts. A phone on a floor is a validated sensor class, not a
hack.

---

## The lesson, restated

Every public archive checked — the VE network, the Raspberry Shake network, the
regional GSN station — is either **dark** or **about an hour behind**. Neither
is fixable with better software; both are properties of the delivery path.

**Real-time detection must come from sensors we control or can stream
directly.** That is the phone today and the community mesh tomorrow. The mesh is
not a Phase 2 nice-to-have — it is the only route to *real-time* capability.

---

## Next probes

- [x] Measure the low-latency question for **AM.R1818** — answered 2026-10-13:
      the public archive's tail is genuinely ~1 h behind (probe, above). A
      rolling poller does not help; only the host's own delivery path could.
      (R3E31's latency remains unmeasured and irrelevant at ~550 km.)
- [ ] Ask the R1818 host — politely, and with the same companion framing used
      with FUNVISIS — whether they would share a direct, low-latency stream.
      *Now evidence-backed: the public path is provably ~1 h behind.*
- [ ] Try to wake the dormant Mérida cluster: these are reachable people with
      working hardware.
- [ ] Promote the phone to a first-class sensor node (Phase 2).
