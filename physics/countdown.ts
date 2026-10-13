/**
 * EEW countdown math — native port of the `trem-eew-countdown-plugin`
 * community extension (the most widely-used TREM plugin). Given an active EEW
 * and the user's configured location (`location-code`), it computes:
 *   - P-wave / S-wave travel times (seconds) from the precomputed time table
 *   - the predicted intensity at that location
 * so the countdown overlay can show "Intensidad IV · llega en 15 s" like the
 * plugin did.
 *
 * The intensity comes from `domain/shaking.ts`. It used to be computed here
 * by a private `pgaAt()` that had drifted from the map overlay's model: it
 * skipped the PGV branch above shindo 4.5, so on strong events the countdown
 * and the map gave different answers for the same earthquake.
 */
import timeJson from "../data/time.json";

import { estimateShaking, greatCircleKm } from "./shaking";

/**
 * CWA level for a measured intensity: rounded below 4.5, then one level per
 * half step — 5弱 from 4.5, 5強 from 5, 6弱 from 5.5, 6強 from 6 — and 7 from
 * 6.5. `float * 2` is exact, so the floor splits exactly on those bounds. NaN
 * still gives 9 (7級), as the chain of comparisons this replaced did.
 *
 * Lifted verbatim from TREM-Lite `packages/core/src/domain/utils.ts`, where it
 * is shared with the Taiwan display layer. Only the *numeric bucket* crosses
 * over — the CWA labels (`int_to_string`, `5弱`/`6強`/`7級`) deliberately do
 * not, because Venezuela publishes Mercalli and `mmi.ts` is the only module
 * allowed to name a level.
 */
function intensity_float_to_int(float: number): number {
  return float < 0 ? 0 : float < 4.5 ? Math.round(float) : float < 6.5 ? Math.floor(float * 2) - 4 : 9;
}

interface TimeTableRow {
  P: number;
  S: number;
  D: number;
  R: number;
}
type TimeTable = Record<string, TimeTableRow[]>;

const timeTable = timeJson as unknown as TimeTable;

export interface CountdownResult {
  /** distance epicenter → location (km) */
  dist: number;
  /** P-wave arrival (seconds from now) */
  pSec: number;
  /** S-wave arrival (seconds from now) */
  sSec: number;
  /** predicted intensity (0–9 int bucket) at this location */
  intensity: number;
  /** predicted intensity float (0–9+) */
  intensityFloat: number;
  /** true when the location is inside the P/S warning window */
  valid: boolean;
}

function closestDepth(depthKm: number): string {
  const keys = Object.keys(timeTable).map(Number);
  return keys.reduce((prev, curr) =>
    Math.abs(curr - depthKm) < Math.abs(prev - depthKm) ? curr : prev,
  ).toString();
}

/**
 * Travel time (s) for a wave type at a given hypocentral distance, by
 * interpolating the precomputed time table (identical to the plugin's
 * `waveTimeByDistance`).
 */
export function waveTimeByDistance(depthKm: number, distKm: number, wave: "P" | "S"): number {
  const table = timeTable[closestDepth(depthKm)];
  if (!table || table.length < 2) return 0;
  let prev: TimeTableRow | null = null;
  for (const row of table) {
    if (row.R >= distKm) {
      if (!prev) return row[wave];
      const tDiff = row[wave] - prev[wave];
      const rDiff = row.R - prev.R;
      const rOffset = distKm - prev.R;
      return prev[wave] + (rDiff ? (rOffset / rDiff) * tDiff : 0);
    }
    prev = row;
  }
  const last = table[table.length - 1];
  return last[wave];
}

/**
 * Countdown for an EEW at the user's configured location.
 * `elapsedSec` = seconds since the event origin.
 */
export function computeCountdown(
  eq: { lat: number; lon: number; depth: number; mag: number },
  location: { lat: number; lon: number },
  elapsedSec: number,
): CountdownResult {
  const depth = Math.max(eq.depth, 1);
  const epicentralKm = greatCircleKm(eq.lat, eq.lon, location.lat, location.lon);

  const pTravel = waveTimeByDistance(depth, epicentralKm, "P");
  const sTravel = waveTimeByDistance(depth, epicentralKm, "S");
  const pSec = Math.max(0, pTravel - elapsedSec);
  const sSec = Math.max(0, sTravel - elapsedSec);

  const shaking = estimateShaking(eq, location, depth, eq.mag);
  const intensityFloat = shaking.shindo;
  const intensity = intensity_float_to_int(intensityFloat);

  return {
    dist: epicentralKm,
    pSec,
    sSec,
    intensity,
    intensityFloat: Math.round(intensityFloat * 10) / 10,
    // warn for any location with a meaningful P-wave ETA within ~90s
    valid: pTravel >= 0 && sSec <= 90,
  };
}
