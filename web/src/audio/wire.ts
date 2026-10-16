/**
 * Browser wiring for the voice lane — the only file here that touches the
 * DOM, and the whole reason `main.ts` needs a handful of additive lines.
 *
 * WHAT IT BUILDS
 * --------------
 *   engine   CountdownVoice over the real Web Speech + WebAudio backends,
 *            mute persisted in `localStorage` (`MUTE_KEY`);
 *   control  one `btn btn--small` toggle in the map's `.controls` row, in the
 *            style of its neighbours, `aria-pressed` carrying the mute state;
 *   notices  the degrade reasons (`no-api`, `no-voice`) surfaced as a line in
 *            the notice log the first time the engine is asked to speak and
 *            cannot — the honest failure, visible, never a silent no-op;
 *   catch-up a `visibilitychange` listener that re-feeds the record set when
 *            the tab becomes visible again, because background tabs throttle
 *            timers and the countdown must resync to the clock, not to the
 *            throttled ticks it missed.
 */

import type { LocaleOf } from "../i18n";
import type { AlertRecord, Point } from "../types";
import {
  CountdownVoice,
  MUTE_KEY,
} from "./engine";
import {
  localStore,
  timeoutScheduler,
  webAudioPing,
  webSpeechBackend,
} from "./backend";

export interface VoiceHandle {
  /** Feed one narrowed record frame (call from the frame handler). */
  onRecord(record: AlertRecord): void;
  /** The listener's point changed: re-run the gate over the record set. */
  onPointChange(): void;
  /** The app locale changed: re-pick the voice and repaint the control. */
  onLocaleChange(): void;
}

export interface WireVoiceOptions {
  getPoint: () => Point | null;
  getLocale: () => LocaleOf;
  /** The current record set, newest first (`orderedRecords`). */
  getRecords: () => AlertRecord[];
  /** The client's notice log (`addNotice`). */
  onNotice: (text: string) => void;
}

const LABELS: Record<LocaleOf, { on: string; off: string; title: string }> = {
  "es-VE": {
    on: "Voz: activada",
    off: "Voz: silenciada",
    title: "Cuenta regresiva hablada hasta la onda S",
  },
  "en-US": {
    on: "Voice: on",
    off: "Voice: muted",
    title: "Spoken countdown to the S-wave",
  },
};

const UNAVAILABLE_TEXT: Record<LocaleOf, Record<"no-api" | "no-voice", string>> = {
  "es-VE": {
    "no-api":
      "Este navegador no tiene síntesis de voz: la cuenta regresiva hablada estará en silencio.",
    "no-voice":
      "No hay voz en español ni en inglés instalada; la cuenta regresiva " +
      "hablada estará en silencio. Mejor callar que hablar en el idioma equivocado.",
  },
  "en-US": {
    "no-api":
      "This browser has no speech synthesis: the spoken countdown will stay silent.",
    "no-voice":
      "No Spanish or English voice is installed: the spoken countdown will stay silent (nothing is said rather than the wrong language).",
  },
};

/**
 * Build the voice lane. Never throws: a page without `.controls`, without
 * `localStorage` or without speech still boots — the countdown degrades, the
 * client does not.
 */
export function wireVoice(opts: WireVoiceOptions): VoiceHandle {
  const label = () => LABELS[opts.getLocale()];

  const engine = new CountdownVoice({
    backend: webSpeechBackend(),
    ping: webAudioPing(),
    store: localStore(),
    scheduler: timeoutScheduler(),
    getPoint: opts.getPoint,
    getLocale: opts.getLocale,
    getRecords: opts.getRecords,
    onUnavailable: (reason) => {
      const text = UNAVAILABLE_TEXT[opts.getLocale()]?.[reason];
      if (text) opts.onNotice(text);
    },
  });

  const control = document.createElement("button");
  control.type = "button";
  control.id = "ctl-voice";
  control.className = "btn btn--small";
  control.addEventListener("click", () => engine.setMuted(!engine.muted));
  const paint = () => {
    control.textContent = engine.muted ? label().off : label().on;
    control.setAttribute("aria-pressed", String(!engine.muted));
    control.title = label().title;
  };
  paint();
  // The map's control row; appended last, after its neighbours.
  document.querySelector(".controls")?.append(control);

  const refeed = () => {
    for (const record of opts.getRecords()) engine.onRecord(record);
  };

  document.addEventListener("visibilitychange", () => {
    // Background tabs throttle timers to once a minute; on return, resync the
    // run to the clock instead of replaying the throttled ticks.
    if (!document.hidden) refeed();
  });

  return {
    onRecord: (record) => engine.onRecord(record),
    onPointChange: () => engine.refresh(),
    onLocaleChange: () => {
      engine.onLocaleChange();
      paint();
    },
  };
}
