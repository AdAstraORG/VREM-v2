/**
 * Ground-motion estimation — the single source of truth.
 *
 * WHY THIS FILE EXISTS
 * -------------------
 * In the legacy estate the same attenuation model was written out three
 * times (Rust `math.rs`, `eewMath.ts`, and a private `pgaAt()` inside
 * `countdown.ts`), and the copies drifted: the countdown variant skipped the
 * PGV branch that kicks in at shindo >= 4.5, so for any event strong enough
 * to matter the countdown overlay and the map overlay disagreed about how
 * hard the ground was shaking — the same earthquake, two answers, on one
 * screen. This module is the one implementation, pinned by the shared
 * attenuation corpus + golden fixtures (tests read by BOTH the JS side and
 * the Rust twin `seismology.rs`), so no caller can drift again.
 *
 * THE MODEL
 * ---------
 * Two published lineages, assembled the way the operational EEW systems
 * assemble them. Every constant is verified claim-by-claim against the
 * primary literature in `docs/physics-references.md`:
 *
 *   PGA branch — the Taiwan EEW attenuation relation (Wu-group lineage,
 *   verbatim in "Earthquake early warning technology progress in Taiwan"):
 *
 *     PGA(gal) = 1.657 · e^(1.533·M_L) · r^(-1.607)
 *     shindo   = 2 · log10(PGA) + 0.7
 *
 *   PGV branch — JMA practice above shindo 4.5, because a single PGA relation
 *   under-predicts strong shaking: PGV600 from the Si & Midorikawa (1999)
 *   attenuation (the −1.29 operational form), a site correction (×1.31) to
 *   surface motion, and the Midorikawa et al. (1999) intensity conversion
 *   I = 2.68 + 1.72·log10(PGV). The equivalent-source distance subtracts the
 *   half-fault-length (Utsu 1977: log L = 0.5M − 1.85), floored at 3 km.
 *
 *   REGIONALLY CALIBRATED (wave 3, 2026-10-13): 32 observed (M, R, PGV)
 *   pairs from the EarthScope archive (IU.SDV + CU.GRGR, 72–1093 km; holdout
 *   = Carúpano 2018) say the frozen chain over-predicts Venezuelan PGV by
 *   0.523 dex on average, so the PGV branch multiplies the site PGV by
 *   10^k = ×0.2999 inside its calibrated domain (R_hypo >= 72 km), tapering
 *   log-linearly to the published relation by 30 km and leaving the near
 *   field (< 30 km) untouched — no Venezuelan data constrains it.
 *   docs/calibration-results.md; model_ref wu-attenuation@2-ve.
 *
 *   What REMAINS uncalibrated: the PGA branch (the fit was PGV-only), the
 *   near field < 30 km, and the site term (the JMA ×1.31 average is inside
 *   the fitted chain; a Caracas-valley site term still does not exist — the
 *   valley keeps its declared blind zone).
 *
 * And `shindo` is JMA's index, not Mercalli's. Use `mmi.ts` (alongside this
 * file in `VREM/physics/`) to say anything to a person.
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

// --- Venezuela regional calibration (wave 3, 2026-10-13) --------------------
// Fitted on 32 observed (M, R, PGV) pairs from the EarthScope archive
// (IU.SDV + CU.GRGR; holdout = Carúpano 2018, excluded from the fit).
// docs/calibration-results.md; model_ref wu-attenuation@2-ve.
const VE_PGV_REGIONAL_K_DEX = -0.523041;
const VE_PGV_REGIONAL_INNER_KM = 30; // below: near field, published relation, factor 1
const VE_PGV_REGIONAL_OUTER_KM = 72; // at/above: full factor (nearest fitted pair: 72.8 km)

/** Regional PGV factor by hypocentral distance: full calibration inside the
 * fitted domain, log-linear taper back to the published relation toward the
 * uncalibrated near field. Multiplicative, hence unit-invariant. */
export function veRegionalPgvFactor(rHypoKm: number): number {
  if (rHypoKm <= VE_PGV_REGIONAL_INNER_KM) return 1.0;
  if (rHypoKm >= VE_PGV_REGIONAL_OUTER_KM) return 10 ** VE_PGV_REGIONAL_K_DEX;
  const f =
    (Math.log10(rHypoKm) - Math.log10(VE_PGV_REGIONAL_INNER_KM)) /
    (Math.log10(VE_PGV_REGIONAL_OUTER_KM) - Math.log10(VE_PGV_REGIONAL_INNER_KM));
  return 10 ** (VE_PGV_REGIONAL_K_DEX * f);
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
  const pgv = gpv600 * 1.31 * veRegionalPgvFactor(Math.hypot(depthKm, epicentralKm));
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