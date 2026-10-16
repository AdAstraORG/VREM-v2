/**
 * The spoken countdown — how many seconds remain until the S-wave, said out
 * loud, continuously, from the first detection (ROADMAP Phase 3).
 *
 * PORTED from this repository's first spoken-countdown lane (`git show
 * 2299fc9:web/src/audio/engine.ts` + `gate.ts`), re-based onto the fork:
 *
 *   feed     the fork's OWN alert pipeline — `EewRelease` / `EewUpdate` /
 *            `EewCancel` / `EewEnd` on the event bus, which is where
 *            VREM-NET's records already arrive (features/data). No second
 *            socket, no parallel record store.
 *   voice    `speechClient` — the fork's one speech system, through the
 *            exported `speakText` / `countdownVoiceLang` / `stopSpeech`.
 *            Nothing here touches `speechSynthesis` directly: extend the
 *            voice system, never bypass it.
 *   gate     the predicted intensity at the listener's point, computed with
 *            the same shared physics the fork's predicted-intensity field
 *            uses (`vrem/physics.ts` → `estimateShaking`, `alertTier`).
 *   ETA      the shared iasp91 travel-time table (`physics/countdown.ts`),
 *            which the fork's shim re-exports beside `shaking` — the
 *            countdown, the predicted field and the reports cannot disagree
 *            about where the shaking is or when it arrives.
 *
 * THE LISTENER'S POINT
 * --------------------
 * The configured realtime station (`realtime-station-id`) — the station the
 * user picked in settings as theirs. That is the fork's own notion of "where
 * I am" (the RTS trigger is keyed to it too), it needs no new setting, and it
 * is honest about being a proxy: with no station configured there is no point,
 * the gate refuses to guess, and the countdown says nothing.
 *
 * THE SCHEDULE (docs/audio-alerting.md §3, the long countdown)
 * -----------------------------------------------------------
 *   on detection   the announcement, then the first value in full
 *   each tick      multiples of ten in full, digits for 10..1, silence
 *                  between (see countdownText.ts on the tick)
 *   climbing ETA   a revision: the new value is spoken in full again
 *   0              the arrival cue, once, then silence
 *
 * Values are de-duplicated on the last value announced: the countdown is
 * driven by the clock, not by frame arrivals. A record whose lead time
 * exceeds the window is held UNSTARTED and promoted when it crosses the line
 * — the window is the reference countdown's own validity rule
 * (`physics/countdown.ts`: `sSec <= 90`). A replay suppresses the engine
 * entirely (past quakes do not count down), and a cancellation stops a run
 * dead and kills the utterance in flight.
 *
 * THE MUTE
 * --------
 * The fork's one speech switch, 語音播報 (`other-tts`). While it is off the
 * engine speaks nothing and reports nothing; turning it off mid-countdown
 * cancels the utterance in flight on the next tick; turning it on resumes the
 * run with the current value in full. A second, hidden switch would be a
 * second place to mute, which is how a mute ends up not actually muting.
 *
 * THE DEGRADE
 * -----------
 * No synthesis, or no es/en voice installed: the engine says nothing — and
 * reports why, once per transition, through `onUnavailable`. A suppressed run
 * keeps its first-value-in-full flag, so the moment a voice exists (or the
 * mute lifts) the room hears the current value in full, not silence or a
 * restart from the top.
 */

import { alertTier, estimateShaking, greatCircleKm, waveTimeByDistance } from "./physics";

import { events } from "@/lib/events";
import { getConfig } from "@/lib/config";
import { createLogger } from "@/lib/logger";
import { variable } from "@/lib/variable";
import type { EewData } from "@/lib/types";
import {
  countdownVoiceLang,
  speakText,
  speechAvailable,
  speechEnabled,
  stopSpeech,
} from "@/lib/speechClient";
import {
  countdownAnnouncement,
  countdownArrival,
  countdownPlan,
  type CountdownLang,
} from "./countdownText";

const log = createLogger("countdown");

/** Longest lead time the countdown speaks from — the reference countdown's
 *  own validity rule (`physics/countdown.ts` `computeCountdown`: sSec <= 90). */
export const COUNTDOWN_WINDOW_S = 90;

/** The language the countdown wants to speak. The fallback to the other
 *  countdown language happens only through an actually-installed voice. */
const WANTED: "es-VE" = "es-VE";

/** The one geometry the engine needs from an `EewData`. */
export interface EewGeometry {
  id: string;
  lat: number;
  lon: number;
  depth: number;
  mag: number;
  /** Origin time, epoch milliseconds (`EewData.eq.time`). */
  originMs: number;
}

export type CountdownEventKind = "release" | "update" | "cancel" | "end";

export type Unavailability = "unavailable" | "no-voice";

/**
 * The speech system, as a port. `speak` returns the outcome so a suppressed
 * run can keep its first-value flag; `phraseLang` resolves the wanted
 * language against the voices actually installed. Tests substitute the port;
 * production wraps `speechClient`.
 */
export interface CountdownSpeakPort {
  available(): boolean;
  enabled(): boolean;
  phraseLang(wanted: "es-VE" | "en-US"): CountdownLang | null;
  speak(
    text: string,
    opts: { lang: CountdownLang; queue: boolean },
  ): "spoken" | "no-voice" | "muted" | "unavailable";
  stop(): void;
}

/** The production port — every call goes through `speechClient`. */
export const speechPort: CountdownSpeakPort = {
  available: speechAvailable,
  enabled: speechEnabled,
  phraseLang: countdownVoiceLang,
  speak: (text, opts) => speakText(text, { lang: opts.lang, queue: opts.queue }),
  stop: stopSpeech,
};

export interface CountdownVoiceOptions {
  speak: CountdownSpeakPort;
  now?: () => number;
  /** The listener's point; the gate refuses to guess without one. */
  getPoint?: () => { lat: number; lon: number } | null;
  /** The listener point's identity, for the status line only. */
  getStationId?: () => string | null;
  /** Lead-time ceiling for speaking. Default `COUNTDOWN_WINDOW_S`. */
  windowS?: number;
  announceOnStart?: boolean;
  /** Fired on each transition INTO an unavailable state, never repeatedly. */
  onUnavailable?: (reason: Unavailability) => void;
  /** Called whenever the observable status may have changed. */
  onStatus?: () => void;
}

/** A gated-relevant event: held outside the window, or counting down. */
interface Armed {
  geo: EewGeometry;
  /** The tier that fired the gate — picks the announcement line. */
  tier: "soft" | "alert";
  /** Absolute S-arrival, epoch seconds (recomputed on every update). */
  arrivalS: number;
}

interface Run extends Armed {
  /** The language this run speaks — resolved once, at run start, so a run
   *  never mixes languages across its first two utterances. */
  lang: CountdownLang;
  /** True until the run has spoken a value in full once (start or revision). */
  first: boolean;
  /** Last value announced, for de-duplication and climb detection. */
  lastAnnounced: number | null;
}

export type CountdownState = "idle" | "held" | "running" | "arrived" | "muted";

/** The observable status — published as `window.__vremCountdown` and read by
 *  the DOM QA probe. Machine-checkable states, not vibes. */
export interface CountdownStatus {
  state: CountdownState;
  /** True while 語音播報 has speech off — the mute, as data. */
  muted: boolean;
  /** Suppressed by a replay: past quakes do not count down. */
  replaySuppressed: boolean;
  degraded: Unavailability | null;
  /** Where the listener's point came from, when it exists at all. */
  listener: { source: "station"; id: string; lat: number; lon: number } | null;
  /** The language the phrases are spoken in, when a voice allows one. */
  phraseLang: CountdownLang | null;
  armed: string[];
  running: { id: string; remainingS: number } | null;
}

export class CountdownVoice {
  private readonly opts: CountdownVoiceOptions & {
    now: () => number;
    getPoint: () => { lat: number; lon: number } | null;
  };
  /** Relevant events outside the window (or superseded by a nearer one). */
  private armed = new Map<string, Armed>();
  private run: Run | null = null;
  private suppressed = false;
  private degraded: Unavailability | null = null;
  private lastEnabled = true;
  private disposed = false;

  constructor(options: CountdownVoiceOptions) {
    this.opts = {
      ...options,
      now: options.now ?? (() => Date.now()),
      getPoint: options.getPoint ?? (() => null),
      getStationId: options.getStationId ?? (() => null),
    };
    this.lastEnabled = options.speak.enabled();
  }

  // --- inputs -------------------------------------------------------------

  /** One pipeline event for one `EewData`. Idempotent per id + kind. */
  onEew(data: EewData, kind: CountdownEventKind): void {
    if (this.disposed) return;
    const cancelled = kind === "cancel" || data.status === 3;
    if (cancelled || kind === "end") {
      // A cancellation stops dead and kills the utterance in flight — a
      // withdrawal the pipeline once made is a withdrawal the voice honours.
      // An end (the episode expired or the server closed it) stops quietly:
      // nothing more will be said for it either way.
      this.stopRun(cancelled);
      this.armed.delete(data.id);
      this.opts.onStatus?.();
      return;
    }
    const point = this.opts.getPoint();
    if (!point) {
      // Without a listener point the gate refuses to guess — for the running
      // event too: a gate we cannot evaluate is not a gate we speak past.
      if (this.run && this.run.geo.id === data.id) this.stopRun(false);
      this.armed.delete(data.id);
      this.opts.onStatus?.();
      return;
    }
    const verdict = this.gate(data, point);
    const mine = this.run?.geo.id === data.id;
    if (mine && (!verdict.speak || verdict.tier === null)) {
      // A revision dropped it below the threshold: stop dead, quietly.
      this.stopRun(false);
      this.armed.delete(data.id);
      this.opts.onStatus?.();
      return;
    }
    // A null tier is the gate refusing (it only rides speak=false); naming it
    // here narrows the type for everything below without inventing a tier.
    if (!verdict.speak || verdict.tier === null) {
      this.armed.delete(data.id);
      this.opts.onStatus?.();
      return;
    }
    const arrival = this.sArrival(data, point);
    if (arrival === null) {
      if (mine) this.stopRun(false);
      this.armed.delete(data.id);
      this.opts.onStatus?.();
      return;
    }
    const geo: EewGeometry = {
      id: data.id,
      lat: data.eq.lat,
      lon: data.eq.lon,
      depth: data.eq.depth,
      mag: data.eq.mag,
      originMs: data.eq.time,
    };
    if (mine) {
      // An update to the running event: the new arrival takes effect on the
      // next tick, whose climb detection decides how to announce it.
      this.run!.geo = geo;
      this.run!.arrivalS = arrival;
      this.run!.tier = verdict.tier;
      this.opts.onStatus?.();
      return;
    }
    if (this.run && arrival >= this.run.arrivalS) {
      // Relevant, but the running event arrives sooner: hold this one armed.
      this.armed.set(data.id, { geo, tier: verdict.tier, arrivalS: arrival });
      this.opts.onStatus?.();
      return;
    }
    const etaS = arrival - this.opts.now() / 1000;
    if (etaS <= 0) {
      // Already arrived: history, not warning. A snapshot replay lands here
      // and must never speak, least of all an arrival cue after the fact.
      this.armed.delete(data.id);
      this.opts.onStatus?.();
      return;
    }
    if (etaS > this.windowS()) {
      // Outside the window: hold unstarted — the tick promotes it when it
      // crosses the window line.
      this.armed.set(data.id, { geo, tier: verdict.tier, arrivalS: arrival });
      this.opts.onStatus?.();
      return;
    }
    this.armed.delete(data.id);
    this.startRun({ geo, tier: verdict.tier, arrivalS: arrival });
    this.opts.onStatus?.();
  }

  /** A replay suppresses the engine: replayed quakes are the past, and the
   *  past does not count down. Anything in flight is dropped at the boundary,
   *  exactly as the fork's speech and audio systems drop theirs. */
  setSuppressed(suppressed: boolean): void {
    if (this.suppressed === suppressed) return;
    this.suppressed = suppressed;
    if (suppressed) this.stopRun(true);
    this.opts.onStatus?.();
  }

  // --- the state machine --------------------------------------------------

  /** One tick. Driven by a 1 Hz interval in production, by hand in tests. */
  tick(): void {
    if (this.disposed) return;
    this.watchMute();
    if (this.suppressed) return;
    this.promote();
    const run = this.run;
    if (!run) return;
    const nowS = this.opts.now() / 1000;
    const remaining = Math.ceil(run.arrivalS - nowS);
    if (remaining <= 0) {
      // The S-wave is here. The cue cuts in — it is the one thing that must
      // be heard over anything — and the run ends.
      this.speakNow(countdownArrival(run.lang), false);
      this.finishRun();
      this.opts.onStatus?.();
      return;
    }
    if (remaining > this.windowS()) return; // a revision pushed it out: wait
    if (run.lastAnnounced !== null && remaining === run.lastAnnounced) return;
    if (run.lastAnnounced !== null && remaining > run.lastAnnounced) {
      run.first = true; // climbing ETA is a revision: speak in full again
    }
    if (this.speakValue(remaining, run.first)) {
      // `first` is only consumed by a tick that actually spoke: a run
      // suppressed for lack of a voice (or by the mute) keeps it, so the
      // moment speech is possible again the room hears the current value in
      // full, not silence or a restart from the top.
      run.first = false;
    }
    this.opts.onStatus?.();
  }

  // --- status -------------------------------------------------------------

  status(): CountdownStatus {
    const point = this.opts.getPoint();
    const stationId = this.opts.getStationId?.() ?? null;
    // The mute is read LIVE: flipping 語音播報 is visible in the status at
    // once, not on the next tick.
    const muted = !this.opts.speak.enabled();
    const run = this.run;
    const state: CountdownState = this.suppressed
      ? "idle"
      : muted
        ? "muted"
        : run
          ? "running"
          : this.armed.size > 0
            ? "held"
            : "idle";
    return {
      state,
      muted,
      replaySuppressed: this.suppressed,
      degraded: this.degraded,
      listener:
        point && stationId !== null
          ? { source: "station", id: stationId, lat: point.lat, lon: point.lon }
          : null,
      phraseLang: run ? run.lang : this.resolvePhraseLang(),
      armed: [...this.armed.keys()],
      running: run
        ? { id: run.geo.id, remainingS: Math.max(0, Math.ceil(run.arrivalS - this.opts.now() / 1000)) }
        : null,
    };
  }

  dispose(): void {
    this.disposed = true;
    this.stopRun(true);
    this.armed.clear();
  }

  // --- internals ----------------------------------------------------------

  /** The mute, watched every tick: turning 語音播報 off kills the utterance in
   *  flight; a run stays armed, so turning it on resumes in full. */
  private watchMute(): void {
    const enabled = this.opts.speak.enabled();
    if (enabled === this.lastEnabled) return;
    this.lastEnabled = enabled;
    if (!enabled) {
      this.opts.speak.stop();
    } else if (this.run) {
      // Unmuting mid-countdown: the current value is announced in full, so
      // the room re-enters the countdown knowing where it is.
      this.run.first = true;
    }
    this.opts.onStatus?.();
  }

  /** Nearest armed event that has crossed into the window. */
  private promote(): void {
    if (this.run) return;
    const nowS = this.opts.now() / 1000;
    let best: Armed | null = null;
    for (const armed of this.armed.values()) {
      if (armed.arrivalS <= nowS) {
        this.armed.delete(armed.geo.id); // arrived unheard: history
        continue;
      }
      if (armed.arrivalS - nowS > this.windowS()) continue;
      if (!best || armed.arrivalS < best.arrivalS) best = armed;
    }
    if (best) {
      this.armed.delete(best.geo.id);
      this.startRun(best);
    }
  }

  private startRun(armed: Armed): void {
    // The language is resolved BEFORE anything is spoken, so the whole run
    // speaks one language — never es first and en second.
    const lang = this.resolvePhraseLang();
    this.run = { ...armed, lang: lang ?? COUNTDOWN_FALLBACK, first: true, lastAnnounced: null };
    if (this.opts.announceOnStart !== false && lang !== null) {
      this.speakNow(countdownAnnouncement(armed.tier, lang), false);
    }
    const remaining = Math.ceil(armed.arrivalS - this.opts.now() / 1000);
    if (remaining > 0) {
      if (this.speakValue(remaining, true)) this.run.first = false;
    }
    if (lang === null) {
      this.reportUnavailable(this.opts.speak.available() ? "no-voice" : "unavailable");
    }
  }

  /** One announced value: spoken in full or silent, per the plan. Returns
   *  false when the tick was suppressed, so the caller can leave the run's
   *  `first` flag armed. */
  private speakValue(remaining: number, first: boolean): boolean {
    const run = this.run;
    if (!run || this.suppressed || !this.lastEnabled) return false;
    const plan = countdownPlan(remaining, first, run.lang);
    if (plan.kind === "tick") {
      // The tick is silence in this port (see countdownText.ts): the words
      // are the warning.
      run.lastAnnounced = remaining;
      return true;
    }
    if (!this.speakNow(plan.text, true)) return false;
    run.lastAnnounced = remaining;
    return true;
  }

  private speakNow(text: string, queue: boolean): boolean {
    if (this.suppressed || !this.lastEnabled) return false;
    const outcome = this.opts.speak.speak(text, { lang: this.run?.lang ?? WANTED, queue });
    if (outcome === "spoken") {
      this.degraded = null;
      return true;
    }
    // A mute is a state, not a failure: it is never reported as a degrade.
    if (outcome === "muted") return false;
    this.reportUnavailable(outcome === "no-voice" ? "no-voice" : "unavailable");
    return false;
  }

  private stopRun(cancelSpeech: boolean): void {
    this.run = null;
    if (cancelSpeech) this.opts.speak.stop();
  }

  /** The run crossed zero: over, and its id may arm again on a later revision. */
  private finishRun(): void {
    this.run = null;
  }

  private resolvePhraseLang(): CountdownLang | null {
    return this.opts.speak.phraseLang(WANTED);
  }

  private reportUnavailable(reason: Unavailability): void {
    if (this.degraded === reason) return;
    this.degraded = reason;
    log.warn(`語音倒數無法發聲（${reason}），保持沉默`);
    this.opts.onUnavailable?.(reason);
  }

  private windowS(): number {
    return this.opts.windowS ?? COUNTDOWN_WINDOW_S;
  }

  // --- the gate and the ETA -------------------------------------------------

  /**
   * Should the voice speak for this event at this point?
   *
   * The tier at the listener's point decides — `soft` (MMI IV) or `alert`
   * (MMI V+) — through the SAME `estimateShaking` and `alertTier` the fork's
   * predicted-intensity field uses, so the voice and the map cannot disagree
   * about what matters.
   */
  private gate(
    data: EewData,
    point: { lat: number; lon: number },
  ): { speak: boolean; tier: "soft" | "alert" | null } {
    const { lat, lon, depth, mag } = data.eq;
    if (![lat, lon, depth, mag].every(Number.isFinite)) {
      return { speak: false, tier: null };
    }
    const shaking = estimateShaking({ lat, lon }, point, depth, mag);
    const tier = alertTier(shaking.mmi);
    return tier === "none" ? { speak: false, tier: null } : { speak: true, tier };
  }

  /**
   * Absolute S-arrival at the point, epoch seconds — origin time plus the
   * iasp91 travel time, the same table the reference countdown used. Null
   * when the physics declines; never guessed.
   */
  private sArrival(
    data: EewData,
    point: { lat: number; lon: number },
  ): number | null {
    const { lat, lon, depth, mag } = data.eq;
    if (![lat, lon, depth, mag].every(Number.isFinite) || !Number.isFinite(data.eq.time)) {
      return null;
    }
    const distKm = greatCircleKm(lat, lon, point.lat, point.lon);
    if (!Number.isFinite(distKm)) return null;
    const travelS = waveTimeByDistance(Math.max(depth, 1), distKm, "S");
    if (!Number.isFinite(travelS) || travelS <= 0) return null;
    return data.eq.time / 1000 + travelS;
  }
}

/** Used only when no voice resolution was possible and a run object still had
 *  to exist; a run with a null-resolved language speaks nothing (see
 *  `startRun`). Kept as a named constant so that fallback is visible. */
const COUNTDOWN_FALLBACK: CountdownLang = "es-VE";

// --- the wiring -----------------------------------------------------------

/**
 * The configured station is where the user listens from. Null when no
 * station is configured or its position is missing — a point the gate will
 * refuse, never one it invents.
 */
export function listenerPoint(): { lat: number; lon: number; id: string } | null {
  try {
    const id = getConfig()["realtime-station-id"];
    const info = variable.station?.[id]?.info.at(-1);
    if (!id || !info || !Number.isFinite(info.lat) || !Number.isFinite(info.lon)) return null;
    return { lat: info.lat, lon: info.lon, id };
  } catch {
    return null;
  }
}


/** The status the DOM QA probe reads. Live object, updated in place. */
export interface CountdownGlobal extends CountdownStatus {}

declare global {
  interface Window {
    /** The countdown's observable status, for the DOM QA probe and an
     *  operator's console. Nothing in the app reads it. */
    __vremCountdown?: CountdownGlobal;
  }
}

let initialized = false;

/** Subscribe the countdown to the fork's alert pipeline. Call once at
 *  startup, after speech and the station resources are initialised. */
export function initCountdown(): void {
  if (initialized) return;
  initialized = true;

  const engine = new CountdownVoice({
    speak: speechPort,
    getPoint: () => listenerPoint(),
    getStationId: () => listenerPoint()?.id ?? null,
    onUnavailable: (reason) => {
      // The degrade is stated once per transition, in the log the settings
      // page and an operator can read — never a silent no-op.
      log.warn(`倒數語音不可用（${reason === "no-voice" ? "沒有西文或英文語音" : "此環境無語音合成"}）`);
    },
  });

  const publish = () => {
    if (typeof window === "undefined") return;
    window.__vremCountdown = engine.status();
  };

  events.on("EewRelease", ({ data }) => engine.onEew(data, "release"));
  events.on("EewUpdate", ({ data }) => engine.onEew(data, "update"));
  events.on("EewCancel", ({ data }) => engine.onEew(data, "cancel"));
  events.on("EewEnd", ({ data }) => engine.onEew(data, "end"));
  events.on("ReplayStateChange", ({ active }) => engine.setSuppressed(active));

  // One tick a second — the same shape as the speech system's own interval.
  window.setInterval(() => {
    engine.tick();
    publish();
  }, 1_000);
  publish();
}