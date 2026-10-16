/** Felt-report aggregation — per-municipio decayed weighted counts and a
 *  weighted median band. PURE, dependency-free, and browser-safe on purpose:
 *  the NET's `/felt/aggregate` endpoint, the web client's map overlay and both
 *  test suites import THIS module, so the API and the map cannot disagree —
 *  the same discipline as the wavefronts routing the detail panel's own
 *  `predictAt` (`web/src/fronts.ts`).
 *
 *  THE METHOD (settled in docs/felt-reports.md §5)
 *  -----------------------------------------------
 *  Every report's weight decays with its age: w = 2^(-age_s / HALF_LIFE), the
 *  half-life being one hour — how long an event is news on this client
 *  (`SHAKE_WINDOW_S` in `web/src/fronts.ts` keeps the felt-area overlay up for
 *  exactly as long). Per municipio: the count, the decayed weight, the newest
 *  report, and the weighted MEDIAN band — the smallest band whose cumulative
 *  weight from `not-felt` upward reaches half the total. A median, not a mean:
 *  bands are ordinal, and one `severe` among dozens of `light` must not
 *  manufacture an extreme.
 *
 *  DETERMINISM IS THE CONTRACT
 *  ---------------------------
 *  The same reports and the same `now` must give byte-identical output, or a
 *  test cannot pin the method and an auditor cannot reproduce a number. So:
 *    - `now` is a PARAMETER — no wall-clock read inside;
 *    - inputs are sorted by `nonce` before any summation, so floating-point
 *      addition runs in one fixed order (IEEE-754 addition is deterministic
 *      for a fixed order; the order is the part that must be pinned);
 *    - ties in every ordering break by key, never by insertion order;
 *    - rounding happens once, at output, never on an intermediate.
 */

/** Observed intensity, as MMI bands. The enum is pinned 1:1 against
 *  `schemas/felt-report.schema.json`'s `intensity` by net/test/felt.test.ts —
 *  a band added on one side and forgotten on the other is a test failure, not
 *  a silent drift. */
export type FeltBand = "not-felt" | "weak" | "light" | "moderate" | "strong" | "severe";

export const FELT_BANDS: readonly FeltBand[] = [
  "not-felt",
  "weak",
  "light",
  "moderate",
  "strong",
  "severe",
] as const;

/** band → inclusive MMI range. THE table: the schema's descriptions and
 *  docs/felt-reports.md §2 restate it in prose, but this is what the code
 *  runs. Ordinal position = index in FELT_BANDS. */
export const FELT_BAND_MMI: Readonly<Record<FeltBand, readonly [number, number]>> = {
  "not-felt": [1, 1],
  weak: [2, 3],
  light: [4, 5],
  moderate: [6, 7],
  strong: [8, 9],
  severe: [10, 12],
};

/** Half-life of a report's weight, in seconds. One hour, matched to the
 *  client's `SHAKE_WINDOW_S` (web/src/fronts.ts): an event is news for an
 *  hour, and a report must not outlive the event it belongs to. */
export const FELT_HALF_LIFE_S = 3600;

/** Default aggregation window. Reports older than this do not participate.
 *  The endpoint clamps the query parameter to [FELT_MIN_WINDOW_S, 86400]. */
export const FELT_WINDOW_S = 21_600;
export const FELT_MIN_WINDOW_S = 300;

/** The model stamp the aggregate carries. VREM computed the summary; the
 *  bands it summarises are measured (docs/data-model.md: aggregates are built
 *  from measured values, and a computed value says what it is). */
export const FELT_AGGREGATE_PROVENANCE = {
  kind: "model",
  model_ref: "felt-decayed-median@1",
  calibrated: false,
} as const;

/** The slice of an accepted report that aggregation needs. Both the NET's
 *  accepted view and the client's stream-fed reports satisfy this. */
export interface FeltReportLike {
  nonce: string;
  intensity: FeltBand;
  felt_at_utc: string;
  /** null = the reporter sent no location, or no centroid was within the
   *  fallback: counted in the totals, aggregated nowhere. */
  place?: {
    key: string;
    state: string;
    municipio: string;
    latitude: number;
    longitude: number;
  } | null;
}

export interface FeltPlaceAggregate {
  /** `${state}/${municipio}` — the identity and the tie-break key. */
  key: string;
  state: string;
  municipio: string;
  /** The municipio's PUBLIC centroid (data/ve-region.json) — never the
   *  reporter's coordinates (docs/felt-reports.md §3). */
  latitude: number;
  longitude: number;
  count: number;
  /** Decayed weight, rounded to 3 decimals at output only. */
  weight: number;
  median_band: FeltBand;
  latest_felt_at_utc: string;
}

export interface FeltAggregate {
  half_life_s: number;
  window_s: number;
  /** The `now` the aggregate was computed for — a parameter, printed so an
   *  output names the instant it is true at. */
  generated_for_ms: number;
  /** Every in-window report, including location-less ones. */
  total_reports: number;
  placed_reports: number;
  /** Weight desc, then key asc — a fixed order, so two runs are comparable
   *  rather than merely both correct. */
  municipios: FeltPlaceAggregate[];
  provenance: typeof FELT_AGGREGATE_PROVENANCE;
}

/** Weight of one report at `now_ms`. Never negative, and below the window it
 *  is never zero — so a total weight of zero cannot happen and needs no guard
 *  in the median walk. */
export function feltWeight(feltAtMs: number, nowMs: number): number {
  const ageS = Math.max(0, (nowMs - feltAtMs) / 1000);
  return Math.pow(2, -ageS / FELT_HALF_LIFE_S);
}

/**
 * The aggregate. Pure: `(reports, now, window) → output`, byte-identical for
 * identical inputs. Location-less reports count in `total_reports` only.
 */
export function aggregateFelt(
  reports: readonly FeltReportLike[],
  nowMs: number,
  windowS: number = FELT_WINDOW_S,
): FeltAggregate {
  // One pass, in one fixed order: sort by nonce first, so every summation
  // below runs in that order no matter how the caller held its data.
  const ordered = [...reports]
    .filter((r) => {
      const ageS = (nowMs - Date.parse(r.felt_at_utc)) / 1000;
      return Number.isFinite(ageS) && ageS >= 0 && ageS <= windowS;
    })
    .sort((a, b) => a.nonce.localeCompare(b.nonce));

  const byPlace = new Map<string, FeltPlaceAggregate>();
  let total = 0;
  let placed = 0;

  for (const r of ordered) {
    total += 1;
    const place = r.place;
    if (!place) continue;
    placed += 1;
    const w = feltWeight(Date.parse(r.felt_at_utc), nowMs);
    let agg = byPlace.get(place.key);
    if (!agg) {
      agg = {
        key: place.key,
        state: place.state,
        municipio: place.municipio,
        latitude: place.latitude,
        longitude: place.longitude,
        count: 0,
        weight: 0,
        median_band: FELT_BANDS[0],
        latest_felt_at_utc: r.felt_at_utc,
      };
      byPlace.set(place.key, agg);
    }
    agg.count += 1;
    agg.weight += w;
    // Newest report wins the timestamp; the sort above makes equal instants
    // deterministic anyway.
    if (Date.parse(r.felt_at_utc) > Date.parse(agg.latest_felt_at_utc)) {
      agg.latest_felt_at_utc = r.felt_at_utc;
    }
  }

  const municipios = [...byPlace.values()].map((agg) => {
    // Weighted median: smallest band whose cumulative weight from `not-felt`
    // upward reaches half the total. Band weights accumulate in ordinal order;
    // per-band summation order follows the nonce sort above.
    const weightByBand = new Array<number>(FELT_BANDS.length).fill(0);
    for (const r of ordered) {
      if (r.place?.key !== agg.key) continue;
      const band = FELT_BANDS.indexOf(r.intensity);
      if (band === -1) continue;
      weightByBand[band] += feltWeight(Date.parse(r.felt_at_utc), nowMs);
    }
    const half = agg.weight / 2;
    let cumulative = 0;
    let median: FeltBand = FELT_BANDS[FELT_BANDS.length - 1];
    for (let b = 0; b < FELT_BANDS.length; b += 1) {
      cumulative += weightByBand[b];
      if (cumulative >= half) {
        median = FELT_BANDS[b];
        break;
      }
    }
    // Rounding at output only — the sum above ran at full precision.
    return { ...agg, weight: round3(agg.weight), median_band: median };
  });

  municipios.sort(
    (a, b) => b.weight - a.weight || a.key.localeCompare(b.key),
  );

  return {
    half_life_s: FELT_HALF_LIFE_S,
    window_s: windowS,
    generated_for_ms: nowMs,
    total_reports: total,
    placed_reports: placed,
    municipios,
    provenance: FELT_AGGREGATE_PROVENANCE,
  };
}

function round3(x: number): number {
  return Math.round(x * 1000) / 1000;
}
