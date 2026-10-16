/**
 * The predicted intensity field — VREM's own, over Venezuela's municipios.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * The fork inherited `domain/eewMath.ts`, which produced the per-town predicted
 * intensity by evaluating a **Taiwan-trained ONNX model**
 * (`static/models/intensity_ml_v1.onnx`, 14.7 MB, 2 800 trees) over **368
 * Taiwan towns** — in Rust on the desktop (`src-tauri/src/ml_intensity.rs`,
 * 979 lines, plus `math.rs`, 263) and in a web worker on the web. A Venezuelan
 * earthquake rendered through that would be answered over a grid holding not
 * one Venezuelan town, by a model fitted on ground motion it had never seen.
 *
 * VREM already has the right predictor, and the gate already covers it:
 * `physics/shaking.ts::estimateShaking` — the Wu-group PGA relation with the
 * JMA PGV branch above shindo 4.5, regionally calibrated against 32 observed
 * (M, R, PGV) pairs from the EarthScope archive (`wu-attenuation@2-ve`), under
 * 44 physics tests. This module applies it from the hypocentre to every
 * municipio centroid and returns the shape `estimate.ts` already consumes.
 *
 * WHAT DOES NOT MOVE
 * ------------------
 * The **shape**. `EewArea` is `{ area: Record<code, { dist, level }> }`, with
 * `level` the fork's 0..9 display index — the index the colour ramp, the sprite
 * labels and the RTS state machine are keyed to. This module produces that
 * shape and nothing else, so `estimate.ts`'s merge, paint and alert logic is
 * untouched and the swap is one import.
 *
 * THE CAVEAT TRAVELS WITH THE NUMBERS (N18)
 * -----------------------------------------
 * The chain is calibrated for Venezuela only **partial**: the PGV branch over
 * `R_hypo >= 72 km`. The PGA branch, the near field below 30 km and the site
 * term are constrained by no Venezuelan data — the Caracas valley keeps its
 * declared blind zone. So the field is an order-of-magnitude estimate and only
 * its relative pattern is good, which is why `web/src/intensity.ts` colours by
 * **tier** rather than by level: a twelve-step ramp would spend the eye's
 * discrimination on precision the model does not have.
 *
 * A number like that must not arrive bare. So the provenance is returned
 * **beside** the area, not inside it — the discipline `vrem/record.ts` applies
 * to a magnitude, and for the same reason: TREM-Lite's display model has no
 * field for it, and dropping it at the type boundary is how a caveat vanishes.
 * `AreaEstimate` is shaped so the area cannot be taken without it.
 */

import type { EewArea } from "../domain/eewMath";
import { region, regionReady, type Region } from "../domain/region";
import { displayIndexForMmi } from "./intensity";
import { estimateShaking } from "./physics";

/**
 * The `model_ref` this predictor stamps on what it produces.
 *
 * Three places name this string and they must agree: here, `web/src/model.ts`
 * (`GROUND_MOTION_MODEL_REF`) and `physics/shaking.ts`'s header. It is data,
 * not code, so nothing makes a drift a compile error — `test/area.test.ts`
 * reads all three and asserts they match, the way `test_code_lockstep` pins the
 * D6 vocabulary in its four places.
 */
export const GROUND_MOTION_MODEL_REF = "wu-attenuation@2-ve";

/** A point the field is evaluated at. The shape `domain/region` decodes to. */
export interface Town {
  code: number;
  lat: number;
  lon: number;
}

/**
 * N18's caveat, as data.
 *
 * `partial` is a bare `true` on purpose: there is no fully-calibrated variant
 * for it to be confused with, so a boolean that can hold one value is the
 * honest type. The uncalibrated domains are **spelled out** rather than
 * summarised, because "partially calibrated" with no location is the kind of
 * hedge that reads as a disclaimer instead of a statement — absence with a
 * stated reason, applied to a model (D6).
 */
export interface AreaProvenance {
  kind: "model";
  ref: string;
  partial: true;
  /** The part of the chain Venezuelan data *does* constrain. */
  calibrated: string;
  /** The parts no Venezuelan data constrains. */
  uncalibrated: readonly string[];
  /** One clause, for a log line or a caption. */
  note: string;
}

export const AREA_PROVENANCE: AreaProvenance = {
  kind: "model",
  ref: GROUND_MOTION_MODEL_REF,
  partial: true,
  calibrated: "rama PGV, R_hypo >= 72 km",
  uncalibrated: ["rama PGA", "campo cercano (< 30 km)", "término de sitio"],
  note: "forma cerrada Wu/JMA 1999 sobre el retículo municipal venezolano",
};

/** The predicted field, and the provenance that must travel with it. */
export interface AreaEstimate {
  area: EewArea["area"];
  provenance: AreaProvenance;
}

/**
 * The field at every point, in one pass.
 *
 * Pure, and it takes the grid as an argument rather than reading `region`: the
 * predictor is physics over a list of coordinates, and keeping the data source
 * out of it is what makes this testable without a map, a bundler or a network.
 *
 * Non-finite inputs are not skipped — the whole call throws, as `mlWorker.ts`
 * did (`"the trees need finite features: a garbled report fails rather than
 * paint a plausible-looking map"`). `estimate.ts` catches it and leaves the map
 * unpainted, which is the honest outcome for a report we cannot evaluate.
 *
 * A town whose centroid sits exactly on the hypocentre is **not** special-cased
 * here: `estimateShaking` guards `hypocentralKm <= 0` itself and answers
 * `MMI_LEVEL.NONE`, so such a town reads "not felt" rather than dividing by
 * zero. That guard is the physics module's and is deliberately not duplicated.
 */
export function areaFromTowns(
  towns: readonly Town[],
  lat: number,
  lon: number,
  depth: number,
  mag: number,
): EewArea["area"] {
  if (![lat, lon, depth, mag].every(Number.isFinite)) {
    throw new Error(`non-finite EEW M${mag} ${depth}km`);
  }
  const area: EewArea["area"] = {};
  for (const town of towns) {
    const shaking = estimateShaking({ lat, lon }, { lat: town.lat, lon: town.lon }, depth, mag);
    area[town.code] = {
      // `dist` is the hypocentral distance, as `EewAreaEntry` documents and as
      // the ML evaluator reported it.
      dist: shaking.hypocentralKm,
      level: displayIndexForMmi(shaking.mmi),
    };
  }
  return area;
}

/** Every municipio in a decoded region table, flattened into one list. */
export function gridOf(region: Region): Town[] {
  return Object.values(region).flatMap((city) => Object.values(city));
}

/**
 * Where the predictor's grid comes from.
 *
 * A function rather than a direct read of the imported table, for the same
 * reason `areaFromTowns` takes its towns as an argument: it keeps the data
 * source out of the physics, and it lets a test hand in a grid. It also states
 * the one thing the region table is **not** — synchronous. `region.bin` decodes
 * asynchronously, so a cold start that read `region` directly would evaluate the
 * field over an empty set and report "nothing felt" across a country it had not
 * loaded yet.
 */
export type GridSource = () => Promise<readonly Town[]>;

/** The production grid: the loaded region table, awaited. */
export const regionGrid: GridSource = async () => {
  await regionReady;
  return gridOf(region);
};

/**
 * The predicted intensity field for one hypocentre.
 *
 * `grid` defaults to the loaded region table, and is a parameter only so the
 * wiring is reachable from a test — production never passes it.
 */
export async function vremAreaIntensity(
  lat: number,
  lon: number,
  depth: number,
  mag: number,
  grid: GridSource = regionGrid,
): Promise<AreaEstimate> {
  return {
    area: areaFromTowns(await grid(), lat, lon, depth, mag),
    provenance: AREA_PROVENANCE,
  };
}
