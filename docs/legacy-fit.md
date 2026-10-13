# Legacy fit — what actually belongs in this kitchen

**Companion to [`./legacy-inventory.md`](./legacy-inventory.md)** (which is the
inventory). This file is the **verdict**: does each old ingredient actually fit
the architecture we committed to, or is it just old code that happens to be good?

**Verified 2026-10-13** by grepping the estate, not by reading docs.

---

## The short answer

**Yes — most of it fits, and better than expected. But it fits as *patterns*,
not as *systems*, and three things must be thrown away entirely.**

| | Count | What |
|---|---|---|
| **Fits cleanly** | 7 items | Port near-verbatim. These are decisions, not code. |
| **Fits partially** | 5 items | Take the idea, rebuild the mechanism. |
| **Architecturally alien** | 3 items | Do not bring. |
| **Gaps it exposes** | 4 items | The most valuable output — see §5. |

The one-line version: **the old estate answers the *physics*, *provenance* and
*ingest* questions, and is silent on the *architecture*, *distribution* and
*trust* questions. Those are the ones this kitchen actually decided.**

---

## 1. Fits cleanly — take it

These match a layer in `ARCHITECTURE.md` and a decision in
`docs/phase1-decisions.md` with no adaptation.

| Ingredient | Lands in | Why it fits |
|---|---|---|
| `packages/core/src/domain/**` (13 modules, ~1,950 lines) | **Layer 3**, phase 1 | Pure TS, no React, no DOM. Layer 3 is "the app we rebuild" and this *is* the domain layer — just for Venezuela instead of Taiwan. Answers **D3** outright. |
| `attenuation-corpus.tsv` + golden + `gen-golden.ts` | **The spine**, all layers | A cross-language contract that makes the physics auditable by an outsider. This is D3's "state the confidence" requirement, already built as a test fixture. |
| Provenance discipline (`measured`/`source`/`model`, measured-only aggregates) | **VREM-NET** | Directly implements the transparency pillar. A value that says *what measured it and with what model* is exactly what "publish our blind zones honestly" needs. |
| Cross-author dedup + freshness guard | **VREM-NET** | Required because we poll 5+ sources for the same quake. Not a nicety — without it every client phones twice. |
| `funvisis.ts` adapter (2 payload shapes, documented field map) | **Layer 2** | The authoritative-feed adapter the roadmap asks for, already pointed at Venezuela, with mirror failover. |
| VE datasets — 335 municipios, 221 GEM faults, Natural Earth coastline, iasp91 | **Layer 2 + 3** | Answers **O3**. Region-neutral files are reusable as-is; the `ve-*` files are already Venezuela. |
| `ntfy.cjs` | **Layer 4** | Pure, dependency-free, decision-tested. A delivery adapter with no architecture opinions — fits by construction. |

**Why these fit:** they were written to the *same* standard the new docs insist
on. The legacy `STATE.md` refuses to overclaim where the new `sensor-inventory.md`
refuses to overclaim. That shared honesty discipline is the actual reason the
port is cheap.

---

## 2. Fits partially — take the idea, rebuild the mechanism

### 2.1 VREM-NET: take the patterns, **not the server**

`server/astra-api/server.cjs` is 1,347 lines of genuinely good ingest — and it
**contains none of D1's vocabulary.** Verified:

```
etag      0 matches        ApiTier   0 matches
sentinel  0 matches        sntp      0 matches
```

Across the whole legacy client too: no `If-None-Match`, no revalidation anywhere.

D1 committed us to inheriting the **Taiwan architecture** — region tiering with
LB/Core multi-active, ETag revalidation, `RealtimeChannel` staleness states
(`connecting`/`live`/`stale`/`offline`), SNTP-calibrated time, delta/sentinel
encoding, static host split. The legacy server has *none* of those. It is a
single-instance Node monolith that polls, normalises and fans out over SSE.

It gets the **spirit** right (one poller per upstream, clients never touch the
authority directly) and the **mechanism** wrong.

> **Take:** provenance, health, latency decomposition, dedup, `maybeAssociateOnsite`.
> **Rebuild:** inside the Taiwan architecture, in TypeScript on Bun, per D1.
> **Do not port the file.** It would be a second, competing backbone.

### 2.2 `vrem_ingest/` — three of its four layers fit, one is a rival

This is the sharpest call in the estate, because `vrem_ingest` is itself a
**complete server** — supervisor, store, alert engine, httpd on `:8788`. Left
alone that is a *second backbone*, which violates the one rule D1 exists to
enforce.

| Part | Verdict | Belongs |
|---|---|---|
| `ShakeFilter` | **Take** | Layer 2 (detection). Best-engineered algorithm in the estate, and it is what makes the phone a real sensor. |
| `sources/device.py` (VREM-S WS ingest) | **Take** | Layer 2 |
| `failover.py` | **Take** | VREM-NET — zero project coupling, stall detection, flap damping |
| `alert.py` (6 channels) | **Move** | These are VREM-NET's **delivery adapters** (Layer 4), not the node's job |
| `store.py` | **Move + rethink** | Its local-buffering design is right *at the edge* — see §5.1 |
| `supervisor.py`, `httpd.py` | **Drop** | Direct duplicates of what VREM-NET does |

The rule: **a node may buffer and upload. It may not decide or fan out.**
Once a phone's shaking has been classified, that decision belongs to the NET.

### 2.3 `slagg/` — fits, but upstream of the NET

slagg is a SeedLink v3+v4 **server** that fans out to many subscribers. That
overlaps VREM-NET's job.

Clean arrangement: **slagg runs behind VREM-NET**, as one waveform upstream
alongside USGS/EMSC/FUNVISIS. Clients never talk to slagg. This preserves "one
poller per upstream" and keeps the waveform path (Layer 2) and the event path
(Layer 2) symmetrical.

slagg also correctly answers O1's *"kind: event catalogue vs waveform"* — it is
the waveform side, and it is the only thing in either estate that is.

### 2.4 `onsite_eew.py` + `seedlink.ts` — fit, with a caveat

`onsite_eew.py` is real EEW and fits Layer 2 perfectly. But it is Python, and it
runs *beside* the app. Fine — a sidecar posting into the NET is exactly the
right shape. `seedlink.ts` is Bun-only and depends on ObsPy being absent; keep it
as a fallback, prefer slagg.

**Caveat that must be honoured:** the legacy codebase repeatedly confused
"relayed a catalogue record" with "early warning". `onsite_eew.py` is the *only*
module that picks a P-wave. Everything else in the estate that renders as "EEW"
is post-event. **Preserve that distinction in naming** — our Layer 2 is
"authoritative feed", not "EEW", and the sidecar is the only EEW.

### 2.5 The DLNA TV stack — fits, oddly

`src/java/tv/*` is a complete zero-dependency UPnP MediaRenderer client: WoL,
SSDP discovery, SOAP AVTransport, PNG warning server. Four hard-won bugs
already fixed.

It fits Layer 4 perfectly. It does **not** fit the toolchain — it is Java, in a
Bun/TS project, and it exists only because it had to drive a proprietary app.
Port it last, and only if community sites actually want TV delivery. **The
delivery *pattern* (a big screen in a school or bar) fits the flywheel; the
Java does not need to.**

---

## 3. Architecturally alien — do not bring

### 3.1 The `-javaagent` + ASM patching of GlobalQuake

The old approach: hook a proprietary closed-source binary that has no plugin
API, rewrite its bytecode at load time, and **inject our own content into
someone else's product.**

This is architecturally opposed to this kitchen in three ways:

1. **`CONTEXT.md` forks and extends.** All five repos are forked to `xdfkenny` *so we can push our work and open PRs*. The new strategy is participation in open source. Patching closed source is its opposite.
2. **The companion posture.** VREM is in companion of the official system and adds reach without adding load. Shipping a trojanised copy of someone's app undercuts that.
3. **The licence.** The GlobalQuake EULA forbids reverse engineering and redistribution. For a community public-safety project, shipping code derived from it is a credibility problem as much as a legal one.

**The reframe that dissolves all of this: GlobalQuake is a *source we poll*, not
an app we patch.** The legacy server already did the source half
(`pollGlobalQuake()`, reading `vrem-monitor`'s `:8788/api/events?source=globalquake`).
Keep that role. Drop the app-patching role, and the ASM agent, the extracted
classes, the licence quarantine and the five-minute install/uninstall lifecycle
all disappear at once.

The pattern is still worth knowing — *hook an app with no plugin API, touching
nothing on disk, failing soft* — because one day it might be the right answer
for a tool that is **not** proprietary and **not** ours to fork.

### 3.2 The full `i18n.tsx` (647 lines)

Old locales are `"zh-TW" | "zh-CN" | "es"`, and **the fallback direction is
wrong** — it falls back to `zh-TW`. This kitchen requires **`es-VE` primary with
`en-US` fallback**, per `commit.md` and `MEMORY.md`.

That is not a config change, it is a rebuild of the primary/fallback order and
the dictionary structure. It is *Taiwan-facing software with Spanish bolted on*.

**But** — and this matters — `features/alert/messages.ts` (488 lines, es/en/pt,
safety-critical, with a test-enforced ≤8-words-per-sentence cap and the
`agáchate, cúbrete y agárrate` string) **is** already correctly oriented, because
alerts are the thing that had to be right. Take `messages.ts`; rebuild
`i18n.tsx`.

### 3.3 The desktop-first product shape

The legacy centre of gravity is a **Tauri tray-icon desktop app** with autostart,
an updater, a window that survives close, and a per-user `config.yml` in
`app_config_dir`.

That is a *single-user viewer*. The flywheel is *many users each adding a node*.
Those are different products, and the legacy app optimises for the wrong one.
A community where every participant must install a desktop binary and grant
filesystem access is not a flywheel — it is a mailing list.

The new kitchen's surface should be **web/PWA + phone**, with desktop optional.
Per-user local YAML config is also the wrong shape for O2's *"adding a source is
data, not code"* — a source registry belongs to the **server**, not to each
user's laptop.

---

## 4. What this kitchen has that the old estate does not

Worth stating plainly, because it is the part of the new plan that has no
inherited support at all:

| New commitment | Old estate |
|---|---|
| Commit-as-changelog gate (CI-enforced) | **Nothing.** No gate, no hook, no format. |
| Region tiering, ETag, SNTP, delta encoding, static split | **Nothing.** (verified: 0 matches) |
| P2P relay mesh | **Nothing.** Every old path is a single server. |
| Replay / verification catalog | **Nothing.** Legacy "replay" is a *re-run*, not a historical stream. |
| Blind-zone documentation | **Nothing** as a discipline — though it is the old code's best instinct, present in comments. |
| `es-VE` + `en-US` as the contract | Wrong-way i18n (see §3.2). |

This is the real shape of the work: **the old estate is a solved physics problem
and an unsolved systems problem. This kitchen is the reverse** — it has decided
the systems questions on paper, and inherited the physics by accident.

---

## 5. Gaps the old work exposes in the new plan

The most valuable output of this review. Four things the old estate does that
`ARCHITECTURE.md` and `ROADMAP.md` have not written down.

### 5.1 There is no path from a sensor node to VREM-NET

`ARCHITECTURE.md` puts sensors in Layer 2 (detection) and the NET in the middle,
but never connects them. And **VREM-S is LAN-only** — `ws://0.0.0.0:8765`. A
phone in Mérida has no route to VREM-NET.

Worse, this is easy to misread: **Layer 4's P2P relay is for *alert delivery*, not
sensor ingest.** The flywheel diagram shows nodes feeding in, but the relay mesh
does not carry that direction. So the plan currently has no transport for the one
thing Phase 2 is entirely about.

`vrem_ingest/store.py` is the answer and nobody has noticed:
- a **separate raw database** at the node so the dashboard DB stays small (550 MB/day raw vs 8.6 MB/day downsampled);
- WAL + batched commits so a 20 Hz stream is not an fsync loop;
- `outages()` reconstructing contiguous silent spans from an append-only health log;
- and `sources/usgs.py`/`device.py` already tolerating a poller being down.

**The pattern: nodes buffer locally and upload on reconnect; the NET stays
authoritative and never trusts a node's absence of data.** That should be an
explicit architecture decision — it is the difference between Phase 2 working and
Phase 2 stalling on a phone that lost signal.

### 5.2 The transparency pillar has no inherited machinery

Every pillar of the flywheel assumes trust, and trust comes from checkability.
The old estate has honesty *in prose* and nothing *in process*.

The one exception, and it is a good one: `attenuation-corpus.tsv` +
`attenuation-golden.tsv` + the 10-mutation gate is a **replay/verification
catalog in embryo** — a seeded corpus that makes the physics auditable and
regression-proof across two languages. That is the right shape. The pillar needs
that pattern applied to events, not just ground motion.

### 5.3 The open toolchain question has already been answered by experiment

`ROADMAP.md` phase 1 carries: *"Choose the adapter runtime — TypeScript on Bun
(matches TREM-Lite, one toolchain) vs Python + obspy (stronger for waveform
work)."*

The old estate ran **both** and converged on a split that is more useful than
either answer:

```
app / UI / domain   →  TypeScript + React (one core, web + desktop)
server / NET        →  zero-dependency Node — no build, no npm install
waveform physics    →  Python + ObsPy, AS A SIDECAR, never in the hot path
node daemons        →  Python, STDLIB ONLY — "a personal server should not
                       need pip to serve a page"
```

That is a real answer from real experience, and the third line is the one worth
keeping: node daemons must run on a student's machine with no dependency
install. If VREM-NET ever needs a per-node process, that constraint is already
paid for.

### 5.4 The roadmap's premise needs a probe before Phase 1 lands

Already flagged in `legacy-inventory.md` §2.1, repeated here because it is an
*architecture* risk, not just a code finding: `docs/sensor-inventory.md` rests on
AM.R1818 being ~1 h behind, and `slagg`'s `FdsnUpstream` polls the stream *tail*
where latency = poll interval. **If that is seconds, the file the whole detection
strategy rests on is wrong**, and Phase 2's urgency ("the phone is our only
real-time-capable sensor") collapses.

One day of measurement, before we build on it.

---

## 6. Revised build order

Same six steps as `legacy-inventory.md` §9, re-cut by **fit** rather than by
inventory:

```
0  Latency probe                      1 day. May rewrite sensor-inventory.md
                                       and the Phase 2 premise. Do this first.

1  Physics + verification             domain/ + seismology.rs + corpus/golden
   → answers D3                        MERGE into latest TREM-Lite, not copy.

2  VREM-NET inside the Taiwan arch     Take server.cjs's provenance/health/dedup
   → answers O1, O2                    PATTERNS; build in TS on Bun per D1.
                                       Do not port the file.

3  Geography + normalisation          VE datasets + funvisis.ts
   → answers O3

4  Detection                          slagg (behind the NET) + ShakeFilter +
   → Phase 2                           onsite_eew.py + the node→NET path
                                       that §5.1 says does not exist yet.

5  Delivery                           ntfy.cjs (done in 2) + TREM-Core-p2p
   → Phase 3                           + MPR + DPIP. DLNA TV last, if wanted.
```

**Step 4's second half is new work, not a port.** The old estate gives us the
sensors and the physics; it does not give us the transport, and §5.1 says so.

---

## 7. Verdict

> **Yes.** Roughly 60% of the old estate belongs in this kitchen — and it maps
> onto **D1, D3, O1, O2, O3 and Phases 2–4** almost one-to-one, at the same
> honesty standard, under a byte-identical licence.
>
> But it fits as **decisions, not systems**. Take the provenance model, the
> cross-language corpus, the physics, the adapters. **Rebuild** the server inside
> the Taiwan architecture. **Move** the alert channels from the node to the NET.
> **Throw away** the ASM agent, the extracted classes, the Taiwan i18n, and the
> desktop-first product shape.
>
> And take seriously the four gaps in §5 — especially **5.1**. The plan has no
> path from a sensor node to the network, and Phase 2 is entirely about sensor
> nodes.