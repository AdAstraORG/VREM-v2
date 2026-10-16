/**
 * The station layer: VREM-NET's sensor nodes → TREM-Lite's RTS station map.
 *
 * TREM-Lite draws a station dot by joining **two** maps with the same id
 * (`features/rts/rts.ts`): `variable.station[id]` supplies the position and
 * `rts.station[id]` supplies the reading. A station present in one and not the
 * other draws nothing at all — so this module produces both, from one poll, so
 * they cannot disagree about which ids exist.
 *
 * THE TWO HONESTY RULES, AND WHY THEY ARE IN THE TYPE
 * ---------------------------------------------------
 * 1. **A null position gets no marker, not a guessed one.** `NodeHealthView`
 *    carries `latitude`/`longitude` as `number | null`, null for an
 *    unregistered node — "an unverified claim gets no map placement, not even
 *    a guess" (`net/src/types.ts`). Such a node is *absent*, with a reason.
 * 2. **`unknown` is not `not-felt`.** `NodeCoverage` deliberately has no
 *    `quiet` member: a node that has gone quiet has stopped reporting, which is
 *    a health event, not evidence of calm ground. A node whose coverage is
 *    `unknown` therefore contributes **no** station entry — never a station at
 *    intensity 0, which would make a dead sensor look like still ground.
 *
 * Everything here is pure: no clock, no network, no globals. The transport
 * (`features/data/dataHttp.ts`) owns the HTTP and calls in.
 */

import type { Station } from "../lib/types";
import type { RtsData, RtsStation } from "../lib/types";

import { nodeIntensity, type NodeIntensityReason } from "./intensity";
import { alertTier } from "./physics";
import type { NodeCoverage, NodeHealthView } from "./types";

/** A node's map position, or `null` when it has none to give. */
export function nodePosition(h: NodeHealthView): { lon: number; lat: number } | null {
  const { latitude, longitude } = h;
  if (latitude === null || longitude === null) return null;
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  return { lon: longitude, lat: latitude };
}

/**
 * Why a node produced no marker. Stable codes, not prose — the wording belongs
 * to the i18n layer, the same discipline as the calibration vocabulary (D6).
 */
export type StationAbsenceReason = "no-position" | NodeIntensityReason;

export type NodeStation =
  | { kind: "station"; lon: number; lat: number; station: RtsStation }
  | { kind: "absent"; reason: StationAbsenceReason };

/**
 * One node + its coverage → a displayable station, or a stated absence.
 *
 * Position is checked first, then coverage: a node with neither is reported as
 * `no-position`, because that is the fact that also removes it from the map.
 */
export function stationFromNode(h: NodeHealthView, coverage: NodeCoverage): NodeStation {
  const pos = nodePosition(h);
  if (!pos) return { kind: "absent", reason: "no-position" };
  if (coverage.coverage === "unknown") return { kind: "absent", reason: "no-coverage" };

  const level = nodeIntensity(coverage.peak_g, "measured");
  if (level.kind === "unknown") return { kind: "absent", reason: level.reason };

  return {
    kind: "station",
    lon: pos.lon,
    lat: pos.lat,
    station: {
      pga: coverage.peak_g ?? 0,
      i: level.index,
      alert: alertTier(level.mmi) === "alert",
    },
  };
}

/**
 * A node's position, as `variable.station` holds it.
 *
 * `code` is the **town code** the fork names a place with (`search_loc_name`),
 * and VREM-NET publishes none — a node's municipio code is the grid's to give
 * (`region.json`, GLM's lane). Until that mapping exists this is `0`, which the
 * call sites read as "no code" (`code ? search_loc_name(code) : null`) and
 * render as an unnamed place. Stated rather than faked with an unrelated
 * number: a wrong code would name the wrong town.
 */
export function stationMetadata(h: NodeHealthView): Station | null {
  const pos = nodePosition(h);
  if (!pos) return null;
  return { info: [{ code: 0, lat: pos.lat, lon: pos.lon }] };
}

export interface NodeLayerInput {
  /** `/node/health`'s `nodes`. */
  health: NodeHealthView[];
  /** `/node/observations`'s `coverage`, by `node_id`. */
  coverage: Record<string, NodeCoverage>;
  /** The frame's time, epoch ms — the fork's `RtsData.time`. */
  time: number;
}

export interface NodeLayerResult {
  /** Readings, for `variable.data.rts` — `rts.station` is the join's fast half. */
  rts: RtsData;
  /** Every node that produced no marker, with its reason. The absence is data. */
  absent: { node_id: string; reason: StationAbsenceReason }[];
}

/**
 * A poll's worth of nodes → the readings the map joins against positions.
 *
 * The positions are not produced here: they are `features/data/resource.ts`'s
 * slow half of the join, fetched from the same `/node/health` on a 300 s
 * cadence and cached, exactly as upstream split the station CSV from the rts
 * stream. One poll of the fast half, one of the slow, one source for both.
 *
 * `box` and `int` are empty: the box overlay is the *region* (GLM's grid), and
 * `int` is the town-intensity list, which VREM has no feed for. An empty `int`
 * is the honest state — see `vrem/record.ts` on `HOLE_MAX_INTENSITY`.
 */
export function rtsFromNodes(input: NodeLayerInput): NodeLayerResult {
  const station: Record<string, RtsStation> = {};
  const absent: { node_id: string; reason: StationAbsenceReason }[] = [];

  for (const h of input.health) {
    const coverage = input.coverage[h.node_id];
    if (!coverage) {
      absent.push({ node_id: h.node_id, reason: "no-coverage" });
      continue;
    }
    const result = stationFromNode(h, coverage);
    if (result.kind === "absent") {
      absent.push({ node_id: h.node_id, reason: result.reason });
      continue;
    }
    station[h.node_id] = result.station;
  }

  return { rts: { station, box: {}, int: [], time: input.time }, absent };
}
