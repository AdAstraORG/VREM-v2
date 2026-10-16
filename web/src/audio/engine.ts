/**
 * The countdown voice — the state machine that turns `/stream` records into a
 * continuous spoken countdown to the S-wave (docs/audio-alerting.md §3).
 *
 * CONTRACT WITH THE STREAM
 * ------------------------
 * `onRecord` is fed every narrowed record frame (`asRecord`), including the
 * connect-time snapshot — so a record that arrives both in the snapshot and
 * later as a delta is handled by the same id rules `model.ts` uses. A run
 * only ever STARTS on an event whose S-arrival is in the future: a snapshot
 * replaying an event that already arrived never speaks, and never speaks an
 * arrival cue for a shake that happened before the page opened.
 *
 * THE SCHEDULE (§3, the long countdown)
 * -------------------------------------
 *   on detection   the announcement, then the first value in full — whatever
 *                  it is, so the room hears the real number immediately
 *   each tick      multiples of ten in full, digits for 10..1, a ping between
 *   climbing ETA   a revision: the new value is spoken in full again
 *   0              the arrival cue, once, then silence
 *
 * Values are de-duplicated on the last value announced (§3): the countdown is
 * driven by the clock, not by frame arrivals, so an idle feed between ticks
 * cannot double-speak a value and a burst of frames cannot skip one.
 *
 * THE WINDOW
 * ----------
 * An event whose lead time exceeds `SPEAK_WINDOW_S` is held UNSTARTED, not
 * discarded — the tick promotes it the moment it crosses the window, so an
 * event detected three minutes out still counts down, from the 90 s line
 * (the reference countdown's own validity rule) to arrival. Detection says
 * "shaking is coming"; the window says when speech starts.
 *
 * THE GATE
 * --------
 * Nothing is spoken until `gateRecord` says the event matters at the
 * listener's own point. Gate input changes (the point moved) re-evaluate the
 * whole record set via `refresh()`, and a cancellation stops a run dead — a
 * withdrawal the client once made is a withdrawal the voice honours.
 *
 * THE DEGRADE
 * -----------
 * No speech synthesis, or no es-VE / en-US voice installed: the engine says
 * nothing — pings included — and reports why, once per transition. Silence is
 * the honest failure; a countdown read in the wrong language, or a wordless
 * tick pretending to be a warning, is worse than none.
 */

import type { LocaleOf } from "../i18n";
import type { AlertRecord, Point } from "../types";
import { announcement, arrivalPhrase, planTick } from "./grammar";
import { SPEAK_WINDOW_S, gateRecord, sArrivalS } from "./gate";
import type { KVStore, PingBackend, Scheduler, SpeechBackend, SpokenVoice } from "./backend";

/** Where the mute flag persists (mirrors `LOCALE_KEY`/`POINT_KEY` in main.ts). */
export const MUTE_KEY = "vrem.web.voice.muted.v1";

export type Unavailability = "no-api" | "no-voice";

export interface CountdownVoiceOptions {
  backend: SpeechBackend;
  /** Optional: without one, the ticks between spoken values are silent. */
  ping?: PingBackend;
  /** Mute persistence; defaults to no persistence (tests, workers). */
  store?: KVStore;
  /** Timers, injectable so tests drive every tick. Omit = ticks are manual. */
  scheduler?: Scheduler;
  now?: () => number;
  /** The listener's point; the gate refuses to guess without it. */
  getPoint?: () => Point | null;
  /** The app locale — which language the engine WANTS to speak. */
  getLocale?: () => LocaleOf;
  /** The current record set, for gate re-evaluation when the point moves. */
  getRecords?: () => AlertRecord[];
  /** Fired on each transition into an unavailable state, never repeatedly. */
  onUnavailable?: (reason: Unavailability) => void;
  /** The announcement a run starts with (§4). Off for quiet tests. */
  announceOnStart?: boolean;
  /** Longest lead time the countdown speaks from. Default `SPEAK_WINDOW_S`. */
  windowS?: number;
}

/** A gated-relevant event waiting for the window, or already counting down. */
interface Armed {
  record: AlertRecord;
  /** Absolute S-arrival, epoch seconds (recomputed on every record update). */
  arrivalS: number;
  tier: "soft" | "alert";
}

interface Run extends Armed {
  /** True until the run has spoken a value in full once (start or revision). */
  first: boolean;
  /** Last value announced, for de-duplication and climb detection (§3). */
  lastAnnounced: number | null;
}

/**
 * Voice ranking, and the whole language policy in one place.
 *
 * A Venezuelan countdown wants an es-VE voice; the app's own fallback is
 * en-US. So, for a wanted `es-VE`: an exact es-VE voice first, then ANY other
 * Spanish voice (Bogotá or Mexico City is a different accent, not a different
 * language — still intelligible, never wrong-language), then an exact en-US
 * voice, then any English voice — the app's documented fallback, which speaks
 * English phrases. For a wanted `en-US` (the switch someone pressed
 * deliberately): an exact en-US voice, then any English voice — never Spanish.
 *
 * Null means nothing acceptable is installed: the engine will say nothing.
 */
export function pickVoice(voices: SpokenVoice[], locale: LocaleOf): SpokenVoice | null {
  const norm = (lang: string) => lang.toLowerCase().replace("_", "-");
  const wantEs = locale === "es-VE";
  const exact = wantEs ? "es-ve" : "en-us";
  const prefix = wantEs ? "es" : "en";
  const list = voices.map((v) => ({ v, lang: norm(v.lang) }));
  return (
    list.find((x) => x.lang === exact)?.v ??
    list.find((x) => x.lang.startsWith(`${prefix}-`))?.v ??
    (wantEs
      ? list.find((x) => x.lang === "en-us")?.v ??
        list.find((x) => x.lang.startsWith("en-"))?.v ??
        null
      : null)
  );
}

export class CountdownVoice {
  private readonly opts: CountdownVoiceOptions & {
    backend: SpeechBackend;
    now: () => number;
    getPoint: () => Point | null;
    getLocale: () => LocaleOf;
  };
  /** Relevant events outside the window (or superseded by a nearer one). */
  private armed = new Map<string, Armed>();
  private run: Run | null = null;
  private muted: boolean;
  private voice: SpokenVoice | null = null;
  private unavailable: Unavailability | null = null;
  private tickTimer: number | null = null;
  private readonly unsubVoices: (() => void) | null = null;
  private disposed = false;

  constructor(options: CountdownVoiceOptions) {
    this.opts = {
      ...options,
      now: options.now ?? (() => Date.now()),
      getPoint: options.getPoint ?? (() => null),
      getLocale: options.getLocale ?? (() => "es-VE"),
    };
    this.muted = options.store?.get(MUTE_KEY) === "1";
    this.unsubVoices = options.backend.onVoicesChanged(() => {
      // Late voice lists (Chrome) or an installed voice pack: re-pick. A run
      // suppressed for lack of a voice recovers on the next tick, unstopped.
      this.repick();
    });
    this.scheduleTick();
  }

  // --- inputs -------------------------------------------------------------

  /** One narrowed record frame. Idempotent per `record_id`. */
  onRecord(record: AlertRecord): void {
    if (this.disposed) return;
    const point = this.opts.getPoint();
    const verdict = gateRecord(record, point);
    const mine = record.record_id === this.run?.record.record_id;
    if (mine && !verdict.speak) {
      // Cancelled, or a revision dropped it below the threshold: stop dead.
      // A cancellation also kills the utterance in flight.
      this.stopRun(verdict.reason === "cancelled");
      this.armed.delete(record.record_id);
      return;
    }
    if (!verdict.speak) {
      this.armed.delete(record.record_id);
      return;
    }
    const arrival = sArrivalS(record, point);
    if (arrival === null) {
      if (mine) this.stopRun(false);
      this.armed.delete(record.record_id);
      return;
    }
    if (mine) {
      // An update to the running event: the new arrival takes effect on the
      // next tick, whose climb detection decides how to announce it (§3).
      this.run!.record = record;
      this.run!.arrivalS = arrival;
      return;
    }
    if (this.run && arrival >= this.run.arrivalS) {
      // Relevant, but the running event arrives sooner: hold it armed.
      this.armed.set(record.record_id, { record, arrivalS: arrival, tier: verdict.tier });
      return;
    }
    const etaS = arrival - this.opts.now() / 1000;
    if (etaS <= 0) {
      // Already arrived: history, not warning. A snapshot replay lands here
      // and must never speak, least of all an arrival cue after the fact.
      this.armed.delete(record.record_id);
      return;
    }
    if (etaS > this.windowS()) {
      // Outside the window: hold unstarted — the tick promotes it when it
      // crosses the window line (see the module header).
      this.armed.set(record.record_id, { record, arrivalS: arrival, tier: verdict.tier });
      return;
    }
    this.armed.delete(record.record_id);
    this.startRun({ record, arrivalS: arrival, tier: verdict.tier });
  }

  /** The point (or the record set behind the gate) changed: re-evaluate all. */
  refresh(): void {
    if (this.disposed) return;
    const records = this.opts.getRecords?.() ?? [];
    for (const record of records) this.onRecord(record);
  }

  onPointChange(): void {
    this.refresh();
  }

  /** The app locale changed: the wanted language moves, the voice re-picks. */
  onLocaleChange(): void {
    if (this.disposed) return;
    this.repick();
  }

  // --- mute ---------------------------------------------------------------

  /** Persisted mute. While muted the engine cancels the utterance in flight
   *  and speaks nothing — pings included. A run stays armed, so unmuting
   *  mid-countdown resumes on the next tick, in full. */
  setMuted(muted: boolean): void {
    if (muted === this.muted) return;
    this.muted = muted;
    this.opts.store?.set(MUTE_KEY, muted ? "1" : "0");
    if (muted) {
      this.opts.backend.cancel();
    } else if (this.run) {
      // Unmuting mid-countdown: announce the current value in full, so the
      // room re-enters the countdown knowing where it is, not with a bare tick.
      this.run.first = true;
    }
  }

  get muted(): boolean {
    return this.muted;
  }

  /** The voice currently picked, for the wiring's status line. */
  get pickedVoice(): SpokenVoice | null {
    return this.voice;
  }

  // --- teardown -----------------------------------------------------------

  dispose(): void {
    this.disposed = true;
    this.stopRun(true);
    this.armed.clear();
    if (this.tickTimer !== null) {
      this.opts.scheduler?.clearTimeout(this.tickTimer);
      this.tickTimer = null;
    }
    this.unsubVoices?.();
  }

  // --- the state machine --------------------------------------------------

  /** Test hook and internal step: one scheduler tick. */
  tick(): void {
    if (this.disposed) return;
    this.scheduleTick();
    if (this.muted) return;
    this.promote();
    const run = this.run;
    if (!run) return;
    const nowS = this.opts.now() / 1000;
    const remaining = Math.ceil(run.arrivalS - nowS);
    if (remaining <= 0) {
      // The S-wave is here. The cue is spoken once; the run ends; nothing is
      // spoken again until a revision moves the arrival back into the future.
      this.speakNow(arrivalPhrase(this.phraseLocale()));
      this.finishRun();
      return;
    }
    if (remaining > this.windowS()) return; // a revision pushed it out: wait
    if (run.lastAnnounced !== null && remaining === run.lastAnnounced) return;
    if (run.lastAnnounced !== null && remaining > run.lastAnnounced) {
      run.first = true; // climbing ETA is a revision: speak in full again (§3)
    }
    if (this.speakValue(remaining, run.first)) {
      // `first` is only consumed by a tick that actually spoke (or pinged):
      // a run suppressed for lack of a voice keeps it, so the moment a voice
      // appears the room hears the current value in full, not a bare ping.
      run.first = false;
    }
  }

  /** Promote the nearest armed event that has crossed into the window. */
  private promote(): void {
    if (this.run) return;
    const nowS = this.opts.now() / 1000;
    let best: Armed | null = null;
    for (const armed of this.armed.values()) {
      if (armed.arrivalS <= nowS) {
        this.armed.delete(armed.record.record_id); // arrived unheard: history
        continue;
      }
      if (armed.arrivalS - nowS > this.windowS()) continue;
      if (!best || armed.arrivalS < best.arrivalS) best = armed;
    }
    if (best) {
      this.armed.delete(best.record.record_id);
      this.startRun(best);
    }
  }

  private startRun(armed: Armed): void {
    this.run = { ...armed, first: true, lastAnnounced: null };
    // The voice is resolved BEFORE the announcement's language is chosen: the
    // whole run must speak one language, never es first and en second.
    const canSpeak = this.ensureVoice();
    if (this.opts.announceOnStart !== false && canSpeak) {
      this.speakNow(announcement(armed.tier, this.phraseLocale()));
    }
    const remaining = Math.ceil(armed.arrivalS - this.opts.now() / 1000);
    if (remaining > 0) {
      if (this.speakValue(remaining, true)) this.run.first = false;
    }
  }

  /** One announced value: spoken in full or pinged, per the plan. Returns
   *  false when the tick was suppressed (no usable voice), so the caller can
   *  leave the run's "first" flag armed. */
  private speakValue(remaining: number, first: boolean): boolean {
    const run = this.run;
    if (!run || this.muted) return false;
    // The voice is decided BEFORE the ping: without a usable voice the run is
    // suppressed entirely — a wordless tick every second is noise pretending
    // to be a warning, and the degrade is silence, not rhythm.
    if (!this.ensureVoice()) return false;
    const plan = planTick(remaining, first, this.phraseLocale());
    if (plan.kind === "ping") {
      this.opts.ping?.play();
    } else {
      this.speakNow(plan.text);
    }
    run.lastAnnounced = remaining;
    return true;
  }

  private stopRun(cancelSpeech: boolean): void {
    this.run = null;
    if (cancelSpeech) this.opts.backend.cancel();
  }

  /** The run crossed zero: over, and its id may arm again on a later revision. */
  private finishRun(): void {
    this.run = null;
  }

  /** Resolve the voice, reporting the degrade exactly once per transition. */
  private ensureVoice(): boolean {
    if (!this.voice) this.repick();
    if (!this.voice) {
      this.reportUnavailable(this.opts.backend.available ? "no-voice" : "no-api");
      return false;
    }
    this.unavailable = null;
    return true;
  }

  private speakNow(text: string): void {
    if (this.muted) return;
    if (!this.ensureVoice()) return;
    this.opts.backend.speak(text, this.voice!);
  }

  private repick(): void {
    if (!this.opts.backend.available) {
      this.voice = null;
      return;
    }
    this.voice = pickVoice(this.opts.backend.voices(), this.opts.getLocale());
    if (this.voice) this.unavailable = null;
  }

  /** The language the PHRASES follow — the picked voice's, not the app
   *  locale's: an es-VE-wanted client that only has an en-US voice speaks
   *  English rather than Spanish text through an English voice. */
  private phraseLocale(): LocaleOf {
    if (this.voice && this.voice.lang.toLowerCase().startsWith("en")) return "en-US";
    return "es-VE";
  }

  private reportUnavailable(reason: Unavailability): void {
    if (this.unavailable === reason) return;
    this.unavailable = reason;
    this.opts.onUnavailable?.(reason);
  }

  private windowS(): number {
    return this.opts.windowS ?? SPEAK_WINDOW_S;
  }

  private scheduleTick(): void {
    if (this.disposed) return;
    if (!this.opts.scheduler) return; // tests drive tick() by hand
    this.tickTimer = this.opts.scheduler.setTimeout(() => this.tick(), 1_000);
  }
}
