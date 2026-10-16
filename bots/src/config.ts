/** Config loading + validation — the shape is docs/chat-bot.md §10.
 *
 * A bot that guesses is worse than a bot that refuses: every problem is
 * collected and thrown together, with the reason on stderr, before the bot
 * connects to anything.
 */

import { DEFAULTS, type BotConfig, type Community, type Locale } from "./types.ts";
import { parseHm } from "./quiet.ts";

export function loadConfig(text: string): BotConfig {
  const problems: string[] = [];
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new Error(`config: not valid JSON (${(e as Error).message})`);
  }
  const root = (raw ?? {}) as Record<string, unknown>;

  const net_url = String(root["net_url"] ?? "");
  if (!/^https?:\/\//.test(net_url)) problems.push("net_url must be an http(s) URL");

  const streamRaw = (root["stream"] ?? {}) as Record<string, unknown>;
  const stream = {
    stall_timeout_s: num(streamRaw["stall_timeout_s"], DEFAULTS.stream.stall_timeout_s),
    backoff_base_s: num(streamRaw["backoff_base_s"], DEFAULTS.stream.backoff_base_s),
    backoff_max_s: num(streamRaw["backoff_max_s"], DEFAULTS.stream.backoff_max_s),
  };
  if (!(stream.stall_timeout_s > 0)) problems.push("stream.stall_timeout_s must be > 0");
  if (!(stream.backoff_base_s > 0)) problems.push("stream.backoff_base_s must be > 0");
  if (!(stream.backoff_max_s >= stream.backoff_base_s)) {
    problems.push("stream.backoff_max_s must be >= backoff_base_s");
  }

  const communitiesRaw = root["communities"];
  if (!Array.isArray(communitiesRaw) || communitiesRaw.length === 0) {
    problems.push("communities must be a non-empty array");
    throw new Error(`config:\n  - ${problems.join("\n  - ")}`);
  }

  const ids = new Set<string>();
  const communities: Community[] = communitiesRaw.map((entry, i) => {
    const c = (entry ?? {}) as Record<string, unknown>;
    const id = String(c["id"] ?? "").trim();
    if (!id) problems.push(`communities[${i}].id is required`);
    else if (ids.has(id)) problems.push(`communities[${i}].id "${id}" is duplicated`);
    else ids.add(id);

    const locale = (c["locale"] ?? "es-VE") as Locale;
    if (locale !== "es-VE" && locale !== "en-US") {
      problems.push(`communities[${i}].locale must be "es-VE" or "en-US"`);
    }
    const webhook_url = String(c["webhook_url"] ?? "");
    if (!/^https?:\/\//.test(webhook_url)) {
      problems.push(`communities[${i}].webhook_url must be an http(s) URL`);
    }

    const locRaw = (c["location"] ?? {}) as Record<string, unknown>;
    const latitude = num(locRaw["latitude"], NaN);
    const longitude = num(locRaw["longitude"], NaN);
    if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90) {
      problems.push(`communities[${i}].location.latitude must be within -90..90`);
    }
    if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
      problems.push(`communities[${i}].location.longitude must be within -180..180`);
    }

    const thRaw = (c["thresholds"] ?? {}) as Record<string, unknown>;
    const thresholds = {
      min_magnitude_post: num(thRaw["min_magnitude_post"], DEFAULTS.thresholds.min_magnitude_post),
      min_predicted_mmi_post: num(
        thRaw["min_predicted_mmi_post"],
        DEFAULTS.thresholds.min_predicted_mmi_post,
      ),
      min_interval_s: num(thRaw["min_interval_s"], DEFAULTS.thresholds.min_interval_s),
    };
    if (!(thresholds.min_interval_s >= 0)) {
      problems.push(`communities[${i}].thresholds.min_interval_s must be >= 0`);
    }

    const qhRaw = (c["quiet_hours"] ?? {}) as Record<string, unknown>;
    const quiet_hours = {
      enabled: qhRaw["enabled"] === undefined ? DEFAULTS.quiet_hours.enabled : Boolean(qhRaw["enabled"]),
      start: String(qhRaw["start"] ?? DEFAULTS.quiet_hours.start),
      end: String(qhRaw["end"] ?? DEFAULTS.quiet_hours.end),
      utc_offset_min: num(qhRaw["utc_offset_min"], DEFAULTS.quiet_hours.utc_offset_min),
      quiet_override_magnitude: num(
        qhRaw["quiet_override_magnitude"],
        DEFAULTS.quiet_hours.quiet_override_magnitude,
      ),
    };
    try {
      parseHm(quiet_hours.start);
      parseHm(quiet_hours.end);
    } catch (e) {
      problems.push(`communities[${i}]: ${(e as Error).message}`);
    }

    const username = c["username"] === undefined ? undefined : String(c["username"]);

    return {
      id,
      name: String(c["name"] ?? id),
      enabled: c["enabled"] === undefined ? true : Boolean(c["enabled"]),
      locale,
      webhook_url,
      username,
      location: {
        latitude,
        longitude,
        state: locRaw["state"] === undefined ? undefined : String(locRaw["state"]),
        municipio: locRaw["municipio"] === undefined ? undefined : String(locRaw["municipio"]),
      },
      thresholds,
      quiet_hours,
      send_deadline_s: num(c["send_deadline_s"], DEFAULTS.send_deadline_s),
    } satisfies Community;
  });

  if (problems.length > 0) throw new Error(`config:\n  - ${problems.join("\n  - ")}`);
  return { net_url, stream, communities };
}

function num(value: unknown, fallback: number): number {
  if (value === undefined || value === null) return fallback;
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}