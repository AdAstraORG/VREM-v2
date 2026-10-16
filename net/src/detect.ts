/** Detection publish path — the last hop of the Phase-2 exit.
 *
 * ROADMAP Phase 2's exit is "a locally-detected event, not just a relayed
 * official one". The chain that earns it:
 *
 *   node/onsite_eew.py                    the picker: P onset → Pd/τc/threat,
 *                                         magnitude — uncalibrated, always
 *   node/daemon.py                        detection_to_frame(): the payload
 *                                         rides the node frame as detections[]
 *   schemas/detection-frame.schema.json   the payload's standalone wire contract
 *   net/src/node.ts                       ingest: validates the frame and converts
 *                                         each detection into an O1 record
 *   net/src/detect.ts   ← here            publish: checks the record is
 *                                         publication-true and emits the
 *                                         first-class `detection` frame
 *
 * The proof that the whole chain carries an onsite trigger is
 * net/test/detect.test.ts, run from the committed daemon fixture
 * (node/fixtures/daemon-frame.json); the reproduction command is recorded in
 * docs/phase2-exit.md.
 *
 * WHY A FIRST-CLASS FRAME WHEN THE RECORD ALREADY RIDES `record` EVENTS.
 * The consumers of a LOCAL detection (the spoken countdown, chat bots, the
 * relay mesh, the replay catalog) must subscribe to detections without
 * parsing every authoritative record on the stream. SSE dispatches a named
 * event only to listeners registered for that name, so a client that does not
 * know `detection` is not even woken by it — the web client, registered for
 * record|alert|health, sees nothing and breaks on nothing.
 *
 * WHY IT IS A DELTA AND NEVER IN THE CONNECT SNAPSHOT. The snapshot replays a
 * detection as the plain `record` it also is; the `detection` name is for the
 * live trigger. An hour-old detection must not fire a countdown on connect.
 *
 * WHY IT STILL CANNOT FIRE AN ALERT. Nothing here touches `mayTrigger`. The
 * record's role comes from the registry (default `verify`), so a node's own
 * detection grounds no alert at any trust tier short of a human registry
 * edit. `detection` is a measurement reaching consumers; `alert` is a
 * decision, and it stays in index.ts.
 *
 * WHY THERE IS A PUBLISH GATE AT ALL. node.ts validates what the ingest
 * ACCEPTS; this module validates what the NET PUBLISHES. They are different
 * boundaries with different failure modes: a future ingest path (the
 * SeedLink sidecar, the replay catalog) can reach detectionEvent() without
 * ever passing validateFrame(), so the wire contract cannot be silently
 * bypassed. The rule enforced is node-transport.md §2's, applied to the
 * record: a detection without its stamps is not a detection, and the NET does
 * not put one on the wire. */

import type { AlertRecord, StreamEvent } from "./types.ts";

/** The SSE event name. On the wire: `event: detection` plus the same JSON
 * envelope every other frame uses (`net/src/index.ts`). */
export const DETECTION_EVENT_TYPE = "detection";

/** Meta a detection frame rides with. `age_suppressed` is the backfill
 * verdict: true means the detection arrived tagged backfill (or aged past the
 * freshness guard), so a consumer must treat it as history however live the
 * socket feels — it can verify the past, it must not warn the present. */
export interface DetectionEventMeta {
  origin: "node";
  age_suppressed: boolean;
}

/** The published frame. The data is the O1 record itself — kind
 * `community-detection`, reserved in the schema since it was written — so a
 * consumer needs exactly one record parser for authoritative and local
 * events alike; only the event NAME differs. */
export interface DetectionStreamEvent extends StreamEvent {
  type: typeof DETECTION_EVENT_TYPE;
  data: AlertRecord;
  /** The named meta plus the envelope's open bookkeeping slot (StreamEvent.meta
   * carries an index signature; a detection frame stays assignable to it). */
  meta: DetectionEventMeta & { [k: string]: unknown };
}

/** True when a record is a local detection — O1's own kind ("Phase 2's slot,
 * not a new kind"), nothing invented. */
export function isDetectionRecord(record: AlertRecord): boolean {
  return record.kind === "community-detection";
}

export type DetectionPublishCheck = { ok: true } | { ok: false; reason: string; detail: string };

/** The publish gate. Every refusal is a named reason in the transport's
 * vocabulary style — something a maintainer can act on, not a boolean.
 *
 * Checked, in order:
 *   1. it IS a detection (`kind: "community-detection"`);
 *   2. it traces to a node (`node:<id>` source) — a detection with no node
 *      behind it is an authority record wearing the wrong kind;
 *   3. arrival is stamped by the NET's clock (`retrieved_at_utc`) — no
 *      arrival stamp, no honest record (node-transport.md §5);
 *   4. the magnitude STATES `uncalibrated` — the honest default must be
 *      written down to be visible, never omitted into silence (D5);
 *   5. the magnitude carries a MODEL stamp naming its method — a single-
 *      station magnitude is a model output, and a number with no model name
 *      is not auditable (node-transport.md §2). */
export function validateDetectionRecord(record: AlertRecord): DetectionPublishCheck {
  if (!isDetectionRecord(record)) {
    return { ok: false, reason: "not-a-detection", detail: `kind is ${record.kind}, not community-detection` };
  }
  const src = record.sources[0];
  if (!src || !src.source_id.startsWith("node:")) {
    return { ok: false, reason: "no-node-source", detail: "a detection must trace to a node:<id> source" };
  }
  if (!src.retrieved_at_utc) {
    return { ok: false, reason: "no-arrival-stamp", detail: "retrieved_at_utc missing — the NET's clock must stamp arrival" };
  }
  const mag = record.event.magnitude;
  if (typeof mag.uncalibrated !== "boolean") {
    return { ok: false, reason: "calibration-not-stated", detail: "magnitude.uncalibrated must be stated, never omitted (D5)" };
  }
  if (mag.provenance.kind !== "model" || typeof mag.provenance.model_ref !== "string" || mag.provenance.model_ref === "") {
    return { ok: false, reason: "magnitude-not-model-stamped", detail: "a single-station magnitude is a model output; its provenance must name the method" };
  }
  return { ok: true };
}

/** The `detection` frame for a record — or null when the record may not
 * publish as one. Null is the loud path: the caller logs it, and the wire
 * never carries a detection the contract could not explain. */
export function detectionEvent(record: AlertRecord, meta: DetectionEventMeta): DetectionStreamEvent | null {
  const check = validateDetectionRecord(record);
  if (!check.ok) {
    console.warn(`detect: refused to publish ${record.record_id}: ${check.reason} (${check.detail})`);
    return null;
  }
  return { type: DETECTION_EVENT_TYPE, data: record, meta: { ...meta } };
}
