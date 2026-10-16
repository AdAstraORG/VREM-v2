# The PC client's NET binding — design brief

**Wave 2, Deepseek lane.** Reconnaissance and the mapping contract, measured
from the tree. Brief: [`../PROMPT-PC-client.md`](../../PROMPT-PC-client.md),
ledger row N29.

---

## 0. Where this lane stands

**Blocked, and correctly so.** Wave 2's files are TREM-Lite's data-source layer
*inside* `apps/pc/`. Measured 2026-10-15: `VREM/apps/` contains `android` and
nothing else, and `main @ 83b4e84` carries no import commit. Wave 1 has not
reported. The import is in flight — the worktree `wt-pc @ agent/pc-import`
exists at `83b4e84` — but nothing is on `main`.

**The prompt's base pin is stale.** Wave 1 is pinned to `main @ 819b3a7`; main
has since moved one commit to **`83b4e84`** ("fix(calibration): publish the
windows dropped, and the slope withheld"), which touches
`node/noise/calibrate.py`, its test, and the Kotlin port. None of those is in
any lane's file set for this wave, so `83b4e84` is a **superset** of the pin and
branching from current `main` is right. Recorded per the house rule that the
measurement wins over the prompt.

**This document is prep, not the lane.** The lane's first commit is the
adapter, and the adapter needs the imported tree. What follows is the
reconnaissance that makes that commit a mechanical act instead of an
exploration.

Everything below was read from `repos/TREM-Lite @ e5c02b5`, pristine and
read-only. **Nothing in `repos/` was modified. Nothing under `apps/pc/` was
created** — that tree is Wave 1's, and writing into it now would collide with
the import.

---

## 1. What TREM-Lite's data layer actually is

### 1.1 Transport — `packages/core/src/features/data/dataHttp.ts`

Two SSE streams, each reconnecting on its own:

| Stream | URL | Frame encoding | Payload |
|---|---|---|---|
| `trem` | `https://api.lb.exptech.dev/api/v1/trem/sse?topics=trem.intensity.v1,trem.rts.v1` (+`&mode=live`) | `base64(gzip(…))` | `trem.rts.v1` JSON, `trem.intensity.v1` TREM XML |
| `eew` | `https://api.lb.exptech.dev/api/v2/eq/eew?sse=1` | plain JSON | an array of agency EEWs |

Plus a **polling** path used only by HTTP replay (`getData`, :611):
`/api/v3/trem/rts/{s}`, `/api/v2/eq/eew/{s}`, `/api/v3/trem/intensity/{s}`,
`api-1.exptech.dev/api/v2/trem/lpgm/{s}`.

The connection model is worth keeping whole — it is the part of upstream that
is genuinely well made, and none of it is Taiwan-specific:

- `READY_MS = 10_000` — a connection is up only once the server's `info`
  greeting arrives; a hung connect is dropped (:68).
- `STALE_MS = 90_000` — the server heartbeats each 60 s; 1.5 heartbeats of
  silence is a dead connection that looks open (:61).
- `BACKOFF_MAX_MS = 15_000`, doubling backoff (:74).
- **Make-before-break handover**: on a wake or a network change a second
  connection opens and the first is closed only once the new one is ready (:340).
- `: ping <unix s>` is used both as liveness and as a **clock source**:
  `adoptServerTime` corrects the local clock when the skew exceeds 5 s (:150).
- `streamStatus("trem" | "eew")` → `{ ok, why }`, the TimeBar status lights (:227).

The two interfaces the rest of the app consumes — and therefore the two the
adapter must satisfy, unchanged:

```ts
interface SseHandlers { onRts?; onEew?; onIntensity?; reconnectDelay?; background? }
interface SseManager  { abort(); setBackground(b: boolean) }
interface PolledData  { rts; eew; intensity; lpgm }
```

### 1.2 The state machine — `packages/core/src/features/data/data.ts`

`DataManager` is the piece **the binding does not touch**. It owns:

- three modes — `0` live, `2` HTTP replay, `3` file replay (:23);
- expiry, applied locally because the stream announces a report once and never
  its expiry: **EEW 240 s** (:355), **intensity 600 s** (:460), lpgm 600 s (:510);
- the lifecycle events every other module listens to: `EewRelease`,
  `EewUpdate`, `EewAlert`, `EewCancel`, `EewEnd`, `IntensityRelease`,
  `IntensityUpdate`, `IntensityEnd`, `LpgmRelease`, `DataRts`, `DataModeReset`;
- `switchMode` — the one boundary between live and replay, which clears every
  domain object, alert cache and per-module history, and stops audio and speech
  (:334).

**Design consequence:** the adapter replaces the *source*, not the machine. If
the adapter keeps emitting through `SseHandlers`, `data.ts` is not edited at
all. That is the smallest possible change and it is what "change three things"
means here.

### 1.3 Wire readers

- `features/data/rtsV1.ts` — `readRtsV1(payload, lookups)` → `RtsData`.
- `features/data/intensityV1.ts` — `readIntensityV1` (JSON) and
  `readIntensityXml` (TREM XML) → `IntensityReport { id, serial, status, max, area }`.

### 1.4 The display model — this is where the scale lives

- `lib/constants.ts:107` — `INTENSITY_LIST = ["0","1","2","3","4","5⁻","5⁺","6⁻","6⁺","7"]`,
  ten entries, index 0..9, CWA's sub-grades included.
- `lib/constants.ts:15` — `COLOR.INTENSITY`, keyed 0..9, ten colours.
- `domain/utils.ts:96` — `intensity_float_to_int`, and `:103` `int_to_string`,
  which returns `5弱 / 5強 / 6弱 / 6強 / 7級` for indices 5..9.
- `features/rts/shakeLevel.ts` — range × severity from each station's
  instrumental intensity, on a 0.05° grid, `K = 1.4`, `γ = 1.5`.

### 1.5 Station metadata — `features/data/resource.ts`

Two networks, both fetched from ExpTech and refreshed every 300 s (:30):

- `static.core.exptech.dev/resource/station` — CSV
  `loc_code,id,lat,lon,floor,code,net,time,work`, the hex ids the rts.v1 stream
  reports; this is `variable.station` (:60).
- `api-1.exptech.dev/api/v1/trem/station` — the older decimal-id list (:61).

`features/rts/rts.ts` joins the two: `variable.station[id]` supplies the
position, `rts.station[id]` supplies the reading, and the dot is drawn at
`pushDot(1, rtsColorIndex(st.i), lon, lat)` (:400). **This join is where
`/node/health` lands.**

---

## 2. What replaces what

| TREM-Lite expects | VREM-NET provides | Note |
|---|---|---|
| `trem.rts.v1` → `RtsData.station` | `/node/health` (positions) + `/node/observations` (`peak_g`) | join, §4.2 |
| `trem.intensity.v1` → `IntensityReport` | **nothing** | §4.1 — empty state |
| `eew` array → `EewData`, filtered by `EEW_AUTHOR` | `/stream` `event: alert` → `AlertRecord` v3 | §3 |
| lpgm | **nothing** | §4.3 — empty state |
| `variable.station` metadata | `/node/health` positions | §4.2 |
| `streamStatus("trem" \| "eew")` | `HealthState` per source/node | §5 |

**Types are not re-declared.** `web/src/types.ts` is the precedent and it says
why in its header: the record and health shapes are imported from
`net/src/types.ts` "so a drift between the wire format and the client's
understanding of it is a compile error rather than a runtime surprise on a
screen whose whole job is to be trustworthy". The adapter does the same.

**The Rust proxy needs no change — verified, not assumed.** On desktop every
request goes through `apps/desktop/src-tauri/src/http_proxy.rs`, whose
`endpoints.rs` holds a hardcoded table of ExpTech services and their regional
nodes (:44-70), with `route()` returning `None` for any host not in it. The
fallback is transparent: `at(url, None)` returns the URL **unchanged**
(`http_proxy.rs:221`), and `upstream` then falls back to the URL's own host
(:666). So a VREM-NET origin passes through the proxy untouched. **This lane is
TypeScript-only.** One check to run anyway: Tauri's CSP/capability config must
permit the NET's origin as a connect target.

---

## 3. The intensity mapping — the hard part, and the finding

### 3.1 The finding

`physics/mmi.ts`'s header already records this exact defect as a **fixed bug**:

> The display layer … was still labelling that index with **Chinese
> weather-bureau shindo names**: `int_to_string()` in `domain/utils.ts`
> returned `5弱 / 5強 / 6弱 / 6強 / 7級`, and `INTENSITY_LIST` in
> `lib/constants.ts` was `["0","1","2","3","4","5⁻","5⁺","6⁻","6⁺","7"]`.

Those are **TREM-Lite's own paths** — `packages/core/src/domain/utils.ts:103`
and `packages/core/src/lib/constants.ts:107`, both still carrying exactly the
quoted content at `e5c02b5`. So:

> **Forking TREM-Lite re-introduces, in the PC client, the correctness bug VREM
> already fixed in the web client — in the same two files, whose names
> `physics/mmi.ts` cites by hand.**

This is not a fourth change. It *is* the third change: "the binding" includes
the intensity scale, because the Taiwan scale is part of the Taiwan data
model. The brief says the mapping is data-model work and lives in this lane,
and `physics/mmi.ts` says the internal 0..9 index stays and only the label
layer moves.

### 3.2 The table

`physics/mmi.ts:121` already carries the correspondence and its inverse —
`INDEX_TO_MMI = [0, 2, 3, 4, 5, 6, 7, 8, 9, 10]`, with `mmiToIndex()` (:138)
and `intensityIndexToMmi()` (:124). Nothing needs to be invented.

| index | `INTENSITY_LIST` today (CWA) | MMI | VREM tier (`DEFAULT_TIERS`, `mmi.ts:207`) |
|---|---|---|---|
| 0 | `0` | — (not felt) | none |
| 1 | `1` | II | none |
| 2 | `2` | III | none |
| 3 | `3` | IV | **soft** |
| 4 | `4` | V | **alert** |
| 5 | `5⁻` | VI | alert |
| 6 | `5⁺` | VII | alert |
| 7 | `6⁻` | VIII | alert |
| 8 | `6⁺` | IX | alert |
| 9 | `7` | X | alert |

### 3.3 The three rules the mapping must obey

1. **The sub-grades are fabricated on a VREM datum.** MMI has no `−`/`+`
   distinction. Labelling MMI VI as `5⁻` asserts a half-step resolution that no
   VREM measurement produced — the same class of error as D6's false
   confidence, and the reason the table above is one-way.
2. **The ceiling saturates, and says so.** MMI X, XI and XII all land on index
   9. CWA's scale ends at 7級; MMI runs to XII. The display shows the top of its
   ramp; the record keeps the true MMI. A clamp is a stated reason, never a
   silent one.
3. **The index stays 0..9 — the ramp does not move.** `physics/mmi.ts` refused
   to rescale to twelve steps precisely because the index feeds the colour ramp,
   the box overlay, LPGM and the RTS state machine, and TREM-Lite's ramp is also
   0..9. **`COLOR.INTENSITY` needs no edit at all.** The change is the label
   function, and nothing else in the display model.

### 3.4 What this lane changes, named

Per the report format — one behaviour, named:

> **`int_to_string()` / `INTENSITY_LIST` name MMI levels instead of CWA shindo
> grades.** Everything downstream of the 0..9 index — ramp, box, rings,
> `shakeLevel`, replay — is untouched.

---

## 4. Taiwan concepts with no VREM counterpart

The rule is: **feed it nothing and let the UI show its own empty state.** Do not
fabricate data and do not delete the UI.

### 4.1 `trem.intensity.v1` — the town-level shake report

`IntensityReport.area` is `Record<level, town codes[]>`: *observed* intensities
per town. VREM has no such feed. The NET publishes authoritative event records
and community detections; it does not publish town intensity reports, and the
`felt-report` record kind exists but is Phase 3 and unpopulated.

So this surface renders empty. That is the honest reading, and it is not a
regression: the intensity feature has nothing to draw because VREM has nothing
to say — whereas what VREM *does* have, a **predicted** intensity from the
attenuation model, is what `EewData.eq.max` and the box overlay already express.

### 4.2 TREM-Net stations — the counterpart is our nodes

The prompt's list ("long-period ground motion, TREM-Net stations") reads as if
both lack a counterpart, but its own item 4 says `/node/health` maps to the
station layer, and the measurement agrees: the station layer **is** the
counterpart. What differs is density — TREM-Net is a dense institutional
network, VREM has roughly five or six stations nationally plus phones.

The join, and its honesty constraint:

- position ← `NodeHealthView.latitude / longitude`, **null for an unregistered
  node** ("an unverified claim gets no map placement, not even a guess" —
  `net/src/types.ts:367`). A null position means no marker, not a guessed one.
- reading ← `NodeCoverage`, which is `measured { samples, peak_g }` **or**
  `unknown { reason: "no-data-yet" | "silent" | "out-of-window" }`. There is
  deliberately no `quiet` member: *"a node that has gone quiet has stopped
  reporting … that is a HEALTH event, not evidence of calm ground"*
  (`net/src/types.ts:332`).
- `peak_g` is `number | null`. **A null must never be rendered as intensity
  0.** `unknown` is a distinct display state from `not felt`, and collapsing
  them would make a silent node look like calm ground — the exact lie the type
  surface was built to make unrepresentable.

`RtsData.station[id] = { pga, i, alert }` is therefore fed from
`peak_g → MMI → mmiToIndex`, and a node with `coverage: "unknown"` is fed
nothing at all (its dot is absent or drawn as its own unknown state, decided
with GLM, who owns marker rendering).

### 4.3 LPGM — no counterpart, empty state

Long-period ground motion is a Taiwan-specific product with no VREM equivalent.
`processLpgmData` and `LpgmRelease` stay; nothing feeds them. Same for the
`COLOR.LPGM` ramp.

### 4.4 `EEW_AUTHOR = ["cwa"]`

`lib/constants.ts:92` filters the EEW stream to the CWA agency; `data.ts:405`
drops every other author. On the VREM-NET stream the equivalent gate is
already the NET's: `mayTrigger()` — only `anchor`/`confirm` sources at `live`
may ground an alert, and a `verify` source never does. **The adapter must not
re-implement that policy.** It feeds whatever the NET marks as an alert, and
the record's own `sources[].role` carries the reason. Re-deriving
author-trust client-side would be a second, divergent copy of a server rule —
the same defect class as a re-declared type.

---

## 5. Connection states, clock, replay

**Health.** `streamStatus()` currently answers for two streams. VREM-NET has
one stream plus per-source and per-node health, in the same vocabulary
(`connecting | live | stale | offline`, `net/src/types.ts:5` — the web client's
`FeedState` reuses it deliberately). The adapter maps NET health onto the
existing status lights rather than adding a second indicator. `last_data_time`
and `LAST_DATA_TIMEOUT_ERROR` (3 s) keep working unchanged.

**Clock.** TREM-Lite adopts the server's time from the SSE `: ping` heartbeat.
VREM-NET's `/stream` sends no ping and no timestamp on the wire, so this lane
must decide one of: keep the local clock and the existing SNTP path, or have
the NET emit a heartbeat the client can adopt. Reported as a question (§8) —
it is a NET-side change, and `net/**` is A2's closed lane.

**Replay.** Modes 2 and 3 are driven by `getData()` and by files under
`<appData>/replay`. Neither is a Taiwan feed, and both are part of what the
directive says stays. The file-replay path reads a saved
`{ rts, eew, intensity }` frame; once the adapter emits VREM records, a replay
file's `eew` entries are VREM records and the path keeps working — **provided
the adapter writes the same shape it reads.** That is a testable invariant, and
it belongs in the suite.

---

## 6. Tests, and the floor

The brief asks this lane to ship tests "so an `apps/pc` gate suite can exist;
specify the floor". Proposed, with the floor stated as the count that must run:

| Suite | What it pins | Floor |
|---|---|---|
| mapping | index↔MMI round-trip over all 10 indices and all 12 MMI levels, including the X/XI/XII saturation and the MMI I gap | 22 |
| mapping-honesty | no `−`/`+` sub-grade is ever emitted for a VREM datum; `unknown` ≠ `not-felt`; a null `peak_g` never becomes intensity 0 | 6 |
| adapter-connection | `live → stale → offline` transitions, `READY_MS`/`STALE_MS` behaviour, backoff, handover | 8 |
| adapter-frames | `StreamEvent` → `SseHandlers` dispatch; unknown event types ignored, never fatal | 6 |
| replay-roundtrip | an emitted frame re-read through the file-replay path yields the same records | 4 |

**Floor: 46**, to be asserted by `tool/verify.sh`'s `apps/pc` suite in Wave 3
with loud-skip semantics — EXECUTED(count/floor) or SKIPPED(reason), never a
silent pass. The android suite's rule applies: a build reporting zero tests and
exiting 0 is the failure this guard exists for.

---

## 7. What this lane will NOT do

- Not the map, not tiles, not the default view, not the region bbox — GLM's.
- Not the Spanish copy, not the about screen, not the product strings — Space
  Bunny's. The **wording** of intensity labels is hers; the **index↔MMI
  mapping and the label table's semantics** are mine (§8.1).
- Not `data.ts`'s state machine, expiry, mode switching, or replay machinery.
- Not `COLOR.INTENSITY`, `COLOR.LPGM`, `COLOR.EEW`, `COLOR.BOX`.
- Not `lib/http/**` or any Rust file — verified unnecessary in §2.
- Not the alert UI, rings, replay UI or audio. If the binding appears to
  require touching one, that is a report, not an edit.
- No new endpoint on the NET. `net/**` is closed; the adapter consumes
  `/stream`, `/alerts`, `/node/health` as they exist.

---

## 8. Questions that need a ruling before three lanes write

### 8.1 `lib/constants.ts` is a three-lane collision waiting to happen

`MAP.BOUNDS` (:96, GLM's default view) and `INTENSITY_LIST` (:107, mine) are
**eleven lines apart in one file**. `COLOR.INTENSITY` (:15) is presentation.
Three lanes editing one file is the thing this house does not do.

Options: **(a)** the orchestrator sequences single-file edits — GLM's bbox,
then my label semantics, then Space Bunny's wording — each in its own commit;
**(b)** the label table moves into the adapter, which is cleaner but is a
structural change and "add nothing, remove nothing" argues against it.
**Recommendation: (a)**, with the order fixed before any lane starts. I raise
it now rather than at the first conflict.

### 8.2 Who owns the intensity *strings*?

`int_to_string()` returns Chinese. Making it return `VI` is a scale fix
(mine); making it return Spanish prose is copy (Space Bunny's). Proposal: **I
land the mapping and the label table's structure with MMI Roman numerals
(`—`, `I`…`XII`); Space Bunny adjusts wording, including the es-VE descriptive
text, which already exists and is FUNVISIS-register in
`physics/mmi.ts:84`.** One writer per file per commit either way.

### 8.3 The clock, on the wire

VREM-NET's `/stream` has no heartbeat and no timestamp. Either the client keeps
its own clock, or the NET grows one. The second is a `net/**` change and A2's
lane is closed — so this needs a decision, not an edit. §5.

### 8.4 Wave 2's start gate

Wave 2 "starts only after Wave 1 reports". This document was written before
that, on purpose, because none of it needs the imported tree. **The adapter
commit waits for the import.** If the orchestrator would rather this brief land
with Wave 1's report than before it, say so and it moves.

---

## 9. Provenance

- Source: `repos/TREM-Lite @ e5c02b5` (read-only, unmodified).
- Host tree: `VREM @ 83b4e84`.
- Everything in §1, §2, §3 and §4 is a reading of the two trees, with the
  file and line named at each claim. Nothing here is from memory or inference
  except where it is labelled a question (§8).

---

## 10. The region ruling's two open questions, answered

`docs/pc-region-pipeline.md` — the owner's ruling that Venezuela routes through
`region.json` and never through `box.bin` — leaves two questions to this lane.
Both are measured against the tree **after** the binding landed
(`agent/pc-net`, `396d6a0`).

### 10.1 Does the Venezuelan path consume `rts.v1`? — No.

The ruling asks whether bypassing `box.bin` costs a **capability** or only some
paint, because `box.bin` has two consumers: the drawn overlay, and `boxOf()` —
"the `rts.v1` reader to tell which box a triggered station stands in".

`boxOf`'s **only** caller is `features/data/rtsV1.ts:105`, and `rtsV1.ts` now
has **no importers at all**: the binding replaced the `rts.v1` stream with
`/stream` + `/node/health`, and the readings come from `vrem/nodes.ts`. So the
station→box lookup is unreachable, and bypassing `box.bin` costs the VREM path
**nothing functional**. What is left is the drawn overlay — the accepted visual
cost — and `rtsFromNodes` emits `box: {}`, so nothing is highlighted. That is
the absence the ruling carves out for the Wave 3 gate.

### 10.2 Does the binding still consume `time.bin`? — Yes, and it is not
Taiwan geography.

`features/eew/waves.ts:18` builds its `EEWCalculator` from
`decodeTimeTable(time.bin)`, and `waves.ts` is live: `eew.ts`, `box.ts` and
`cross.ts` all import it. So `time.bin` is still consumed — by the P/S arrival
rings and the countdown, which the directive keeps.

That is fine, and worth stating plainly: `time.bin` is a **depth → P/S/R/D
travel-time relation** from a velocity model, not a Taiwanese place-name table.
It carries no geography, so no Venezuelan data needs to displace it — and, by
the ruling's own test, its values are non-negative, so it does not meet the
unsigned-varint constraint that stops `box.bin`.

### 10.3 Dead readers, named

`features/data/rtsV1.ts` and `features/data/intensityV1.ts` now have no
importers. They are the ExpTech wire readers for the two streams the binding
replaced. They are left in place here — deleting upstream modules is a separate,
independently revertable change — but they are dead, and a later commit should
remove them rather than leave them reading as live.
