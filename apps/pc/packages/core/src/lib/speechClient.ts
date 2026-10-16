/** Speech announcements. The legacy wiring spoke zh-TW; VREM speaks es-VE --
 * and the text and the voice changed together (docs/pc-i18n.md 1): announcing
 * Spanish text through a zh-TW voice is exactly the bilingual failure this
 * sweep exists to remove. The copy routes through the string layer like every
 * other user-visible surface; the log lines below stay as they are, per the
 * call-site rule. */
import { extractLocation, int_to_string, search_loc_name } from "@/domain/utils";

import { INTENSITY_LIST } from "./constants";
import { getConfig } from "./config";
import { events } from "./events";
import { createLogger } from "./logger";
import type { ReportListItem } from "./types";
import { variable } from "./variable";
import { t, PRIMARY } from "@/vrem/i18n";

interface EewSpeechState {
  lastLoc: string;
  lastIntensity: number;
  loc: string;
  intensity: number;
}

const log = createLogger("speech");

const cache = new Map<string, EewSpeechState>();
let initialized = false;
let areaAlertSpeaking = false;

function available(): boolean {
  return "speechSynthesis" in window && "SpeechSynthesisUtterance" in window;
}

function enabled(): boolean {
  return available() && !!getConfig()["check-box"]["other-tts"];
}

function speak(text: string, queue = true, onEnd?: () => void): void {
  if (!enabled()) {
    log.debug(`語音${available() ? "設定關閉" : "在這個環境無法使用"}，不念：${text}`);
    return;
  }
  if (!queue) window.speechSynthesis.cancel();
  log.info(`語音${queue ? "" : "（插隊，先停掉正在念的）"}：${text}`);
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = PRIMARY;
  // Voice selection rides with the language: prefer an exact es-VE voice,
  // then any Spanish one. getVoices() may be empty until the synth warms up,
  // so the lang hint above stays the fallback that still steers most platforms.
  const voices = window.speechSynthesis.getVoices();
  const voice = voices.find((v) => v.lang === "es-VE") ?? voices.find((v) => v.lang.startsWith("es"));
  if (voice) utterance.voice = voice;
  utterance.rate = 1;
  utterance.onend = () => onEnd?.();
  utterance.onerror = (e) => {
    // `interrupted` and `canceled` are ours: a newer announcement or a stop.
    if (e.error !== "interrupted" && e.error !== "canceled") log.warn(`語音失敗（${e.error}）：${text}`);
    onEnd?.();
  };
  window.speechSynthesis.speak(utterance);
}

/**
 * A browser speaks nothing a page asks for before it has been interacted
 * with. Saying nothing, inside a click, lifts that for the page's lifetime.
 */
export function unlockSpeech(): void {
  if (available()) window.speechSynthesis.speak(new SpeechSynthesisUtterance(""));
}

/** Drop what is being said and what is queued -- at a live/replay boundary. */
export function stopSpeech(): void {
  log.info("停止語音（念到一半的與排隊中的）");
  if (available()) window.speechSynthesis.cancel();
}

/** Spoken date-time. Spanish reads digits and the colon fine, so the zh-TW
 * glyph-substitution hacks (the old pronunciation(): 二點, 三弟門, 圍) are
 * gone with the language they served -- there is no Spanish equivalent to
 * spell around. */
function spokenTime(timestamp: number): string {
  const date = new Date(timestamp);
  return t("speech.time", {
    date: date.getDate(),
    month: date.getMonth() + 1,
    hour: date.getHours(),
    minute: date.getMinutes(),
  });
}

// --- the extension point the VREM spoken countdown speaks through ----------
//
// Everything above serves the zh-TW announcements and is deliberately
// untouched. The countdown (vrem/countdown.ts) speaks Spanish or English, so
// it needs three things the zh path never had: a voice actually installed for
// the wanted language (a synthesiser reading Spanish text with a zh-TW voice
// is exactly the wrong-language garbage the countdown must never produce),
// the resolved phrase language, and the mute/API state as data.

export type SpeechOutcome = "spoken" | "no-voice" | "muted" | "unavailable";

function normalizeTag(tag: string): string {
  return tag.toLowerCase().replace("_", "-");
}

/** Best installed voice for a wanted BCP-47 tag: exact, then any voice of the
 *  same language. Null means nothing acceptable is installed. */
function pickVoiceFor(lang: string): SpeechSynthesisVoice | null {
  if (!available()) return null;
  const want = normalizeTag(lang);
  const voices = window.speechSynthesis.getVoices();
  return (
    voices.find((v) => normalizeTag(v.lang) === want) ??
    voices.find((v) => normalizeTag(v.lang).startsWith(`${want.split("-")[0]}-`)) ??
    null
  );
}

/** True when the platform has speech synthesis at all. */
export function speechAvailable(): boolean {
  return available();
}

/** True when the 語音播報 setting has speech on. The countdown's mute is this
 *  setting — the fork's one speech switch — never a second switch beside it. */
export function speechEnabled(): boolean {
  return enabled();
}

/** The language phrases should be spoken in for a wanted tag: the wanted
 *  language when a matching voice is installed, the other countdown language
 *  when only it has a voice (an es-VE-wanted countdown with only an en-US
 *  voice speaks English rather than Spanish text through an English voice),
 *  and null when neither exists — the honest degrade, silence. */
export function countdownVoiceLang(wanted: "es-VE" | "en-US"): "es-VE" | "en-US" | null {
  const voice = pickVoiceFor(wanted);
  if (!voice) return null;
  const prefix = normalizeTag(voice.lang).split("-")[0];
  return prefix === "es" ? "es-VE" : prefix === "en" ? "en-US" : null;
}

/**
 * Speak one utterance in a wanted language, through the fork's one speech
 * gate (`other-tts`) and queue rules. Never throws; the outcome is returned
 * so a caller can state a degrade instead of failing silently:
 *   "spoken"      handed to the synthesiser
 *   "no-voice"    no installed voice can speak this language — said nothing
 *   "muted"       the 語音播報 setting has speech off — said nothing, by request
 *   "unavailable" the platform has no speech synthesis at all
 */
export function speakText(
  text: string,
  opts: { lang: string; queue?: boolean; onEnd?: () => void } = { lang: "zh-TW" },
): SpeechOutcome {
  if (!available()) return "unavailable";
  if (!enabled()) {
    log.debug(`語音${available() ? "設定關閉" : "在這個環境無法使用"}，不念：${text}`);
    return "muted";
  }
  const utterance = new SpeechSynthesisUtterance(text);
  // zh-TW keeps the platform default voice — the announcements' existing
  // behaviour, unchanged. Every other language must find a real voice.
  if (normalizeTag(opts.lang) !== "zh-tw") {
    const voice = pickVoiceFor(opts.lang);
    if (!voice) {
      log.warn(`沒有 ${opts.lang} 的語音可用，不念：${text}`);
      return "no-voice";
    }
    utterance.voice = voice;
    utterance.lang = normalizeTag(voice.lang);
  } else {
    utterance.lang = "zh-TW";
  }
  if (opts.queue === false) window.speechSynthesis.cancel();
  log.info(`語音（${utterance.lang}${opts.queue === false ? "，插隊" : ""}）：${text}`);
  utterance.rate = 1;
  utterance.onend = () => opts.onEnd?.();
  utterance.onerror = (e) => {
    if (e.error !== "interrupted" && e.error !== "canceled") log.warn(`語音失敗（${e.error}）：${text}`);
    opts.onEnd?.();
  };
  window.speechSynthesis.speak(utterance);
  return "spoken";
}

function chineseTime(timestamp: number): string {

/** How long an update is shown when there is no speech to wait for. */
const UNSPOKEN_UPDATE_MS = 15_000;

function announceReport(data: ReportListItem, update: boolean, onEnd?: () => void): void {
  const stations: Record<number, string[]> = {};
  let maximum = 0;
  for (const [county, countyData] of Object.entries(data.list ?? {})) {
    maximum = Math.max(maximum, countyData.int);
    for (const [town, townData] of Object.entries(countyData.town)) {
      (stations[townData.int] ??= []).push(`${county}${town}`);
    }
  }

  let text = [
    update ? t("speech.report.updated") : t("speech.report.new"),
    spokenTime(data.time),
    t("speech.report.max.intensity", { roman: int_to_string(maximum) }),
    t("speech.report.epicentre", { loc: extractLocation(data.loc) }),
    t("speech.report.depth", { depth: data.depth }),
    t("speech.report.magnitude", { mag: data.mag.toFixed(1) }),
  ].join(", ");

  let described = 0;
  for (let intensity = 9; intensity >= 1 && described < 3; intensity--) {
    const places = stations[intensity];
    if (!places?.length) continue;
    const lead = described === 0 ? "first" : described === 1 ? "more" : "extra";
    text += `, ${t(`speech.report.area.${lead}`, { roman: int_to_string(intensity), places: places.join(", ") })}`;
    described++;
  }
  speak(text, false, onEnd);
}

function announceLpgm(data: { id: number; time: number; list: { id: number; lpgm: number }[] }): void {
  const stations: Record<number, string[]> = {};
  let maximum = 0;
  let maxCity = "";
  for (const item of data.list) {
    if (!item.lpgm) continue;
    const station = variable.legacyStation?.[item.id]?.info.at(-1);
    const location = station ? search_loc_name(station.code) : null;
    if (!location) continue;
    (stations[item.lpgm] ??= []).push(`${location.city}${location.town}`);
    if (item.lpgm > maximum) {
      maximum = item.lpgm;
      maxCity = location.city;
    }
  }

  let text = t("speech.lpgm.head", { time: spokenTime(data.id), city: maxCity, level: maximum });
  let described = 0;
  for (let level = 4; level >= 1 && described < 3; level--) {
    const places = stations[level];
    if (!places?.length) continue;
    const lead = described === 0 ? "first" : described === 1 ? "more" : "extra";
    text += `, ${t(`speech.lpgm.area.${lead}`, { level, places: places.join(", ") })}`;
    described++;
  }
  speak(text, false);
}

export function initSpeech(): void {
  if (initialized) return;
  initialized = true;

  events.on("EewRelease", ({ data }) => {
    cache.set(data.id, {
      lastLoc: "",
      lastIntensity: -1,
      loc: data.eq.loc,
      intensity: data.eq.max,
    });
  });
  events.on("EewUpdate", ({ data }) => {
    const state = cache.get(data.id);
    if (state) {
      state.loc = data.eq.loc;
      state.intensity = data.eq.max;
    } else {
      cache.set(data.id, {
        lastLoc: "",
        lastIntensity: -1,
        loc: data.eq.loc,
        intensity: data.eq.max,
      });
    }
  });
  events.on("EewEnd", ({ data }) => cache.delete(data.id));

  events.on("EewNewAreaAlert", ({ data }) => {
    if (!enabled()) return;
    areaAlertSpeaking = true;
    speak(
      t("speech.eew.area.alert", { places: data.city_alert_list.join(", ") }),
      false,
      () => {
        areaAlertSpeaking = false;
      },
    );
  });

  const announceIntensity = (data: { max: number; area: Record<number, number[]> }) => {
    if (variable.cache.intensity.max >= data.max) return;
    const max = Math.max(data.max, ...Object.keys(data.area).map(Number));
    const cities = new Set<string>();
    for (const code of data.area[max] ?? []) {
      const location = search_loc_name(code);
      if (location) cities.add(location.city);
    }
    const locations = [...cities];
    const places = locations.length ? t("speech.intensity.places", { places: locations.join(", ") }) : "";
    speak(t("speech.intensity.head", { roman: INTENSITY_LIST[max] ?? max }) + places);
  };
  events.on("IntensityRelease", ({ data }) => announceIntensity(data));
  events.on("IntensityUpdate", ({ data }) => announceIntensity(data));
  // An update stays on the map until its announcement ends (see report.ts),
  // so the end is always reported: when spoken, when cut off, or -- with
  // speech off -- after as long as reading it would take.
  events.on("ReportRelease", ({ data, update }) => {
    const done = update ? () => events.emit("ReportSpeechEnd", { id: data.id }) : undefined;
    if (!enabled()) {
      if (done) setTimeout(done, UNSPOKEN_UPDATE_MS);
      return;
    }
    announceReport(data, !!update, done);
  });
  events.on("LpgmRelease", ({ data }) => announceLpgm(data));

  window.setInterval(() => {
    if (!enabled() || areaAlertSpeaking) return;
    for (const state of cache.values()) {
      if (state.intensity <= state.lastIntensity) continue;
      if (state.loc !== state.lastLoc) {
        state.lastLoc = state.loc;
        speak(t("speech.eew.loc.event", { loc: state.loc }));
      }
      state.lastIntensity = state.intensity;
      const intensity = state.intensity ? INTENSITY_LIST[state.intensity] : t("speech.unknown");
      // The label is already the one to speak. Upstream spelled the CWA
      // sub-grades out here -- `.replace("⁻", "弱").replace("⁺", "強")` -- because
      // a synthesiser reads a superscript poorly. MMI has no sub-grades, so the
      // chain can no longer match anything and is removed rather than left as
      // code that silently does nothing.
      speak(t("speech.max.estimate", { roman: intensity }));
    }
  }, 3000);
}
