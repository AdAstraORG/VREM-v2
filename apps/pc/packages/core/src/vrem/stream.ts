/**
 * VREM-NET's `/stream` → the fork's alert pipeline.
 *
 * The NET writes each event as `event: <type>\ndata: <StreamEvent JSON>`
 * (`net/src/index.ts`), so the frame's event name and the payload's `type` are
 * the same value — this module dispatches on the **payload**, which makes a
 * frame with a missing or misspelled `event:` line still work, and an unknown
 * `type` a no-op instead of a broken state.
 *
 * Three event types, and what each means here:
 *
 *   - `alert`  — a record the NET decided is worth announcing (`mayTrigger`
 *                passed). Feeds the pipeline as an **alert** (status 1).
 *   - `record` — the record's lifecycle: provisional, confirmed, revised, or
 *                **cancelled**. Cancellations arrive only this way (a
 *                withdrawal never passes `mayTrigger`), so ignoring `record`
 *                would leave a cancelled alert on screen forever. Feeds the
 *                pipeline as an **advisory** (status 0), or as a cancellation
 *                when `status === "cancelled"`.
 *   - `health` — per-source health, for the status lights. Not an alert.
 *
 * Everything here is pure. The only state is the serial counter, and it is
 * passed in, so the whole dispatch is testable without a socket.
 */

import type { EewData } from "../lib/types";

import { t } from "./i18n";
import { toEewData, type AlertEvent, type MappedAlert } from "./record";
import type { AlertRecord, SourceHealthView, StreamEvent } from "./types";

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

/**
 * The minimal shape check for a record arm.
 *
 * Deliberately shallow: the NET owns the record schema, and re-validating it
 * field by field here would be a second, divergent copy of it (the same defect
 * class `vrem/types.ts` avoids by re-exporting the NET's types). This checks
 * only that the three fields the mapping dereferences exist, so a malformed
 * frame is ignored rather than thrown on.
 */
export function isAlertRecord(v: unknown): v is AlertRecord {
  if (!isObject(v)) return false;
  return (
    typeof v.record_id === "string" &&
    typeof v.status === "string" &&
    isObject(v.event) &&
    isObject((v.event as Record<string, unknown>).magnitude) &&
    isObject((v.event as Record<string, unknown>).location)
  );
}

/**
 * A frame's payload → a `StreamEvent`, or `null` when it is not one.
 *
 * `null` means "not ours" — a heartbeat, a greeting, a frame this client does
 * not understand. It is never fatal: the connection keeps its frames after it.
 */
export function parseStreamEvent(data: string): StreamEvent | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    return null;
  }
  if (!isObject(parsed)) return null;
  const type = parsed.type;
  if (type !== "record" && type !== "alert" && type !== "health") return null;
  if (!("data" in parsed)) return null;
  return parsed as unknown as StreamEvent;
}

/** A bound on the serial map, so a long session cannot grow it without end. */
const MAX_TRACKED_RECORDS = 256;

/**
 * The monotonic per-`record_id` serial the fork's state machine requires.
 *
 * `data.ts` ignores a report whose `serial` does not increase over the one it
 * already holds (`if (eewLast[data.id] && eewLast[data.id].serial < data.serial)`),
 * so a VREM record — whose v3 model has no serial of its own — would be
 * accepted once and dropped forever after unless the adapter supplies one.
 *
 * The counter is per `record_id`, only ever moves forward, and is bounded: the
 * least-recently-seen id is evicted past {@link MAX_TRACKED_RECORDS}, which
 * only matters after hundreds of distinct events in one session.
 */
export class AlertSerial {
  private readonly counters = new Map<string, number>();

  next(recordId: string): number {
    const n = (this.counters.get(recordId) ?? 0) + 1;
    // Re-insert so the insertion order is least-recently-used for eviction.
    this.counters.delete(recordId);
    this.counters.set(recordId, n);
    if (this.counters.size > MAX_TRACKED_RECORDS) {
      const oldest = this.counters.keys().next().value;
      if (oldest !== undefined) this.counters.delete(oldest);
    }
    return n;
  }

  /** Drop a record's counter — for a record the caller knows has expired. */
  forget(recordId: string): void {
    this.counters.delete(recordId);
  }

  size(): number {
    return this.counters.size;
  }
}

/** What the transport should do with one stream event. */
export type StreamAction =
  | { kind: "eew"; event: AlertEvent; mapped: MappedAlert }
  | { kind: "health"; sources: SourceHealthView[] }
  | { kind: "ignore"; why: string };

/**
 * One `StreamEvent` → the action the transport takes.
 *
 * The `EewData` is returned inside a `MappedAlert`, which carries the facts
 * the fork's display model has no field for (the calibration status, the
 * provenance, the record's lifecycle) — see `vrem/record.ts`. Dropping them at
 * the boundary is the defect that module exists to prevent.
 */
export function dispatchStreamEvent(evt: StreamEvent, serial: AlertSerial): StreamAction {
  if (evt.type === "health") {
    const d = evt.data;
    // `evt.data` is `AlertRecord | SourceHealthView | SourceHealthView[]`; on a
    // `health` event the arm is the latter two, and the NET's contract says so.
    const sources = (Array.isArray(d) ? d : [d]) as SourceHealthView[];
    return { kind: "health", sources };
  }

  if (!isAlertRecord(evt.data)) {
    return { kind: "ignore", why: t("stream.ignore.why", { type: evt.type }) };
  }

  const event: AlertEvent = evt.type === "alert" ? "alert" : "record";
  const mapped = toEewData(evt.data, { event, serial: serial.next(evt.data.record_id) });
  return { kind: "eew", event, mapped };
}

/** The `EewData` the pipeline consumes, for a caller that only needs that. */
export function eewOf(action: StreamAction): EewData | null {
  return action.kind === "eew" ? action.mapped.eew : null;
}
