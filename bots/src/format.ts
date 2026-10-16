/** Message copy — es-VE first, en-US parity. docs/chat-bot.md §3–§4.
 *
 * Facts come from the record; everything VREM computes is marked "prevista".
 * The intensity SCALE (roman numerals, the Spanish descriptors) lives in
 * physics/mmi.ts — the only module allowed to name a level. The English
 * descriptors here are that table's translation and nothing else.
 *
 * Predictions: prefer the record's published
 * derived.ground_motion.nearest_places entry for the community's municipio;
 * otherwise compute with the same physics the NET and the PC client pin to
 * (computeCountdown + intensityFloatToMmi). Three surfaces, one model.
 */

import { computeCountdown, waveTimeByDistance } from "../../physics/countdown.ts";
import {
  alertTier,
  intensityFloatToMmi,
  mmiRoman,
  MMI_DESCRIPTION_ES,
} from "../../physics/mmi.ts";
import type { AlertRecord } from "../../net/src/types.ts";
import type { Community, Locale } from "./types.ts";
import type { SeenRecord } from "./dedupe.ts";

const MMI_DESCRIPTION_EN: Record<number, string> = {
  1: "Not perceptible",
  2: "Felt indoors by few, especially on upper floors",
  3: "Felt indoors; light vibration",
  4: "Felt by many; dishes and glasses rattle",
  5: "Felt by nearly everyone; some are frightened",
  6: "Felt by everyone; small objects fall",
  7: "Light damage to buildings; waves felt indoors",
  8: "Moderate damage; heavy furniture moves",
  9: "Strong damage; buildings crack",
  10: "Very strong damage; buildings collapse",
  11: "Extensive destruction",
  12: "Total ruin",
};

export interface Prediction {
  /** "published" — the record carried the community's municipio;
   *  "computed" — locally from the shared physics;
   *  "unavailable" — the record was unusable; intensity lines are dropped. */
  source: "published" | "computed" | "unavailable";
  /** Integer MMI band level, 0 = not felt. */
  mmi: number;
  distanceKm: number | null;
  /** S-wave travel time from the origin, seconds. */
  sTravelSec: number | null;
  /** Seconds until the S-wave arrives (> 0), or 0 once it has. */
  sRemainSec: number | null;
  arrived: boolean;
}

interface PublishedPlace {
  state?: string;
  municipio?: string;
  epicentral_km?: number;
  predicted_mmi?: number;
  s_arrival_s?: number;
}

function stripDiacritics(s: string): string {
  return s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

export function predict(record: AlertRecord, community: Community, nowMs: number): Prediction {
  const loc = record.event?.location;
  const mag = record.event?.magnitude?.value;
  const originMs = Date.parse(record.event?.origin_time_utc ?? "");
  if (
    !loc || !Number.isFinite(loc.latitude) || !Number.isFinite(loc.longitude) ||
    !Number.isFinite(mag) || !Number.isFinite(originMs)
  ) {
    return { source: "unavailable", mmi: 0, distanceKm: null, sTravelSec: null, sRemainSec: null, arrived: false };
  }
  const elapsedSec = Math.max(0, (nowMs - originMs) / 1000);
  const communityLoc = { lat: community.location.latitude, lon: community.location.longitude };

  // Preferred: the record's own published prediction for this community.
  const gm = record.derived?.["ground_motion"] as { nearest_places?: PublishedPlace[] } | undefined;
  const wantedState = community.location.state ? stripDiacritics(community.location.state) : null;
  const wantedMunicipio = community.location.municipio ? stripDiacritics(community.location.municipio) : null;
  const published = gm?.nearest_places?.find((p) => {
    if (!wantedMunicipio) return false;
    if (stripDiacritics(String(p.municipio ?? "")) !== wantedMunicipio) return false;
    if (wantedState && stripDiacritics(String(p.state ?? "")) !== wantedState) return false;
    return true;
  });
  if (published && Number.isFinite(published.predicted_mmi) && Number.isFinite(published.s_arrival_s)) {
    const sTravel = published.s_arrival_s!;
    return {
      source: "published",
      mmi: Math.round(published.predicted_mmi!),
      distanceKm: Number.isFinite(published.epicentral_km) ? published.epicentral_km! : null,
      sTravelSec: sTravel,
      sRemainSec: Math.max(0, sTravel - elapsedSec),
      arrived: sTravel - elapsedSec <= 0,
    };
  }

  // Otherwise: the shared physics, locally.
  const cd = computeCountdown(
    { lat: loc.latitude, lon: loc.longitude, depth: loc.depth_km, mag },
    communityLoc,
    elapsedSec,
  );
  const mmi = intensityFloatToMmi(cd.intensityFloat);
  const sTravel = waveTravelSec(loc.depth_km, cd.dist);
  return {
    source: "computed",
    mmi,
    distanceKm: cd.dist,
    sTravelSec: sTravel,
    sRemainSec: cd.sSec,
    arrived: sTravel !== null && sTravel - elapsedSec <= 0,
  };
}

// iasp91 travel time for the S wave at this epicentral distance — the same
// table computeCountdown reads, imported so the "arrived" verdict uses
// travel time and not the clamped remaining count.
function waveTravelSec(depthKm: number, distKm: number | null): number | null {
  if (distKm === null || !Number.isFinite(distKm)) return null;
  const s = waveTimeByDistance(Math.max(depthKm, 1), distKm, "S");
  return Number.isFinite(s) ? s : null;
}

// --- copy ------------------------------------------------------------------

const STATUS_ES: Record<string, string> = {
  provisional: "provisional",
  confirmed: "confirmado",
  revised: "revisado",
  cancelled: "cancelado",
};
const STATUS_EN: Record<string, string> = {
  provisional: "provisional",
  confirmed: "confirmed",
  revised: "revised",
  cancelled: "cancelled",
};

function statusLabel(status: string, locale: Locale): string {
  const table = locale === "en-US" ? STATUS_EN : STATUS_ES;
  return table[status] ?? status;
}

function hhmm(ms: number, utcOffsetMin: number): string {
  const d = new Date(ms + utcOffsetMin * 60_000);
  return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
}

function ago(ms: number, locale: Locale): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (locale === "en-US") {
    if (s < 60) return `${s} s ago`;
    if (s < 5400) return `${Math.round(s / 60)} min ago`;
    return `${Math.round(s / 3600)} h ago`;
  }
  if (s < 60) return `hace ${s} s`;
  if (s < 5400) return `hace ${Math.round(s / 60)} min`;
  return `hace ${Math.round(s / 3600)} h`;
}

function span(seconds: number): string {
  if (seconds < 60) return `${Math.max(1, Math.round(seconds))} s`;
  if (seconds < 5400) return `${Math.round(seconds / 60)} min`;
  return `${Math.round(seconds / 3600)} h`;
}

function mmiDescription(mmi: number, locale: Locale): string {
  const level = Math.round(mmi);
  const table = locale === "en-US" ? MMI_DESCRIPTION_EN : MMI_DESCRIPTION_ES;
  return table[level] ?? table[1] ?? "";
}

function headlinePlace(record: AlertRecord, locale: Locale): string {
  const place = record.event.place;
  const raw = place?.raw?.trim();
  const state = place?.state_name_es?.trim();
  if (raw) return state ? `${raw} (${state})` : raw;
  const coords = `${record.event.location.latitude.toFixed(2)}, ${record.event.location.longitude.toFixed(2)}`;
  const near = locale === "en-US" ? "near" : "cerca de";
  return state ? `${coords} — ${near} ${state}` : coords;
}

function whereName(community: Community): string {
  return community.location.municipio ?? community.name;
}

function attribution(record: AlertRecord, locale: Locale): string {
  const sources = [...new Set(record.sources.map((s) => s.source_id))].join(" + ") || "?";
  return locale === "en-US"
    ? `🏛️ Sources: ${sources} · VREM operates in company of the official system (FUNVISIS)`
    : `🏛️ Fuentes: ${sources} · VREM en compañía del sistema oficial (FUNVISIS)`;
}

function intensityLine(community: Community, locale: Locale, pred: Prediction): string | null {
  if (pred.source === "unavailable" || pred.mmi <= 0) return null;
  const where = whereName(community);
  const desc = mmiDescription(pred.mmi, locale);
  return locale === "en-US"
    ? `〰️ Predicted intensity in ${where}: MMI ${mmiRoman(pred.mmi)} — ${desc}`
    : `〰️ Intensidad prevista en ${where}: MMI ${mmiRoman(pred.mmi)} — ${desc}`;
}

function countdownLine(community: Community, locale: Locale, pred: Prediction): string | null {
  if (pred.source === "unavailable" || pred.sTravelSec === null) return null;
  if (pred.arrived) {
    return locale === "en-US"
      ? "⏱️ The S-wave has already passed your area"
      : "⏱️ La onda S ya pasó en tu zona";
  }
  const secs = Math.max(0, Math.round(pred.sRemainSec ?? 0));
  const base = locale === "en-US" ? `⏱️ S-wave in ~${secs} s` : `⏱️ Onda S en ~${secs} s`;
  if (alertTier(pred.mmi) === "alert") {
    return locale === "en-US" ? `${base} — drop, cover, hold on` : `${base} — agáchate, cúbrete, agárrate`;
  }
  return base;
}

/** The first post of a record — docs/chat-bot.md §3. */
export function formatAlert(
  record: AlertRecord,
  community: Community,
  nowMs: number,
  pred: Prediction,
): string {
  const loc = record.event.location;
  const es = community.locale !== "en-US";
  const mag = record.event.magnitude.value.toFixed(1);
  const depth = Math.round(loc.depth_km);
  const constrained = loc.depth_constrained === true;
  const depthTxt = es
    ? constrained ? `prof. ${depth} km (fija)` : `prof. ${depth} km`
    : constrained ? `depth ${depth} km (fixed)` : `depth ${depth} km`;

  const lines: string[] = [];
  lines.push(
    es
      ? `🚨 Sismo M ${mag} — ${headlinePlace(record, "es-VE")}`
      : `🚨 M ${mag} earthquake — ${headlinePlace(record, "en-US")}`,
  );

  const distPart =
    pred.distanceKm !== null
      ? es
        ? ` · ${Math.round(pred.distanceKm)} km de ${whereName(community)}`
        : ` · ${Math.round(pred.distanceKm)} km from ${whereName(community)}`
      : "";
  lines.push(`📍 ${depthTxt}${distPart}`);

  const originMs = Date.parse(record.event.origin_time_utc);
  const localTime = Number.isFinite(originMs)
    ? hhmm(originMs, community.quiet_hours.utc_offset_min)
    : "--:--";
  lines.push(
    es
      ? `🕒 ${localTime} hora local · ${statusLabel(record.status, "es-VE")} · ${ago(nowMs - originMs, "es-VE")}`
      : `🕒 ${localTime} local time · ${statusLabel(record.status, "en-US")} · ${ago(nowMs - originMs, "en-US")}`,
  );

  const intensity = intensityLine(community, community.locale, pred);
  if (intensity) lines.push(intensity);
  const countdown = countdownLine(community, community.locale, pred);
  if (countdown) lines.push(countdown);

  lines.push(attribution(record, community.locale));
  return lines.join("\n");
}

/** A status/number change on a record that was already posted. */
export function formatRevision(
  record: AlertRecord,
  community: Community,
  prior: SeenRecord,
  pred: Prediction,
): string {
  const es = community.locale !== "en-US";
  const mag = record.event.magnitude.value.toFixed(1);
  const depth = Math.round(record.event.location.depth_km);
  const head = es
    ? `✔ Actualización — M ${prior.magnitude.toFixed(1)} → ${mag} (${statusLabel(record.status, "es-VE")}) · prof. ${depth} km`
    : `✔ Update — M ${prior.magnitude.toFixed(1)} → ${mag} (${statusLabel(record.status, "en-US")}) · depth ${depth} km`;
  const intensity = intensityLine(community, community.locale, pred);
  return intensity ? `${head}\n${intensity}` : head;
}

/** The source withdrew a record that was already posted. */
export function formatCancellation(
  record: AlertRecord,
  community: Community,
  prior: SeenRecord,
): string {
  const es = community.locale !== "en-US";
  const mag = (prior.magnitude ?? record.event.magnitude.value).toFixed(1);
  return es
    ? `⚠️ Cancelado — la fuente retiró el sismo M ${mag} (${headlinePlace(record, "es-VE")}). No hay alerta vigente.`
    : `⚠️ Cancelled — the source withdrew the M ${mag} earthquake (${headlinePlace(record, "en-US")}). No alert is in effect.`;
}

/** One line per community per real outage, on reconnect — docs/chat-bot.md §7. */
export function formatStatus(outageMs: number, community: Community): string {
  const es = community.locale !== "en-US";
  const secs = Math.max(1, Math.round(outageMs / 1000));
  return es
    ? `🔌 Reconectado a VREM-NET tras ${span(secs)} sin datos. Durante la interrupción pudo haber eventos sin anunciar.`
    : `🔌 Reconnected to VREM-NET after ${span(secs)} without data. Events during the outage may not have been announced.`;
}
