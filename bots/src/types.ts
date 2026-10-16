/** Shared shapes for the VREM community chat bot.
 *
 * The normative contract is docs/chat-bot.md; this file mirrors it. The wire
 * types (AlertRecord, StreamEvent) are IMPORTED from net/src/types.ts — the
 * house drift-protection pattern: import the reference, never re-declare it.
 * Zero npm dependencies: Bun or Node stdlib only (D4).
 */

export type Locale = "es-VE" | "en-US";

export interface CommunityLocation {
  latitude: number;
  longitude: number;
  /** Used to match the record's published prediction
   * (derived.ground_motion.nearest_places) diacritic-insensitively. */
  state?: string;
  municipio?: string;
}

export interface Thresholds {
  /** Records below this published magnitude never post. */
  min_magnitude_post: number;
  /** Records whose predicted band (docs/chat-bot.md §4) is below this never
   * post. 0 disables the gate. */
  min_predicted_mmi_post: number;
  /** Minimum spacing between two distinct alert posts of this community. */
  min_interval_s: number;
}

export interface QuietHours {
  enabled: boolean;
  /** Local clock "HH:MM". A window may cross midnight; start == end is
   * never quiet (docs/chat-bot.md §6). */
  start: string;
  end: string;
  /** Fixed offset from UTC, minutes. Venezuela is UTC-4 year-round. */
  utc_offset_min: number;
  /** Quiet hours never silence a genuinely strong event. */
  quiet_override_magnitude: number;
}

export interface Community {
  id: string;
  name: string;
  enabled: boolean;
  locale: Locale;
  webhook_url: string;
  username?: string;
  location: CommunityLocation;
  thresholds: Thresholds;
  quiet_hours: QuietHours;
  /** Discord webhook retry budget (docs/chat-bot.md §9). */
  send_deadline_s: number;
}

export interface StreamOptions {
  stall_timeout_s: number;
  backoff_base_s: number;
  backoff_max_s: number;
}

export interface BotConfig {
  net_url: string;
  stream: StreamOptions;
  communities: Community[];
}

export type MessageKind = "alert" | "revision" | "cancellation" | "status";

export interface OutgoingMessage {
  kind: MessageKind;
  community_id: string;
  text: string;
}

/** The MPR seam (docs/chat-bot.md §8): the engine never learns that Discord
 * exists. The shipped Discord webhook is one Sender; an MPR plugin wrapper is
 * another. */
export interface Sender {
  send(message: OutgoingMessage): Promise<void>;
}

/** Contract defaults — every one stated in docs/chat-bot.md. */
export const DEFAULTS = {
  stream: { stall_timeout_s: 90, backoff_base_s: 2, backoff_max_s: 300 },
  thresholds: { min_magnitude_post: 4.0, min_predicted_mmi_post: 0, min_interval_s: 60 },
  quiet_hours: {
    enabled: true,
    start: "22:00",
    end: "06:00",
    utc_offset_min: -240, // Venezuela: UTC-4, no DST since 2016.
    quiet_override_magnitude: 5.5,
  },
  send_deadline_s: 120,
} as const;