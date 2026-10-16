/** The speak-gate: whether an event is worth the room's attention, and when
 *  the S-wave reaches the listener.
 *
 *  THE GATE (§4 of docs/audio-alerting.md) — the countdown is NOT driven by
 *  magnitude or distance. It is driven by the predicted intensity at the
 *  listener's own point, computed by the very function the detail panel and
 *  the felt-area layer read (`predictAt`, `web/src/model.ts`) — one model, one
 *  answer, everywhere. The thresholds are `DEFAULT_TIERS` (`physics/mmi.ts`):
 *  `soft` from MMI IV, `alert` from V. Below that the event is not worth
 *  interrupting a room for, and the voice stays silent.
 *
 *  THE ETA — shared physics, not a second implementation. The S-wave travel
 *  time comes from the same iasp91 table the wavefront rings invert
 *  (`physics/countdown.ts`, `waveTimeByDistance`), so the spoken countdown,
 *  the map rings and the detail panel cannot disagree about when the shake
 *  arrives.
 *
 *  THE WINDOW — `SPEAK_WINDOW_S` is 90 s, the reference countdown's own
 *  validity rule (`physics/countdown.ts` `computeCountdown`: `sSec <= 90`).
 *  A countdown that starts three minutes out is noise, not warning; inside
 *  90 s it is the lead time an EEW exists to give.
 */

import { waveTimeByDistance } from "../../../physics/countdown";
import { greatCircleKm } from "../../../physics/shaking";
import { predictAt } from "../model";
import type { AlertRecord, Point } from "../types";

/** Longest lead time the countdown will speak from (see module header). */
export const SPEAK_WINDOW_S = 90;

/**
 * Absolute S-wave arrival at `point`, in epoch seconds. Null when the shared
 * physics declines (non-finite input) — never guessed at.
 */
export function sArrivalS(record: AlertRecord, point: Point): number | null {
  const originS = Date.parse(record.event.origin_time_utc) / 1000;
  if (!Number.isFinite(originS)) return null;
  const depthKm = Math.max(record.event.location.depth_km, 1);
  const distKm = greatCircleKm(
    record.event.location.latitude,
    record.event.location.longitude,
    point.latitude,
    point.longitude,
  );
  if (!Number.isFinite(distKm)) return null;
  const travelS = waveTimeByDistance(depthKm, distKm, "S");
  if (!Number.isFinite(travelS) || travelS <= 0) return null;
  return originS + travelS;
}

export type GateReason =
  | "relevant"
  | "no-point"
  | "cancelled"
  | "no-eta"
  | "below-threshold";

export interface GateVerdict {
  speak: boolean;
  reason: GateReason;
  /** The tier that fired, when `reason` is "relevant". */
  tier: "soft" | "alert" | null;
}

/**
 * Should the voice speak for this record at `point`?
 *
 * Without a point there is nothing to gate on: the client refuses to guess
 * relevance ("no-point"), the same honesty that keeps an unpicked point from
 * rendering a predicted intensity anywhere else in the client.
 */
export function gateRecord(record: AlertRecord, point: Point | null): GateVerdict {
  if (!point) return { speak: false, reason: "no-point", tier: null };
  if (record.status === "cancelled") {
    return { speak: false, reason: "cancelled", tier: null };
  }
  const pred = predictAt(record, point);
  if (!pred) return { speak: false, reason: "no-eta", tier: null };
  if (pred.tier === "none") {
    return { speak: false, reason: "below-threshold", tier: null };
  }
  return { speak: true, reason: "relevant", tier: pred.tier };
}
