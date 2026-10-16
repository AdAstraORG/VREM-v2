/**
 * The intensity scale, for the PC client.
 *
 * WHY THIS MODULE EXISTS
 * ----------------------
 * TREM-Lite displays **CWA shindo grades** — `INTENSITY_LIST` is
 * `["0","1","2","3","4","5⁻","5⁺","6⁻","6⁺","7"]` and `int_to_string()`
 * returns `5弱 / 5強 / 6弱 / 6強 / 7級`. VREM computes **MMI**, which is what
 * FUNVISIS publishes and the only scale a Venezuelan user can act on.
 *
 * `physics/mmi.ts` records that exact substitution as a bug already fixed once,
 * and names the two files it was fixed in — the same two files, by path, that
 * the fork inherits. This module is that fix applied to the PC client: the
 * single place the fork is allowed to know the correspondence.
 *
 * WHAT DOES NOT MOVE
 * ------------------
 * The internal 0..9 index. `physics/mmi.ts` refused to rescale it to twelve
 * steps because it feeds the colour ramp, the box overlay, LPGM and the RTS
 * state machine; the fork's ramp (`COLOR.INTENSITY`) is also ten steps, and
 * `IntensityBadge.tsx` derives one style per entry. So the index stays, the
 * ramp stays, the state machine stays, and only the *naming* moves.
 *
 * WHAT IS LOSSY, AND WHY THAT IS STATED RATHER THAN HIDDEN
 * --------------------------------------------------------
 * Two places the 0..9 index cannot carry the MMI it came from. Both are
 * properties of the index, not of this code, and both are surfaced by a
 * function here rather than left for a reader to discover:
 *
 *   - **The ceiling saturates.** MMI X, XI and XII all land on index 9. CWA's
 *     scale ends at 7級; MMI runs to XII. The display shows the top of its
 *     ramp and the record keeps the true MMI — a clamp with a stated reason,
 *     never a silent one (D6).
 *   - **The gap at MMI I.** `INDEX_TO_MMI` starts `[0, 2, ...]`, so MMI I is
 *     unreachable from any index. A modelled value can never be I — that is
 *     deliberate in `physics/mmi.ts` ("the attenuation model has no band for
 *     'a few people, in a quiet room, noticed'") — but an *authoritative*
 *     report can say I, and when it does this client must not silently render
 *     it as "—".
 *
 * The sub-grades are the third and loudest: MMI has no `⁻`/`⁺` distinction, so
 * emitting one would assert a half-step resolution no VREM measurement
 * produced. `INTENSITY_LABELS` cannot contain one, and the test suite says so.
 */

import {
  intensityFloatToMmi,
  intensityIndexToMmi,
  MMI_LEVEL,
  mmiRoman,
  mmiToIndex,
} from "./physics";

/** The fork's display index: ten steps, 0..9. Not this module's to change. */
export const DISPLAY_INDEX_MIN = 0;
export const DISPLAY_INDEX_MAX = 9;

/** The highest MMI the display index can name — MMI X. */
export const MMI_CEILING = intensityIndexToMmi(DISPLAY_INDEX_MAX);

/**
 * MMI → the fork's display index. Saturation above MMI X is the index's, not
 * an error: see `isSaturated`.
 */
export function displayIndexForMmi(mmi: number): number {
  return mmiToIndex(mmi);
}

/** The fork's display index → MMI. Index 0 means "nothing to name". */
export function mmiForDisplayIndex(index: number): number {
  return intensityIndexToMmi(index);
}

/**
 * The label table, **derived** from `physics/mmi.ts` rather than written out.
 *
 * Index `i` names MMI `mmiForDisplayIndex(i)`, so the table cannot drift from
 * the model: adding a level to `INDEX_TO_MMI` changes this, and nothing else
 * needs to know. `lib/constants.ts` carries the same ten strings as a literal
 * because it is a leaf module that must not import across the tree; a lockstep
 * test pins the two together, the way `test_code_lockstep` pins the D6
 * vocabulary in its four places.
 *
 * Result: `["—","II","III","IV","V","VI","VII","VIII","IX","X"]`.
 */
export const INTENSITY_LABELS: readonly string[] = Array.from(
  { length: DISPLAY_INDEX_MAX - DISPLAY_INDEX_MIN + 1 },
  (_, index) => mmiRoman(intensityIndexToMmi(index)),
);

/** Label for a display index. Out-of-range indices clamp to the ramp's ends. */
export function labelForDisplayIndex(index: number): string {
  if (!Number.isFinite(index)) return INTENSITY_LABELS[DISPLAY_INDEX_MIN];
  const clamped = Math.min(DISPLAY_INDEX_MAX, Math.max(DISPLAY_INDEX_MIN, Math.floor(index)));
  return INTENSITY_LABELS[clamped];
}

/** True when the MMI is above what the display index can name (X < mmi). */
export function isSaturated(mmi: number): boolean {
  return Number.isFinite(mmi) && mmi > MMI_CEILING;
}

/**
 * True when the index cannot name this MMI — the round-trip fails.
 *
 * Two different things make it fail, and they are not the same finding:
 *
 *   - **MMI I**, the interior gap: a real level with no modelled index behind
 *     it, reachable from an authoritative report but never from the model.
 *   - **MMI XI and XII**, which saturate onto the ceiling. `isSaturated` is the
 *     narrower question ("is the display showing less than the MMI says?") and
 *     this is the wider one ("can the index name it at all?"), so saturation
 *     implies unreachable and not the reverse. A caller that needs to tell the
 *     two apart asks both.
 */
export function isUnreachableFromIndex(mmi: number): boolean {
  if (!Number.isFinite(mmi) || mmi <= MMI_LEVEL.NONE) return false;
  return intensityIndexToMmi(displayIndexForMmi(mmi)) !== Math.round(mmi);
}

// --- a node's measurement → a displayable level ----------------------------

/** Gal per g. A unit conversion, not a model: 1 g = 980.665 cm/s². */
export const GAL_PER_G = 980.665;

/**
 * PGA (gal) → shindo, the relation `physics/shaking.ts` names at its header:
 * `shindo = 2·log10(PGA) + 0.7`.
 *
 * That relation is **Taiwan-lineage** — `shaking.ts` says so itself ("the
 * Taiwan EEW attenuation relation, Wu-group lineage"). It is not imported from
 * Taiwan here; it is VREM's own documented model, inherited and acknowledged,
 * and it is the only PGA→intensity path the house has. Stated plainly because
 * a reader is entitled to know which link of the chain came from where.
 */
export function shindoFromPgaGal(pgaGal: number): number {
  if (!Number.isFinite(pgaGal) || pgaGal <= 0) return Number.NEGATIVE_INFINITY;
  return 2.0 * Math.log10(pgaGal) + 0.7;
}

/** A node's peak ground acceleration (g) → MMI, through the relation above. */
export function mmiFromPeakG(peakG: number): number {
  if (!Number.isFinite(peakG) || peakG <= 0) return MMI_LEVEL.NONE;
  return intensityFloatToMmi(shindoFromPgaGal(peakG * GAL_PER_G));
}

/**
 * Why a node has no level to show.
 *
 * Stable codes, not prose — the same discipline as the calibration vocabulary
 * (D6): a consumer renders the code, and the wording belongs to the i18n
 * layer. Absence with a stated reason, applied to a map marker.
 */
export type NodeIntensityReason = "no-coverage" | "no-peak" | "implausible-peak";

/**
 * A node's contribution to the station layer: a level, or an explicit unknown.
 *
 * **`unknown` is not `not-felt`.** `NodeCoverage` deliberately has no `quiet`
 * member — "a node that has gone quiet has stopped reporting … that is a
 * HEALTH event, not evidence of calm ground" (`net/src/types.ts`). Collapsing
 * a silent node into intensity 0 would make a dead sensor look like still
 * ground, which is the exact lie the type surface was built to make
 * unrepresentable. So a null peak never becomes a level, and the reason
 * travels with it.
 */
export type NodeIntensity =
  | { kind: "unknown"; reason: NodeIntensityReason }
  | { kind: "level"; mmi: number; index: number; label: string; saturated: boolean };

/**
 * A node's coverage and peak → a displayable level, or a stated unknown.
 *
 * `coverage` is passed in rather than inferred so that the *caller* cannot
 * accidentally treat a silent node as measured: the argument is required and
 * its `unknown` arm short-circuits before `peakG` is even read.
 */
export function nodeIntensity(
  peakG: number | null | undefined,
  coverage: "measured" | "unknown",
): NodeIntensity {
  if (coverage === "unknown") return { kind: "unknown", reason: "no-coverage" };
  if (peakG === null || peakG === undefined) return { kind: "unknown", reason: "no-peak" };
  if (!Number.isFinite(peakG) || peakG < 0) return { kind: "unknown", reason: "implausible-peak" };
  const mmi = mmiFromPeakG(peakG);
  return {
    kind: "level",
    mmi,
    index: displayIndexForMmi(mmi),
    label: labelForDisplayIndex(displayIndexForMmi(mmi)),
    saturated: isSaturated(mmi),
  };
}
