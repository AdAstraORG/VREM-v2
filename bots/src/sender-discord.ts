/** Discord webhook Sender — plain HTTP POST, zero dependencies.
 * docs/chat-bot.md §9.
 *
 * 2xx delivered; 429 honours Discord's retry_after; other 4xx drops
 * immediately (a misconfigured webhook will not heal); 5xx and network
 * errors back off exponentially until send_deadline_s, then the message is
 * dropped with a logged reason — a missed window is worth more as an honest
 * drop than as a late lie.
 */

import type { OutgoingMessage, Sender } from "./types.ts";

export interface DiscordSenderOptions {
  username?: string;
  deadlineMs: number;
  fetchFn?: typeof fetch;
  now(): number;
  sleep(ms: number): Promise<void>;
  log(line: string): void;
  rand?(): number;
}

export class DiscordWebhookSender implements Sender {
  constructor(
    private webhookUrl: string,
    private opts: DiscordSenderOptions,
  ) {}

  async send(message: OutgoingMessage): Promise<void> {
    const fetchFn = this.opts.fetchFn ?? fetch;
    const rand = this.opts.rand ?? Math.random;
    const body = JSON.stringify({
      ...(this.opts.username ? { username: this.opts.username } : {}),
      content: message.text,
      // A bot that pings roles at 3 a.m. is its own incident.
      allowed_mentions: { parse: [] as string[] },
    });
    const deadline = this.opts.now() + this.opts.deadlineMs;
    let attempt = 0;

    for (;;) {
      let res: Response | null = null;
      try {
        res = await fetchFn(this.webhookUrl, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body,
        });
      } catch (err) {
        this.opts.log(`webhook network error: ${err instanceof Error ? err.message : String(err)}`);
      }

      if (res?.ok) return;

      if (res?.status === 429) {
        const waitMs = Math.min(await retryAfterMs(res), 60_000);
        if (this.opts.now() + waitMs > deadline) {
          this.opts.log(`webhook 429 past deadline; dropping ${message.kind} for ${message.community_id}`);
          return;
        }
        this.opts.log(`webhook 429; waiting ${waitMs} ms`);
        await this.opts.sleep(waitMs);
        continue;
      }

      if (res && res.status >= 400 && res.status < 500) {
        this.opts.log(
          `webhook ${res.status} (misconfigured; will not heal); dropping ${message.kind} for ${message.community_id}`,
        );
        return;
      }

      attempt += 1;
      const delay = Math.min(1000 * 2 ** (attempt - 1), 30_000) + Math.floor(rand() * 250);
      if (this.opts.now() + delay > deadline) {
        this.opts.log(
          `webhook send deadline (${Math.round(this.opts.deadlineMs / 1000)} s) exceeded after ${attempt} attempts; dropping ${message.kind} for ${message.community_id}`,
        );
        return;
      }
      await this.opts.sleep(delay);
    }
  }
}

/** Discord's body carries retry_after in SECONDS (float); ancient versions
 * used milliseconds. The >= 1000 read is the documented heuristic. The
 * header answer stands when the body is unreadable. */
async function retryAfterMs(res: Response): Promise<number> {
  let ms = 0;
  try {
    const header = Number(res.headers.get("retry-after"));
    if (Number.isFinite(header) && header > 0) ms = header * 1000;
  } catch {
    // headers unavailable — fall through to the body
  }
  try {
    const j = (await res.json()) as { retry_after?: number } | null;
    const v = j?.retry_after;
    if (typeof v === "number" && Number.isFinite(v) && v > 0) {
      ms = Math.max(ms, v >= 1000 ? v : v * 1000);
    }
  } catch {
    // body unreadable — the header answer stands
  }
  return ms;
}