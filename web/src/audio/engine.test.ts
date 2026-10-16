/** Tests for the countdown state machine (`engine.ts`).
 *
 *  The speech layer is a mock — no test here depends on a real voice, and
 *  the clock and timers are injected, so every tick is driven by hand. The
 *  load-bearing assertions:
 *
 *  - the FULL WALK pins the §3 schedule exactly: announcement, first value in
 *    full, pings between the tens, the final ten digit by digit, one arrival
 *    cue, silence afterwards — and fifteen pings, no more, no fewer;
 *  - the degrade tests pin the honest failure: no usable voice means nothing
 *    is spoken AND nothing is pinged, with the reason reported once.
 *
 *  Fixture geometry is solved against the real travel-time table (the same
 *  `physics/countdown.ts` the engine reads), so the tests carry no magic
 *  distances. Every fixture is built 0.01 s short of its target ETA so the
 *  rounded millisecond origin time can never flip a `Math.ceil` boundary.
 */

import { describe, expect, it } from "bun:test";

import { waveTimeByDistance } from "../../../physics/countdown";
import type {
  KVStore,
  PingBackend,
  SpeechBackend,
  SpokenVoice,
} from "./backend";
import {
  MUTE_KEY,
  CountdownVoice,
  pickVoice,
  type CountdownVoiceOptions,
  type Unavailability,
} from "./engine";
import { announcement } from "./grammar";
import { gateRecord } from "./gate";
import type { AlertRecord, Point } from "../types";

const CARACAS: Point = { latitude: 10.48304, longitude: -66.88477 };

/** Distance whose S travel time is `targetS` (depth 10), by bisection. */
function distForTravel(targetS: number): number {
  let lo = 1;
  let hi = 2000;
  for (let i = 0; i < 40; i += 1) {
    const mid = (lo + hi) / 2;
    if (waveTimeByDistance(10, mid, "S") < targetS) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** An epicentre north of Caracas whose S wave takes ~`travelS`. At ~224 km an
 *  M7.5 gates in at the alert tier; at ~41 km an M5.5 gates soft. */
function epicenterAtTravel(travelS: number): {
  latitude: number;
  longitude: number;
  travelS: number;
} {
  const distKm = distForTravel(travelS);
  return {
    latitude: CARACAS.latitude + distKm / 111.195,
    longitude: CARACAS.longitude,
    travelS: waveTimeByDistance(10, distKm, "S"),
  };
}

const FAR = epicenterAtTravel(60);
const NEAR = epicenterAtTravel(13);

// --- the mock speech layer ----------------------------------------------

class MockSpeech implements SpeechBackend {
  available = true;
  voiceList: SpokenVoice[] = [{ name: "Sebastian", lang: "es-VE" }];
  spokenText: string[] = [];
  spokenLang: string[] = [];
  cancelCount = 0;
  private listeners = new Set<() => void>();

  voices(): SpokenVoice[] {
    return [...this.voiceList];
  }

  speak(text: string, voice: SpokenVoice): void {
    this.spokenText.push(text);
    this.spokenLang.push(voice.lang);
  }

  cancel(): void {
    this.cancelCount += 1;
  }

  onVoicesChanged(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  emitVoicesChanged(): void {
    for (const cb of [...this.listeners]) cb();
  }
}

// --- the harness: one clock shared by the engine and the fixtures --------

interface Harness {
  engine: CountdownVoice;
  speech: MockSpeech;
  makeRecord(
    epi: { latitude: number; longitude: number; travelS: number },
    over: { etaS: number; id?: string; mag?: number; status?: AlertRecord["status"] },
  ): AlertRecord;
  pings(): number;
  spoken(): string[];
  unavail: Unavailability[];
  advance(s: number): void;
  tick(n?: number): void;
  store: Map<string, string>;
}

function harness(over: Partial<CountdownVoiceOptions> = {}): Harness {
  let nowMs = 1_700_000_000_000;
  let pingCount = 0;
  const speech = new MockSpeech();
  const store = new Map<string, string>();
  const ping: PingBackend = {
    play: () => {
      pingCount += 1;
    },
  };
  const kv: KVStore = {
    get: (k) => store.get(k) ?? null,
    set: (k, v) => void store.set(k, v),
  };
  const unavail: Unavailability[] = [];
  const records: AlertRecord[] = [];
  const engine = new CountdownVoice({
    backend: speech,
    ping,
    store: kv,
    now: () => nowMs,
    getPoint: () => CARACAS,
    getLocale: () => "es-VE",
    getRecords: () => [...records],
    onUnavailable: (reason) => void unavail.push(reason),
    ...over,
  });
  return {
    engine,
    speech,
    makeRecord(epi, o) {
      // Origin = now - elapsed, against the SAME clock the engine reads, so
      // "eta 27" is exactly 27 engine-seconds from the moment it is fed.
      const eta = o.etaS - 0.01;
      const originMs = nowMs - (epi.travelS - eta) * 1000;
      records.push({
        schema_version: 3,
        record_id: o.id ?? "rec-1",
        kind: "authoritative-event",
        status: o.status ?? "confirmed",
        event: {
          origin_time_utc: new Date(originMs).toISOString(),
          location: {
            latitude: epi.latitude,
            longitude: epi.longitude,
            depth_km: 10,
            depth_constrained: false,
          },
          magnitude: {
            value: o.mag ?? 7.5,
            type: "mb",
            uncalibrated: false,
            provenance: { kind: "source", source_ref: "usgs:test" },
          },
          place: { scope_class: "venezuela-mainland", state_code: "VE-A", state_name_es: "Distrito Capital" },
        },
        sources: [
          {
            source_id: "usgs",
            source_event_id: "test-1",
            retrieved_at_utc: new Date().toISOString(),
            freshness: "live",
            role: "anchor",
          },
        ],
        derived: {},
        issued_at_utc: new Date().toISOString(),
      });
      return records[records.length - 1];
    },
    pings: () => pingCount,
    spoken: () => [...speech.spokenText],
    unavail,
    advance(s: number) {
      nowMs += s * 1000;
    },
    tick(n = 1) {
      for (let i = 0; i < n; i += 1) engine.tick();
    },
    store,
  };
}

/** The long walk from 27 (§3's observed run): announcement, first value in
 *  full, the tens, the digits, the arrival cue. */
const WALK_27: string[] = [
  "veintisiete segundos",
  "veinte segundos",
  "diez", "nueve", "ocho", "siete", "seis",
  "cinco", "cuatro", "tres", "dos", "uno",
  "llegó el sismo",
];

describe("engine — the long countdown walk (§3)", () => {
  it("speaks the announcement, then the full §3 sequence, then nothing", () => {
    const h = harness();
    const rec = h.makeRecord(FAR, { etaS: 27, id: "walk" });
    h.engine.onRecord(rec);
    const ann = announcement(gateRecord(rec, CARACAS).tier!, "es-VE");
    expect(ann).toBe("aléjate de las ventanas"); // M7.5 at ~224 km gates alert
    expect(h.spoken()).toEqual([ann, "veintisiete segundos"]);
    expect(h.pings()).toBe(0);

    for (let i = 0; i < 30; i += 1) {
      h.advance(1);
      h.engine.tick();
    }
    expect(h.spoken()).toEqual([ann, ...WALK_27]);
    // 26..21 (6 pings) + 19..11 (9 pings) — every second between the spoken
    // values is a tick, never a word.
    expect(h.pings()).toBe(15);

    const settled = { spoken: h.spoken(), pings: h.pings() };
    h.advance(5);
    h.tick(5);
    expect(h.spoken()).toEqual(settled.spoken); // silence after arrival
    expect(h.pings()).toBe(settled.pings);
  });

  it("de-duplicates on the last value announced: ticks within one second stay quiet", () => {
    const h = harness();
    h.engine.onRecord(h.makeRecord(FAR, { etaS: 27, id: "dedupe" }));
    const afterStart = h.spoken().length;
    h.engine.tick(); // same second: no new value
    h.engine.tick();
    expect(h.spoken().length).toBe(afterStart);
    expect(h.pings()).toBe(0);
  });

  it("never starts for a snapshot replay of an event that already arrived", () => {
    const h = harness();
    h.engine.onRecord(h.makeRecord(FAR, { etaS: -20, id: "past" }));
    h.tick(3);
    expect(h.spoken()).toEqual([]);
    expect(h.pings()).toBe(0);
  });

  it("starts with the first value in full even when it is not a round ten", () => {
    const h = harness();
    h.engine.onRecord(h.makeRecord(FAR, { etaS: 34, id: "first-full" }));
    expect(h.spoken()[1]).toBe("treinta y cuatro segundos");
  });
});

describe("engine — revisions (§3: a climbing ETA is spoken in full)", () => {
  it("announces the new value in full when the ETA climbs", () => {
    const h = harness();
    h.engine.onRecord(h.makeRecord(FAR, { etaS: 27, id: "rev" }));
    h.advance(1);
    h.engine.tick(); // eta 26 — a ping
    h.advance(1);
    h.engine.tick(); // eta 25 — a ping
    expect(h.pings()).toBe(2);

    // Same id, origin revised 7 s later: the ETA climbs from 25 to 32.
    h.engine.onRecord(h.makeRecord(FAR, { etaS: 32, id: "rev" }));
    h.engine.tick(); // remaining 32 > last announced 25: a revision — in full
    expect(h.spoken().at(-1)).toBe("treinta y dos segundos");
    h.advance(1);
    h.engine.tick(); // 31 — back on the normal schedule
    expect(h.pings()).toBe(3);
  });

  it("a cancellation stops the run and cancels the utterance in flight", () => {
    const h = harness();
    h.engine.onRecord(h.makeRecord(FAR, { etaS: 27, id: "cancel-me" }));
    h.advance(1); h.engine.tick();
    h.advance(1); h.engine.tick();
    const settled = { spoken: h.spoken(), pings: h.pings() };
    h.engine.onRecord(
      h.makeRecord(FAR, { etaS: 25, id: "cancel-me", status: "cancelled" }),
    );
    expect(h.speech.cancelCount).toBeGreaterThanOrEqual(1);
    h.advance(30);
    h.tick(30);
    expect(h.spoken()).toEqual(settled.spoken);
    expect(h.pings()).toBe(settled.pings);
  });
});

describe("engine — the gate drives the voice", () => {
  it("says nothing without a point, and arms when the point arrives", () => {
    let point: Point | null = null;
    const h = harness({ getPoint: () => point });
    const rec = h.makeRecord(FAR, { etaS: 27, id: "late-point" });
    h.engine.onRecord(rec);
    h.tick(2);
    expect(h.spoken()).toEqual([]);

    point = CARACAS;
    h.engine.onPointChange(); // re-runs the gate over the record set
    expect(h.spoken()[0]).toBe(announcement(gateRecord(rec, point).tier!, "es-VE"));
    expect(h.spoken()[1]).toContain("segundos");
  });

  it("says nothing for an event below the threshold", () => {
    const h = harness();
    h.engine.onRecord(h.makeRecord(FAR, { etaS: 27, id: "small", mag: 5.0 }));
    h.tick(3);
    expect(h.spoken()).toEqual([]);
    expect(h.pings()).toBe(0);
  });

  it("the nearer of two relevant events owns the voice", () => {
    const h = harness();
    h.engine.onRecord(h.makeRecord(FAR, { etaS: 40, id: "a" }));
    // Same distance due south — same travel time, same tier, later arrival.
    h.engine.onRecord(
      h.makeRecord(
        { ...FAR, latitude: CARACAS.latitude - (FAR.latitude - CARACAS.latitude) },
        { etaS: 25, id: "b" },
      ),
    );
    const texts = h.spoken();
    expect(texts[0]).toBe("aléjate de las ventanas");
    expect(texts[1]).toBe("cuarenta segundos");
    expect(texts[2]).toBe("aléjate de las ventanas");
    expect(texts[3]).toBe("veinticinco segundos");
  });

  it("does not restart a run when the same record bursts in", () => {
    const h = harness();
    const rec = h.makeRecord(FAR, { etaS: 27, id: "burst" });
    h.engine.onRecord(rec);
    h.engine.onRecord(rec);
    h.engine.onRecord(rec);
    expect(h.spoken()).toHaveLength(2); // announcement + first value, once
  });
});

describe("engine — the speak window holds far events, unstarted", () => {
  it("holds an event outside the window and promotes it at the line", () => {
    const h = harness({ windowS: 10 });
    h.engine.onRecord(h.makeRecord(FAR, { etaS: 30, id: "held" }));
    h.tick(5); // eta 25: relevant, but outside the window
    expect(h.spoken()).toEqual([]);
    expect(h.pings()).toBe(0);

    let started = false;
    for (let i = 0; i < 25; i += 1) {
      h.advance(1);
      h.engine.tick();
      if (h.spoken().length > 0) {
        started = true;
        break;
      }
    }
    expect(started).toBe(true);
    // Promotion speaks the current value IN FULL, whatever it is: the window
    // is 10, so the first word is the committed "diez" or the digit "nueve".
    expect(h.spoken()[0]).toBe("aléjate de las ventanas");
    expect(h.spoken()[1]).toMatch(/^(diez|nueve)$/);
    // ... and the run completes: the digits and the arrival cue follow.
    for (let i = 0; i < 15; i += 1) {
      h.advance(1);
      h.engine.tick();
    }
    expect(h.spoken()).toContain("llegó el sismo");
  });
});

describe("engine — mute actually mutes, and persists", () => {
  it("kills the utterance in flight and suppresses speech and pings", () => {
    const h = harness();
    h.engine.onRecord(h.makeRecord(FAR, { etaS: 27, id: "mute-me" }));
    h.advance(1); h.engine.tick(); // ping at 26
    h.advance(1); h.engine.tick(); // ping at 25
    h.advance(1); h.engine.tick(); // ping at 24
    expect(h.pings()).toBe(3);

    h.engine.setMuted(true);
    expect(h.speech.cancelCount).toBeGreaterThanOrEqual(1);
    const settled = { spoken: h.spoken(), pings: h.pings() };
    h.advance(10);
    h.tick(10);
    expect(h.spoken()).toEqual(settled.spoken);
    expect(h.pings()).toBe(settled.pings);
    expect(h.store.get(MUTE_KEY)).toBe("1");
  });

  it("unmuting mid-countdown resumes with the current value in full", () => {
    const h = harness();
    h.engine.onRecord(h.makeRecord(FAR, { etaS: 27, id: "resume" }));
    h.advance(1); h.engine.tick();
    h.advance(1); h.engine.tick();
    h.advance(1); h.engine.tick(); // pings at 26, 25, 24
    h.engine.setMuted(true);
    h.advance(10);
    h.tick(10); // silent while muted
    h.engine.setMuted(false);
    h.advance(1);
    h.engine.tick();
    // eta 13, spoken in full — not a bare ping, not a restart from the top.
    expect(h.spoken().at(-1)).toBe("trece segundos");
  });

  it("a persisted mute is honoured at construction", () => {
    const store = new Map<string, string>([[MUTE_KEY, "1"]]);
    const kv: KVStore = { get: (k) => store.get(k) ?? null, set: (k, v) => void store.set(k, v) };
    const engine = new CountdownVoice({ backend: new MockSpeech(), store: kv });
    expect(engine.muted).toBe(true);
    engine.setMuted(false);
    expect(store.get(MUTE_KEY)).toBe("0");
  });
});

describe("engine — the honest degrade", () => {
  it("no acceptable voice: nothing spoken, nothing pinged, reported once", () => {
    const h = harness();
    h.speech.voiceList = [{ name: "Xiaoxiao", lang: "zh-CN" }];
    h.engine.onRecord(h.makeRecord(FAR, { etaS: 27, id: "novoice" }));
    h.advance(5);
    h.tick(5);
    expect(h.spoken()).toEqual([]);
    expect(h.pings()).toBe(0);
    expect(h.unavail).toEqual(["no-voice"]);
    h.advance(5);
    h.tick(5);
    expect(h.unavail).toEqual(["no-voice"]); // once per transition, not a log
  });

  it("no speech synthesis at all: no-api", () => {
    const h = harness();
    h.speech.available = false;
    h.speech.voiceList = [];
    h.engine.onRecord(h.makeRecord(FAR, { etaS: 27, id: "noapi" }));
    h.tick(2);
    expect(h.spoken()).toEqual([]);
    expect(h.unavail).toEqual(["no-api"]);
  });

  it("a voice arriving late recovers the run with the value in full", () => {
    const h = harness();
    h.speech.voiceList = [];
    h.engine.onRecord(h.makeRecord(FAR, { etaS: 27, id: "late-voice" }));
    h.tick(2);
    expect(h.spoken()).toEqual([]);
    h.speech.voiceList = [{ name: "Sebastian", lang: "es-VE" }];
    h.speech.emitVoicesChanged();
    h.advance(1);
    h.engine.tick();
    // NOT a bare ping: the suppressed run kept its first-value-in-full flag.
    expect(h.spoken()[0]).toBe("veintiséis segundos");
    expect(h.pings()).toBe(0);
  });

  it("the phrases follow the picked voice, not the wanted locale", () => {
    const h = harness();
    h.speech.voiceList = [{ name: "Aria", lang: "en-US" }];
    h.engine.onRecord(h.makeRecord(FAR, { etaS: 27, id: "en-voice" }));
    expect(h.spoken()[0]).toBe("move away from the windows");
    expect(h.spoken()[1]).toBe("twenty-seven seconds");
    expect(h.speech.spokenLang.every((l) => l === "en-US")).toBe(true);
  });
});

describe("engine — disposal stops the voice", () => {
  it("dispose cancels speech and detaches the ticker", () => {
    const h = harness();
    h.engine.onRecord(h.makeRecord(FAR, { etaS: 27, id: "dispose" }));
    const cancels = h.speech.cancelCount;
    h.engine.dispose();
    expect(h.speech.cancelCount).toBe(cancels + 1);
    h.advance(3);
    h.tick(3);
    expect(h.spoken().length).toBeLessThanOrEqual(2); // start pair only
  });
});

describe("pickVoice — the ranking is the language policy", () => {
  const VE: SpokenVoice = { name: "ve", lang: "es-VE" };
  const MX: SpokenVoice = { name: "mx", lang: "es-MX" };
  const US: SpokenVoice = { name: "us", lang: "en-US" };
  const GB: SpokenVoice = { name: "gb", lang: "en-GB" };
  const ZH: SpokenVoice = { name: "zh", lang: "zh-TW" };

  it("es-VE first, then any Spanish, then English for a wanted es-VE", () => {
    expect(pickVoice([VE, MX, US], "es-VE")).toBe(VE);
    expect(pickVoice([MX, US], "es-VE")).toBe(MX);
    expect(pickVoice([US, GB], "es-VE")).toBe(US);
    expect(pickVoice([GB], "es-VE")).toBe(GB);
  });

  it("en-US first for a wanted en-US, never Spanish", () => {
    expect(pickVoice([US, GB, VE], "en-US")).toBe(US);
    expect(pickVoice([GB, VE], "en-US")).toBe(GB);
    expect(pickVoice([VE], "en-US")).toBe(null);
  });

  it("nothing acceptable means null — the engine will say nothing", () => {
    expect(pickVoice([ZH], "es-VE")).toBe(null);
    expect(pickVoice([], "es-VE")).toBe(null);
    expect(pickVoice([ZH], "en-US")).toBe(null);
  });

  it("matches case-insensitively and over underscore tags", () => {
    expect(pickVoice([{ name: "v", lang: "ES_ve" }], "es-VE")?.name).toBe("v");
  });
});
