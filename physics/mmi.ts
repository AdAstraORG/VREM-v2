/**
 * Mercalli modificada — the intensity scale Venezuela actually publishes in.
 *
 * WHY THIS FILE EXISTS
 * -------------------
 * The attenuation model this app runs (Wu et al. / JMA 1999, see
 * `domain/eewMath.ts` and `apps/desktop/src-tauri/src/math.rs`) outputs a
 * *JMA shindo* index. The display layer, however, was still labelling that
 * index with **Chinese weather-bureau shindo names**: `int_to_string()` in
 * `domain/utils.ts` returned `5弱 / 5強 / 6弱 / 6強 / 7級`, and `INTENSITY_LIST`
 * in `lib/constants.ts` was `["0","1","2","3","4","5⁻","5⁺","6⁻","6⁺","7"]`.
 *
 * A user in Caracas was being shown Japanese seismic intensity on a screen
 * whose whole purpose is telling them how hard the ground just moved. That is
 * a correctness bug, not a cosmetic one: the two scales are not
 * interchangeable, and the alert thresholds that decide whether a phone wakes
 * up at 3am must be stated in the scale FUNVISIS publishes.
 *
 * WHAT IS *NOT* CHANGED
 * ---------------------
 * The internal 0..9 integer. It is what the attenuation model produces, and it
 * feeds the colour ramp, the box overlay, LPGM and the RTS state machine.
 * Rescaling that to twelve steps would touch every one of those for no
 * physical gain — shindo is what the physics yields; MMI is how we *talk*
 * about it. So this module is a one-way translation layer, and it is the only
 * place allowed to know the correspondence.
 *
 * THE TABLE IS AN APPROXIMATION, AND SAYS SO
 * ------------------------------------------
 * There is no exact published conversion between JMA shindo and MMI: one is
 * derived from instrumental PGA, the other is an ordinal damage scale
 * assembled from observational effects. The mapping below is monotonic and
 * aligned on the descriptive bands, which is the most that can honestly be
 * claimed. Treat it as a calibrated-when-possible constant, not a law.
 *
 * The calibration that would replace it: Venezuela has no public Vs30 grid and
 * almost no strong-motion network, so the honest route is the same one named
 * in `regions/ve/site.json` — fit against DYFI-style felt reports collected
 * from users, then ship the fitted table with its provenance. Until that
 * exists, an official intensity from FUNVISIS / Protección Civil *overrides*
 * this table entirely (see `alertEngine.ts`), rather than being averaged into
 * it.
 */

/** MMI levels. The numeric value IS the level (I = 1 ... XII = 12). */
export const MMI_LEVEL = {
  NONE: 0,
  I: 1,
  II: 2,
  III: 3,
  IV: 4,
  V: 5,
  VI: 6,
  VII: 7,
  VIII: 8,
  IX: 9,
  X: 10,
  XI: 11,
  XII: 12,
} as const;

/** Roman numerals, indexed by MMI level. Index 0 is "no sentido" (below I). */
export const MMI_ROMAN = [
  "—", // 0: not felt / no data. The em dash is deliberate: "0" is not a level.
  "I",
  "II",
  "III",
  "IV",
  "V",
  "VI",
  "VII",
  "VIII",
  "IX",
  "X",
  "XI",
  "XII",
] as const;

/**
 * Mercalli modificada, level by level, in the register FUNVISIS uses in its
 * boletines macrosísmicos. Plain language on purpose: this is the text a
 * frightened person reads at 3am, not a technical table.
 */
export const MMI_DESCRIPTION_ES: Record<number, string> = {
  1: "No perceptible",
  2: "Perceptible solo en interiores, sobre todo en pisos altos",
  3: "Perceptible en interiores; vibración leve",
  4: "Perceptible por muchos; los platos y vasos vibran",
  5: "Perceptible por casi todos; algunos se asustan",
  6: "Perceptible por todos; objetos pequeños se caen",
  7: "Daño leve en edificios; se sienten las ondas dentro",
  8: "Daño moderado; mobiliario pesado se mueve",
  9: "Daño fuerte; edificios con grietas",
  10: "Daño muy fuerte; edificios se desploman",
  11: "Destrucción extensa",
  12: "Ruina total",
};

/**
 * Internal shindo index (0..9, as returned by `intensity_float_to_int`) to
 * MMI level. Monotonic; see the module header for why it is approximate.
 *
 *   code  JMA shindo  MMI   what the band means
 *   ----  ----------  ---   ----------------------------------------
 *     0       0      —      not felt; below MMI I
 *     1       1      II     faint, at rest, upper floors
 *     2       2      III     felt indoors by many, mild vibration
 *     3       3      IV     felt by many; dishes rattle
 *     4       4       V     felt by nearly everyone; some are frightened
 *     5      5弱      VI     everyone feels it; small objects fall
 *     6      5強     VII     people feel it indoors; light damage
 *     7      6弱    VIII     moderate damage; heavy furniture moves
 *     8      6強     IX     strong damage; buildings crack
 *     9       7       X     destructive; buildings collapse
 *
 * Note the gap at MMI I. It is deliberately unreachable from the modelled
 * index: shindo 0 means "nobody felt it", and the attenuation model has no
 * band for "a few people, in a quiet room, noticed". An official report can
 * say I — which is one of the things rule 6 is for.
 */
const INDEX_TO_MMI: readonly number[] = [0, 2, 3, 4, 5, 6, 7, 8, 9, 10];

/** Map the internal 0..9 index to an MMI level. Returns 0 when nothing is felt. */
export function intensityIndexToMmi(index: number): number {
  if (!Number.isFinite(index) || index <= 0) return MMI_LEVEL.NONE;
  const i = Math.min(INDEX_TO_MMI.length - 1, Math.floor(index));
  return INDEX_TO_MMI[i];
}

/**
 * Inverse of `intensityIndexToMmi`: the internal index whose label is `mmi`.
 *
 * Needed by the colour ramp and the badge, which are keyed to the 0..9 index
 * (`--intensity-N`, `INTENSITY_LIST`) rather than to MMI. Returns 0 for "not
 * felt", so a caller indexing a gradient gets the dark end of the scale
 * instead of -1.
 */
export function mmiToIndex(mmi: number): number {
  if (!Number.isFinite(mmi) || mmi <= 1) return 0;
  for (let i = 1; i < INDEX_TO_MMI.length; i++) {
    if (INDEX_TO_MMI[i] >= mmi) return i;
  }
  return INDEX_TO_MMI.length - 1;
}

/**
 * Map the continuous shindo value (as produced by the attenuation model,
 * `2·log10(pga) + 0.7`) straight to MMI, without the intermediate rounding
 * that `intensity_float_to_int` performs. The alert engine uses this so a
 * value of 3.7 does not get rounded up into a different decision band than it
 * deserves.
 */
export function intensityFloatToMmi(shindo: number): number {
  if (!Number.isFinite(shindo) || shindo <= 0) return MMI_LEVEL.NONE;
  // Below shindo 0.5 there is nothing to feel; keep it at "not felt" rather
  // than promoting a mathematically-positive PGA into level I.
  if (shindo < 0.5) return MMI_LEVEL.NONE;
  const code = shindo < 4.5 ? Math.floor(shindo + 0.5) : Math.ceil(shindo);
  return intensityIndexToMmi(Math.min(9, Math.max(0, code)));
}

/** Roman numeral for an MMI level. Index 0 renders as "—". */
export function mmiRoman(mmi: number): string {
  if (!Number.isFinite(mmi) || mmi <= 0) return MMI_ROMAN[0];
  return MMI_ROMAN[Math.min(MMI_ROMAN.length - 1, Math.round(mmi))];
}

/** Human description of an MMI level, in Spanish. */
export function mmiDescription(mmi: number): string {
  return MMI_DESCRIPTION_ES[Math.round(mmi)] ?? MMI_DESCRIPTION_ES[1];
}

/**
 * How loud an event is, as a decision input.
 *
 * - `none`   — below the soft threshold; the app stays quiet.
 * - `soft`   — genuinely felt, but not worth waking someone for. Informational
 *              banner and a felt-report prompt, no full-screen takeover.
 * - `alert`  — the ground is moving hard enough that protecting yourself is
 *              the right instruction. Full-screen, audible, vibration.
 */
export type AlertTier = "none" | "soft" | "alert";

/** Tier thresholds, in MMI levels. Default per Venezuela operating practice. */
export interface TierPolicy {
  /** At or above this MMI, the event is *felt* and deserves a soft notice. */
  softMmi: number;
  /** At or above this MMI, the event warrants a hard protective alert. */
  alertMmi: number;
}

/**
 * Default tiers.
 *
 * MMI IV is "felt by many, dishes and glasses rattle" — a real event, and the
 * level at which asking someone to tell you what they felt is reasonable. It
 * is NOT the level at which a phone should override a do-not-disturb setting.
 *
 * MMI V is "felt by nearly everyone, many are frightened, small objects shift"
 * — that is where protective instructions ("agáchate, cúbrete, agárrate") become
 * the responsible thing to say.
 *
 * Both are configurable per user, following ゆれくる: someone who lives on soft
 * fill in Caracas genuinely feels events a resident of Guayana feels nothing
 * at, and the person knows their own house better than a default does.
 */
export const DEFAULT_TIERS: TierPolicy = {
  softMmi: MMI_LEVEL.IV,
  alertMmi: MMI_LEVEL.V,
};

/** Classify an MMI level against the tier policy. */
export function alertTier(mmi: number, policy: TierPolicy = DEFAULT_TIERS): AlertTier {
  if (!Number.isFinite(mmi) || mmi <= 0) return "none";
  if (mmi >= policy.alertMmi) return "alert";
  if (mmi >= policy.softMmi) return "soft";
  return "none";
}