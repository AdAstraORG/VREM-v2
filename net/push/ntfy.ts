/** The ntfy publish decision layer — pure, dependency-free (docs/push.md).
 *
 * The push contract's normative text is docs/push.md; this file is its
 * executable twin, and it is PURE on purpose: whether to publish, at what
 * priority, to which topics, and with what words are decisions a public
 * safety system must be able to assert without a network (the same norm as
 * the legacy ntfy.cjs decision function and the core alert engine). All
 * I/O — fetch, config loading, health, the ledger — lives in publisher.ts.
 *
 * Everything here reads from the record the NET already normalised and
 * gated: scope and state names come from the O3 geography classifier,
 * floors come from the region config through the wiring, and the magnitude
 * floor is RE-CHECKED here because a community detection can carry
 * magnitude 0 (`no-evidence`) — the registry's role decides whether a
 * record may ground an alert; the floor decides whether it is worth a
 * wake-up (docs/push.md §6 rule 1).
 */

import type { AlertRecord } from "../src/types.ts";

// --- config shapes (config/push.json; docs/push.md §8 is normative) ---------

export interface PushEndpoint {
  tier: "primary" | "fallback";
  name?: string;
  /** Root URL of the ntfy instance — the JSON publish form POSTs here, with
   * the topic in the body (docs/push.md §1). Trailing slashes are stripped. */
  url: string;
  /** Optional ntfy access token → `Authorization: Bearer …`. */
  token?: string;
  enabled: boolean;
  timeout_s: number;
  note?: string;
}

export interface PushConfig {
  registry_version: 1;
  publisher_id: string;
  enabled: boolean;
  endpoints: PushEndpoint[];
  topics: { prefix: string; national: string; state_prefix: string; note?: string };
  publish: {
    min_interval_s: number;
    strong_m: number;
    max_m: number;
    click_url: string;
    max_ledger: number;
  };
  health: { offline_after_failures: number };
}

/** The region's own alert floors, passed through the wiring. They
 * deliberately do NOT live in config/push.json: scoping is region policy,
 * one source of truth (docs/push.md §4). */
export interface PushThresholds {
  minAlertM: number;
  neighbourAlertM: number;
}

export type PublishKind = "alert" | "cancel";

/** One pushed record, remembered so a quake pushes once (docs/push.md §6). */
export interface LedgerEntry {
  kind: PublishKind;
  at: number;
}

/** The wire shape of one ntfy JSON publish — exactly the §3 fields. */
export interface NtfyMessage {
  topic: string;
  title: string;
  message: string;
  priority: number;
  tags: string[];
  click?: string;
}

/** ntfy topic names are `[-_A-Za-z0-9]{1,64}`. */
export const TOPIC_MAX = 64;

export const CANCEL_PRIORITY = 2;

/** §5 pinned vocabulary — a push is not the place for free-form emoji. */
const TAGS: Record<number, string[]> = {
  5: ["siren", "rotating_light"],
  4: ["rotating_light"],
  3: ["information_source"],
  2: ["white_check_mark"],
};

/** §5 pinned source labels; unknown ids pass through verbatim — the wire
 * never invents a friendly name. */
const SOURCE_LABELS: Record<string, string> = {
  usgs: "USGS",
  emsc: "EMSC",
  funvisis: "FUNVISIS",
  "iu-sdv": "IU.SDV",
  "am-r1818": "AM.R1818",
};

const ADVICE: Record<number, string> = {
  5: "Sacudida FUERTE posible en tu zona. Agáchate, cúbrete y sujétate; aléjate de ventanas y muebles altos.",
  4: "Sacudida moderada posible. Aléjate de ventanas y objetos que puedan caer.",
  3: "Puede sentirse en tu zona. Mantén la calma; sigue la información oficial.",
};

const CANCEL_ADVICE = "No se espera sacudida de este evento.";

function magnitudeOf(record: AlertRecord): number {
  const m = record.event.magnitude.value;
  return Number.isFinite(m) ? m : 0;
}

// --- the gates --------------------------------------------------------------

/** §6: publish an alert, a cancellation, or nothing. The publisher sits
 * AFTER the NET's `mayTrigger` gate; this adds the floor, the scope veto and
 * the one-push-per-record ledger rule. */
export function shouldPublish(
  record: AlertRecord,
  prior: LedgerEntry | undefined,
  thresholds: PushThresholds,
): PublishKind | null {
  // A cancellation is only ever a retraction of something we actually said.
  if (record.status === "cancelled") return prior?.kind === "alert" ? "cancel" : null;
  if (prior) return null; // one push per quake — revisions ride /stream (§6 rule 2)
  const scope = record.event.place?.scope_class;
  if (scope === "outside") return null;
  const m = magnitudeOf(record);
  if (!Number.isFinite(record.event.magnitude.value)) return null;
  const floor = scope === "neighbour" ? thresholds.neighbourAlertM : thresholds.minAlertM;
  return m >= floor ? "alert" : null;
}

/** §4 ladder — a pure function of the record and the thresholds, so a safety
 * threshold is assertable. 5 means "wake everyone", and only that. */
export function priorityFor(record: AlertRecord, publish: PushConfig["publish"]): number {
  const m = magnitudeOf(record);
  const scope = record.event.place?.scope_class;
  const inVenezuela = scope === "venezuela-mainland" || scope === "venezuela-offshore";
  let p: number;
  if (inVenezuela) {
    p = m >= publish.max_m ? 5 : m >= publish.strong_m ? 4 : 3;
  } else if (scope === "neighbour") {
    // shouldPublish already held it to the neighbour bar; a foreign event is
    // never a 5 — that one is reserved for waking Venezuela.
    p = 4;
  } else {
    // Unplaced (today: a community detection). Floor already checked.
    p = 3;
  }
  const derived = record.derived as
    | { node?: { classification?: string }; predicted_intensity_mmi?: number }
    | undefined;
  // §4 escalations: +1 each, capped below.
  if (derived?.node?.classification === "fuerte") p += 1;
  if (typeof derived?.predicted_intensity_mmi === "number" && derived.predicted_intensity_mmi >= 7) p += 1;
  // An unplaced record never reaches 5: priority 5 is reserved for events
  // scoped to Venezuela (docs/push.md §4).
  if (!inVenezuela) p = Math.min(4, p);
  return Math.min(5, p);
}

// --- topics (§2) -------------------------------------------------------------

/** Topic names are capabilities, not free text: strip everything outside
 * ntfy's charset and cap the length, so a config typo degrades to an ugly
 * topic name instead of a 400. */
export function sanitizeTopic(t: string): string {
  return t.replace(/[^-_A-Za-z0-9]/g, "-").slice(0, TOPIC_MAX);
}

export function nationalTopic(topics: PushConfig["topics"]): string {
  return sanitizeTopic(`${topics.prefix}-${topics.national}`);
}

export function stateTopic(topics: PushConfig["topics"], stateCode: string): string {
  return sanitizeTopic(`${topics.prefix}-${topics.state_prefix}-${stateCode.replace(/^VE-/, "").toLowerCase()}`);
}

/** At most two topics (§2): national always; the state topic only when the
 * record carries a state — an unplaced or neighbour event publishes
 * national-only, because per-state fan-out of unplaced events needs a
 * predicted-intensity model the NET does not publish yet. */
export function topicsFor(record: AlertRecord, topics: PushConfig["topics"]): string[] {
  const out = [nationalTopic(topics)];
  const code = record.event.place?.state_code;
  if (code) out.push(stateTopic(topics, code));
  return out;
}

// --- rendering (§3, §5) -------------------------------------------------------

export function sourceLabel(record: AlertRecord): string {
  const id = record.sources[0]?.source_id ?? "";
  if (id.startsWith("node:")) return "sensor comunitario";
  return SOURCE_LABELS[id] ?? (id || "desconocida");
}

/** Line 1 — the lock-screen headline (§3): magnitude, place, depth, and it
 * must stand alone, because on a locked screen it may be all anyone reads. */
export function headline(record: AlertRecord): string {
  const place = record.event.place;
  const scope = place?.scope_class;
  let where = "";
  if (scope === "venezuela-offshore") {
    where = place?.state_name_es ? `frente a la costa de ${place.state_name_es}` : place?.raw ?? "";
  } else if (scope === "venezuela-mainland") {
    where = place?.state_name_es ?? place?.raw ?? "";
  } else {
    where = place?.raw ?? "";
  }
  const parts = [`M${magnitudeOf(record).toFixed(1)}`];
  if (where) parts.push(where);
  parts.push(`prof. ${Math.round(record.event.location.depth_km)} km`);
  return parts.join(" · ");
}

/** One publishable message. `kind: "cancel"` renders the §5 retraction. */
export function renderMessage(
  record: AlertRecord,
  topic: string,
  kind: PublishKind,
  config: PushConfig,
  now: Date = new Date(),
): NtfyMessage {
  void now; // the clock seam: times on the wire come from the record, not from here
  const m = magnitudeOf(record).toFixed(1);
  const priority = kind === "cancel" ? CANCEL_PRIORITY : priorityFor(record, config.publish);
  const title = kind === "cancel" ? `Cancelado M${m}` : priority === 5 ? `ALERTA SÍSMICA M${m}` : `Sismo M${m}`;
  // O3: UTC only, labelled. Display conversion is the client's job.
  const time = record.event.origin_time_utc.slice(11, 16);
  const lines: string[] = [headline(record)];
  if (kind === "cancel") {
    lines.push(`Cancelada por la fuente (${sourceLabel(record)}). ${CANCEL_ADVICE}`);
  } else {
    const uncal = record.event.magnitude.uncalibrated ? " · magnitud sin calibrar" : "";
    lines.push(`Fuente: ${sourceLabel(record)} · ${time} UTC${uncal}`);
    lines.push("");
    lines.push(ADVICE[priority] ?? ADVICE[3]);
  }
  const msg: NtfyMessage = {
    topic,
    title,
    message: lines.join("\n"),
    priority,
    tags: [...(TAGS[priority] ?? TAGS[3])],
  };
  const click = config.publish.click_url.trim();
  if (click) msg.click = click;
  return msg;
}
