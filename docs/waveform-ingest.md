# Waveform & sensor ingest — what each piece does, and what the numbers mean

**Scope.** This document explains the three sensor implementations in
[`../node/`](../node/) — the phone accelerometer filter, the single-station EEW
picker, and the SeedLink aggregator — and, critically, **what each number
actually is**, because three of them are easy to misread as something more
precise than they are.

Read this before trusting any of it. Read
[`phase1-decisions.md`](./phase1-decisions.md) **D4** first: it is the reason
all three are stdlib-only Python, and that is a hard constraint rather than a
preference.

**Nothing here needs `pip`.** Python 3.9+ standard library only.

---

## The one-sentence summary

| Piece | What it measures | Is it a backbone? |
|---|---|---|
| `shake_filter.py` | ground acceleration **in g**, from a phone | no — a per-node filter |
| `onsite_eew.py` | P-wave arrival + `Pd`/`τc`/`PGA` from **one** station | no — a sidecar |
| `slagg/` | miniSEED waveforms from ~4,100 stations | **no** — behind VREM-NET, loopback only |

The system reports a single number — "you had 0.31 g" — and this file exists so
that number is not mistaken for something it is not.

---

## 1. `shake_filter.py` — the `0.31 g` in the alert

### What the number is

Peak **horizontal-and-vertical** acceleration magnitude, in units of standard
gravity, after removing the phone's DC offset.

### Why there is a filter at all

Android's `linear_acceleration` is **not** gravity-free. It is the raw
accelerometer minus a low-pass estimate of gravity, and that estimate does not
track perfectly. A motionless phone lying on a desk reads a steady **+0.092 g
on z**.

That is larger than the **~0.08 g** a magnitude-5 at 50 km produces. So without
correction, every shaking threshold set below that value fires continuously and
every peak recorded is meaningless. This is the single reason the phone is a
*usable* sensor rather than a noise source.

### The four load-bearing mechanisms

1. **Trimmed-median baseline** (15 % trimmed each side) over a trailing window.
   Robust to the burst that poisoned a real deployment — a phone that emitted a
   3.5–5.0 g spike inside its warmup window produced a **permanent 0.73 g of
   "shaking"** while lying motionless on a desk.
2. **Freeze.** Once shaking is detected the baseline stops adapting. Without
   this a sustained event pulls the estimate toward its own value and reports
   itself as quieter the longer it lasts. Measured: a 0.25 g event reported as
   0.48 g.
3. **Envelope gating, not instantaneous.** The median of an oscillation sits
   near zero, so deciding on one sample lets the baseline track the waveform —
   a 10x under-report at every window size.
4. **Recovery guard**, which may override the freeze. It exists to break one
   specific deadlock: *bad baseline → phantom motion → frozen baseline → no
   adaptation.*

### What the thresholds are, honestly

**They are tuned to one specific 20 Hz MEMS phone.** They are not claimed to be
universal and the source says so. The port moved all of them to constructor
parameters and re-expressed the four sample-count windows as *durations*
derived from `rate_hz`, so they survive a sample-rate change; at 20 Hz they
reproduce the measured legacy counts exactly, which the test suite asserts.

### What it is not

It is **not** a seismometer, and it is not calibrated to anything. It has no
frequency response, no site correction, and no relationship to the app's
`PGA = 1.657·e^(1.533M)·r^-1.607` model beyond the fact that both are measured
in g. **A node phone's number and a modelled number for the same event will
not agree**, and that is expected: one is measured with an uncalibrated MEMS
part on a table, the other is a Wu et al. attenuation relation for a
continental-scale rupture. Report them separately, with provenance — never
average them.

---

## 2. `onsite_eew.py` — the only real early warning here

### What it is

Wu & Kanamori on-site EEW. A **single** station picks P and says something about
**magnitude**, before any regional association exists — the P-Alert
"blind-zone" model. For Venezuela, with a handful of real-time stations rather
than Japan's 4,000+, that is the only EEW geometry that works: there is no
network to wait for.

### What it is not

**It is the only module in either estate that picks a P-wave.** Everything else
that renders as "EEW" — the legacy server, the app's alert banners, the
catalogue replay — is *post-event*: it reads a catalogue record after the
earthquake and broadcasts the fact. The legacy `STATE.md` says so bluntly:

> EEW is not early warning. Nothing in TS or Rust picks P, solves for origin,
> or estimates magnitude.

That distinction is preserved in the naming. Layer 2 is the *authoritative
feed*, not "EEW", and this sidecar is the EEW.

### The output quantities

| Symbol | Meaning | Unit | Honest caveat |
|---|---|---|---|
| `Pd` | peak ground displacement over the 3 s P window | cm | single station, near-field |
| `τc` | characteristic period, `2π·√(Σv²/Σa²)` | s | **distance-independent** — that is the point |
| `PGA` | peak absolute acceleration | gal | 1 gal = 1 cm/s² |
| `SNR` | `max|a| / LTA` | ratio / dB | a detectability measure, not a quality score |
| `threat` | `leve` / `moderado` / `fuerte` from `Pd` | — | **Pd bands, not intensity** |
| `mag_est` | `3.09·log10(τc) + 5.3` | M | **`uncalibrated: True`** |

`threat` is a **displacement band**, not a Mercalli intensity. `fuerte` means
"≥ 1 cm of peak displacement at this station", which is a statement about one
sensor on one table — not about what the city felt.

### `uncalibrated: True`, and what it forbids

The τc→magnitude relation comes from the on-site EEW literature. Its
coefficients **vary by region and are not calibrated for Venezuela.** No local
station network has been fitted against a magnitude scale here.

So every detection carries `uncalibrated: True`, unconditionally. It is a fact
about the estimator, not a hint a downstream consumer may resolve once it feels
confident.

**Do not give it a Mercalli conversion.** It cannot justify one. The legacy
estate is full of exactly that mistake: `magnitudeToIntensity = round(1.5M −
1.2)` is an invented linear model, triplicated in three places
(`INGREDIENTS.md` §8.3). A node phone's `fuerte` and this sidecar's `fuerte`
are also different measurements and must never be collapsed into one field.

### The stdout detail that is not cosmetic

The report prints `τc` and `π`. On Windows the default console codec is
**cp1252**, which cannot encode them, so the process dies partway through —
*after* printing most of a report, so it looks like it worked. The legacy test
suite was never in CI; that is why nobody noticed. Python 3.14 on Windows is
this repo's environment, so every entry point re-encodes stdout rather than
trusting the caller's `PYTHONIOENCODING`.

---

## 3. `slagg/` — the waveform upstream

### What it is

Nine stdlib-only modules: a from-scratch **FDSN SeedLink v3 *and* v4**
aggregator with failover, 30 s ownership-based duplicate suppression,
per-station ring buffers, per-subscriber queues, and an **independent verifier**
written from `protocol.rst` rather than from the server code (so it is a real
cross-check rather than a tautology).

Live state at last measurement: **~5,400 stations known, ~4,100 live, ~194
networks**, including **10 Raspberry Shake VE stations** — among them
`AM.R1818`, the station 8.3 km from Caracas.

### Where it sits: behind VREM-NET, never in front

```
upstreams            slagg                    VREM-NET              clients
─────────            ─────                    ────────              ───────
EarthScope    ─┐                            ┌──▶ one poller ──▶ SSE ─▶ web
GEOFON        ─┼──▶ 127.0.0.1:18000 ────────┤                    ─▶ chat
ORFEUS ODC    ─┤     (loopback only)        └──▶ (the only subscriber)
shake-ve      ─┘
```

**`--host` defaults to `127.0.0.1`** and a non-loopback `--host` prints a
warning. slagg is *itself* a server; on a public interface it is a second,
competing backbone serving an audience nobody chose. Clients never connect to
it — that is what preserves D1's "one poller per upstream", and it keeps the
waveform path and the event path symmetrical.

### What the latency story actually is

slagg's `FdsnUpstream` polls a rolling window, so its latency is the **poll
interval**, not an archive's replication lag. That was the original point of it,
and it is still the reason it exists — but **the premise is not yet
established.**

[`sensor-inventory.md`](./sensor-inventory.md) measured AM.R1818's latency by
querying the public **FDSN archive** with a fixed window and concluded ~55–60
min. That probes a different endpoint than a rolling-window poller, so the
"one hour behind" figure may be an artefact of *how it was probed*.
[`legacy-fit.md`](./legacy-fit.md) §5.4 flags this as an architecture risk:
**if the tail turns out to be seconds, the file the whole detection strategy
rests on is wrong.** `tool/probe-r1818-latency.py` is that one-day probe and it
has not been run to conclusion.

Until it has: **do not treat slagg as a real-time backbone.**

### Sizing

Because the latency question is open, slagg is sized as a **verification and
reach tool**, not an alerting path:

- **value today:** waveform access, and station coverage for checking the
  physics against reality;
- **run it restricted** (`--include-net`) rather than pulling every one of the
  ~4,100 stations;
- **let VREM-NET own everything time-critical.** If slagg ever starts carrying
  alerts, something has gone wrong that this section should have prevented.

### The verification harness is the interesting part

slagg ships its own client-side verifier, written from the spec:

```sh
python -m node.slagg.verify --host 127.0.0.1 --port 18000 --seconds 20
python -m node.slagg.verify --control    # asserts a fake station yields nothing
```

`--control` subscribes to a station that cannot exist and asserts that nothing
arrives. That is the check that catches a server which ignores the selection
and streams everything — a failure mode that makes every byte count meaningless.
For a public-safety project, "prove you are only serving what you said you
would" is not a nicety.

### The framing it had to get right

The 520-byte SeedLink 3 INFO frame is the hardest byte layout in the estate,
and getting it wrong **does not raise** — it just produces a station list that
no client can read. The document text has to be carried *inside a valid
miniSEED record's data samples*, because libslink (and therefore ObsPy) parses
every SeedLink payload as miniSEED. Two incompatible layouts exist in the wild
— RingServer's and gempa's — and the reader has to tell them apart. Both
round-trips are asserted in `node/test_slagg.py`, which is new: **the legacy
package shipped with no tests at all.**

---

## Provenance — what each number's `source` should say

Per D3 and the transparency pillar, every value carries what measured it. For
the three pieces here:

| Value | `source` | `model` | Confidence |
|---|---|---|---|
| node phone `shaking_g` | the node id + `shake_filter.py` | none (measured) | uncalibrated MEMS; 20 Hz, ~0.008 g/sample resolution |
| sidecar `mag_est` | the station id + `onsite_eew.py` | `3.09·log10(τc)+5.3` | **`uncalibrated: true`** — not fitted for Venezuela |
| sidecar `threat` | the station id + `onsite_eew.py` | Pd bands (0.2 / 1.0 cm) | a displacement band, **not** an intensity |
| waveform coverage | `slagg` → upstream id | none (measured) | station list is as good as the last sweep |
| event magnitude | FUNVISIS / USGS | the authority's own | **never** overwritten by `mag_est` |

**A node may buffer and upload. It may not decide or fan out.** Once a phone's
shaking has been classified, that decision belongs to the NET.

---

## Not built yet, and why

The **node daemon** — RFC6455 WebSocket client, local WAL buffer, upload on
reconnect — is not in this branch. It is built against
`docs/node-transport.md` and `schemas/node-frame.schema.json`, which belong to
a different workstream, and **that contract does not exist yet.** Inventing a
transport shape here would be worse than shipping without it: the whole point
of the contract is that it is one agreed document, not three implementations
that each guessed.

When it lands, the shape is settled by `legacy-fit.md` §5.1:

- an RFC6455 client in ~95 lines of stdlib — the legacy `websockets` optional
  dependency is deliberately **not** taken, for the same reason everything here
  is stdlib-only;
- `ShakeFilter` → a **separate raw database** from the dashboard one (20 Hz raw
  is ~550 MB/day against ~8.6 MB/day downsampled);
- **WAL + batched ~2 s commits**, so a 20 Hz stream does not become an fsync
  loop;
- outage reconstruction from an append-only health log, so a gap is reported as
  a gap rather than as quiet;
- **backfill is tagged backfill.** Silent ≠ quiet. A node that reconnects and
  uploads two hours of buffered data must say so, or the NET cannot tell "no
  earthquakes" from "no power".

---

## Licence

AGPL-3.0, inherited. `shake_filter.py` comes from `vrem-monitor`, `onsite_eew.py`
from the legacy `VREM` tree, and `slagg/` from `gq-countdown-cn` — all
byte-identical AGPL-3.0 (`INGREDIENTS.md` §1), so the port introduces no
licence conflict. Provenance is recorded at the top of every ported file.

**Nothing derived from GlobalQuake was ported.** Its EULA forbids
redistribution, and shipping code derived from a proprietary
reverse-engineering effort is a credibility problem for a public-safety
project as much as a legal one (`INGREDIENTS.md` §6).
