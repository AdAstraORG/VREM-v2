/** Wavefront rings and the predicted felt area, drawn on the map for fresh
 *  events.
 *
 *  WHAT THIS DRAWS, AND FROM WHERE
 *  -------------------------------
 *  For every event younger than `RING_HORIZON_S`: two expanding rings — the P
 *  front (blue) and the S front (red) — whose radii are the distance at which
 *  each wave is arriving *right now*, inverted by bisection from the iasp91
 *  travel-time table (`physics/countdown.ts`). For every event younger than
 *  `SHAKE_WINDOW_S`: the predicted felt-area circle — the radius at which the
 *  calibrated model predicts MMI 4 ("sentida por muchos"), inverted from
 *  `predictAt`, the very same function the detail panel reads. That is the
 *  whole point of routing the inversion through `predictAt` instead of a
 *  second implementation: the map and the panel cannot disagree about where
 *  the shaking starts.
 *
 *  The physics is the shared `physics/` package (one core, per
 *  `ARCHITECTURE.md`); this file only inverts, projects and windows it.
 *
 *  HONEST LIMITS
 *  -------------
 *  - The rings are *model* arrivals (iasp91, 1-D average): real arrival times
 *    at a given place differ by seconds. They say "the strong shake has
 *    passed/has not arrived yet", never "it arrives in 4.2 s".
 *  - The felt area is an extrapolation in depth for intermediate-depth
 *    events (the fit's training set is mostly shallow) and does not know the
 *    Caracas valley's soil. `docs/calibration-results.md` §6.
 */

import { waveTimeByDistance } from "../../physics/countdown";
import { predictAt } from "./model";
import type { AlertRecord, Point } from "./types";

/** By ~5 minutes the S front has crossed the whole calibrated region. */
export const RING_HORIZON_S = 300;
/** The felt area stays on the map for an hour — as long as the event is news. */
export const SHAKE_WINDOW_S = 3600;
/** Felt-area threshold: MMI IV is "perceptible por muchos" — the edge of the blob. */
export const SHAKE_MMI_THRESHOLD = 4;

const MAX_FRONT_KM = 2500;
const RING_SEGMENTS = 96;

/** Radius at which `wave` is arriving `elapsedS` after origin. Bisection on
 *  the monotonic iasp91 travel-time curve; capped at the table's edge (the
 *  front has left any plausibly interesting map long before that). */
export function frontRadiusKm(
  depthKm: number,
  elapsedS: number,
  wave: "P" | "S",
): number {
  if (!Number.isFinite(elapsedS) || elapsedS <= 0) return 0;
  let lo = 0.5;
  let hi = MAX_FRONT_KM;
  // Beyond the table the travel time is flat, which would wedge the bisection
  // at the cap — so the cap IS the answer there.
  if (waveTimeByDistance(depthKm, hi, wave) <= elapsedS) return hi;
  for (let i = 0; i < 28; i += 1) {
    const mid = (lo + hi) / 2;
    if (waveTimeByDistance(depthKm, mid, wave) <= elapsedS) lo = mid;
    else hi = mid;
  }
  return lo;
}

/** Ring (closed LineString coordinates, [lon, lat]) of `radiusKm` around a
 *  point, on the geodesic — destination-point formula, 96 segments. */
export function circleRing(
  lat: number,
  lon: number,
  radiusKm: number,
  segments = RING_SEGMENTS,
): Array<[number, number]> {
  const R = 6371.008;
  const d2r = Math.PI / 180;
  const lat1 = lat * d2r;
  const lon1 = lon * d2r;
  const delta = radiusKm / R;
  const ring: Array<[number, number]> = [];
  for (let i = 0; i <= segments; i += 1) {
    const bearing = (i / segments) * 2 * Math.PI;
    const lat2 = Math.asin(
      Math.sin(lat1) * Math.cos(delta) + Math.cos(lat1) * Math.sin(delta) * Math.cos(bearing),
    );
    const lon2 =
      lon1 +
      Math.atan2(
        Math.sin(bearing) * Math.sin(delta) * Math.cos(lat1),
        Math.cos(delta) - Math.sin(lat1) * Math.sin(lat2),
      );
    ring.push([(lon2 / d2r), (lat2 / d2r)]);
  }
  return ring;
}

function pointAtBearing(
  lat: number,
  lon: number,
  bearingDeg: number,
  distKm: number,
): Point {
  const R = 6371.008;
  const d2r = Math.PI / 180;
  const lat1 = lat * d2r;
  const lon1 = lon * d2r;
  const delta = distKm / R;
  const theta = bearingDeg * d2r;
  const lat2 = Math.asin(
    Math.sin(lat1) * Math.cos(delta) + Math.cos(lat1) * Math.sin(delta) * Math.cos(theta),
  );
  const lon2 =
    lon1 +
    Math.atan2(
      Math.sin(theta) * Math.sin(delta) * Math.cos(lat1),
      Math.cos(delta) - Math.sin(lat1) * Math.sin(lat2),
    );
  return { latitude: lat2 / d2r, longitude: lon2 / d2r };
}

/** Radius where the calibrated model predicts MMI = `mmiThreshold`. Bisection
 *  on `predictAt` — the single definition of predicted intensity. Returns
 *  null when the model predicts nothing felt even at the epicentre. */
export function shakeRadiusKm(
  record: AlertRecord,
  mmiThreshold: number,
): number | null {
  const at = (distKm: number): number | null =>
    predictAt(record, pointAtBearing(
      record.event.location.latitude,
      record.event.location.longitude,
      45,
      distKm,
    ))?.mmi ?? null;
  const atEpicentre = at(0.5);
  if (atEpicentre === null || atEpicentre < mmiThreshold) return null;
  let lo = 0.5;
  let hi = MAX_FRONT_KM;
  if ((at(hi) ?? 0) >= mmiThreshold) return hi;
  for (let i = 0; i < 28; i += 1) {
    const mid = (lo + hi) / 2;
    const m = at(mid);
    if (m !== null && m >= mmiThreshold) lo = mid;
    else hi = mid;
  }
  return lo;
}

export type FrontsFeature =
  | {
      type: "Feature";
      properties: { kind: "p" | "s"; event_id: string; age_s: number };
      geometry: { type: "LineString"; coordinates: Array<[number, number]> };
    }
  | {
      type: "Feature";
      properties: { kind: "shake"; event_id: string; age_s: number };
      geometry: { type: "Polygon"; coordinates: Array<Array<[number, number]>> };
    };

export interface FrontsGeo {
  type: "FeatureCollection";
  features: FrontsFeature[];
}

/** The whole layer in one GeoJSON collection: P/S rings for events whose
 *  waves are still travelling, and the felt area for events still recent
 *  enough to be news. Cancelled records are never drawn — a withdrawn event
 *  keeps its marker (labelled) but does not get a fresher-looking ring. */
export function frontsGeo(records: AlertRecord[], now: number): FrontsGeo {
  const features: FrontsFeature[] = [];
  for (const record of records) {
    if (record.status === "cancelled") continue;
    const ageS = (now - Date.parse(record.event.origin_time_utc)) / 1000;
    if (!Number.isFinite(ageS) || ageS < 0 || ageS > SHAKE_WINDOW_S) continue;

    const depth = record.event.location.depth_km;
    const lat = record.event.location.latitude;
    const lon = record.event.location.longitude;
    const id = record.record_id;

    if (ageS <= RING_HORIZON_S) {
      for (const wave of ["P", "S"] as const) {
        const radiusKm = frontRadiusKm(depth, ageS, wave);
        if (radiusKm < 1) continue;
        features.push({
          type: "Feature",
          properties: { kind: wave === "P" ? "p" : "s", event_id: id, age_s: Math.round(ageS) },
          geometry: { type: "LineString", coordinates: circleRing(lat, lon, radiusKm) },
        });
      }
    }

    const shakeKm = shakeRadiusKm(record, SHAKE_MMI_THRESHOLD);
    if (shakeKm !== null && shakeKm >= 1) {
      features.push({
        type: "Feature",
        properties: { kind: "shake", event_id: id, age_s: Math.round(ageS) },
        geometry: { type: "Polygon", coordinates: [circleRing(lat, lon, shakeKm)] },
      });
    }
  }
  return { type: "FeatureCollection", features };
}
