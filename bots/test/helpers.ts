/** Shared test furniture. NO NETWORK anywhere: the stream and the webhook
 * are injected fakes, the clock is a counter, and sleep records its delay
 * instead of waiting. */

import type { AlertRecord, StreamEvent } from "../../net/src/types.ts";
import type { BotConfig, Community, OutgoingMessage, Sender } from "../src/types.ts";
import { DEFAULTS } from "../src/types.ts";

export const ORIGIN = "2026-01-15T19:24:13.170Z"; // 15:24:13 local (UTC-4)
export const NOW = Date.parse("2026-01-15T19:24:25.170Z"); // 12 s after origin

export function makeCommunity(overrides: Partial<Community> = {}): Community {
  return {
    id: "carupano",
    name: "Carúpano",
    enabled: true,
    locale: "es-VE",
    webhook_url: "https://webhook.test/hook/1",
    username: "VREM",
    location: { latitude: 10.6722, longitude: -63.2517, state: "Sucre", municipio: "Bermúdez" },
    thresholds: { ...DEFAULTS.thresholds },
    quiet_hours: { ...DEFAULTS.quiet_hours },
    send_deadline_s: DEFAULTS.send_deadline_s,
    ...overrides,
  };
}

export function makeConfig(communities: Community[], overrides: Partial<BotConfig> = {}): BotConfig {
  return {
    net_url: "http://net.test/stream",
    stream: { ...DEFAULTS.stream },
    communities,
    ...overrides,
  };
}

export function makeRecord(overrides: {
  id?: string;
  status?: AlertRecord["status"];
  mag?: number;
  depthKm?: number;
  depthConstrained?: boolean;
  lat?: number;
  lon?: number;
  origin?: string;
  kind?: AlertRecord["kind"];
  placeRaw?: string | null;
  derived?: Record<string, unknown>;
  extraSources?: string[];
} = {}): AlertRecord {
  const sources = ["usgs", ...(overrides.extraSources ?? [])];
  return {
    schema_version: 3,
    record_id: overrides.id ?? "rec-1",
    kind: overrides.kind ?? "authoritative-event",
    status: overrides.status ?? "provisional",
    event: {
      origin_time_utc: overrides.origin ?? ORIGIN,
      location: {
        latitude: overrides.lat ?? 10.598,
        longitude: overrides.lon ?? -63.486,
        depth_km: overrides.depthKm ?? 19.9,
        ...(overrides.depthConstrained === undefined ? {} : { depth_constrained: overrides.depthConstrained }),
      },
      magnitude: {
        value: overrides.mag ?? 5.2,
        type: "mww",
        uncalibrated: false,
        provenance: { kind: "source", source_ref: "usgs:usp00084m2" },
      },
      ...(overrides.placeRaw === null
        ? {}
        : {
            place: {
              raw: overrides.placeRaw ?? "26 km WSW of Carúpano, Venezuela",
              scope_class: "venezuela-mainland" as const,
              state_code: "VE-R",
              state_name_es: "Sucre",
              nearest_state_km: 0,
            },
          }),
    },
    sources: sources.map((s) => ({
      source_id: s,
      source_event_id: "evt-1",
      retrieved_at_utc: ORIGIN,
      freshness: "live" as const,
      role: "anchor" as const,
    })),
    derived: overrides.derived ?? {},
    issued_at_utc: ORIGIN,
  };
}

/** The parsed StreamEvent object an onEvent callback receives (what
 * StreamClient hands over after JSON.parse of the SSE data payload). */
export function streamEvent(
  type: "record" | "alert" | "health",
  data: unknown,
  meta?: Record<string, unknown>,
): StreamEvent {
  return { type, data, ...(meta ? { meta } : {}) } as unknown as StreamEvent;
}

/** An event frame as the NET's /stream emits it on the wire (the whole
 * StreamEvent is the SSE data payload). */
export function streamFrame(type: "record" | "alert" | "health", data: unknown, meta?: Record<string, unknown>): {
  event: string;
  data: string;
} {
  return { event: type, data: JSON.stringify({ type, data, ...(meta ? { meta } : {}) }) };
}

export function sseResponse(frames: { event: string; data: string }[], close: boolean): Response {
  const enc = new TextEncoder();
  return new Response(
    new ReadableStream({
      start(c) {
        for (const f of frames) c.enqueue(enc.encode(`event: ${f.event}\ndata: ${f.data}\n\n`));
        if (close) c.close();
        // otherwise: stays open forever — the stall watchdog's job
      },
    }),
    { status: 200, headers: { "content-type": "text/event-stream" } },
  );
}

export class FakeClock {
  t = 0;
  readonly delays: number[] = [];
  now = (): number => this.t;
  sleep = (ms: number): Promise<void> => {
    this.delays.push(ms);
    this.t += ms;
    return Promise.resolve();
  };
}

export class RecordingSender implements Sender {
  readonly messages: OutgoingMessage[] = [];
  send(message: OutgoingMessage): Promise<void> {
    this.messages.push(message);
    return Promise.resolve();
  }
  texts(kind?: OutgoingMessage["kind"]): string[] {
    return this.messages.filter((m) => !kind || m.kind === kind).map((m) => m.text);
  }
}

export function tick(ms = 5): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}