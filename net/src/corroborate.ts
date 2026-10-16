/** Corroboration — the `observed` → `trusted` evidence builder (N11).
 *
 * `docs/node-transport.md` §3 settles WHAT promotion to `trusted` requires.
 * This module builds the EVIDENCE for that decision: a `CorroborationReport`
 * that a human reads before editing `config/nodes.json`. It never edits the
 * registry, and `promotes` is always `false` — the promotion is a human act
 * with a name attached (§3).
 *
 * The three axes (spatial / temporal / energy) are in §3. The whole design here
 * follows from one MEASURED fact:
 *
 *   The probers reach the reference instrument and its bytes (HTTP 200), but
 *   the payload is Steim-2 MiniSEED with no ASCII route, so byte count tracks
 *   SAMPLE COUNT, not amplitude (probes/r1818-dataselect-probe.json). The prober
 *   is therefore the AVAILABILITY source, never the ENERGY source.
 *
 * So the energy axis is a PORT (`ReferencePort`): the net lane (zero npm
 * dependencies) owns the COMPARISON and the REPORT; the D4/§5.3 Python+ObsPy
 * sidecar owns DECODING. Until that sidecar is wired, every report reads
 * `not-measurable` WITH ITS REASON — the D6 rule ("absence with a stated
 * reason") applied to corroboration itself. There is no code path that turns
 * missing energy into a silent "0 events", and no path that reads
 * `corroborated` from availability alone. Availability is necessary and not
 * sufficient: a reference that was recording is a reference that *could* have
 * disagreed, not one that did. */

import { greatCircleKm } from "./geo.ts";
import type { RegionConfig, SourceDescriptor } from "./types.ts";
import { dataselectBytes, type FetchLike } from "./prober.ts";

// --- thresholds: data-shaped, overridable from the region config (O2) --------

export interface CorroborationConfig {
  /** The SPATIAL gate. The reference must lie within this of the node for the
   *  same ground motion to be expected. AM.R1818 sits ~6.3 km from the one
   *  registered node and qualifies; IU.SDV ~500 km away in Mérida does not. */
  max_reference_km: number;
  /** The TEMPORAL bracket around the node's pick. A single-station origin time
   *  carries the picker's uncertainty, and a regional S wave arrives after the
   *  node's P pick — so the reference is asked about [T-pre, T+post]. */
  pre_s: number;
  post_s: number;
  /** The reference "saw" a transient when its peak exceeds its own quiet floor
   *  by this factor. Below it, a data-covering reference that shows nothing is
   *  a DISAGREEMENT. */
  transient_floor_multiple: number;
  /** |log10(node_snr / reference_snr)| within this many decades is agreement.
   *  Coarse on purpose: a phone accelerometer and a geophone measure different
   *  quantities, so this catches a grossly wrong gain and nothing finer. */
  energy_tolerance_dex: number;
  /** §3's volume bar: ≥ min_events co-detections, OR ≥ min_window_h hours. */
  min_events: number;
  min_window_h: number;
}

/** Defaults, duplicated in `data/region/venezuela.json:corroboration` so an
 *  operator can retune without a code edit (O2: thresholds are data). A region
 *  file without the block falls back here, so an older config still loads. */
export const DEFAULT_CORROBORATION: CorroborationConfig = {
  max_reference_km: 25,
  pre_s: 5,
  post_s: 120,
  transient_floor_multiple: 3,
  energy_tolerance_dex: 1.0,
  min_events: 3,
  min_window_h: 24,
};

export function resolveCorroborationConfig(region?: RegionConfig): CorroborationConfig {
  const c = region?.corroboration;
  if (!c) return { ...DEFAULT_CORROBORATION };
  return {
    max_reference_km: c.max_reference_km ?? DEFAULT_CORROBORATION.max_reference_km,
    pre_s: c.pre_s ?? DEFAULT_CORROBORATION.pre_s,
    post_s: c.post_s ?? DEFAULT_CORROBORATION.post_s,
    transient_floor_multiple: c.transient_floor_multiple ?? DEFAULT_CORROBORATION.transient_floor_multiple,
    energy_tolerance_dex: c.energy_tolerance_dex ?? DEFAULT_CORROBORATION.energy_tolerance_dex,
    min_events: c.min_events ?? DEFAULT_CORROBORATION.min_events,
    min_window_h: c.min_window_h ?? DEFAULT_CORROBORATION.min_window_h,
  };
}

// --- the reference port ------------------------------------------------------

/** What a reference instrument can say about one bracket.
 *
 *  `availability` is net-lane (the prober answers it today). `energy` is the
 *  sidecar's: `null` means the energy axis is NOT MEASURABLE right now, which
 *  is stated, never defaulted to zero. */
export type ReferenceObservation =
  | { availability: "unreachable"; detail: string }
  | { availability: "no-data" }
  | { availability: "data"; energy: ReferenceEnergy | null };

export interface ReferenceEnergy {
  /** Peak amplitude over the bracket, in the reference's own counts. */
  peak_counts: number;
  /** The reference's quiet-period floor, in the same counts. */
  floor_counts: number;
}

/** One reference instrument the corroborator may consult. The net lane defines
 *  the port; the D4/§5.3 Python+ObsPy sidecar implements `observe`'s energy. */
export interface ReferencePort {
  readonly source_id: string;
  readonly station: string;
  readonly latitude: number;
  readonly longitude: number;
  observe(fromMs: number, toMs: number): Promise<ReferenceObservation>;
}

/** The availability-only port built from a waveform source descriptor — real
 *  today, and honestly energy-less. It reuses the prober's own dataselect
 *  primitive, so the corroborator and the health prober ask the reference the
 *  identical question. `energy: null` is not a stub: it is the measured truth
 *  until a decoder exists (probes/r1818-dataselect-probe.json). */
export function dataselectReferencePort(
  source: SourceDescriptor,
  station: string,
  latitude: number,
  longitude: number,
  fetchImpl: FetchLike = fetch,
): ReferencePort {
  return {
    source_id: source.source_id,
    station,
    latitude,
    longitude,
    async observe(fromMs, toMs) {
      try {
        const bytes = await dataselectBytes(source, fromMs, toMs, fetchImpl);
        if (bytes === 0) return { availability: "no-data" };
        return { availability: "data", energy: null };
      } catch (err) {
        return { availability: "unreachable", detail: String(err) };
      }
    },
  };
}

// --- the report --------------------------------------------------------------

export type CorroborationVerdict = "corroborated" | "refuted" | "insufficient" | "not-measurable";

/** How one detection's energy axis reads. `unjudged` is not a default — it is
 *  the honest answer when the axis could not be read, and `note` says why. */
export type Agreement = "agrees" | "disagrees" | "unjudged";

export type EventAvailability = "data" | "no-data" | "unreachable" | "no-reference";

export interface CorroborationEvent {
  detection_id: string;
  origin_time_utc: string;
  /** The node's own reported peak over its detection window, in g. */
  node_peak_g: number | null;
  /** The in-range reference consulted, if any (the nearest that answered). */
  reference: { source_id: string; station: string; distance_km: number } | null;
  availability: EventAvailability;
  /** Did the reference see a transient in the bracket? `null` = the energy axis
   *  was unreadable, which is a third answer and not a "no". Distinct from
   *  `agreement`: a co-detection whose AMPLITUDE differs is still a
   *  co-detection. */
  co_detected: boolean | null;
  agreement: Agreement;
  /** Always present: why `agreement` reads as it does. No silent rows. */
  note: string;
}

export interface CorroborationReport {
  node_id: string;
  window: { start_utc: string; end_utc: string };
  events_considered: number;
  events_co_detected: number;
  events_agreed: number;
  events_disagreed: number;
  events_unjudged: number;
  verdict: CorroborationVerdict;
  /** ALWAYS present: why this verdict, in words. There is no silent verdict. */
  reason: string;
  /** §3's rule, mechanised: a run of co-detections with NO disagreement over a
   *  non-trivial number of events is also what a stuck sensor looks like. The
   *  report flags it; the human reads the flag. */
  never_disagreed: boolean;
  references_used: { source_id: string; station: string; distance_km: number }[];
  events: CorroborationEvent[];
  generated_at_utc: string;
  /** The report is advisory. Promotion is a human registry edit (§3). */
  promotes: false;
}

/** One detection, as the corroborator needs it. `node_floor_g` is the node's
 *  own quiet floor (from its registry calibration); absent, the amplitude
 *  comparison is skipped and the co-detection still stands. */
export interface CorroborationInput {
  detection_id: string;
  origin_time_utc: string;
  node_peak_g: number | null;
  node_floor_g?: number | null;
}

export class Corroborator {
  constructor(
    private readonly references: ReferencePort[],
    private readonly cfg: CorroborationConfig = DEFAULT_CORROBORATION,
  ) {}

  async report(
    nodeId: string,
    nodeLat: number,
    nodeLon: number,
    detections: CorroborationInput[],
    now = Date.now(),
  ): Promise<CorroborationReport> {
    // The SPATIAL gate, applied once. Sorted nearest-first so the closest
    // instrument is consulted first and a far one never stands in for a near
    // one that is merely unreachable at this instant.
    const inRange = this.references
      .map((ref) => ({ ref, distance_km: greatCircleKm(nodeLat, nodeLon, ref.latitude, ref.longitude) }))
      .filter((x) => x.distance_km <= this.cfg.max_reference_km)
      .sort((a, b) => a.distance_km - b.distance_km);

    const events: CorroborationEvent[] = [];
    for (const d of detections) events.push(await this.judge(d, inRange));

    return this.summarise(nodeId, events, inRange, now);
  }

  private async judge(
    d: CorroborationInput,
    inRange: { ref: ReferencePort; distance_km: number }[],
  ): Promise<CorroborationEvent> {
    const base = {
      detection_id: d.detection_id,
      origin_time_utc: d.origin_time_utc,
      node_peak_g: d.node_peak_g,
    };

    if (inRange.length === 0) {
      return {
        ...base,
        reference: null,
        availability: "no-reference",
        co_detected: null,
        agreement: "unjudged",
        note: `no reference instrument within ${this.cfg.max_reference_km} km of the node`,
      };
    }

    const originMs = Date.parse(d.origin_time_utc);
    const from = originMs - this.cfg.pre_s * 1000;
    const to = originMs + this.cfg.post_s * 1000;

    let lastDetail = "no reference answered";
    for (const { ref, distance_km } of inRange) {
      let obs: ReferenceObservation;
      try {
        obs = await ref.observe(from, to);
      } catch (err) {
        obs = { availability: "unreachable", detail: String(err) };
      }
      const reference = { source_id: ref.source_id, station: ref.station, distance_km: round1(distance_km) };

      if (obs.availability === "unreachable") {
        lastDetail = `${ref.station} unreachable: ${obs.detail}`;
        continue; // try the next in-range instrument
      }
      if (obs.availability === "no-data") {
        // Not a disagreement: an absence of data is not an absence of shaking
        // (§4). The row is stated, and it cannot count toward anything.
        return {
          ...base,
          reference,
          availability: "no-data",
          co_detected: null,
          agreement: "unjudged",
          note: `reference ${ref.station} (${reference.distance_km} km) had no data covering the bracket — an absence of data is not an absence of shaking`,
        };
      }
      if (obs.energy === null) {
        return {
          ...base,
          reference,
          availability: "data",
          co_detected: null,
          agreement: "unjudged",
          note: `reference ${ref.station} (${reference.distance_km} km) was recording, but the energy axis is not measurable (no reference decoder wired) — availability is necessary and not sufficient`,
        };
      }
      return { ...base, reference, availability: "data", ...this.compareEnergy(d, ref, reference, obs.energy) };
    }

    return { ...base, reference: null, availability: "unreachable", co_detected: null, agreement: "unjudged", note: lastDetail };
  }

  /** The energy axis, once a decoder exists. Co-detection is the primary
   *  evidence; amplitude agreement is a secondary check that catches a grossly
   *  wrong gain and nothing finer (a phone accelerometer and a geophone measure
   *  different quantities, which is why the tolerance is coarse). */
  private compareEnergy(
    d: CorroborationInput,
    ref: ReferencePort,
    reference: { source_id: string; station: string; distance_km: number },
    energy: ReferenceEnergy,
  ): { co_detected: boolean; agreement: Agreement; note: string } {
    const refSnr = energy.floor_counts > 0 ? energy.peak_counts / energy.floor_counts : Infinity;
    if (!(refSnr >= this.cfg.transient_floor_multiple)) {
      return {
        co_detected: false,
        agreement: "disagrees",
        note: `reference ${ref.station} had data and saw NO transient above ${this.cfg.transient_floor_multiple}× its own floor (peak/floor = ${fmt(refSnr)})`,
      };
    }

    const nodePeak = d.node_peak_g;
    const nodeFloor = d.node_floor_g ?? null;
    if (nodePeak === null || nodeFloor === null || nodeFloor <= 0) {
      return {
        co_detected: true,
        agreement: "agrees",
        note: `reference ${ref.station} co-detected a transient; the node reported no usable amplitude to compare`,
      };
    }
    const nodeSnr = nodePeak / nodeFloor;
    const dex = Math.abs(Math.log10(nodeSnr / refSnr));
    if (dex <= this.cfg.energy_tolerance_dex) {
      return {
        co_detected: true,
        agreement: "agrees",
        note: `co-detected; transient-to-floor ratios agree within ${this.cfg.energy_tolerance_dex} dex (${fmt(dex)} dex)`,
      };
    }
    // A co-detection whose amplitude is far off: the reference DID see the
    // shaking, so this is not "the reference saw nothing" — it is the node's
    // amplitude claim that is contradicted.
    return {
      co_detected: true,
      agreement: "disagrees",
      note: `co-detected, but the transient-to-floor ratios differ by ${fmt(dex)} dex (> ${this.cfg.energy_tolerance_dex})`,
    };
  }

  private summarise(
    nodeId: string,
    events: CorroborationEvent[],
    inRange: { ref: ReferencePort; distance_km: number }[],
    now: number,
  ): CorroborationReport {
    const considered = events.length;
    const coDetected = events.filter((e) => e.co_detected === true).length;
    const agreed = events.filter((e) => e.agreement === "agrees").length;
    const disagreed = events.filter((e) => e.agreement === "disagrees").length;
    const unjudged = events.filter((e) => e.agreement === "unjudged").length;
    const judged = agreed + disagreed;
    // A disagreement with two different meanings, kept apart: the reference saw
    // NOTHING (a real contradiction of the detection) vs the reference saw the
    // shaking but the amplitude was far off (a contradiction of the amplitude
    // claim only).
    const noTransient = events.filter((e) => e.co_detected === false).length;

    const times = events.map((e) => Date.parse(e.origin_time_utc)).filter((t) => Number.isFinite(t));
    const spanH = times.length ? (Math.max(...times) - Math.min(...times)) / 3_600_000 : 0;
    const window = times.length
      ? { start_utc: new Date(Math.min(...times)).toISOString(), end_utc: new Date(Math.max(...times)).toISOString() }
      : { start_utc: new Date(now).toISOString(), end_utc: new Date(now).toISOString() };

    const { verdict, reason } = this.verdict({
      considered,
      agreed,
      disagreed,
      unjudged,
      judged,
      coDetected,
      noTransient,
      spanH,
      inRange,
      // Why the energy axis was unread, so the reason can name the ACTUAL cause
      // rather than assume the decoder is the only one.
      energyMissing: events.filter((e) => e.availability === "data" && e.co_detected === null).length,
      noData: events.filter((e) => e.availability === "no-data").length,
      unreachable: events.filter((e) => e.availability === "unreachable").length,
    });

    return {
      node_id: nodeId,
      window,
      events_considered: considered,
      events_co_detected: coDetected,
      events_agreed: agreed,
      events_disagreed: disagreed,
      events_unjudged: unjudged,
      verdict,
      reason,
      // A node that never once disagreed is not thereby trusted (§3) — the flag
      // is stated so the human weighs it, and it is not folded into the verdict.
      never_disagreed: agreed > 0 && disagreed === 0,
      references_used: inRange.map((x) => ({
        source_id: x.ref.source_id,
        station: x.ref.station,
        distance_km: round1(x.distance_km),
      })),
      events,
      generated_at_utc: new Date(now).toISOString(),
      promotes: false,
    };
  }

  /** The verdict vocabulary is "absence with a stated reason" (D6), applied to
   *  corroboration. Every branch states WHY, and every reason carries the raw
   *  tally so a summary can never hide the numbers behind a word. */
  private verdict(s: {
    considered: number;
    agreed: number;
    disagreed: number;
    unjudged: number;
    judged: number;
    coDetected: number;
    noTransient: number;
    spanH: number;
    inRange: { ref: ReferencePort; distance_km: number }[];
    energyMissing: number;
    noData: number;
    unreachable: number;
  }): { verdict: CorroborationVerdict; reason: string } {
    const km = this.cfg.max_reference_km;
    const tally = `${s.agreed} agreed / ${s.coDetected} co-detected / ${s.disagreed} disagreed / ${s.unjudged} unjudged, of ${s.considered}`;

    if (s.considered === 0) {
      return { verdict: "insufficient", reason: "no detections in the window to corroborate" };
    }
    if (s.inRange.length === 0) {
      return {
        verdict: "not-measurable",
        reason: `no reference instrument within ${km} km of the node — nothing can corroborate this node, and that is a statement about the network, not about the node`,
      };
    }
    if (s.judged === 0) {
      // Name the ACTUAL cause of the unread axis, so "not-measurable" is never a
      // catch-all: a missing decoder, an empty archive and a dead link are three
      // different facts about three different things.
      const cause =
        s.energyMissing > 0
          ? `the energy axis could not be read for ${s.energyMissing} of ${s.considered} detection(s) (no reference decoder wired)`
          : s.noData > 0
            ? `the reference held no data covering ${s.noData} of ${s.considered} detection(s)`
            : `the reference was unreachable for ${s.unreachable} of ${s.considered} detection(s)`;
      return {
        verdict: "not-measurable",
        reason: `${cause} — availability alone is all we hold, and availability is necessary and not sufficient`,
      };
    }
    if (s.agreed === 0 && s.noTransient > 0) {
      return {
        verdict: "refuted",
        reason: `the reference had data and saw no transient in ${s.noTransient} of ${s.considered} detection(s) — the node claims shaking the reference did not record (${tally})`,
      };
    }
    if (s.agreed >= this.cfg.min_events || s.spanH >= this.cfg.min_window_h) {
      const caution = s.disagreed === 0
        ? `; NOTE: no disagreement was ever observed — agreement alone is not corroboration (§3: that is what a broken accelerometer looks like)`
        : `, with ${s.disagreed} disagreement(s) recorded`;
      return {
        verdict: "corroborated",
        reason: `${s.agreed} agreed detection(s) over ${round1(s.spanH)} h${caution} (${tally})`,
      };
    }
    return {
      verdict: "insufficient",
      reason:
        `only ${s.agreed} agreed (< ${this.cfg.min_events}) over ${round1(s.spanH)} h ` +
        `(< ${this.cfg.min_window_h} h) — not yet a non-trivial window (§3) (${tally})`,
    };
  }
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}
function fmt(n: number): string {
  return Number.isFinite(n) ? n.toFixed(2) : "∞";
}
