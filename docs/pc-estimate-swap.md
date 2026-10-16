# Scoping: the predicted-intensity swap in `features/estimate/`

**Analysis only, awaiting a ruling.** Nothing here has been acted on. The
directive is that a fourth change is reported and waits, and this is a report.

Wave 2, Deepseek lane. Source read: `apps/pc @` the import of TREM-Lite
`e5c02b5`.

---

## 0. A correction to my earlier report

I wrote that "`estimate.ts` runs the Taiwan attenuation model". Measured, that
is imprecise in a way that matters, so it is corrected before anyone acts:

- `estimate.ts:36` calls **`eewAreaIntensity()`** from `domain/eewMath.ts`.
- `eewMath.ts` is a wrapper around a **Taiwan-trained ONNX model**,
  `packages/core/static/models/intensity_ml_v1.onnx` — **14 708 152 bytes**,
  SHA-256 `cf2969c8…`. On desktop it is evaluated in Rust
  (`apps/desktop/src-tauri/src/ml_intensity.rs`, 979 lines, plus `math.rs`,
  263); on the web, in `mlWorker.ts`, whose own header says *"each EEW update
  runs 368 towns through 2 800 trees"*.
- **`physics/shaking.ts` is not what `estimate.ts` calls.** It is the
  *replacement candidate*.

And the orchestrator's note is correct: `domain/eewMath.ts` and
`src-tauri/math.rs` are **fork** paths — they resolve under `apps/pc/`, not
under `physics/`. `physics/mmi.ts`'s header cites them as fork paths, and they
have been read that way here.

## 1. What it does

`estimate.ts` subscribes to the alert lifecycle and paints a predicted
intensity per town:

```
EewRelease / EewUpdate            estimate.ts:181-182
  → eewAreaIntensity(lat, lon, depth, mag)        :36
      → { area: { townCode: { dist, level } } }   eewMath.ts:21-31
  → mergeEqArea(area, eq.area)     :94   the report's own area overrides
  → mergedArea.max_i
  → paintTowns(map, townColors(...))  :119   the map's town fill
  → level >= 5  →  EewNewAreaAlert    :94-95  a city-wide alert
```

`level` is the **same 0..9 display index** the rest of the client renders
(`eewMath.ts:24`: "Predicted CWA level 0-9"). That is the good news: whatever
produces it, everything downstream — `INTENSITY_LIST`, `townColors`, the
sprites — is already MMI after this wave's commits.

## 2. What is Taiwan about it — three separable pieces

| # | Piece | Where | Owner |
|---|---|---|---|
| **A** | The **predictor**: a 14 MB Taiwan-trained model, 368 Taiwan towns, 2 800 trees | `eewMath.ts`, `mlWorker.ts`, `ml_intensity.rs`, `math.rs`, `static/models/` | this lane (binding) |
| **B** | The **grid**: Taiwan's town codes and polygons — the thing A iterates and the map paints | `src/data/region.bin` (10 512 B) via `@/domain/region` | **GLM** (`data/region/`, the directive's own assignment) |
| **C** | The **threshold and the naming**: `level >= 5` fires a city alert; `search_loc_name` names it | `estimate.ts:94-95`, `domain/utils.ts` | shared — the threshold is a decision, the names are copy |

They are separable, and that matters: A cannot be swapped before B exists.

## 3. Size of the swap

VREM's replacement already exists and is already tested:

| | Upstream | VREM's |
|---|---|---|
| Method | ONNX gradient-boosted ensemble, 2 800 trees | closed-form attenuation, `physics/shaking.ts::estimateShaking` |
| Payload | **14 MB model**, downloaded on first launch | none |
| Evaluator | **1 242 lines of Rust** + a web worker | ~50 lines of TypeScript, already in `physics/` |
| Grid | 368 Taiwan towns | Venezuela's municipios — GLM's data |
| Tests | none in the fork | **44** physics tests, in the house gate |

So the swap **removes** 14 MB and 1 242 lines of Rust from the delivery path
and replaces them with a function that is already covered by the gate. That is
the strongest argument for doing it, and it is a *deletion* of Taiwan code, not
an addition.

## 4. Options

**1 — Replace the predictor, keep the shape. (Recommended.)**
A `vrem/area.ts` evaluates `estimateShaking` from the hypocentre to each
municipio centroid and returns the same `EewArea` shape
(`Record<code, { dist, level }>`, `level = displayIndexForMmi(mmi)`).
`estimate.ts` changes its import and nothing else: its merge, paint and alert
logic is untouched, and the shape is the contract.
*Cost:* small. *Risk:* `physics/shaking.ts` is `partial`-calibrated (N18: the
PGV branch only, `R_hypo >= 72 km`; the near field is not). That caveat must
travel with the numbers, exactly as `web/` already does it.

Near-field, checked rather than assumed: `estimateShaking` guards
`hypocentralKm <= 0` and returns `MMI_LEVEL.NONE` — *"a non-positive magnitude
is not a weak earthquake, it is a bad reading. Anything downstream that treats
it as real produces confident nonsense"* (`shaking.ts:164-171`). So there is no
division by zero, and a municipio whose centroid sits exactly on the
hypocentre reads "not felt" rather than garbage. That is the safe direction,
and it should be stated on screen rather than left implicit.

**2 — Drop the local prediction; feed `eq.max` from the NET.**
The town-colouring surface goes to its empty state and `eq.max` comes from the
record, closing the `HOLE_MAX_INTENSITY` this lane already named.
*Cost:* smallest. *Loss:* the predicted felt area, which is a feature the
`web/` client already ships in a different form (`web/src/fronts.ts`: wavefront
rings plus predicted felt area). So VREM has this capability — it is simply
implemented elsewhere.

**3 — Leave it running.** Not an option. `estimate.ts` subscribes to
`EewRelease`/`EewUpdate`, so VREM events *will* reach it, and a Venezuelan
earthquake would be rendered through a Taiwan model in silence. The
orchestrator's words, and correct.

**Recommendation: 1, staged.** It keeps the feature, deletes the most Taiwan
code of any option, and reuses a model the house already tests. If the ruling
is to spend nothing on the predicted area this wave, **2** is the honest
fallback and costs one import.

## 5. The blocker

**B — GLM's region data.** `eewAreaIntensity` iterates `region`'s towns
(`eewMath.ts:74`), and the map paints those codes. Until `region.bin` is
Venezuelan there is no grid for any predictor to evaluate over. So this is
gated on the same lane the directive already gave GLM, and it cannot start
before it.

## 6. Two things that must not be forgotten

- **The eager download.** `initEstimate()` calls `prepareIntensityModel()` at
  startup (`estimate.ts:180`), which fetches and SHA-checks the **14 MB Taiwan
  model** before any earthquake exists. If the predictor is swapped, that call
  must go with it — otherwise the app downloads a model it never evaluates.
  This is the single most concrete cost of leaving the swap half-done.
- **The artifacts stay — the model did not.** `mlWorker.ts`, `mlIntensity.ts`,
  `ml_intensity.rs` and `math.rs` become unreachable but are **not removed** —
  "add nothing, remove nothing". The **file** was removed later, on the owner's
  order: `apps/web/vite.config.ts` points `publicDir` at `packages/core/static`,
  so the web shell copied the 14 708 152-byte model verbatim — 86% of a 17 MB
  payload — while no import reached it. Recover it with
  `git cat-file blob 68d41baa` (sha256 `cf2969c8…b5517`, the value
  `ml_intensity.rs` still checks a download against). Its four parity tests and
  the golden corpus they read left with it; `level_bounds` (pure) stayed, and
  the town table's count and code-uniqueness guard was rewritten to read
  `region.bin` directly.

## 7. What this lane will not do

Nothing in this document, until the ruling arrives. It is a scope question — a
possible fourth change — and the directive is explicit that a lane reports and
waits. If the ruling is "swap it", the work is one new module plus one changed
import, blocked on GLM's grid.

## 8. Resolved: the desktop no longer downloads it

The swap removed the **web's** eager download — `initEstimate()` no longer calls
`prepareIntensityModel()`. The **desktop's** was in Rust and survived it:
`lib.rs:95` spawned `ml_intensity::prepare(dir.join("models"), client)` on every
startup, so a desktop install fetched 14.7 MB on first launch for a command
(`math::eew_area_intensity`, registered at `lib.rs:206`) that nothing invokes any
more. Deleting the repository's copy did not stop it — `prepare` fetches from the
upstream URLs in `SOURCES`, and the SHA-256 it checks is the same file.

**That spawn is now gone** (owner's order, after the model deletion landed). The
command and `ml_intensity.rs` are left **dormant** rather than deleted: reviving
them is restoring the spawn, and whether to extirpate the whole Rust path is the
owner's call after the wave. The absence is stated in the code, not implied.
