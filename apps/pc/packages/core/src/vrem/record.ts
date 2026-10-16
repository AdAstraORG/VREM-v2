/**
 * A VREM alert record → TREM-Lite's alert pipeline.
 *
 * TREM-Lite's `EewData` is shaped around the Taiwan feed: an agency id, a
 * report serial, a severity code, and an `eq` block. VREM-NET publishes
 * `AlertRecord` v3, whose vocabulary is different in kind — a lifecycle
 * (`provisional | confirmed | revised | cancelled`), a scope class, provenance
 * stamps, and a magnitude that states whether it was calibrated.
 *
 * THE TWO MAPPINGS THAT ARE NOT RENAMES
 * -------------------------------------
 * 1. **`author`.** Upstream filters the feed to the CWA (`EEW_AUTHOR =
 *    ["cwa"]`), because the Taiwan feed carries several agencies and the app
 *    shows one. On VREM the NET has *already* applied its own trigger policy
 *    (`mayTrigger`: anchor/confirm at `live`; a `verify` source never
 *    triggers), so the client's job is to show what the NET sent. The author
 *    this client sees is therefore **VREM-NET itself** — the issuer, per D1 —
 *    and the upstream agency rides in `sources[]`. Re-deriving author trust
 *    here would be a second, divergent copy of a server rule.
 *
 * 2. **`status`.** TREM's codes mean *how loudly to announce* (0 warn, 1
 *    alert, 3 cancel), not where a record sits in its lifecycle. So the code
 *    comes from the **stream event** (`alert` ⇒ 1) and from the record only
 *    for withdrawal (`cancelled` ⇒ 3). Mapping `provisional` ⇒ 0 instead would
 *    silently downgrade an alert the NET deliberately raised — the opposite of
 *    the product's purpose.
 *
 * WHAT THE DISPLAY MODEL CANNOT CARRY
 * -----------------------------------
 * `EewData.eq` has no field for `uncalibrated`, for the provenance stamp, or
 * for the source list — and the directive is explicit that the calibration
 * status "rides along wherever the display shows a magnitude". So the mapping
 * returns the `EewData` **and** those facts beside it, in one object, rather
 * than dropping them at the type boundary. A consumer that renders a magnitude
 * without them is a defect, and `MappedAlert` makes that visible.
 */

import type { EewData } from "../lib/types";
import type { AlertRecord, RecordStatus, SourceRef } from "./types";

/**
 * The author every VREM-delivered alert carries.
 *
 * VREM-NET is the issuer to the client (D1: all data flows through the NET, and
 * clients never touch an upstream). `lib/constants.ts`'s `EEW_AUTHOR` gate is
 * set to this value, so the Taiwan agency filter becomes a pass-through for the
 * one author that can now appear.
 */
export const VREM_AUTHOR = "vrem";

/** TREM-Lite's announcement codes. */
export const EEW_STATUS = { WARN: 0, ALERT: 1, CANCEL: 3 } as const;

/** Which stream event carried a record. Only `alert` is a hard alert. */
export type AlertEvent = "record" | "alert";

export interface VremEewOptions {
  /** The stream event type the record arrived on. */
  event: AlertEvent;
  /**
   * Monotonic per-`record_id` serial. TREM-Lite's state machine ignores a
   * report whose serial does not increase (`data.ts`), so the adapter owns the
   * counter: VREM's record model has no serial of its own.
   */
  serial: number;
  /**
   * Maximum expected intensity, as a display index — or `null` when it has not
   * been computed. See the hole named in `HOLE_MAX_INTENSITY`.
   */
  maxDisplayIndex?: number | null;
}

/**
 * The announcement code for a record.
 *
 * Withdrawal wins over everything: a cancelled record must reach the pipeline
 * as a cancellation whatever event carried it, or the alert stays on screen.
 */
export function toEewStatus(record: AlertRecord, event: AlertEvent): number {
  if (record.status === "cancelled") return EEW_STATUS.CANCEL;
  return event === "alert" ? EEW_STATUS.ALERT : EEW_STATUS.WARN;
}

/**
 * **A known hole, named rather than papered over.**
 *
 * `eq.max` is the maximum expected intensity, and TREM-Lite renders it wherever
 * it announces an event. VREM has the physics for it (`physics/shaking.ts` over
 * the municipio grid, which is what `features/estimate/estimate.ts` does with
 * the *Taiwan* relation), but nothing wires that into the adapter yet. Until it
 * is wired, `maxDisplayIndex` is `null` and `eq.max` is 0 — which the label
 * table renders as "—", the not-felt marker.
 *
 * That is honest about the *absence* and wrong about the *meaning*: "—" reads
 * as "nothing was felt", not "not computed". So the caller is required to pass
 * a value once it has one, and the surfaces that read `eq.max` are listed here
 * so the hole can be closed deliberately rather than discovered:
 * `lib/notificationClient.ts`, `lib/speechClient.ts`, `features/rts/rts.ts`.
 */
export const HOLE_MAX_INTENSITY =
  "eq.max is 0 until a regional intensity scan is wired; 0 renders as the not-felt marker";

/** The facts TREM-Lite's display model has no field for. */
export interface MappedMagnitude {
  value: number;
  type: string;
  /** v3 (N12): REQUIRED on the record. True = not fitted against local
   *  reference instruments. Must be shown wherever the value is. */
  uncalibrated: boolean;
  provenanceKind: "measured" | "source" | "model";
  provenanceRef: string | null;
}

/** A record, mapped for the fork's pipeline — plus what the pipeline drops. */
export interface MappedAlert {
  eew: EewData;
  magnitude: MappedMagnitude;
  /** The record's provenance, including the upstream agency `author` hides. */
  sources: SourceRef[];
  /** The record's lifecycle status, which `eew.status` does not carry. */
  recordStatus: RecordStatus;
  /**
   * The record itself, verbatim. The announcement surfaces (app-push, docs/
   * push.md grammar) derive the ladder priority from the scope class and the
   * derived escalations — fields `EewData` has no room for — and the rule
   * this module exists to enforce is that facts ride beside the mapping, not
   * behind it. */
  record: AlertRecord;
}

/**
 * The place string to show.
 *
 * VREM's `place` carries a Spanish state name and, when the source gave one, a
 * raw place string. The Spanish name wins: it is the register the app speaks,
 * and the raw string is often an English catalogue label. An absent place stays
 * absent — never invented from coordinates here.
 */
function placeLabel(record: AlertRecord): string {
  const place = record.event.place;
  if (!place) return "";
  return place.state_name_es ?? place.raw ?? "";
}

/**
 * `origin_time_utc` (ISO 8601, decision O3) → the epoch **milliseconds**
 * TREM-Lite's state machine compares against its own clock.
 *
 * An unparseable timestamp yields `NaN`, and `data.ts`'s guard (`item.eq?.time`
 * is falsy for `NaN`) then drops the record rather than displaying it at the
 * epoch. That is the intended behaviour, and the test pins it.
 */
export function originTimeMs(record: AlertRecord): number {
  return Date.parse(record.event.origin_time_utc);
}

/** One alert record, as the fork's alert pipeline consumes it. */
export function toEewData(record: AlertRecord, options: VremEewOptions): MappedAlert {
  const { magnitude, location } = record.event;
  const eew: EewData = {
    id: record.record_id,
    author: VREM_AUTHOR,
    serial: options.serial,
    status: toEewStatus(record, options.event),
    eq: {
      lat: location.latitude,
      lon: location.longitude,
      depth: location.depth_km,
      mag: magnitude.value,
      max: options.maxDisplayIndex ?? 0,
      loc: placeLabel(record),
      time: originTimeMs(record),
    },
    time: Date.parse(record.issued_at_utc),
  };

  return {
    record,
    eew,
    magnitude: {
      value: magnitude.value,
      type: magnitude.type,
      uncalibrated: magnitude.uncalibrated,
      provenanceKind: magnitude.provenance.kind,
      provenanceRef: magnitude.provenance.source_ref ?? magnitude.provenance.model_ref ?? null,
    },
    sources: record.sources,
    recordStatus: record.status,
  };
}
