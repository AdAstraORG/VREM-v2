/** Tests for the countdown state machine (vrem/countdown.ts).
 *
 *  The speech system is a mock — no test depends on a real voice, and the
 *  clock is injected, so every tick is driven by hand. The load-bearing
 *  assertions:
 *
 *  - the FULL WALK pins the §3 schedule exactly: announcement, first value in
 *    full, the tens, the final ten digit by digit, one arrival cue, then
 *    silence;
 *  - the degrade pins the honest failure: no usable voice means nothing is
 *    spoken, with the reason reported once;
 *  - the mute (語音播報) kills the utterance in flight and resumes in full.
 *
 *  Fixture geometry is solved against the real travel-time table (the same
 *  `physics/countdown.ts` the engine reads), so the tests carry no magic
 *  distances. Every fixture is built 0.01 s short of its target ETA so the
 *  rounded millisecond origin time can never flip a `Math.ceil` boundary.
 */

import { describe, expect, it } from "bun:test";

import { waveTimeByDistance } from "../../../../../physics/countdown";
import type { EewData } from "../src/lib/types";
import {
  COUNTDOWN_WINDOW_S,
  CountdownVoice,
  listenerPoint,
  type CountdownSpeakPort,
  type CountdownStatus,
  type Unavailability,
} from "../src/vrem/countdown";
import { countdownAnnouncement } from "../src/vrem/countdownText";
import { variable } from "../src/lib/variable";
import { getConfig } from "../src/lib/config";

const CARACAS = { lat: 10.48304, lon: -66.88477 };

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
 *  M7.5 gates in at the alert tier; an M6.5 there gates nothing (MMI III). */
function epicenterAtTravel(travelS: number): { latitude: number; longitude: number; travelS: number } {
  const distKm = distForTravel(travelS);
  return {
    latitude: CARACAS.lat + distKm / 111.195,
    longitude: CARACAS.lon,
    travelS: waveTimeByDistance(10, distKm, "S"),
  };
}

const FAR = epicenterAtTravel(60);

// --- the mock speech port -------------------------------------------------

class MockSpeech implements CountdownSpeakPort {
  /** Field, not the method's name: a class field would shadow the method. */
  apiUp = true;
  enabledFlag = true;
  voiceLangs: string[] = ["es-VE"];
  spokenText: string[] = [];
  spokenLang: string[] = [];
  stopCount = 0;

  available(): boolean {
    return this.apiUp;
  }

  enabled(): boolean {
    return this.enabledFlag;
  }

  phraseLang(wanted: "es-VE" | "en-US"): "es-VE" | "en-US" | null {
    if (!this.apiUp) return null;
    const norm = (l: string) => l.toLowerCase();
    const want = norm(wanted);
    const found =
      this.voiceLangs.find((l) => norm(l) === want) ??
      this.voiceLangs.find((l) => norm(l).startsWith(`${want.split("-")[0]}-`)) ??
      (wanted === "es-VE"
        ? this.voiceLangs.find((l) => norm(l) === "en-us") ??
          this.voiceLangs.find((l) => norm(l).startsWith("en-"))
        : undefined);
    if (!found) return null;
    const prefix = norm(found).split("-")[0];
    return prefix === "es" ? "es-VE" : prefix === "en" ? "en-US" : null;
  }

  speak(
    text: string,
    opts: { lang: "es-VE" | "en-US"; queue: boolean },
   ): "spoken" | "no-voice" | "muted" | "unavailable" {
    if (!this.apiUp) return "unavailable";
    if (!this.enabledFlag) return "muted";
    const want = opts.lang === "es-VE" ? "es" : "en";
    if (!this.voiceLangs.some((l) => l.toLowerCase().startsWith(want))) return "no-voice";
    this.spokenText.push(text);
    this.spokenLang.push(opts.lang);
    return "spoken";
  }

  stop(): void {
    this.stopCount += 1;
  }
}

// --- the harness: one clock shared by the engine and the fixtures --------

interface Harness {
  engine: CountdownVoice;
  speech: MockSpeech;
  makeEew(over: {
    etaS: number;
    id?: string;
    mag?: number;
    status?: number;
    latShift?: number;
  }): EewData;
  spoken(): string[];
  pingsUnused(): never;
  unavail: Unavailability[];
  statuses: CountdownStatus[];
  setPoint(p: { lat: number; lon: number } | null): void;
  advance(s: number): void;
  tick(n?: number): void;
}

function harness(over: { windowS?: number; point?: { lat: number; lon: number } | null } = {}): Harness {
  let nowMs = 1_700_000_000_000;
  const speech = new MockSpeech();
  const unavail: Unavailability[] = [];
  const statuses: CountdownStatus[] = [];
  let point = over.point === undefined ? CARACAS : over.point;
  const records: EewData[] = [];
  const engine = new CountdownVoice({
    speak: speech,
    now: () => nowMs,
    getPoint: () => point,
    getStationId: () => "STA",
    windowS: over.windowS,
    onUnavailable: (reason) => void unavail.push(reason),
    onStatus: () => void statuses.push(engine.status()),
  });
  return {
    engine,
    speech,
    makeEew(o) {
      // Origin = now - elapsed, against the SAME clock the engine reads, so
      // "eta 27" is exactly 27 engine-seconds from the moment it is fed.
      const eta = o.etaS - 0.01;
      const originMs = nowMs - (FAR.travelS - eta) * 1000;
      const eew: EewData = {
        id: o.id ?? "rec-1",
        author: "VREM-NET",
        serial: 1,
        status: o.status ?? 1,
        eq: {
          lat: FAR.latitude - (o.latShift ?? 0),
          lon: FAR.longitude,
          depth: 10,
          mag: o.mag ?? 7.5,
          max: 0,
          loc: "Venezuela",
          time: originMs,
        },
      };
      records.push(eew);
      return eew;
    },
    spoken: () => [...speech.spokenText],
    pingsUnused(): never {
      throw new Error("this fork's countdown has no ping channel");
    },
    unavail,
    statuses,
    setPoint(p: { lat: number; lon: number } | null) {
      point = p;
    },
    advance(s: number) {
      nowMs += s * 1000;
    },
    tick(n = 1) {
      for (let i = 0; i < n; i += 1) engine.tick();
    },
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

describe("countdown — the long walk (§3)", () => {
  it("speaks the announcement, then the full sequence, then nothing", () => {
    const h = harness();
    const eew = h.makeEew({ etaS: 27, id: "walk" });
    h.engine.onEew(eew, "release");
    const ann = countdownAnnouncement("alert", "es-VE");
    expect(ann).toBe("aléjate de las ventanas"); // M7.5 at ~224 km gates alert
    expect(h.spoken()).toEqual([ann, "veintisiete segundos"]);

    for (let i = 0; i < 30; i += 1) {
      h.advance(1);
      h.engine.tick();
    }
    expect(h.spoken()).toEqual([ann, ...WALK_27]);

    const settled = h.spoken();
    h.advance(5);
    h.tick(5);
    expect(h.spoken()).toEqual(settled); // silence after arrival
  });

  it("de-duplicates on the last value announced", () => {
    const h = harness();
    h.engine.onEew(h.makeEew({ etaS: 27, id: "dedupe" }), "release");
    const afterStart = h.spoken().length;
    h.engine.tick();
    h.engine.tick();
    expect(h.spoken().length).toBe(afterStart);
  });

  it("never starts for an event that already arrived (snapshot replay)", () => {
    const h = harness();
    h.engine.onEew(h.makeEew({ etaS: -20, id: "past" }), "release");
    h.tick(3);
    expect(h.spoken()).toEqual([]);
  });

  it("starts with the first value in full even when it is not a round ten", () => {
    const h = harness();
    h.engine.onEew(h.makeEew({ etaS: 34, id: "first-full" }), "release");
    expect(h.spoken()[1]).toBe("treinta y cuatro segundos");
  });
});

describe("countdown — revisions and endings", () => {
  it("announces the new value in full when the ETA climbs", () => {
    const h = harness();
    h.engine.onEew(h.makeEew({ etaS: 27, id: "rev" }), "release");
    h.advance(1);
    h.engine.tick(); // 26
    h.advance(1);
    h.engine.tick(); // 25

    h.engine.onEew(h.makeEew({ etaS: 32, id: "rev" }), "update");
    h.engine.tick(); // remaining 32 > 25: a revision — in full
    expect(h.spoken().at(-1)).toBe("treinta y dos segundos");
    h.advance(1);
    h.engine.tick(); // 31 — back on the normal schedule (silent)
  });

  it("a cancellation stops the run and calls stop", () => {
    const h = harness();
    h.engine.onEew(h.makeEew({ etaS: 27, id: "cancel-me" }), "release");
    h.advance(1); h.engine.tick();
    const settled = h.spoken();
    h.engine.onEew(h.makeEew({ etaS: 26, id: "cancel-me", status: 3 }), "cancel");
    expect(h.speech.stopCount).toBeGreaterThanOrEqual(1);
    h.advance(30);
    h.tick(30);
    expect(h.spoken()).toEqual(settled);
  });

  it("status 3 riding a normal update cancels too", () => {
    const h = harness();
    h.engine.onEew(h.makeEew({ etaS: 27, id: "s3" }), "release");
    h.advance(1); h.engine.tick();
    h.engine.onEew(h.makeEew({ etaS: 26, id: "s3", status: 3 }), "update");
    h.advance(30);
    h.tick(30);
    expect(h.spoken()).toHaveLength(2); // start pair only
  });

  it("an end stops the run quietly — no stop of in-flight speech", () => {
    const h = harness();
    h.engine.onEew(h.makeEew({ etaS: 27, id: "end-me" }), "release");
    h.advance(1); h.engine.tick();
    const stops = h.speech.stopCount;
    h.engine.onEew(h.makeEew({ etaS: 26, id: "end-me" }), "end");
    expect(h.speech.stopCount).toBe(stops);
    h.advance(30);
    h.tick(30);
    expect(h.spoken()).toHaveLength(2);
  });
});

describe("countdown — the gate at the listener's point", () => {
  it("says nothing without a point, and arms once the station exists", () => {
    const h = harness({ point: null });
    h.engine.onEew(h.makeEew({ etaS: 27, id: "late-point" }), "release");
    h.tick(2);
    expect(h.spoken()).toEqual([]);
    // The station comes online (production: the resource fetch fills
    // variable.station) — the next pipeline event re-runs the gate.
    h.setPoint(CARACAS);
    h.engine.onEew(h.makeEew({ etaS: 26, id: "late-point" }), "update");
    expect(h.spoken().length).toBeGreaterThan(0);
  });

  it("says nothing below the threshold", () => {
    const h = harness();
    h.engine.onEew(h.makeEew({ etaS: 27, id: "small", mag: 6.5 }), "release");
    h.tick(3);
    expect(h.spoken()).toEqual([]); // M6.5 at ~224 km is MMI III: not worth a countdown
  });

  it("says nothing for non-finite geometry", () => {
    const h = harness();
    const eew = h.makeEew({ etaS: 27, id: "nan" });
    eew.eq.mag = Number.NaN;
    h.engine.onEew(eew, "release");
    h.tick(2);
    expect(h.spoken()).toEqual([]);
  });

  it("the nearer of two relevant events owns the voice", () => {
    const h = harness();
    h.engine.onEew(h.makeEew({ etaS: 40, id: "a" }), "release");
    h.engine.onEew(h.makeEew({ etaS: 25, id: "b", latShift: 0.0001 }), "release");
    const texts = h.spoken();
    expect(texts[0]).toBe("aléjate de las ventanas");
    expect(texts[1]).toBe("cuarenta segundos");
    expect(texts[2]).toBe("aléjate de las ventanas");
    expect(texts[3]).toBe("veinticinco segundos");
  });
});

describe("countdown — the speak window holds far events", () => {
  it("holds an event outside the window and promotes it at the line", () => {
    const h = harness({ windowS: 10 });
    h.engine.onEew(h.makeEew({ etaS: 30, id: "held" }), "release");
    h.tick(5); // eta 25: relevant, but outside the window
    expect(h.spoken()).toEqual([]);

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
    // Promotion speaks the current value IN FULL: the window is 10, so the
    // first word is the committed "diez" or the digit "nueve".
    expect(h.spoken()[0]).toBe("aléjate de las ventanas");
    expect(h.spoken()[1]).toMatch(/^(diez|nueve)$/);
    for (let i = 0; i < 15; i += 1) {
      h.advance(1);
      h.engine.tick();
    }
    expect(h.spoken()).toContain("llegó el sismo");
  });

  it("the default window is the reference countdown's 90 s", () => {
    expect(COUNTDOWN_WINDOW_S).toBe(90);
  });
});

describe("countdown — the mute is the fork's one speech switch", () => {
  it("a muted start speaks nothing and reports no degrade", () => {
    const h = harness();
    h.speech.enabledFlag = false;
    h.engine.onEew(h.makeEew({ etaS: 27, id: "muted" }), "release");
    h.tick(3);
    expect(h.spoken()).toEqual([]);
    expect(h.unavail).toEqual([]); // muted is a state, not a failure
  });

  it("turning the mute off mid-countdown kills in-flight speech; on resumes in full", () => {
    const h = harness();
    h.engine.onEew(h.makeEew({ etaS: 27, id: "mute-me" }), "release");
    h.advance(1); h.engine.tick();
    h.advance(1); h.engine.tick();
    h.speech.enabledFlag = false;
    h.engine.tick(); // the transition tick: stop() runs
    expect(h.speech.stopCount).toBeGreaterThanOrEqual(1);
    const settled = h.spoken();
    h.advance(10);
    h.tick(10);
    expect(h.spoken()).toEqual(settled);

    h.speech.enabledFlag = true;
    h.advance(1);
    h.engine.tick(); // eta 13 — resumed IN FULL
    expect(h.spoken().at(-1)).toBe("catorce segundos");
  });
});

describe("countdown — the honest degrade", () => {
  it("no acceptable voice: nothing spoken, reported once", () => {
    const h = harness();
    h.speech.voiceLangs = ["zh-TW"];
    h.engine.onEew(h.makeEew({ etaS: 27, id: "novoice" }), "release");
    h.tick(5);
    expect(h.spoken()).toEqual([]);
    expect(h.unavail).toEqual(["no-voice"]);
    h.advance(5);
    h.tick(5);
    expect(h.unavail).toEqual(["no-voice"]); // once per transition, not a log
  });

  it("no synthesis at all: unavailable", () => {
    const h = harness();
    h.speech.apiUp = false;
    h.engine.onEew(h.makeEew({ etaS: 27, id: "noapi" }), "release");
    h.tick(2);
    expect(h.spoken()).toEqual([]);
    expect(h.unavail).toEqual(["unavailable"]);
  });

  it("a voice arriving late recovers the run with the value in full", () => {
    const h = harness();
    h.speech.voiceLangs = [];
    h.engine.onEew(h.makeEew({ etaS: 27, id: "late-voice" }), "release");
    h.tick(2);
    expect(h.spoken()).toEqual([]);
    h.speech.voiceLangs = ["es-VE"];
    h.advance(1);
    h.engine.tick();
    // NOT a restart from the top: the suppressed run kept its first flag.
    expect(h.spoken()[0]).toBe("veintiséis segundos");
  });

  it("the phrases follow the picked voice, not the wanted language", () => {
    const h = harness();
    h.speech.voiceLangs = ["en-US"];
    h.engine.onEew(h.makeEew({ etaS: 27, id: "en-voice" }), "release");
    expect(h.spoken()[0]).toBe("move away from the windows");
    expect(h.spoken()[1]).toBe("twenty-seven seconds");
  });
});

describe("countdown — a replay suppresses the engine", () => {
  it("suppression stops a run; release resumes future events", () => {
    const h = harness();
    h.engine.onEew(h.makeEew({ etaS: 27, id: "replayed" }), "release");
    h.engine.setSuppressed(true);
    expect(h.speech.stopCount).toBeGreaterThanOrEqual(1);
    h.advance(5);
    h.tick(5);
    expect(h.spoken()).toHaveLength(2); // the start pair only
    h.engine.setSuppressed(false);
    // Live resumes with fresh frames: a new frame re-arms and speaks.
    h.engine.onEew(h.makeEew({ etaS: 20, id: "replayed" }), "update");
    expect(h.spoken().length).toBeGreaterThan(2);
    expect(h.spoken().at(-1)).toBe("veinte segundos");
  });
});

describe("countdown — the published status", () => {
  it("walks idle -> running -> idle with the listener named", () => {
    const h = harness();
    expect(h.engine.status().state).toBe("idle");
    h.engine.onEew(h.makeEew({ etaS: 27, id: "status" }), "release");
    const running = h.engine.status();
    expect(running.state).toBe("running");
    expect(running.running?.id).toBe("status");
    expect(running.listener).toEqual({ source: "station", id: "STA", lat: CARACAS.lat, lon: CARACAS.lon });
    expect(running.phraseLang).toBe("es-VE");
    expect(running.muted).toBe(false);
    expect(running.degraded).toBe(null);
    h.advance(30);
    h.tick(30);
    expect(h.engine.status().state).toBe("idle");
  });

  it("names the mute as a state, not a failure", () => {
    const h = harness();
    h.speech.enabledFlag = false;
    h.engine.onEew(h.makeEew({ etaS: 27, id: "st-muted" }), "release");
    const s = h.engine.status();
    expect(s.state).toBe("muted");
    expect(s.muted).toBe(true);
    expect(s.degraded).toBe(null);
  });
});

describe("listenerPoint — the configured station is where the user listens", () => {
  it("resolves the configured station's last position", () => {
    const cfg = getConfig();
    const savedId = cfg["realtime-station-id"];
    const savedStation = variable.station;
    try {
      cfg["realtime-station-id"] = "STA1";
      variable.station = {
        STA1: { info: [{ code: 1, lon: -66.9, lat: 10.5 }, { code: 1, lon: -66.88, lat: 10.48 }] },
      };
      expect(listenerPoint()).toEqual({ lat: 10.48, lon: -66.88, id: "STA1" });
      cfg["realtime-station-id"] = "NOPE";
      expect(listenerPoint()).toBe(null);
      variable.station = null;
      expect(listenerPoint()).toBe(null);
    } finally {
      cfg["realtime-station-id"] = savedId;
      variable.station = savedStation;
    }
  });
});