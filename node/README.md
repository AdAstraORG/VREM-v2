# `node/` — the sensors

**Nothing in here needs `pip`.** That is the whole design constraint for this
directory, and it is not negotiable:

> A personal server should not need pip to serve a page.
> — `docs/phase1-decisions.md` D4

A node daemon runs on a student's laptop in Caracas with no install step, no
virtualenv, and no network access to a package index. Every module here is
**Python 3.9+ standard library only**. There is a test in
`test_slagg.py` §14 that fails the build if a third-party import appears in
`slagg/`, and `run_all.py` runs it.

```
node/
  shake_filter.py        phone accelerometer DC-offset correction   (the PGA)
  onsite_eew.py          Wu & Kanamori single-station EEW picker    (the only real EEW)
  slagg/                 FDSN SeedLink v3+v4 aggregator             (the waveforms)
  daemon.py              the node: device -> VREM-NET               (the real-time path)

  test_shake_filter.py   33 assertions — 6 scenarios + a re-parameterisation check
  test_onsite_eew.py     38 assertions — the legacy 16, plus what the port added
  test_slagg.py         134 assertions — offline, no network
  test_daemon.py         54 assertions — frame shape, WAL, uploader, end-to-end
  run_all.py             runs the suites, non-zero exit on failure
```

```sh
python node/run_all.py          # 393 assertions, ~10 s, no network
python node/shake_filter.py     # prints the measured window it is using
python node/onsite_eew.py       # synthetic self-demo, no network
python node/daemon.py --config node/daemon.json   # needs a config (see daemon.example.json)
python -m node.slagg --list     # the upstream catalog
```

---

## 1. `shake_filter.py` — what makes a phone a sensor

Android's `linear_acceleration` is **not** gravity-free. It is derived by
subtracting a low-pass estimate of gravity, and that estimate does not track
perfectly: a motionless phone on a desk reads a steady **+0.092 g on z**.

That matters because a magnitude-5 at 50 km produces about **0.08 g**. Any
threshold set below that fires continuously, and any peak recorded from an
un-corrected channel is meaningless. This is the difference between a phone
being a usable sensor and being a noise source that keeps the operator awake.

Four things carry the measurement — a trimmed-median baseline, a **freeze** so
a sustained event cannot drag the baseline toward itself, **envelope** gating
rather than instantaneous (the median of an oscillation is near zero), and a
**recovery guard** that can override the freeze to break the deadlock *"bad
baseline → phantom motion → frozen baseline → no adaptation."*

Every threshold is a measured value and the measurement is in the source
comment next to it. `test_shake_filter.py` is what makes the single number this
system reports trustworthy; it is not optional.

### The thresholds are not claimed to be universal

They are **tuned to one specific 20 Hz MEMS phone.** The port moved all of them
into constructor parameters — and, more importantly, **re-expressed the four
sample-count windows as durations** (`env_s`, `recover_window_s`, `release_s`,
`recover_s`) derived from `rate_hz`. At 20 Hz they reproduce the measured
legacy counts exactly (240 / 240 / 10 / 10), which the suite asserts; at 50 Hz
they keep their 12 s / 12 s / 0.5 s / 0.5 s durations instead of silently
becoming wrong windows. The g-valued gates are physical and carry across
hardware, but they were still chosen against this device's noise floor.

### One deliberate test change

Legacy scenario 1 connected to a real phone at a hardcoded LAN address
(`ws://192.168.100.13:8765`) and asserted over whatever it streamed for 25 s.
A test that needs a specific device on a specific subnet cannot be a gate. It
is reproduced against a synthetic stream carrying **the same measured 0.093 g
z-axis offset**, so the assertions are identical in strength and it runs
anywhere.

---

## 2. `onsite_eew.py` — the only genuine early warning in either estate

Everything else that renders as "EEW" in the legacy code — the server, the
alert banners, the catalogue replay — is **post-event**. It reads a catalogue
record after the earthquake and broadcasts the fact. The legacy `STATE.md`
says so bluntly: *"EEW is not early warning. Nothing in TS or Rust picks P,
solves for origin, or estimates magnitude."*

This file **picks P**:

```
high-pass 0.075 Hz  →  STA/LTA (1 s / 30 s, ratio 4.0, refractory 45 s)
                   →  3 s P window  →  integrate to velocity/displacement
                   →  Pd, τc, PGA, SNR  →  classify_threat
                   →  M ≈ 3.09·log10(τc) + 5.3
```

It runs on **real streamed ground motion only**. When the signal is quiet it
stays silent, and every output quantity is a measurement of samples that
actually arrived.

### `uncalibrated: True` is not a warning flag

`τc` is distance-independent, which is the only reason a *single* station can
say anything without knowing where the source is. But `M ≈ 3.09·log10(τc) +
5.3` is from the on-site EEW literature and its coefficients **are not
calibrated for Venezuela.** So every detection carries the flag
unconditionally.

**Do not give this a Mercalli conversion.** It cannot justify one. The legacy
estate is full of exactly that mistake — `magnitudeToIntensity = round(1.5M −
1.2)` is an invented linear model triplicated in three places
(`INGREDIENTS.md` §8.3). `test_onsite_eew.py` asserts that no detection
dictionary carries an intensity field at all, precisely so that one cannot be
wired in quietly.

### The stdout reconfiguration is load-bearing

The report prints `τc` and `π`. On Windows the default console codec is
**cp1252**, which cannot encode them, and the process dies partway through —
*after* printing most of a report, so it looks like it worked. The legacy suite
was never in CI; that is why nobody noticed. Python 3.14 on Windows is this
repo's environment, so every entry point re-encodes stdout rather than
trusting the caller's `PYTHONIOENCODING`.

---

## 3. `slagg/` — the waveform upstream

Nine stdlib-only modules: a from-scratch **FDSN SeedLink v3 *and* v4**
aggregator, with failover, 30 s ownership-based duplicate suppression,
per-station ring buffers, per-subscriber queues, FDSN v4 `*`/`?` anchored
matching, and an **independent verifier** written from `protocol.rst` rather
than from the server code.

### It runs *behind* VREM-NET, and that is enforced in code

slagg is *itself* a server. Left on a public interface it is a second,
competing backbone serving an audience nobody chose — the exact failure D1
exists to prevent. So:

```
upstreams            slagg                    VREM-NET              clients
─────────            ─────                    ────────              ───────
EarthScope    ─┐                            ┌──▶ one poller ──▶ SSE ─▶ web
GEOFON        ─┼──▶ 127.0.0.1:18000 ────────┤
shake-ve      ─┘     (loopback only)        └──▶ (the only subscriber)
```

**`--host` defaults to `127.0.0.1`.** Clients never connect to slagg; they talk
to VREM-NET. A non-loopback `--host` prints a warning.

### Size it as a verification tool, not a backbone

slagg was built to solve a **latency** problem — the claim that polling a
rolling window would beat the archive's ~1 h replication lag. Measurement has
since shown that latency problem does not solve itself
(`INGREDIENTS.md` §2.1; the probe is `tool/probe-r1818-latency.py`).

Its value now is **waveform access and station coverage for verification** —
~5,400 stations known, ~4,100 live, ~194 networks, including 10 Raspberry
Shake VE stations. Run it restricted (`--include-net`) and let VREM-NET own
everything time-critical.

### `sources.json` is not committed

`discover.py` writes it; it is 200 KB, a measurement of one machine at one
moment, and every hostname in it rots. Run the sweep. The finding that does
*not* rot is that the `VE` network is on **none** of the public SeedLink
servers — which is why this exists, and why the only live in-country waveforms
come from the `shake-ve` FDSN source.

### It had no tests. Now it has 134.

That was a real gap, not housekeeping. `packet.py` holds the two hardest byte
layouts in the estate — the 520-byte SeedLink 3 INFO frame (which ObsPy can
only read because the *document text is carried inside a valid miniSEED
record's data samples*) and the SeedLink 4 fixed header. Neither raises when you
get it wrong; a mis-sized INFO frame just produces a station list that parses
as garbage. `test_slagg.py` builds its own bytes and round-trips them, in both
directions, for both protocol generations, plus the two INFO layouts found in
the wild, plus `net.Conn` driven over a real `socketpair` to reproduce the
ASCII-handshake/binary-data interleaving hazard. **No network required.**

---

## 4. `daemon.py` — the node, at last

The first wave left a hole in this README: *"the node daemon — it is built
against docs/node-transport.md, which does not exist in this branch."* The
contract landed, and so did the client. `daemon.py` is the piece
`docs/node-transport.md` exists for: **nodes we control, pushing directly, are
the only real-time path in the system** — every public archive is dark or
~1 h behind (Step 0, `sensor-inventory.md`).

What it is, in one line: `capture.py`'s stdlib RFC6455 client → `ShakeFilter` +
`OnSitePicker` → 1 Hz peak-hold decimation → a local JSONL WAL → batched
`POST /ingest/node`. Extended, never restarted: every algorithm here is one the
suites above already test.

The decisions that matter, each enforced in code:

- **The peak is taken over the full-rate stream, before decimating.** A 0.4 g
  spike between two stored seconds still shows up. `samples` records how many
  full-rate frames each summary stands for, so "we decimated" is auditable.
- **No observations during the filter's 2 s warmup** — emitting `peak_g: 0`
  would assert "no shaking" where the truth is "not measuring yet". The
  partial second where warmup flips states its real (small) `samples` count.
- **The picker's magnitude rides the frame stamped `uncalibrated: true`,
  provenance `kind: model, model_ref: wu-kanamori-single-station@1,
  calibrated: false` — stated, not omitted** (provenance v2 / D5). The NET
  refuses a node that self-declares calibrated; only the registry can flip it.
- **The window claims what the data covers**, not when the daemon happened to
  reconnect — so a frame that aged during an outage reads as `backfill` by
  arithmetic, not by laundering the timestamps. A backfill never makes a
  silent node look alive.
- **The WAL is the recovery story.** Frames persist before the first POST,
  drain oldest-first, and leave only on a `200` or a `409 duplicate` (which
  is success-shaped: the NET already has it). A torn last line from a kill -9
  loses one frame and is logged, never hidden.
- **Every §8 refusal gets the action the contract names**: `live-frame-too-old`
  → resend the SAME `frame_id` as backfill; `429` → honour `Retry-After`;
  `revoked` → STOP (pause with a loud log, not exit — a restart loop would
  hammer a withdrawn registration); expired history → dropped and logged.
- **Consent is checked before the process starts.** `consent.granted: true` in
  the config or the daemon does not run — the frame schema's only accepted
  value, enforced a layer earlier than the NET's rejection.

Run it:

```sh
cp node/daemon.example.json node/daemon.json   # gitignored: carries the token
# fill in net_url, the device's ws:// host:port, the site, and consent
python node/daemon.py --config node/daemon.json
```

Until the node is registered in `config/nodes.json` (a human act), every frame
lands in `unregistered` quarantine — retained with full provenance, visible in
`/node/health`, never in the record store. That is the honest default, and it
is how to watch the daemon work before anyone vouches for it.

---

## What is deliberately *not* here

- **The alert channels.** `vrem_ingest/alert.py`'s six delivery adapters
  (Log, Desktop, Sound, Webhook, Email, ntfy) belong to VREM-NET, not to a
  node. `legacy-fit.md` §2.2: *a node may buffer and upload; it may not decide
  or fan out.*
- **`supervisor.py`, `httpd.py`, `usgs.py`** — direct duplicates of what
  VREM-NET does. Dropped per `legacy-fit.md` §2.2.
- **Anything derived from GlobalQuake** — `gq_client.py`, `gq_bridge.py`,
  `sources/globalquake.py`, `gq_extract/`. Its EULA forbids redistribution and
  it is a credibility problem for a public-safety project (`INGREDIENTS.md` §6).
- **`int_to_string`** — it returns CWA Japanese labels (5弱/6強/7級). This
  project is Mercalli. That is Taiwan residue.
- **`VREM/physics`.** The sidecar is self-contained; it does not import the
  app's ground-motion module, so it keeps working if the app is not deployed.

## Licence

AGPL-3.0, inherited. All three components come from projects carrying
byte-identical AGPL-3.0 licences (`INGREDIENTS.md` §1), so the port introduces
no licence conflict. Provenance is recorded at the top of every ported file.
