/** Quiet hours — docs/chat-bot.md §6.
 *
 * A fixed UTC offset is a decision, not a shortcut: Venezuela has had no DST
 * since 2016, so a named-timezone library would add a dependency to buy
 * nothing. All arithmetic is minutes-of-day on the shifted UTC clock, which
 * is deterministic and testable.
 */

import type { Community } from "./types.ts";

/** "HH:MM" → minutes of day. Throws on anything else — config validation
 * calls this before the bot ever runs. */
export function parseHm(s: string): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec(s);
  if (!m) throw new Error(`quiet hours: "${s}" is not HH:MM`);
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) throw new Error(`quiet hours: "${s}" is not a valid time`);
  return h * 60 + min;
}

/** Minutes-of-day of `ms` in the community's local clock. */
export function localMinutesOfDay(ms: number, utcOffsetMin: number): number {
  const shifted = new Date(ms + utcOffsetMin * 60_000);
  return shifted.getUTCHours() * 60 + shifted.getUTCMinutes();
}

/** Is `minOfDay` inside [start, end)? A window that crosses midnight wraps;
 * start == end is never quiet (a full day of silence is not a quiet-hours
 * setting, it is a turned-off bot — say that in config instead). */
export function inQuietHours(minOfDay: number, startMin: number, endMin: number): boolean {
  if (startMin === endMin) return false;
  if (startMin < endMin) return minOfDay >= startMin && minOfDay < endMin;
  return minOfDay >= startMin || minOfDay < endMin;
}

export function quietActive(community: Community, nowMs: number): boolean {
  if (!community.quiet_hours.enabled) return false;
  const start = parseHm(community.quiet_hours.start);
  const end = parseHm(community.quiet_hours.end);
  return inQuietHours(
    localMinutesOfDay(nowMs, community.quiet_hours.utc_offset_min),
    start,
    end,
  );
}