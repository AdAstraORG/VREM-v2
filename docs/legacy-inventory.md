# Legacy inventory — what we can link, and what it changes

**Analysis date:** 2026-10-13
**Estate scanned:** `D:\dev\{VREM, vrem-monitor, gq-countdown-cn, gq-countdown-cn-minimap-backup-20261011}`
**Current plan:** [`../ROADMAP.md`](../ROADMAP.md) · [`phase1-decisions.md`](./phase1-decisions.md)

This document answers one question: **from the four abandoned projects in `D:\dev`,
what can we link into the new `VREM/` build, where does it land, and what does it
change about the plan?**

The short answer is: **a great deal, and it is not all reference material.** The
old estate contains a working end-to-end VREM implementation, a SeedLink
aggregator that attacks the exact wall `docs/sensor-inventory.md` calls
unfixable, and three independent delivery paths for Phase 3. Most of it was
written to the same honesty standard the new docs insist on — provenance
discipline, measured-vs-modelled separation, documented limitations — so it is
close to drop-in.

---

## 1. The estate

| Project | Path | What it is | Scale | Licence |
|---|---|---|---|---|
| **VREM (legacy)** | `D:\dev\VREM` | The previous full app: React 19 + Vite + Tauri v2 + Rust + Node + Python monorepo, Venezuela-adapted | 13 commits, `1a9ce43`, HEAD 2026-10-10 | **AGPL-3.0** |
| **vrem-monitor** | `D:\dev\vrem-monitor` | Python sensor + catalogue ingest daemon, stdlib-only. Phone accelerometer + GlobalQuake + USGS | ~4,900 lines Python, 1.3 GB runtime data | AGPL-3.0 |
| **gq-countdown-cn** | `D:\dev\gq-countdown-cn` | Java `-javaagent` plugin for GlobalQuake + **a SeedLink v3+v4 aggregator (`slagg/`)** + a full DLNA/UPnP TV stack | 15 Java files, 9 Python modules | AGPL-3.0 (+ **GQ EULA**) |
| **minimap backup** | `D:\dev\gq-countdown-cn-minimap-backup-20261011` | 48-file snapshot of a **fully built, working TV minimap** that was deliberately reverted on 2026-10-11 | — | AGPL-3.0 |

> **Licence note (verified).** All three live projects and all five upstream
> forks carry **byte-identical AGPL-3.0** `LICENSE` files (35,184 B, same header).
> The legacy `VREM` relicensing worry is unfounded — there is no licence conflict
> between old and new code. **One exception**: anything derived from the
> closed-source GlobalQuake binary inherits *its* EULA, which forbids
> reverse-engineering and redistribution. See [§6 Quarantine](#6-quarantine--do-not-redistribute).

---

## 2. Headline: seven things that change the plan

### 2.1 `slagg/` attacks the "unfixable" latency wall — **re-verify this first**

`docs/sensor-inventory.md` states the load-bearing conclusion of the whole plan:

> Every public archive checked … is either **dark** or **about an hour behind**.
> **Neither is fixable with better software**; both are properties of the
> delivery path.

`D:\dev\gq-countdown-cn\slagg\` is a from-scratch **FDSN SeedLink v3 + v4
aggregator** (9 Python modules, stdlib-only) whose whole purpose was to get
Venezuelan coverage. Its key architectural choice is the important part:

- `slagg/upstream.py` has **two** upstream kinds. `SeedLinkUpstream` is a push
  client. **`FdsnUpstream` polls a rolling window** — it pulls the *tail* of the
  stream on its own interval, so **latency = the poll interval**, not the
  archive's replication lag.
- It currently registers `shake-ve` — Raspberry Shake Venezuela, **10 stations
  including `AM.R1818`** (the 8.3 km-from-Caracas station) — plus 6 SeedLink
  upstreams (EarthScope, GEOFON, ORFEUS, BGR, GeoNet NZ, Auspass) and an EIDA
  tier.
- `slagg/discover.py` swept 10 servers / 10,606 stations / 202 networks and
  recorded that the `VE` network is on **none** of the public SeedLink servers.
  That finding is why the aggregator exists at all.
- Live warm state: **~5,400 stations known, ~4,100 live, ~194 networks, ~2 MB/s,
  one connection.**

**Why this matters:** the ~55–60 min figure for AM.R1818 was measured by querying
the public **FDSN archive** with a fixed window. A rolling-window poller reads a
different endpoint and gets a different number. **The "one hour behind" wall may
be an artefact of how we probed it, not a property of the station.**

**Action:** a one-day probe that runs `slagg` against `shake-ve` and measures
actual end-to-end latency for `AM.R1818`. If the tail is seconds, then
`sensor-inventory.md`'s central claim is wrong and the roadmap's Phase 2
premise ("the phone is the only real-time-capable sensor") becomes far less
urgent. **Run this before Phase 1 work lands.**

### 2.2 The domain layer already implements decision D3, and is the best-tested code we own

D3 requires verifying against *mathematical predictions*: "predicted P/S arrival
times, the PGA attenuation relation, and the geometry of the network."

`D:\dev\VREM\packages\core\src\domain\` — **13 modules, ~1,950 lines of pure
TypeScript**, zero React, near-zero DOM, is exactly that, already done:

| Module | Lines | What it gives us |
|---|---|---|
| `shaking.ts` | 163 | **The single source of truth for ground motion.** Wu et al. `PGA = 1.657·e^(1.533M)·r^-1.607`, `shindo = 2·log10(PGA)+0.7`, with a Utsu PGV branch above I 4.5. This is the formula our own `ARCHITECTURE.md` already cites. |
| `countdown.ts` | 117 | **iasp91 travel-time interpolation** over a bundled 106-depth table, inverted by bisection (24 iters, 0–4000 km). |
| `eewCalculator.ts` | 91 | **P/S wavefront radii** interpolated from the depth×distance table. Physically validated — apparent Vp rises 4.9→7.9 km/s near-field→2000 km. |
| `alertEngine.ts` | **687** | **The alert decision layer — the piece TREM lacks and VREM added.** Pure: no DOM, no clock, no network. Ray-cast offshore test against a 92-vertex coastline, point-to-polyline over **221 GEM fault segments**, 4-condition tsunami gate, aftershock suppression. |
| `mmi.ts` | 218 | **Mercalli I–XII** translation + alert-tier classifier. Matches Venezuela's FUNVISIS convention, not Taiwan's shindo. |
| `drill.ts` | 263 | 5 Venezuela-realistic drill scenarios through the *real* engine, dry by construction, refuses to run during a live event. |
| `sismobot.ts` | 363 | Deterministic emergency assistant — pure function, no dependency, *"because the network may be down is the app's premise"*. |
| `regions.ts` / `region.ts` | 224 | Region-as-data registry. |
| `stations.ts`, `utils.ts`, `eewMath.ts`, `alertPolicy.ts` | 392 | Station accessors, cached reverse geocoder, haversine, Rust/JS bridge. |

Plus `apps/desktop/src-tauri/src/seismology.rs` — the **same physics in Rust**,
dependency-free, compiling under `rustc --test` in ~1 s.

**Quality evidence that should decide this for us:**
- Both languages are held to a **shared corpus** (`tests/fixtures/attenuation-corpus.tsv`), deliberately seeded with antipodal pairs, two cases inside `[4.5, 4.6)` of the branch switch, and zero/negative-magnitude degenerates.
- **10 seeded mutations killed** — this is a real mutation-testing gate, not a coverage number.
- **76 test cases** on the alert engine alone.
- The Wu model was consolidated from **three drifted copies** into one file.

### 2.3 `server/astra-api/server.cjs` already answers O1 and O2

O2 asks for "per-source staleness tracking, degraded-mode behaviour, and a
source registry where adding a source is data, not code."

`server/astra-api/server.cjs` is **1,347 lines, zero npm dependencies**
(`node:http` only — no Express, no SSE library). It carries:

- **The provenance discipline** — every intensity value carries `measured` / `source` / `model` / `age_ms`, and **aggregates are built from measured stations only**. It was explicitly *fixed* to stop `max()`-ing modelled PGA into the measured field. This is precisely the anti-pattern that separates honest EEW from invented numbers.
- `computeHealth()` — green/yellow/red from real heartbeats against `REALTIME_TTL_MS = 30 s`.
- `computeLatency()` — decomposes daemon→server transit, server hold, and sample age. Directly the per-source freshness threshold O1 asks for.
- **Cross-author dedup** — ±0.2° / ±0.3 M / ±10 min against any non-GQ event, so the same quake doesn't phone-alert twice. Plus a **freshness guard** (`GQ_MAX_AGE_MS`, 15 min) so a restart doesn't re-alert stale quakes.
- `maybeAssociateOnsite()` — PLUM-lite multi-station promotion: ≥2 stations within 40 s **and** at least one `moderado`/`fuerte` (false-alarm guard), centroid location, max τc magnitude flagged `uncalibrated: true`, 90 s cooldown.
- `refreshTsunami()` — NOAA PTWC/PHEB/PAAQ CAP Atom feeds. The **authoritative** tsunami path (the community layer defers here — the companion posture).
- Full SSE fan-out on 5 routes, JSON on 14, ingest POST on 7.

`server/astra-api/ntfy.cjs` (236 lines) is the **cleanest reusable adapter in the
estate**: pure, dependency-free, no I/O, with a real decision function — one
push per quake, status-2 cancels only if we actually alerted, status-3 expiry
never surfaces, weak releases notified once and strong releases held back so the
single alert *is* the notification.

### 2.4 Phase 3 already has three independent delivery paths

ROADMAP Phase 3 exit: *"an alert reaches a phone over two independent paths, and
a felt report flows back."* We have more than that:

1. **ntfy** — `ntfy.cjs`, tested, dependency-free.
2. **Six-channel Python alert engine** — `vrem_ingest/alert.py`: Log, Desktop, Sound, Webhook, Email, **Ntfy** (severity→priority 5/4/3, Latin-1-safe headers — a real-world detail most implementations get wrong). Includes a **handling-rejection gate at 0.8 °/s gyro**: a phone being carried rotates, a building does not.
3. **A complete DLNA/UPnP MediaRenderer stack in zero-dependency Java** — `gq-countdown-cn/src/java/tv/`: WoL magic packets, SSDP discovery, SOAP `AVTransport`/`RenderingControl`, `WarningServer` serving 1280×720 PNGs. This wakes a television and puts a warning on it. It also contains **four already-fixed hard-won bugs**: `Connection` as a restricted header, Play-while-transitioning HTTP 500, HEAD-with-body-length, and the UPnP service-type version suffix.

### 2.5 Three documented departures from the spec it was built from — do not re-learn these

The legacy `STATE.md` records corrections to the original design brief. A naive
rebuild would repeat all three:

1. **The countdown is not `t = (distancia − radio_onda_P)/3.5`.** That formula is dimensionally invalid and assumes flat velocity. The implementation interpolates the bundled **iasp91** table and inverts it by bisection.
2. **The tsunami screen additionally requires an offshore epicentre** — ray-cast against a 92-vertex Venezuelan coastline. Without it, the 1967 Caracas M6.5 (shallow, fault 4 km away) would have told the Andes to evacuate.
3. **The screen never produces an arrival time and never says "evacuate."** `officialEtaMs` is typed to only ever be `null`; the evacuation line comes from the real NOAA PTWC feed. *Companion, not competitor.*

### 2.6 `tools/onsite_eew.py` is the only genuine early-warning algorithm we have ever written

**Pure Python, no dependencies, 16 passing assertions.** Wu & Kanamori single-station
picker: high-pass 0.075 Hz → STA/LTA (1 s/30 s, ratio 4.0, refractory 45 s) → 3 s
P window → integrate to velocity/displacement → `Pd`, `τc`, `PGA`, `SNR` →
`classify_threat` (`leve`/`moderado`/`fuerte`) → `M ≈ 3.09·log10(τc) + 5.3`,
**explicitly flagged `uncalibrated: True`**.

Everything else called "EEW" in the legacy code is post-event catalogue replay.
The legacy `STATE.md` says so bluntly: *"EEW is not early warning. Nothing in TS
or Rust picks P, solves for origin, or estimates magnitude."*

### 2.7 One open legacy bug is now unblocked — and the fix already exists

Legacy `STATE.md` item 7: **"Local sensor (VREM-S) does not reach the server"** —
the Android app streams to the browser canvas only, so it can never drive a push.
That was written off as a gap.

It isn't. `vrem_ingest/` is a complete stdlib-only Python daemon that consumes
exactly that WebSocket stream (`sources/device.py`, with a 95-line RFC6455
fallback if `websockets` is absent), stores it in SQLite (WAL), and drives the
six-channel alert engine. **Wiring VREM-S → `vrem_ingest` → ntfy closes the
phone-to-push path with code we already own.** Given the phone is currently our
only real-time-capable sensor, this is the highest-leverage wiring in the estate.

---

## 3. Linkage map — old ingredient → VREM layer → roadmap phase

Layer numbers are from [`../ARCHITECTURE.md`](../ARCHITECTURE.md).

| Old ingredient | Path | Layer | Phase | Closes / unblocks |
|---|---|---|---|---|
| `domain/` — 13 modules, ~1,950 lines | `D:\dev\VREM\packages\core\src\domain\` | App core | **1** | **D3** (verification) + Phase 1 exit |
| `seismology.rs` | `D:\dev\VREM\apps\desktop\src-tauri\src\` | App core | 1 | Same physics, batch/map-fill form |
| `attenuation-corpus.tsv` + golden | `D:\dev\VREM\packages\core\tests\fixtures\` | App core | 1 | Cross-language contract — take with the physics |
| `server.cjs` provenance + health + latency | `D:\dev\VREM\server\astra-api\` | **VREM-NET spine** | **1** | **O1** (source descriptor) + **O2** (health/resilience) |
| `ntfy.cjs` | `D:\dev\VREM\server\astra-api\` | Delivery | 3 | Phone push adapter |
| VE datasets — 335 municipios, 221 GEM faults, Natural Earth coastline, iasp91 table | `D:\dev\VREM\packages\core\src\data\` | Feed + core | **1** | **O3** (place naming, scoping, normalisation) |
| `funvisis.ts` adapter (2 payload shapes, documented field map) | `D:\dev\VREM\packages\core\src\lib\` | Feed | 1 | The Venezuelan authoritative feed, already written |
| **`slagg/` SeedLink v3+v4 aggregator** | `D:\dev\gq-countdown-cn\slagg\` | **Detection** | **2** | **May invalidate the 1 h latency premise** (§2.1) |
| `onsite_eew.py` | `D:\dev\VREM\tools\` | Detection | 2 | The only real EEW picker |
| `seedlink.ts` — miniSEED + Steim-1/2 | `D:\dev\VREM\services\vrem-api\` | Detection | 2 | Waveform decode without ObsPy |
| `ShakeFilter` | `D:\dev\vrem-monitor\vrem_ingest\models.py` | Detection | **2** | **Phone accelerometer as a first-class sensor** |
| `vrem_ingest/` whole package | `D:\dev\vrem-monitor\vrem_ingest\` | Detection + Delivery | **2–3** | **VREM-S → server wiring** (§2.7) |
| `failover.py` | `D:\dev\vrem-monitor\vrem_ingest\` | VREM-NET spine | 1 | Stall detection + flap damping, zero coupling |
| `store.py` | `D:\dev\vrem-monitor\vrem_ingest\` | VREM-NET spine | 1–4 | SQLite WAL, real migration, outage reconstruction |
| `src/java/tv/*` DLNA stack | `D:\dev\gq-countdown-cn\src\java\tv\` | Delivery | 3 | Third delivery path + WoL for community sites |
| `vrem-ingest.service` + deploy README | `D:\dev\vrem-monitor\deploy\` | Infra | 2 | systemd unit with full sandboxing |
| `rebuild-stations.py` | `D:\dev\VREM\tools\` | Detection | 1–2 | FDSN ground truth + a **fabrication audit** |
| `VREM-S/` Android app | `D:\dev\VREM\VREM-S\` | Detection | 2 | Community sensor node, debug APK already built |
| minimap (48 files, backed up) | `D:\dev\gq-countdown-cn-minimap-backup-20261011\` | Delivery | 3 | Recoverable — see §5 |
| `-javaagent` + ASM fail-soft pattern | `D:\dev\gq-countdown-cn\src\java\agent\` | Delivery | 3 | Hooking apps with no plugin API. Nothing on disk modified. |

---

## 4. Tier A — port as-is

Highest value, lowest coupling. **Take these nearly verbatim.**

### 4.1 `packages/core/src/domain/**` — 13 modules, ~1,950 lines
Pure TypeScript. Only `shaking.ts` ↔ `mmi.ts` chain to each other and to two JSON
files. Highest-tested code in the estate. See §2.2 for the module table.

### 4.2 `apps/desktop/src-tauri/src/seismology.rs`
The same physics in Rust, **zero dependencies**, `rustc --test`-able in ~1 s
(`cargo test` compiles the whole Tauri tree and stack-overflows inside `tao`).
`estimate_over_places` is the batch form wanted for a map fill.

### 4.3 `tests/fixtures/attenuation-corpus.tsv` + `attenuation-golden.tsv`
**If we take the physics, we take these, or we will silently fork it again.**
The corpus is the cross-language contract read by both TS and Rust. Regenerate
with `bun packages/core/tests/gen-golden.ts`.

### 4.4 `server/astra-api/server.cjs` — 1,347 lines, zero dependencies
Run on bare `node`. Deliberately CommonJS (`.cjs`) so it needs no toolchain.
Take the **provenance pattern, cross-author dedup, `maybeAssociateOnsite`,
`computeHealth`, `computeLatency`** as designed. Full route table, SSE fan-out,
and 14 JSON + 7 ingest endpoints are in the legacy source.

### 4.5 `server/astra-api/ntfy.cjs` — 236 lines
Copy the file. It is the cleanest adapter in the estate and it is already
decision-tested. Includes `asciiOnly()` — stripping code points > 255 from
`X-Title`, because `fetch` rejects headers that are not ByteStrings.

### 4.6 `slagg/` — SeedLink v3 **and** v4 aggregator, 9 stdlib-only modules
Complete from-scratch implementation with failover, duplicate suppression
(`FAILOVER_S = 30 s` ownership takeover), per-station ring buffers
(`RING_SIZE = 96`), per-subscriber queues (`QUEUE_SIZE = 4000`), FDSN v4 `*`/`?`
anchored matching, and an **independent verifier** (`verify.py`) written straight
from `protocol.rst` so it is a true cross-check rather than a tautology.

Run: `python -m slagg --host 0.0.0.0 --port 18000`
Also `slagg/catalog.py` tiering (`global` / `eida` 13-node / `national`, with a
`near_ve` flag) and `slagg/net.py`, whose shared buffered `Conn` handles the
interleaved ASCII-handshake and binary-data phases in one TCP segment — raw
sockets, which incidentally also bypass the machine's HTTP proxy env vars.

### 4.7 `vrem_ingest/` — the whole package
**Zero required third-party packages.** Python 3.9+ stdlib only, by deliberate
and repeatedly-stated design: *"a personal server should not need pip to serve a
page."* Supervisor, Store, AlertEngine, 6 channels, httpd, 3 sources.

- `models.py::ShakeFilter` — **the best-engineered algorithm in the estate.** A per-axis DC-offset tracker for Android's `linear_acceleration`, with four load-bearing parts: trimmed-median baseline, **freeze** (a sustained event cannot drag the baseline toward itself), **envelope gating** not instantaneous (a median of an oscillation is near zero), and a **recovery guard** that can override the freeze to break the deadlock "bad baseline → phantom motion → frozen baseline → no adaptation". Every threshold is a documented *measured* value — e.g. `recover_window: 240` with the note *"At 2.5 s this let a 25 s-period, 0.25 g event be reported as 0.50 g; 12 s fixes it."*
- `failover.py` — **zero project coupling.** Stall detection (`is_stalled()`), because "TCP connect succeeds then nothing" is indistinguishable from healthy. Flap damping. And a subtle correctness detail most implementations get wrong: **a clean close is explicitly not a failure**, so an idle-but-working endpoint is not demoted.
- `store.py` — separate raw DB (raw at 20 Hz ≈ 550 MB/day; dashboard ≈ 8.6 MB/day), real `PRAGMA table_info` + `ALTER TABLE` migration, WAL + batched 2 s commits, running peak tracked **over the full stream before downsampling**, outage-span reconstruction from the append-only health log.
- `supervisor.py` — per-source liveness and staleness policy.
- `web/index.html` — hand-rolled canvas + MapLibre with a **three-tier basemap degradation** (remote → `localStorage` last-good → blank style where markers still render), and **vendored** `maplibre-gl.js` so it works offline.
- `deploy/vrem-ingest.service` — `ProtectSystem=strict`, `ReadWritePaths`, `ProtectHome`, `PrivateTmp`, `NoNewPrivileges`, `LockPersonality`, `ExecStartPre=--check` fail-fast, `StartLimitIntervalSec=0` so it survives the phone being asleep at boot.

### 4.8 `tools/onsite_eew.py` — 8.6 KB, no dependencies
See §2.6. Self-reconfigures stdout to UTF-8 because Greek letters crashed it on
Windows cp1252 — a small detail that matters here.

### 4.9 `services/vrem-api/seedlink.ts` — 23 KB
The one file `STATE.md` says to port from the legacy backend. Full SeedLink v3,
520-byte packet framing with `looksLikePacket()` sniffing so ASCII
`OK`/`ERROR`/`INFO` lines interleave safely, miniSEED 48-byte header +
Blockette 1000, **all 8 encodings** including **Steim-1 and Steim-2**,
`PGA = max|x| × scale`, per-station STA/LTA. And critically:
**undecodable packets are discarded, never replaced with synthetic noise.**

### 4.10 `packages/core/src/data/` — the Venezuelan datasets
Region-neutral and Venezuelan-specific, all built:

| File | Size | Content |
|---|---|---|
| `time.json` | 1.0 MB | **iasp91** travel-time table, 106 depths × `{P,S,D,R}` |
| `ve-municipios.json` | 1.3 MB | geoBoundaries ADM2, 335 Venezuelan municipios |
| `ve-states.json` | 527 KB | geoBoundaries ADM1, 24 federal entities |
| `venezuela-faults.json` / `.geojson` | 256 KB | **221 GEM active-fault segments** (Boconó, San Sebastián, El Pilar…) |
| `world.json` | 171 KB | Natural Earth 110m — the coastline the offshore test ray-casts |
| `ve-region.json` | 30 KB | VE place table `{state: {municipio: {code,lat,lon,site,area}}}` |
| `ve-stations.json` | 47 KB | Station inventory with a **Spanish provenance string** documenting the FDSN/SeedLink audit |
| `box.json` | 115 KB | Detection-box grid, 0.5° cells, IDs verified against the server's `gridCellId` |

`scripts/gen-ve-geo.mjs` regenerates the geography from geoBoundaries
(codes = `stateCode(1..24) × 1000 + index`). **This is the O3 answer.**

`site.json` is a **model artefact**: a `$comment` explaining *why* `amplification`
is `null` (no VE Vs30 grid), the JMA ARV formula that would replace it, and
`known_soft_areas` (Caracas–La Guaira valley vs30 180–300, Maracaibo basin <180,
Barinas basin 200–350), all `calibrated: false`. A test asserts it stays `null`.
**Do not "fix" it with an invented constant.**

### 4.11 `VREM-S/` — Android sensor publisher
Kotlin, `org.vrem.sensor`, min SDK 26, LAN-only WebSocket on `:8765`, 50 ms
broadcast of accel/gyro/linear/rotation, Spanish UI. Debug APK already built.
Needs the §2.7 wiring to become useful.

### 4.12 `tools/rebuild-stations.py` — 6.5 KB
Rebuilds `ve-stations.json` from authoritative FDSN only. Its docstring is a
**fabrication audit**: the old "Shake Caracas/Mérida/Valencia" stations did not
exist, AM had zero VE stations, SY is IRIS *synthetic*, `GE.VE GEOFON Caracas`
never existed — 10 fake/misnamed codes dropped. **Run this before trusting any
station list we publish.**

---

## 5. Tier B — port after work

| Ingredient | Path | Work needed |
|---|---|---|
| `probe_arrivals.sta_lta()` | `vrem-monitor\probe_arrivals.py` | Textbook and correct but **unusably slow as written** (`statistics.median` per sample → O(n·w log w)). Rewrite with a deque + running sums → O(n), add an `assert` harness. Then it is a usable picker. |
| `probe_band` FFT method | `vrem-monitor\probe_band.py` | Keep the **method** — Hann window + Parseval per-band RMS + SNR-vs-reference-PGA table, which explicitly corrects an earlier wrong claim. Swap the literal O(N²) DFT over 4096 points for `numpy.fft.rfft`. |
| `probe_z.autocorr()` + zero-crossing freq | `vrem-monitor\probe_z.py` | Small, correct, standard. Wrap in a module. |
| Orientation-from-accelerometer | `vrem-monitor\probe_orient.py` | 3 lines; useful for mount-orientation sanity checks. |
| `gq_bridge.java_exe()` / `_class_major()` / `_runtime_major()` | `vrem-monitor\gq_bridge.py` | *"Find a runtime new enough for these class files"* is a real problem, cleanly solved. Needs its hardcoded Windows paths generalised. |
| `gq_client.py` — Writer/Reader/Schema | `vrem-monitor\gq_client.py` | 725 lines. A **working Java-serialization codec** with the three non-obvious rules encoded and commented: handle assigned *before* the class descriptor; descriptor placeholder patched after reading; primitives sorted by name then object fields. Kept deliberately even though unused — *"its handshake is byte-identical to the JDK's"* (verified with `gq_java/Compare.java`, 261 B each). **Licence quarantine applies.** |
| `FakeGlobalQuakeServer` + `StreamAnalysis` | `gq-countdown-cn\server\` | `StreamAnalysis.java` is a documented line-by-line port of GQ's `BetterAnalysis` with **four justified deviations**, each because the original only runs on weeks-of-history streams. **Licence quarantine applies.** |
| `TvAlertService.java` | `gq-countdown-cn\src\java\tv\` | 22.8 KB orchestrator (wake → wait → discover → connect → serve → push per second). The DLNA stack underneath is reusable; the orchestrator is TV-shaped. |
| `vrem_monitor.py` | `vrem-monitor\vrem_monitor.py` | 1,373-line terminal dashboard, standalone-capable with `--demo`. **Delete** the duplicated `StdlibWSClient` and `QuakeFeed`, and **back-port `ShakeFilter`** — its `shaking_g()` still reports ~0.09 g on a motionless phone. |
| **`minimap`** | `D:\dev\gq-countdown-cn-minimap-backup-20261011\` | **Fully built, then deliberately reverted — not lost.** 1280×720 PNG served by the existing `WarningServer`, equirectangular, with **P and S wave fronts as geodesic rings placed from GlobalQuake's own ak135 travel table**, so the S ring lands on the home marker exactly when the countdown hits zero. Constraint: GQ already ships the coastline *and* the travel table, so the plugin redistributed nothing. Integration point: `TvAlertService.java:353–390`. **Three known bugs** to fix on re-apply: graticule step derived in km then used as degrees (no grid line ever renders); `Math.max(3f, short/220f)` widening to `double` needing explicit casts; Natural Earth being *de facto* boundaries, so span capped at 800 km and centre moved to the epicentre/home midpoint past that — a deliberate political-compliance choice worth keeping. |
| `-javaagent` + ASM fail-soft pattern | `gq-countdown-cn\src\java\agent\` | Hooking an app that has no plugin API, with **nothing on disk modified**. Single most transferable *idea* in the estate. |
| `tools/say.py` + `compose.py` | `gq-countdown-cn\tools\` | edge-tts with `--target-db -16.0` level matching and `name:trim_ms:gap_ms` clip composition. Language-agnostic in principle; the `zh-CN` voice and Simplified Chinese strings are not. |

---

## 6. Quarantine — do not redistribute

Everything derived from the **closed-source GlobalQuake 1.1.2 binary**. Its
EULA forbids reverse engineering and its public repo was discontinued at 1.0.0.
Our project is AGPL-3.0 and community-run; shipping code derived from a
proprietary reverse-engineering effort is a licence problem *and* a credibility
problem for a public-safety project.

| Quarantined | Path | Note |
|---|---|---|
| `gq_extract/` — 333 `.class` files, 0.7 MB | `vrem-monitor\gq_extract\` | Carved out of `GlobalQuake.exe`. Only `net/globalquake/api/` (46 KB) is needed at runtime, but it is on the Java classpath so `ObjectInputStream` can resolve descriptors. |
| `gq_client.py` | `vrem-monitor\gq_client.py` | Pure-Python reimplementation of the wire protocol. Technically excellent, licence-tainted. |
| `gq_bridge.py` | `vrem-monitor\gq_bridge.py` | JDK discovery + subprocess pump around the above. |
| `sources/globalquake.py` | `vrem-monitor\vrem_ingest\sources\` | Supervisor for the above. Correctly raises a clear `FileNotFoundError` rather than degrading silently. |
| `assets/gqcn/{0,1}` | `gq-countdown-cn\assets\` | WAV clips converted from **OXWU / Di Niu Wake Up 4.2.0**, Taiwan. Already gitignored; `build.ps1` defaults to the user's own OXWU install. |
| `FakeGlobalQuakeServer` | `gq-countdown-cn\server\` | Deserialises GQ packet classes. |

**Clean and portable:** `models.py`, `store.py`, `failover.py`, `alert.py`,
`httpd.py`, `config.py`, `supervisor.py`, `sources/device.py`, `sources/usgs.py`,
`web/`, `deploy/`, and the entire `D:\dev\VREM` estate, and all of `slagg/`.

---

## 7. Reference only — do not port

| Item | Path | Why |
|---|---|---|
| `probe_noise`, `probe_seismic`, `probe_handling` | `vrem-monitor\` | **Conclusions are gold, code is scratch.** `probe_handling`'s `0.8 °/s` discriminator is already promoted to `AlertEngine.handling_gyro_dps` and asserted in `selftest_alerts.py`. |
| `t_green.py`, `t_lc.py`, `t_clean.py`, `shot_*.png` | `vrem-monitor\` | Colour-guessing tile exploration and screenshot scripts. |
| `gq_java/{Dump*, Probe, Compare}.java`, `*.bin` | `vrem-monitor\gq_java\` | RE scaffolding. Essential *history*, not runtime. |
| `services/vrem-api/index.ts` | `D:\dev\VREM\services\` | **Forbidden by its own `package.json`.** See §8. |
| `legacy/` Electron app | `D:\dev\VREM\legacy\` | The Taiwan Electron v3.2.3 predecessor the TS/Rust code was ported from. Not built. |
| `region.json` (Taiwan), `zh-TW`/`zh-CN` locales, `COLOR.MAP.TW_*` | `D:\dev\VREM\packages\core\src\` | Vestigial Taiwan weight. We ship `es-VE` + `en-US`. |
| `research/` | `gq-countdown-cn\research\` | **Not code, but the most valuable asset in the estate.** `NOTES.md` documents how the countdown behaviour was captured (OXWU is Electron 21 + bytenode; `--remote-debugging-port` ignored; `app/index.renderer.js` *is* plain JS → a recording shim wrapped `HTMLMediaElement.play`, src setters, `Audio`, `createBufferSource`; 139 plays captured from a live M4.7). `seedlink-protocol-spec.rst` (29 KB) is the FDSN spec `slagg` was built from. The `venezuela-*.md` and `sismosve-*`/`funvisis-*` files are the coverage investigation that motivated the whole aggregator. |
| `data/` (1.3 GB), `logs/`, `node_modules/`, `target/debug/` (1.4 GB) | various | Live dev-machine state. Never copy wholesale. `alerts.jsonl` contains `INJECTED TEST EVENT` rows. |

---

## 8. Traps — things that will bite

1. **TREM-Lite is at latest upstream `e5c02b5`; the legacy `packages/core` forked from an older base and diverged.** `CONTEXT.md` already recorded that the fork "had diverged and conflicted with current upstream." **The port is a merge, not a copy.** Diff `packages/core` against `repos/TREM-Lite/packages/core` first and expect real conflicts.

2. **Two backends that must never both run.** `services/vrem-api/index.ts` vs `server/astra-api/server.cjs` bind the same port (3001) and **disagree on station-id hashing (djb2 vs FNV-1a), response envelopes (`{data:[…]}` vs bare arrays), and `realtime-station-id`.** The legacy service also ran a *synthetic RTS fallback* so dots would light up around an epicentre — precisely the modelled-as-measured antipattern the production server was fixed for. **Do not port `index.ts`.** Its own `package.json` says so.

3. **`magnitudeToIntensity = round(1.5M − 1.2)` is an invented linear model, triplicated in three places.** Consolidate into `mmi.ts` or delete.

4. **`site.json` `amplification: null` is deliberate** and a test asserts it stays null. Any value needs a documented calibration.

5. **`lpgm` is correct code whose only producer returns `[]`.** `/api/v2/trem/lpgm` always answers empty.

6. **Duplication in `vrem-monitor`:** `StdlibWSClient` ×2, `QuakeFeed`/`_clean_place` ×2, `distance_km`/`haversine_km` ×2, and **two different, incompatible `shaking_g` definitions**. Consolidate on the `vrem_ingest` versions.

7. **Hardcoded environment** appears throughout: `192.168.100.13`, `10.48304/-66.88477`, `C:\Users\xdfke\…`, `D:\dev\vrem-monitor\…`. Also the Samsung TV at `192.168.100.153`, MAC `04:e4:b6:55:a8:fe`, and Samsung WebSocket port **8002** (not 8001). All of it must become config.

8. **`gq-countdown-cn` is not a git repo.** The revert procedure recorded in the memory note (find the boundary from file mtimes, decompile with `tools/cfr.jar`, diff `javap -p` against the last good jar) is a **workaround for the absence of version control**. Do not repeat it.

9. **No test framework in `vrem-monitor`** — every test is a bare script with `assert`, and `selftest_api.py` / `selftest_map.py` **assert nothing** (they print dumps).

10. **`config.json` ↔ `Config` dataclass drift.** `Config.load()` silently ignores unknown keys with a print.

11. **`gqcn.properties` ships without `selftest`**, though `PluginConfig`, `install.ps1`, the README and `test.ps1` all reference it. The sample file silently defaults it off.

12. **Known-open items the legacy `STATE.md` never closed:** dead overlays not mounted or deleted; `AlertFeltSurvey` has no surface; the shindo→MMI table is unfitted; replay is a *re-run*, not a historical stream (VE publishes no recorded waveforms); the LLM/ML models are **not in the tree** despite what the old README says.

---

## 9. Recommended order

```
Step 0  Latency probe                                    ← 1 day, may rewrite the roadmap
        Run slagg against shake-ve; measure AM.R1818 end-to-end latency.
        If it is seconds, docs/sensor-inventory.md is wrong — fix it first
        and tell the human, because Phase 2's premise depends on it.

Step 1  Physics + verification                            ← answers D3
        domain/ (13 modules) + seismology.rs + corpus + golden
        Merge into repos/TREM-Lite/packages/core, not a copy-paste.

Step 2  VREM-NET spine on the proven patterns             ← answers O1 + O2
        server.cjs provenance / computeHealth / computeLatency /
        cross-author dedup, plus failover.py. TS on Bun per D1.

Step 3  Geography + normalisation                         ← answers O3
        VE datasets (335 municipios, 221 faults, coastline, iasp91),
        funvisis.ts adapter, TW-EEW locations.json as the naming template.

Step 4  Detection                                         ← Phase 2
        slagg + ShakeFilter + onsite_eew.py + seedlink.ts
        + the VREM-S → vrem_ingest → ntfy wiring (§2.7)

Step 5  Delivery                                          ← Phase 3
        ntfy.cjs (done in 2) + TREM-Core-p2p + MPR + DPIP
        + the DLNA stack for community sites
```

**Do not port before Step 0.** If slagg makes R1818 real-time, the ordering of
Phase 2 changes materially — and `sensor-inventory.md` is the file the whole
detection strategy currently rests on.

---

## 10. One-line verdict

> The old work is **not** reference material. `packages/core/src/domain/`,
> `server/astra-api/`, `slagg/`, `vrem_ingest/` and the DLNA stack are
> AGPL-3.0, documented to the same honesty standard as the new docs, and map
> onto **D1, D3, O1, O2, O3 and Phases 2–4** almost one-to-one. The only thing
> that must be rebuilt from scratch is VREM-NET's shell. And the first thing to
> do is not a port at all — it is a one-day latency probe that may invalidate
> the assumption the current roadmap is built on.