/** Client state: the records, the sources, and every rule that turns them into
 *  something a person may act on.
 *
 * This module holds no DOM and no map. It is the layer where the NET's data is
 * combined with `physics/`, and it is the layer the tests exercise, because
 * the rules below are the ones the product's honesty claims rest on:
 *
 *  - a record is stored once, keyed by `record_id`, whatever route it arrived;
 *  - a record's freshness is the **worst** freshness among its sources, never
 *    the best — an event corroborated by one live source and one dead one is
 *    not a current event;
 *  - degraded mode is computed with the same rule the NET uses to gate alerts
 *    (`mayTrigger`, `net/src/index.ts`): at least one `anchor` or `confirm`
 *    source must be `live`. A `verify` source never qualifies, whatever its
 *    state — R1818's ~1 h and IU.SDV's quietude are not anchors;
 *  - a NET restart clears the record set, because the server's store was wiped
 *    and keeping our copy would mix two sessions into one picture;
 *  - every number VREM computes is stamped `model` and keeps its model ref.
 *    Nothing computed here may be rendered without that stamp. */

import {
  alertTier,
  DEFAULT_TIERS,
  MMI_LEVEL,
  mmiDescription,
  mmiRoman,
  type AlertTier,
} from "../../physics/mmi";
import { estimateShaking, type ShakingEstimate } from "../../physics/shaking";
import type {
  NodeHealthView, AlertRecord, DatumFreshness, Point, SourceHealthView } from "./types";

/** The `model_ref` this client stamps on everything it computes. It must match
 *  the reference `docs/data-model.md` uses for the same model, because it is
 *  the same model — `physics/shaking.ts`, Wu et al. as implemented by JMA 1999
 *  (see that file's header). */
export const GROUND_MOTION_MODEL_REF = "wu-attenuation@2-ve";

export type ProvKind = "measured" | "source" | "model";

export interface Provenance {
  kind: ProvKind;
  /** `wu-attenuation@2-ve`, a source id, or an instrument name. */
  ref: string;
  /** What produced the value, in one clause. */
  note?: string;
  /** Where the stamp came from, when it was not ours to choose. */
  inherited?: boolean;
}

export interface PredictedIntensity extends ShakingEstimate {
  /** The provenance stamp that must accompany this number everywhere. */
  provenance: Provenance;
  tier: AlertTier;
  roman: string;
  description: string;
  /** True when the model declined to produce a level (MMI 0). */
  nothingFelt: boolean;
}

export interface ClientState {
  /** Keyed by `record_id`. Insertion order is not meaningful; sort on read. */
  records: Map<string, AlertRecord>;
  /** When each record first reached this client, for "seen N s ago". */
  receivedAt: Map<string, number>;
  sources: Map<string, SourceHealthView>;
  /** Node-coverage views (N13), keyed by node_id. */
  nodes: Map<string, NodeHealthView>;
  /** `booted_at` from `GET /health`, the only server-instance identity there is. */
  bootedAt: string | null;
  /** Non-fatal failures worth showing (health fetch, boot probe, geolocation). */
  notices: string[];
}

/** Cap on retained records. The NET snapshots 50 and the store is not trimmed,
 *  so an unbounded map is a slow leak on a tab left open for a week. Oldest go
 *  first, and a record is never dropped while it is the selected one. */
export const MAX_RECORDS = 500;

/** Records older than this are history, not current activity, and are drawn
 *  differently. It matches the NET's own `correlation.restart_freshness_guard_s`
 *  (900 s) only by accident — this one is about the reader, not about dedup —
 *  so it is declared here rather than borrowed. */
export const HISTORY_AFTER_S = 3 * 3600;

export function emptyState(): ClientState {
  return {
    records: new Map(),
    receivedAt: new Map(),
    sources: new Map(),
  nodes: new Map(),
    bootedAt: null,
    notices: [],
  };
}

/**
 * Insert or replace a record, exactly once.
 *
 * The NET's own `RecordStore` is the authority on identity: on an update it
 * keeps the original `record_id` and changes the payload, and on a cross-author
 * merge it keeps the anchor's id too (`net/src/store.ts`). So `record_id` is a
 * stable key across every route a record can take, and a snapshot frame plus a
 * later delta for the same quake collapse into one entry — which is the entire
 * snapshot-then-deltas problem, solved by believing the server's identity
 * rather than inventing a client-side one.
 */
export function upsertRecord(state: ClientState, record: AlertRecord, now: number): "inserted" | "updated" {
  const had = state.records.has(record.record_id);
  state.records.set(record.record_id, record);
  if (!had) state.receivedAt.set(record.record_id, now);
  prune(state);
  return had ? "updated" : "inserted";
}

/** Apply a whole health frame. Replaces the array wholesale: the NET sends the
 *  complete set every time, including sources that have gone away. */
export function setHealth(state: ClientState, views: SourceHealthView[]): void {
  state.sources.clear();
  for (const v of views) state.sources.set(v.source_id, v);
}

/** Apply a whole node-health frame (N13). Wholesale replace, same rule as
 *  `setHealth`: the NET sends the complete set every time. */
export function setNodes(state: ClientState, views: NodeHealthView[]): void {
  state.nodes.clear();
  for (const v of views) state.nodes.set(v.node_id, v);
}

/** Node views, stable order by id — the table and the map markers must not
 *  shuffle between health ticks. */
export function orderedNodes(state: ClientState): NodeHealthView[] {
  return [...state.nodes.values()].sort((a, b) => a.node_id.localeCompare(b.node_id));
}

function prune(state: ClientState): void {
  if (state.records.size <= MAX_RECORDS) return;
  const ordered = [...state.records.values()].sort(
    (a, b) => Date.parse(a.event.origin_time_utc) - Date.parse(b.event.origin_time_utc),
  );
  for (const r of ordered.slice(0, state.records.size - MAX_RECORDS)) {
    state.records.delete(r.record_id);
    state.receivedAt.delete(r.record_id);
  }
}

/**
 * Did the server restart underneath us?
 *
 * A gap in the NET's data, worked around rather than hidden: nothing on the
 * stream identifies the server instance. A `/stream` reconnect after a NET
 * restart re-sends a snapshot of a store that was wiped at boot, and without
 * this check the screen would keep drawing the previous boot's earthquakes next
 * to the new ones, all labelled with live health. `GET /health` carries
 * `booted_at`, which does identify the instance, so the client probes it on
 * every reconnect. Reported in the README as a NET-side gap: the stream should
 * carry an instance id of its own.
 */
export function detectBootChange(
  state: ClientState,
  bootedAt: string | null,
): "first" | "unchanged" | "restarted" {
  if (bootedAt === null) return "first";
  if (state.bootedAt === null) {
    state.bootedAt = bootedAt;
    return "first";
  }
  if (state.bootedAt === bootedAt) return "unchanged";
  state.bootedAt = bootedAt;
  return "restarted";
}

/** Drop every record. Used only on a detected restart, and only because the
 *  server's store went with it. */
export function clearRecords(state: ClientState): void {
  state.records.clear();
  state.receivedAt.clear();
}

// --- freshness ----------------------------------------------------------

/** Order for rollups: `offline` is worse than `stale`, which is worse than
 *  `live`. Deliberately not alphabetical — `"live" < "offline" < "stale"` would
 *  make a naive comparison silently promote a dead source. */
const FRESHNESS_RANK: Record<DatumFreshness, number> = { live: 0, stale: 1, offline: 2 };

/**
 * A record's freshness: the **worst** state among its sources.
 *
 * A merged record can carry a live anchor and an offline confirm. Calling that
 * `live` would be the exact failure the health model exists to prevent: the
 * screen would show a number the newest contributor has not stood behind.
 * `sources[].freshness` is the state *at retrieval time* — what that source
 * said about itself when this particular datum was taken — so it is the right
 * basis for "how much should I trust this number right now".
 */
export function recordFreshness(record: AlertRecord): DatumFreshness {
  let worst: DatumFreshness = "live";
  for (const s of record.sources ?? []) {
    const f = s.freshness;
    if (f === "offline") return "offline";
    if (f === "stale") worst = "stale";
  }
  return worst;
}

/** Age of the freshest record in the set, in seconds. `null` when empty. */
export function freshestRecordAgeS(state: ClientState, now: number): number | null {
  let best: number | null = null;
  for (const r of state.records.values()) {
    const age = (now - Date.parse(r.event.origin_time_utc)) / 1000;
    if (Number.isFinite(age) && (best === null || age < best)) best = age;
  }
  return best;
}

/** Records newest first. */
export function orderedRecords(state: ClientState): AlertRecord[] {
  return [...state.records.values()].sort(
    (a, b) => Date.parse(b.event.origin_time_utc) - Date.parse(a.event.origin_time_utc),
  );
}

export function isHistory(record: AlertRecord, now: number): boolean {
  return (now - Date.parse(record.event.origin_time_utc)) / 1000 > HISTORY_AFTER_S;
}

// --- degraded mode ------------------------------------------------------

export interface SourceSummary {
  view: SourceHealthView;
  /** May this source ground an alert? The same predicate the NET applies. */
  mayGround: boolean;
  /** An enabled source that is neither live nor deliberately disabled. */
  impaired: boolean;
}

/**
 * Health-model rule 3: when no `anchor` or `confirm` source is `live`, VREM-NET
 * announces *fuentes oficiales con retraso* and alerting suspends rather than
 * invents. The client states it for the same reason the server enforces it —
 * a reader must be able to tell the difference between "nothing is happening"
 * and "we cannot see right now", and those two look identical on a map.
 *
 * `mayGround` mirrors `mayTrigger` in `net/src/index.ts` exactly, including the
 * part that is easy to get wrong: `verify` sources never qualify, whatever
 * their state, because their delivery path is slow by design.
 */
export function summariseSources(state: ClientState): {
  sources: SourceSummary[];
  degraded: boolean;
  liveAnchors: number;
  impairedCount: number;
} {
  const sources: SourceSummary[] = [...state.sources.values()].map((view) => {
    const mayGround =
      (view.role === "anchor" || view.role === "confirm") && view.state === "live";
    return {
      view,
      mayGround,
      impaired: view.enabled && view.state !== "live",
    };
  });
  sources.sort(
    (a, b) =>
      Number(b.view.enabled) - Number(a.view.enabled) ||
      Number(b.view.state === "live") - Number(a.view.state === "live") ||
      a.view.source_id.localeCompare(b.view.source_id),
  );
  const liveAnchors = sources.filter((s) => s.mayGround).length;
  return {
    sources,
    degraded: liveAnchors === 0,
    liveAnchors,
    impairedCount: sources.filter((s) => s.impaired).length,
  };
}

// --- the numbers VREM computes -----------------------------------------

/**
 * Predicted intensity at a point, computed here rather than taken from the
 * record.
 *
 * `record.derived` is empty on everything the NET produces today
 * (`net/src/normalise.ts` writes `derived: {}`), so the client does the ground
 * motion itself using the shared model. That is the correct division for now
 * and it is stamped honestly: `kind: "model"`, `model_ref: "wu-attenuation@2-ve"`,
 * and the caveat that the model is calibrated only partial for Venezuela (N18:
 * PGV branch, R_hypo >= 72 km) travels with
 * the number to the screen (`intensity.ts` / `main.ts`).
 *
 * It is never merged into anything that claims to describe the ground:
 * magnitude, depth, origin time and epicentre stay exactly as published.
 */
export function predictAt(
  record: AlertRecord,
  point: Point,
): PredictedIntensity | null {
  const mag = record.event.magnitude.value;
  if (!Number.isFinite(mag) || mag <= 0) return null;
  const shaking = estimateShaking(
    { lat: record.event.location.latitude, lon: record.event.location.longitude },
    { lat: point.latitude, lon: point.longitude },
    record.event.location.depth_km,
    mag,
  );
  const mmi = shaking.mmi;
  return {
    ...shaking,
    provenance: {
      kind: "model",
      ref: GROUND_MOTION_MODEL_REF,
      note: "physics/shaking.ts — Wu et al. PGA attenuation, PGV branch above shindo 4.5",
    },
    tier: alertTier(mmi, DEFAULT_TIERS),
    roman: mmiRoman(mmi),
    description: mmiDescription(mmi),
    nothingFelt: mmi <= MMI_LEVEL.NONE,
  };
}

/** The published event values, as provenance-stamped facts. Magnitude, depth,
 *  origin time and epicentre are published by an authority — `source`, not
 *  `measured`: VREM did not instrument them and neither did we. */
export function publishedFacts(record: AlertRecord): Provenance[] {
  const ref = record.sources?.[0]?.source_id ?? "desconocida";
  return [
    { kind: "source", ref, note: "publicado por la fuente; VREM no lo midió" },
  ];
}

/** The live socket, published for tests. See `stream.ts` for the global
 *  declaration. */
export function publishSocket(source: { close(): void } | null): void {
  if (typeof window === "undefined") return;
  window.__vremSources = source ? [source] : [];
}

/** Read `record.derived` generically, preserving whatever provenance each
 *  entry carries (`schemas/provenance.schema.json`). Unknown shapes are still
 *  shown, marked `unknown` — an unlabelled value is worse than an ugly one.
 *
 *  Today this always comes back empty, and the empty case is rendered as an
 *  explicit absence rather than a blank box (product register: "hacer visibles
 *  los errores y la ausencia de datos"). */
export function derivedEntries(
  record: AlertRecord,
): Array<{ name: string; value: unknown; provenance: Provenance }> {
  const derived = record.derived ?? {};
  return Object.entries(derived).map(([name, entry]) => {
    if (entry && typeof entry === "object" && "provenance" in (entry as object)) {
      const e = entry as { value: unknown; provenance: { kind?: string; model_ref?: string } };
      const kind = (e.provenance?.kind as ProvKind | undefined) ?? "model";
      return {
        name,
        value: e.value,
        provenance: {
          kind: kind === "measured" || kind === "source" || kind === "model" ? kind : "model",
          ref: e.provenance?.model_ref ?? "sin referencia",
          inherited: true,
        },
      };
    }
    return {
      name,
      value: entry,
      provenance: { kind: "model", ref: "desconocida", note: "sin sello de procedencia" },
    };
  });
}