/** The countdown grammar — what the voice says for each second that remains.
 *
 * THIS IS THE GRAMMAR `docs/audio-alerting.md` §3 AND §7.1 PRESCRIBE, and it
 * is tested against the committed wording in
 * `assets/audio/es-VE/lines.txt` (`grammar.test.ts`), so the rendered
 * prototype and this engine cannot drift apart.
 *
 * WHY WHOLE PHRASES AND NOT CLIP ASSEMBLY (§7.1)
 * ----------------------------------------------
 * The Chinese plugin gets away with 12 clips because 三十秒 splits into
 * three independent syllables. Spanish does not decompose that way —
 * "treinta segundos" is one phrase, "veinticinco segundos" is one word, and
 * "veintiún" changes form before a noun. So the wording is stored and spoken
 * as WHOLE PHRASES per value, never assembled from parts.
 *
 * WHAT ACTUALLY GETS SPOKEN (§3, the long countdown)
 * --------------------------------------------------
 *   first announced value  in full, whatever it is ("veintisiete segundos")
 *   multiples of ten       in full ("treinta segundos", "veinte segundos")
 *   10..1                  every second, the digit ("diez", "nueve", …)
 *   everything between     a ping — a sound, not a word
 *   0                      the arrival cue ("llegó el sismo")
 *
 * Only values 1..99 have wording. The speak window (`gate.ts`) keeps the
 * engine inside that range.
 */

import { PRIMARY, type LocaleOf } from "../i18n";

/**
 * The committed wording, verbatim from `assets/audio/es-VE/lines.txt` PART 1.
 * Keys are the ETA value ("1".."10", "20", "30") or "arrive".
 *
 * These exact strings are what the prototype rendered with the §5 pipeline;
 * a grammar that paraphrased them would speak wording no one reviewed.
 * `grammar.test.ts` re-parses lines.txt and fails this file if they drift.
 */
export const COMMITTED_ES: Readonly<Record<string, string>> = {
  "30": "treinta segundos",
  "20": "veinte segundos",
  "10": "diez",
  "9": "nueve",
  "8": "ocho",
  "7": "siete",
  "6": "seis",
  "5": "cinco",
  "4": "cuatro",
  "3": "tres",
  "2": "dos",
  "1": "uno",
  arrive: "llegó el sismo",
};

/**
 * English mirror for the `en-US` fallback. Not from lines.txt (the prototype
 * is es-VE only); same structure, plain numerals, arrival cue parallel to
 * "llegó el sismo".
 */
export const COMMITTED_EN: Readonly<Record<string, string>> = {
  "30": "thirty seconds",
  "20": "twenty seconds",
  "10": "ten",
  "9": "nine",
  "8": "eight",
  "7": "seven",
  "6": "six",
  "5": "five",
  "4": "four",
  "3": "three",
  "2": "two",
  "1": "one",
  arrive: "the earthquake arrived",
};

// --- Spanish numerals for the values the long countdown does not commit ---
//
// The committed table only covers 1..10, 20 and 30 — the values a run speaks
// once it is underway. The FIRST announced value can be anything the speak
// window allows (up to 90 s), and it is spoken in full (§3). Rather than
// staying silent for seven seconds and then saying "veinte", the first value
// gets a generated whole-phrase numeral. These are whole strings handed to
// the synthesiser in one utterance — no clip assembly, so §7.1 still holds.

const ES_UNITS = [
  "", "uno", "dos", "tres", "cuatro", "cinco", "seis", "siete", "ocho", "nueve",
];
const ES_TEENS: Record<number, string> = {
  11: "once",
  12: "doce",
  13: "trece",
  14: "catorce",
  15: "quince",
  16: "dieciséis",
  17: "diecisiete",
  18: "dieciocho",
  19: "diecinueve",
};
const ES_TENS: Record<number, string> = {
  20: "veinte",
  30: "treinta",
  40: "cuarenta",
  50: "cincuenta",
  60: "sesenta",
  70: "setenta",
  80: "ochenta",
  90: "noventa",
};

/** Spanish numeral for 1..99 in its form BEFORE A MASCULINE NOUN
 *  ("veintiún segundos", "treinta y un segundos") — the apocopated form the
 *  doc itself calls out in §7.1. Values the committed table covers are not
 *  generated (the caller checks COMMITTED_ES first); this is only reached for
 *  11..19, 21..29 and 31..99. */
function esNumeral(n: number): string {
  if (n < 1 || n > 99) return "";
  if (n < 10) return ES_UNITS[n];
  if (ES_TEENS[n]) return ES_TEENS[n];
  const tens = Math.floor(n / 10) * 10;
  const unit = n % 10;
  if (unit === 0) return ES_TENS[tens];
  if (tens === 20) {
    // 22/23/26 carry their own accents; 21 apocopates before the noun.
    if (n === 22) return "veintidós";
    if (n === 23) return "veintitrés";
    if (n === 26) return "veintiséis";
    return unit === 1 ? "veintiún" : `veinti${ES_UNITS[unit]}`;
  }
  const unitWord = unit === 1 ? "un" : ES_UNITS[unit];
  return `${ES_TENS[tens]} y ${unitWord}`;
}

const EN_UNITS = [
  "", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine",
];
const EN_TEENS: Record<number, string> = {
  11: "eleven",
  12: "twelve",
  13: "thirteen",
  14: "fourteen",
  15: "fifteen",
  16: "sixteen",
  17: "seventeen",
  18: "eighteen",
  19: "nineteen",
};
const EN_TENS: Record<number, string> = {
  20: "twenty",
  30: "thirty",
  40: "forty",
  50: "fifty",
  60: "sixty",
  70: "seventy",
  80: "eighty",
  90: "ninety",
};

function enNumeral(n: number): string {
  if (n < 1 || n > 99) return "";
  if (n < 10) return EN_UNITS[n];
  if (EN_TEENS[n]) return EN_TEENS[n];
  const tens = Math.floor(n / 10) * 10;
  const unit = n % 10;
  if (unit === 0) return EN_TENS[tens];
  return `${EN_TENS[tens]}-${EN_UNITS[unit]}`;
}

/**
 * The whole phrase spoken for `n` seconds remaining. Null outside 1..99 —
 * the speak window keeps the engine inside that range; a null here means
 * "do not speak", never "speak something else".
 */
export function phrase(n: number, locale: LocaleOf): string | null {
  if (!Number.isInteger(n) || n < 1 || n > 99) return null;
  const committed = (locale === PRIMARY ? COMMITTED_ES : COMMITTED_EN)[String(n)];
  if (committed) return committed;
  if (locale === PRIMARY) {
    if (n <= 10) return ES_UNITS[n] ?? null;
    return `${esNumeral(n)} segundos`;
  }
  if (n <= 10) return EN_UNITS[n] ?? null;
  return `${enNumeral(n)} seconds`;
}

/** The arrival cue (§3: eta 0). */
export function arrivalPhrase(locale: LocaleOf): string {
  return (locale === PRIMARY ? COMMITTED_ES : COMMITTED_EN).arrive;
}

/** One tick of the long countdown, decided (§3). `first` marks the first
 *  announced value of a run — spoken in full whatever it is. A fresh run also
 *  re-arms `first` when the ETA climbs (a revision): the new value is spoken
 *  in full again rather than falling back to a bare tick. */
export type TickPlan =
  | { kind: "speak"; text: string }
  | { kind: "ping" }
  | { kind: "arrive"; text: string };

export function planTick(remainingS: number, first: boolean, locale: LocaleOf): TickPlan {
  const n = Math.floor(remainingS);
  if (n <= 0) return { kind: "arrive", text: arrivalPhrase(locale) };
  if (first || n <= 10 || n % 10 === 0) {
    const text = phrase(n, locale);
    if (text) return { kind: "speak", text };
    return { kind: "ping" };
  }
  return { kind: "ping" };
}

/**
 * The announcement a run starts with (§4: the countdown and the announcement
 * start together). The web client has one gate, not GlobalQuake's four sound
 * slots, so the four prototype lines reduce to the two the tiers produce:
 * `soft` (MMI IV) says shaking is expected; `alert` (MMI V+) says what to do.
 * Wording is lines.txt PART 2 — still a proposal pending review (§7.3.1),
 * which is exactly why it lives in one table here.
 */
export function announcement(tier: "soft" | "alert", locale: LocaleOf): string {
  if (locale === PRIMARY) return tier === "alert" ? "aléjate de las ventanas" : "se esperan sacudidas";
  return tier === "alert" ? "move away from the windows" : "shaking expected";
}
