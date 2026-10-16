/** The speech pipeline ports, and the browser implementations behind them.
 *
 *  The engine (`engine.ts`) knows NOTHING about `window` — every capability
 *  arrives through these ports, which is what lets the tests drive the whole
 *  countdown with a mock and never depend on a real voice.
 *
 *  WEB SPEECH API FIRST — with an honest degrade. The engine only speaks
 *  through a voice it has picked (`pickVoice`); when no es-VE / en-US voice
 *  exists it SAYS NOTHING rather than handing Spanish text to a voice that
 *  would read it as wrong-language garbage (docs/audio-alerting.md §7.3.2 is
 *  the same caution, aimed at the TTS service rather than the client). A
 *  browser without `speechSynthesis` at all reports `available: false`.
 *
 *  THE PING is synthesised, not shipped: the same licence-clean sound §8 of
 *  the doc makes with ffmpeg — a 1 kHz sine, 0.18 s, faded in and out, about
 *  −8 dB — built live with WebAudio. Nothing arrives from the quarantined
 *  OXWU estate (§6), and there is no audio asset to commit.
 */

/** Everything the engine learns about a voice, and all it may assume. */
export interface SpokenVoice {
  name: string;
  /** BCP-47 tag as the platform reports it, e.g. `es-VE`, `en-US`. */
  lang: string;
}

export interface SpeechBackend {
  /** False when the platform has no speech synthesis at all. */
  readonly available: boolean;
  /** The voices installed right now. May be empty until the platform loads them. */
  voices(): SpokenVoice[];
  /** Fire-and-forget. The engine never queues more than one utterance a tick. */
  speak(text: string, voice: SpokenVoice): void;
  /** Kill the utterance in flight (mute, cancelled event). */
  cancel(): void;
  /** Platform callback for "the voice list changed"; returns an unsubscriber. */
  onVoicesChanged(cb: () => void): () => void;
}

export interface PingBackend {
  /** One tick. Must be cheap, and must never throw. */
  play(): void;
}

/** The mute persistence. Browser default is `localStorage`; tests inject. */
export interface KVStore {
  get(key: string): string | null;
  set(key: string, value: string): void;
}

/** Timer port, so tests drive the clock. Same shape as `stream.ts`'s. */
export interface Scheduler {
  setTimeout(fn: () => void, ms: number): number;
  clearTimeout(id: number): void;
}

const NEVER: SpeechBackend = {
  available: false,
  voices: () => [],
  speak: () => {},
  cancel: () => {},
  onVoicesChanged: () => () => {},
};

/**
 * The Web Speech implementation. Resolves the raw platform voices on every
 * `voices()` call — Chrome populates `getVoices()` late and a cached list
 * would be permanently empty on first boot.
 */
export function webSpeechBackend(): SpeechBackend {
  const synth = (globalThis as { speechSynthesis?: SpeechSynthesis }).speechSynthesis;
  if (!synth || typeof synth.getVoices !== "function") return NEVER;
  const platformVoices = (): Array<{ spoken: SpokenVoice; raw: SpeechSynthesisVoice }> =>
    synth.getVoices().map((v) => ({ spoken: { name: v.name, lang: v.lang }, raw: v }));
  return {
    available: true,
    voices: () => platformVoices().map((p) => p.spoken),
    speak(text, voice) {
      // Match by name against the current platform list; a stale voice
      // (uninstalled between pick and speak) degrades to a lang hint, which
      // the browser resolves or refuses on its own.
      const match = platformVoices().find((p) => p.spoken.name === voice.name);
      const u = new SpeechSynthesisUtterance(text);
      if (match) u.voice = match.raw;
      u.lang = voice.lang.replace("_", "-");
      synth.speak(u);
    },
    cancel() {
      synth.cancel();
    },
    onVoicesChanged(cb) {
      synth.addEventListener("voiceschanged", cb);
      return () => synth.removeEventListener("voiceschanged", cb);
    },
  };
}

/**
 * The ping: 1 kHz sine, 0.18 s, 5 ms fade-in, fade-out from 50 ms, about
 * −8 dB — the §8.3 recipe, synthesised at runtime. An AudioContext blocked
 * for lack of a user gesture, or absent altogether, drops the ping and
 * nothing else: the words are the warning, the tick is rhythm.
 */
export function webAudioPing(): PingBackend {
  let ctx: AudioContext | null = null;
  return {
    play() {
      try {
        const AC = (globalThis as { AudioContext?: typeof AudioContext }).AudioContext;
        if (!AC) return;
        ctx ??= new AC();
        if (ctx.state === "suspended") {
          void ctx.resume();
          return; // a suspended context drops this tick rather than queueing it
        }
        const t0 = ctx.currentTime;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.value = 1000;
        gain.gain.setValueAtTime(0.0001, t0);
        gain.gain.exponentialRampToValueAtTime(0.4, t0 + 0.005);
        gain.gain.setValueAtTime(0.4, t0 + 0.05);
        gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.18);
        osc.connect(gain).connect(ctx.destination);
        osc.start(t0);
        osc.stop(t0 + 0.2);
      } catch {
        /* no audio context: silence, never a thrown error on the tick path */
      }
    },
  };
}

/** `localStorage` adapter; every access guarded (private mode throws). */
export function localStore(): KVStore {
  return {
    get(key) {
      try {
        return globalThis.localStorage?.getItem(key) ?? null;
      } catch {
        return null;
      }
    },
    set(key, value) {
      try {
        globalThis.localStorage?.setItem(key, value);
      } catch {
        /* ignore: losing a mute flag to private mode is not a crash */
      }
    },
  };
}

/** The default scheduler: one tick a second, like `stream.ts`'s watchdog. */
export function timeoutScheduler(): Scheduler {
  return {
    setTimeout: (fn, ms) => setTimeout(fn, ms) as unknown as number,
    clearTimeout: (id) => clearTimeout(id),
  };
}
