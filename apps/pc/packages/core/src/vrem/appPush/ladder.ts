/**
 * The push contract's client twin — docs/push.md §3–§5, rendered where the
 * person actually is.
 *
 * The phone bridge (net/push/) and this module announce the SAME event with
 * the SAME words: the title, the lock-screen line, the priority and the tag
 * vocabulary all come from the one reference implementation, imported across
 * the same boundary `vrem/types.ts` already imports the wire types across.
 * Re-rendering the grammar here would be exactly the "second, divergent copy
 * of a server rule" `vrem/record.ts` names as a defect — and a desktop
 * notification that contradicts the phone's push is how a public-safety
 * product loses the one thing it runs on.
 *
 * What IS client-side here:
 *   - the thresholds (`strong_m` / `max_m`) mirror config/push.json's shipped
 *     values. The server's file is the phone's ladder; the client cannot read
 *     it (it is deployment data, not a served asset), so the values are
 *     stated here and pinned against the reference in apppush.test.ts.
 *   - the tag→glyph table. ntfy renders `tags` as emoji on the phone; a
 *     desktop notification has no tag channel, so the same shortcode
 *     vocabulary is carried as a leading glyph instead. The vocabulary is the
 *     contract's (§5); only its transport differs.
 *
 * `endpoints` is empty and that is the point: this client publishes nothing
 * (D1 — the NET is the only publisher). The config object exists because the
 * reference renderer takes one; its publish fields are inert here.
 */

import { priorityFor, renderMessage, type PublishKind, type PushConfig } from "../../../../../../../net/push/ntfy";

import type { AlertRecord } from "../types";

/** The client's ladder thresholds — mirror config/push.json (docs/push.md §8).
 * Pinned against the reference corpus in apppush.test.ts. */
export const CLIENT_PUSH: PushConfig = {
  registry_version: 1,
  publisher_id: "vrem-app-push",
  enabled: true,
  endpoints: [],
  topics: { prefix: "vrem-app", national: "national", state_prefix: "state" },
  publish: { min_interval_s: 0, strong_m: 5.0, max_m: 6.0, click_url: "", max_ledger: 0 },
  health: { offline_after_failures: 1 },
};

/** The contract's tag vocabulary (docs/push.md §5) as desktop glyphs. */
const GLYPHS: Record<string, string> = {
  siren: "🚨",
  rotating_light: "🚨",
  warning: "⚠️",
  information_source: "ℹ️",
  white_check_mark: "✅",
};

/** What one surface announcement carries: the contract's message, plus the
 * glyph the desktop uses in place of an ntfy tag row. */
export interface ClientAlert {
  title: string;
  /** The full contract body — line 1 is the standalone headline (§3). */
  body: string;
  priority: number;
  /** The contract's tag shortcodes (§5), verbatim — a surface may want the
   * shortcodes even though it renders the glyph. */
  tags: string[];
  glyph: string;
  kind: PublishKind;
}

/** One announcement, exactly as the phone would receive it. */
export function renderClientAlert(record: AlertRecord, kind: PublishKind): ClientAlert {
  // The topic is a phone-routing concern; the client passes a placeholder and
  // never sends it anywhere.
  const msg = renderMessage(record, "vrem-app", kind, CLIENT_PUSH);
  return {
    title: msg.title,
    body: msg.message,
    priority: msg.priority,
    tags: msg.tags,
    glyph: GLYPHS[msg.tags[0] ?? ""] ?? "ℹ️",
    kind,
  };
}

/** The ladder (§4) for a record — exposed for surfaces that need the number
 * without the words (the banner's severity styling). */
export function clientPriority(record: AlertRecord): number {
  return priorityFor(record, CLIENT_PUSH.publish);
}
