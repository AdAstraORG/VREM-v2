/**
 * Ground-motion estimation — the single source of truth.
 *
 * WHY THIS FILE EXISTS
 * -------------------
 * Before this module the same attenuation model was written out three times:
 *
 *   1. `apps/desktop/src-tauri/src/math.rs`  — `eew_area_pga` / `eew_area_pgv`
 *   2. `domain/eewMath.ts`                    — a JS mirror of the above
 *   3. `domain/countdown.ts`                 — `pgaAt()`, which had drifted
 *
 * The drift was real, not cosmetic. `countdown.ts` never applied the PGV
 * branch that kicks in at shindo >= 4.5, so for any event strong enough to
 * matter the countdown overlay and the map overlay disagreed about how hard
 * the ground was shaking — the same earthquake, two answers, on one screen.
 * It also clamped the hypocentral distance to 3 km, which `math.rs` does not.
 *
 * The Rust path stays the implementation for the Tauri build; this module is
 * the reference the JavaScript mirrors, and `test-shaking.mjs` pins the two
 * JS callers to it so the three cannot drift apart again.
 *
 * THE MODEL
 * ---------
 * Wu et al. (as implemented by JMA 1999, 司・翠川), PGA attenuation:
 *
 *     PGA(gal) = 1.657 · e^(1.533·M) · r^(-1.607)
 *     shindo   = 2 · log10(PGA) + 0.7
 *
 * with a PGV branch above shindo 4.5, because a single PGA relation
 * under-predicts strong shaking. `r` is the hypocentral distance.
 *
 * Note what this is NOT: it is not calibrated for Venezuela. There is no
 * regional Vs30 grid or strong-motion baseline to fit against, and the JMA
 * site-amplification term is fixed at 1.0 (see `regions/ve/site.json`), which
 * under-predicts shaking in the Caracas valley and the Maracaibo basin by a
 * factor the site file refuses to guess at. Treat the absolute number as an
 * order-of-magnitude estimate; the *relative* pattern across the map is what
 * this model is good at.
 *
 * And `shindo` is JMA's index, not Mercalli's. Use `domain/mmi.ts` to say
 * anything to a person.
 */
import { intensityFloatToMmi, MMI_LEVEL } from "./mmi";

export const EARTH_R_KM = 6371.008;

/** Great-circle distance in km (spherical law of cosines), as in `math.rs`. */
export function greatCircleKm(
  latA: number,
  lonA: number,
  latB: number,
  lonB: number,
): number {
  const d2r = Math.PI / 180;
  const la = latA * d2r;
  const lna = lonA * d2r;
  const lb = latB * d2r;
  const lnb = lonB * d2r;
  return (
    Math.acos(
      Math.sin(la) * Math.sin(lb) + Math.cos(la) * Math.cos(lb) * Math.cos(lna - lnb),
    ) * EARTH_R_KM
  );
}

/**
 * PGV-based intensity, used once the PGA estimate already reads >= 4.5.
 * Mirrors `eew_area_pgv` in `math.rs` exactly.
 */
function shindoFromPgv(
  epLat: number,
  epLon: number,
  ptLat: number,
  ptLon: number,
  depthKm: number,
  magW: number,
): number {
  const faultLengthKm = 10 ** (0.5 * magW - 1.85) / 2.0;
  const epicentralKm = greatCircleKm(epLat, epLon, ptLat, ptLon);
  const hypocentralKm =
    Math.sqrt(depthKm * depthKm + epicentralKm * epicentralKm) - faultLengthKm;
  const x = Math.max(hypocentralKm, 3.0);
  const gpv600 =
    10 **
    (0.58 * magW +
      0.0038 * depthKm -
      1.29 -
      Math.log10(x + 0.0028 * 10 ** (0.5 * magW)) -
      0.002 * x);
  const pgv = gpv600 * 1.31;
  return 2.68 + 1.72 * Math.log10(pgv);
}

export interface Epicenter {
  lat: number;
  lon: number;
}

export interface ShakingEstimate {
  /** Epicentral distance, km. */
  epicentralKm: number;
  /** Hypocentral distance, km — the distance the attenuation law is written in. */
  hypocentralKm: number;
  /** Estimated peak ground acceleration, gal. */
  pga: number;
  /** JMA shindo index, continuous. Convert with `domain/mmi.ts` before display. */
  shindo: number;
  /** Mercalli modificada level, I..XII. `0` when nothing is felt. */
  mmi: number;
  /** True once the PGV branch took over from the PGA relation. */
  usedPgvBranch: boolean;
}

/**
 * Estimate how hard the ground shakes at a point.
 *
 * @param epicenter source location
 * @param point     where you are standing
 * @param depthKm   hypocentral depth, km
 * @param magW      magnitude
 */
export function estimateShaking(
  epicenter: Epicenter,
  point: Epicenter,
  depthKm: number,
  magW: number,
): ShakingEstimate {
  const epicentralKm = greatCircleKm(epicenter.lat, epicenter.lon, point.lat, point.lon);
  const depth = Number.isFinite(depthKm) ? Math.max(depthKm, 0) : 0;
  const hypocentralKm = Math.sqrt(epicentralKm * epicentralKm + depth * depth);
  const mag = Number.isFinite(magW) ? magW : 0;

  // A non-positive magnitude is not a weak earthquake, it is a bad reading.
  // Anything downstream that treats it as real produces confident nonsense.
  if (mag <= 0 || hypocentralKm <= 0) {
    return {
      epicentralKm,
      hypocentralKm,
      pga: 0,
      shindo: 0,
      mmi: MMI_LEVEL.NONE,
      usedPgvBranch: false,
    };
  }

  const pga = 1.657 * Math.exp(1.533 * mag) * hypocentralKm ** -1.607;
  let shindo = 2.0 * Math.log10(pga) + 0.7;
  let usedPgvBranch = false;

  if (shindo >= 4.5) {
    shindo = shindoFromPgv(epicenter.lat, epicenter.lon, point.lat, point.lon, depth, mag);
    usedPgvBranch = true;
  }

  return {
    epicentralKm,
    hypocentralKm,
    pga,
    shindo,
    mmi: intensityFloatToMmi(shindo),
    usedPgvBranch,
  };
}