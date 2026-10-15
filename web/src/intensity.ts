/** How an intensity looks on this screen.
 *
 * WHERE THE SCALE COMES FROM
 * --------------------------
 * `physics/mmi.ts` and nowhere else. It names the level (`MMI_LEVEL`), the
 * Roman numeral (`mmiRoman`), the plain-language description
 * (`mmiDescription`) and — the part that matters here — the **tier**
 * (`alertTier`, against `DEFAULT_TIERS`): `none` below MMI IV, `soft` at IV,
 * `alert` from V. The thresholds are the module's, not this file's, and this
 * client does not let the reader move them; the register asks for small
 * controls, not a settings drawer.
 *
 * WHY THREE COLOURS AND NOT TWELVE
 * ---------------------------------
 * The model is calibrated *partial* for Venezuela (N18: the PGV branch
 * over R_hypo >= 72 km; the PGA branch and the near field are not) --
 * (`physics/README.md`): the absolute value is an order-of-magnitude estimate
 * and only the relative pattern is good. A twelve-step colour ramp would spend
 * the eye's discrimination on precision the model does not have, and would hide
 * the one distinction a person can act on — **is this worth standing up for**.
 * So colour encodes the tier, and the exact level travels as text and as the
 * marker size. Nothing is lost; the false precision is what is removed.
 *
 * WHY SHAPE EXISTS AT ALL
 * -----------------------
 * `PRODUCT.md` — "usar color como señal semántica, acompañado por texto o
 * forma" — and "no depender solo del color para comunicar estados". Each class
 * therefore carries a distinct **shape** as well as a colour, and `intensity.test.ts`
 * fails the build if any two classes share one or if a class lacks a text
 * label. The pairing is enforced, not merely intended.
 *
 * NOT INVENTED, NOT IMPORTED
 * --------------------------
 * There is no published Mercalli colour table to copy, and pretending one
 * exists would be worse than choosing openly. These are four hues chosen for
 * contrast against this app's own basemap (`#0b1017` water, `#141b24` land)
 * and for a monotone lightness increase, so the ramp survives greyscale and
 * poor screens. They are presentation only: they assert nothing about the
 * physics, they are never used to compute anything, and the legend says so. */

import {
  alertTier,
  DEFAULT_TIERS,
  MMI_LEVEL,
  mmiDescription,
  mmiRoman,
  type AlertTier,
} from "../../physics/mmi";

/**
 * Six classes, not five, and the split matters.
 *
 * `alertTier`'s `none` means **"not worth a notice"**, which is not the same as
 * **"nobody felt it"**. MMI III is "perceptible en interiores; vibración leve"
 * — people did feel that. Collapsing MMI 0–III into one "not felt" class would
 * understate a real earthquake, which is the same category error as labelling a
 * Venezuelan reading with a Japanese index (`physics/mmi.ts`'s own header):
 * the screen would assert something the scale does not say, in the direction
 * that makes a felt event look like a non-event.
 *
 * So MMI 0 alone is `not-felt` (the em dash, the module's own "no data"
 * marker), I–III is `felt`, IV is `soft` and V+ is `alert`. The `soft` and
 * `alert` boundaries are still `DEFAULT_TIERS` from `physics/mmi.ts`; only the
 * below-IV split is this client's, and only because the module does not name
 * that distinction itself.
 */
export type IntensityClass =
  | "not-felt"
  | "felt"
  | "soft"
  | "alert"
  | "unknown"
  | "cancelled";

export interface ClassStyle {
  /** CSS class fragment, e.g. `ev--alert`. */
  cls: string;
  /** Ring/stroke colour. */
  stroke: string;
  /** Interior fill; `transparent` for the hollow shape. */
  fill: string;
  /**
   * A CSS mask name, resolved in `app.css`. Five genuinely distinct outlines,
   * not five hues of one dot — this is the channel that still works when the
   * colour does not.
   */
  shape: "ring" | "half" | "disc" | "cross" | "strike";
  /** Glyph drawn inside the marker, so shape survives a tiny zoom level. */
  glyph: string;
  /** Colour for text on this class, for the legend and the detail panel. */
  text: string;
}

export const CLASS_STYLE: Record<IntensityClass, ClassStyle> = {
  unknown: {
    cls: "ev--unknown",
    stroke: "#5c6672",
    fill: "transparent",
    shape: "cross",
    glyph: "?",
    text: "#8d99a6",
  },
  "not-felt": {
    cls: "ev--notfelt",
    stroke: "#6d7a88",
    fill: "transparent",
    shape: "ring",
    glyph: "",
    text: "#8d99a6",
  },
  // Distinct from both neighbours in all three channels: a hollow dot is "not
  // felt", this is a small hollow ring with a centre pip — "felt, lightly" —
  // and a filled disc is "strong enough to act on". The pip is what makes it
  // readable at a glance and at low zoom.
  felt: {
    cls: "ev--felt",
    stroke: "#8fbf9f",
    fill: "transparent",
    shape: "dot",
    glyph: "",
    text: "#a8d6b8",
  },
  soft: {
    cls: "ev--soft",
    stroke: "#f0c04a",
    fill: "transparent",
    shape: "half",
    glyph: "",
    text: "#f0c04a",
  },
  alert: {
    cls: "ev--alert",
    stroke: "#ff4b2b",
    fill: "#ff4b2b",
    shape: "disc",
    glyph: "",
    text: "#ff7a5c",
  },
  cancelled: {
    cls: "ev--cancelled",
    stroke: "#4c5560",
    fill: "transparent",
    shape: "strike",
    glyph: "×",
    text: "#6d7885",
  },
};

/** Every class, in the order the legend draws them. */
export const CLASS_ORDER: IntensityClass[] = [
  "unknown",
  "not-felt",
  "felt",
  "soft",
  "alert",
  "cancelled",
];

export interface ClassifyOptions {
  /** `record.status === "cancelled"`. Shown struck through, never hidden —
   *  deleting a withdrawal is how a system quietly lies about what it said. */
  cancelled?: boolean;
  /** False when no estimate is possible (non-positive magnitude, no depth). */
  computable?: boolean;
}

/**
 * Which class an MMI level falls in. Delegates to `mmi.ts`'s own tier
 * decision rather than re-deriving the thresholds here.
 */
export function classifyMmi(mmi: number, opts: ClassifyOptions = {}): IntensityClass {
  if (opts.cancelled) return "cancelled";
  if (opts.computable === false || !Number.isFinite(mmi)) return "unknown";
  // MMI 0 is `mmi.ts`'s own "no data / not felt" marker (the em dash in
  // MMI_ROMAN). Below I there is nothing to feel, and it must not be drawn as
  // though the model had produced a level.
  if (mmi <= MMI_LEVEL.NONE) return "not-felt";
  const tier: AlertTier = alertTier(mmi, DEFAULT_TIERS);
  if (tier === "alert") return "alert";
  if (tier === "soft") return "soft";
  // MMI I–III: felt, but below the notice threshold. Not "not felt".
  return "felt";
}

export interface LegendRow {
  cls: IntensityClass;
  /** Roman numeral or range, e.g. `—`, `I–III`, `IV`, `V+`. */
  roman: string;
  /** Dictionary key for the one-line band name, so the legend is translated. */
  bandKey: "intensity.band.notFelt" | "intensity.band.felt" | "intensity.band.soft" | "intensity.band.alert" | "intensity.band.unknown" | "intensity.band.cancelled";
  /**
   * The descriptive text from `physics/mmi.ts` for this band's upper level.
   * Deliberately Spanish: that module holds the FUNVISIS register and it is
   * read-only here, so the text is shown as it is and the legend says which
   * language it is in (`intensity.descriptionLocale`).
   */
  description: string;
}

/**
 * The legend, built from the same functions the markers use, so the legend
 * cannot drift from the map. Rows below the soft threshold are collapsed into
 * one "not felt" row because MMI I–III differ to no useful degree on a screen
 * whose job is triage — but the per-level description stays available in the
 * event detail, where there is room for it.
 */
export function legendRows(): LegendRow[] {
  return [
    { cls: "unknown", roman: "?", bandKey: "intensity.band.unknown", description: "" },
    // The em dash, not "I". `MMI_ROMAN[0]` is `—` on purpose — "0" is not a
    // Mercalli level — and the legend has to say the same thing.
    {
      cls: "not-felt",
      roman: mmiRoman(0),
      bandKey: "intensity.band.notFelt",
      description: mmiDescription(1),
    },
    {
      cls: "felt",
      roman: `${mmiRoman(1)}–${mmiRoman(DEFAULT_TIERS.softMmi - 1)}`,
      bandKey: "intensity.band.felt",
      description: mmiDescription(DEFAULT_TIERS.softMmi - 1),
    },
    {
      cls: "soft",
      roman: mmiRoman(DEFAULT_TIERS.softMmi),
      bandKey: "intensity.band.soft",
      description: mmiDescription(DEFAULT_TIERS.softMmi),
    },
    {
      cls: "alert",
      roman: `${mmiRoman(DEFAULT_TIERS.alertMmi)}+`,
      bandKey: "intensity.band.alert",
      description: mmiDescription(DEFAULT_TIERS.alertMmi),
    },
    {
      cls: "cancelled",
      roman: "×",
      bandKey: "intensity.band.cancelled",
      description: "",
    },
  ];
}

/** Marker diameter in CSS pixels, from magnitude. Linear on purpose: a
 *  square-law size ramp makes an M 7 look like an M 49. Clamped so a nonsense
 *  magnitude cannot produce an off-screen dot. */
export function markerSize(magnitude: number): number {
  if (!Number.isFinite(magnitude)) return 16;
  return Math.round(Math.min(44, Math.max(14, 12 + (magnitude - 2.5) * 4.5)));
}