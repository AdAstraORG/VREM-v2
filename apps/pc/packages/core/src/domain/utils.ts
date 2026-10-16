/**
 * Shared helpers — ported from legacy/src/js/index/utils/utils.js.
 * Pure functions + a couple of browser (Image/SVG) helpers used for map sprites.
 */
import { COLOR } from "@/lib/constants";
import { labelForDisplayIndex } from "@/vrem/intensity";

import { region } from "./region";

/**
 * Great-circle distance (km) by the spherical law of cosines.
 *
 * Legacy took each latitude's sine and cosine through `atan(tan(x))`, which is
 * x itself for any latitude (|x| < 90°): four tangents and four arctangents on
 * every call, for nothing. Over every pair of towns, 99.3% of distances come
 * out identical without them; the rest differ by rounding, at most 9.5 cm, and
 * only for two points in the same place — where the arccosine's argument is 1
 * and the formula's own noise is that large either way. The callers only ever
 * compare a distance with another or with 50 km, and no comparison changes.
 *
 * The cosine is capped at 1: for two points in the same place it can round to
 * just above, and the arccosine of that is NaN — which the nearest-station
 * searches then skip, choosing a station farther away. Capped, it is 0.
 */
export function distance(latA: number, lngA: number, latB: number, lngB: number): number {
  const radLatA = (latA * Math.PI) / 180;
  const radLatB = (latB * Math.PI) / 180;
  const dLng = (lngA * Math.PI) / 180 - (lngB * Math.PI) / 180;
  const cos = Math.sin(radLatA) * Math.sin(radLatB) + Math.cos(radLatA) * Math.cos(radLatB) * Math.cos(dLng);
  return Math.acos(Math.min(1, cos)) * 6371.008;
}

export function formatTime(timestamp: number): string {
  const date = new Date(timestamp);
  const year = date.getFullYear();
  const month = (date.getMonth() + 1).toString().padStart(2, "0");
  const day = date.getDate().toString().padStart(2, "0");
  const hours = date.getHours().toString().padStart(2, "0");
  const minutes = date.getMinutes().toString().padStart(2, "0");
  const seconds = date.getSeconds().toString().padStart(2, "0");
  return `${year}-${month}-${day} ${hours}:${minutes}:${seconds}`;
}

/** Town code → its city and town, built the first time region.bin is ready. */
let townsByCode: Map<number, { city: string; town: string }> | null = null;

/**
 * The city and town a code belongs to, or null.
 *
 * This walked all 368 towns on every call — several times per RTS frame, and
 * once per town when an intensity report arrives. The index keeps the first
 * town for a code, as the scan did, and a fresh object is returned each time,
 * as before.
 */
export function search_loc_name(int: number): { city: string; town: string } | null {
  if (!townsByCode) {
    const cities = Object.keys(region);
    // region.bin not decoded yet: the scan found nothing either. Not cached,
    // so the index is built from the real table once it arrives.
    if (!cities.length) return null;
    townsByCode = new Map();
    for (const city of cities) {
      for (const town of Object.keys(region[city])) {
        const code = region[city][town].code;
        if (!townsByCode.has(code)) townsByCode.set(code, { city, town });
      }
    }
  }
  const hit = townsByCode.get(Number(int));
  return hit ? { city: hit.city, town: hit.town } : null;
}

/** Report-list timestamp — `YYYY-MM-DD HH:MM` (NO seconds), per legacy report.js. */
export function formatReportTime(timestamp: number): string {
  const date = new Date(timestamp);
  const year = date.getFullYear();
  const month = (date.getMonth() + 1).toString().padStart(2, "0");
  const day = date.getDate().toString().padStart(2, "0");
  const hours = date.getHours().toString().padStart(2, "0");
  const minutes = date.getMinutes().toString().padStart(2, "0");
  return `${year}-${month}-${day} ${hours}:${minutes}`;
}

export function formatTimestamp(Timestamp: number, offsetMs = 0): string {
  const date = new Date(Timestamp + offsetMs);
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  return `${hours}:${minutes}`;
}

/**
 * CWA level for a measured intensity: rounded below 4.5, then one level per
 * half step — 5弱 from 4.5, 5強 from 5, 6弱 from 5.5, 6強 from 6 — and 7 from
 * 6.5. `float * 2` is exact, so the floor splits exactly on those bounds. NaN
 * still gives 9 (7級), as the chain of comparisons this replaced did.
 */
export function intensity_float_to_int(float: number): number {
  return float < 0 ? 0 : float < 4.5 ? Math.round(float) : float < 6.5 ? Math.floor(float * 2) - 4 : 9;
}

/**
 * The label for a measured intensity index.
 *
 * This used to name the Chinese weather bureau's grades — `5弱`, `5強`, `6弱`,
 * `6強`, `7級` — which is the substitution `physics/mmi.ts` records as a
 * correctness bug and as fixed for the web client. It is fixed here the same
 * way: **the index does not move** (it feeds the colour ramp, the box overlay,
 * LPGM and the RTS state machine) and only the naming does, through
 * `vrem/intensity.ts`, which is the one place allowed to know the
 * correspondence.
 *
 * A user in Caracas reading a notification is being told how hard the ground
 * moved; it has to be the scale FUNVISIS publishes.
 */
export function int_to_string(max: number): string {
  return labelForDisplayIndex(max);
}

export function extractLocation(loc: string): string {
  // The 位於…) form was upstream's report strings ("位於臺東縣…）"). VREM's
  // rows carry the scoping decision's Spanish state name — "Distrito
  // Capital", "La Guaira" — which must survive whole, not be cut at the
  // first space the way the legacy town strings were.
  const match = loc.match(/位於(.+)(?=\))/);
  return match ? match[1] : loc;
}

/** Build an <img> from an inline SVG (used as a MapLibre sprite image). */
function svgImage(svg: string): HTMLImageElement {
  const img = new Image();
  img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  return img;
}

export function createIntensityIconSquare(
  intensity: string | number,
  backgroundColor: string,
  textColor: string,
  strokeColor: string,
): HTMLImageElement {
  return svgImage(`
    <svg width="60" height="60" xmlns="http://www.w3.org/2000/svg">
      <rect x="2" y="2" width="56" height="56" rx="10" ry="10"
        fill="${backgroundColor}" stroke="${strokeColor}" stroke-width="3" />
      <text x="30" y="35" font-size="${spriteFontSize(intensity)}" font-weight="bold" fill="${textColor}"
        text-anchor="middle" dominant-baseline="middle"
        font-family="Manrope, Noto Sans TC, sans-serif">${intensity}</text>
    </svg>
  `);
}

/**
 * Sprite text size for an intensity label.
 *
 * The sprites are 60×60 with a 56 px disc, and upstream's labels were at most
 * two characters wide (`5⁻`, `5⁺`), which fits at 36 px. MMI numerals run to
 * four (`VIII`), and at 36 px that is roughly twice the disc's width — the
 * glyphs would spill outside the circle. So the size steps down with the
 * label, and every level stays inside its marker.
 *
 * Presentation only: nothing here asserts anything about the intensity, and
 * the label it is sizing comes from `INTENSITY_LIST`.
 */
function spriteFontSize(label: string | number): number {
  const length = String(label).length;
  if (length <= 2) return 36;
  if (length === 3) return 26;
  return 20;
}

export function createIntensityIcon(
  intensity: string | number,
  backgroundColor: string,
  textColor: string,
  strokeColor: string,
): HTMLImageElement {
  return svgImage(`
    <svg width="60" height="60" xmlns="http://www.w3.org/2000/svg">
      <circle cx="30" cy="30" r="28"
        fill="${backgroundColor}" stroke="${strokeColor}" stroke-width="3" />
      <text x="30" y="35" font-size="${spriteFontSize(intensity)}" font-weight="bold" fill="${textColor}"
        text-anchor="middle" dominant-baseline="middle"
        font-family="Manrope, Noto Sans TC, sans-serif">${intensity}</text>
    </svg>
  `);
}

/** Each town's colour for its level: intensity's or long-period's palette, 0 unlit. */
export function townColors(area: Record<string, number>, lpgm = false): Record<number, string> {
  const colors: Record<number, string> = {};
  const palette = lpgm ? COLOR.LPGM : COLOR.INTENSITY;
  for (const [code, level] of Object.entries(area)) {
    colors[parseInt(code)] = level ? palette[level] : COLOR.MAP.BACKGROUND;
  }
  return colors;
}

export function convertIntensityToAreaFormat(
  intensityData: Record<string, number[]>,
): Record<number, number> {
  const result: Record<number, number> = {};
  Object.entries(intensityData).forEach(([intensity, codes]) => {
    const level = parseInt(intensity);
    codes.forEach((code) => {
      result[code] = level;
    });
  });
  return result;
}
