/** The countdown grammar — what the voice says for each second that remains.
 *
 * PORTED from this repository's first spoken-countdown lane (`git show
 * 2299fc9:web/src/audio/grammar.ts`), which was itself the grammar
 * docs/audio-alerting.md §3 and §7.1 prescribe, tested there against the
 * committed wording in `assets/audio/es-VE/lines.txt` — and tested here the
 * same way, so the wording this engine speaks and the wording the prototype
 * rendered cannot drift apart.
 *
 * WHY WHOLE PHRASES AND NOT CLIP ASSEMBLY (§7.1)
 * ----------------------------------------------
 * The Chinese plugin gets away with 12 clips because 三十秒 splits into three
 * independent syllables. Spanish does not decompose that way — "treinta
 * segundos" is one phrase, "veinticinco segundos" is one word, and "veintiún"
 * changes form before a noun. The wording is stored and spoken as WHOLE
 * PHRASES per value, never assembled from parts.
 *
 * WHAT ACTUALLY GETS SPOKEN (§3, the long countdown)
 * --------------------------------------------------
 *   first announced value  in full, whatever it is ("veintisiete segundos")
 *   multiples of ten       in full ("treinta segundos", "veinte segundos")
 *   10..1                  every second, the digit ("diez", "nueve", …)
 *   everything between     silence here — see the note on the tick below
 *   0                      the arrival cue ("llegó el sismo")
 *
 * THE TICK (the one deliberate difference from §3)
 * ------------------------------------------------
 * Upstream's between-the-tens tick was a synthesised sound. This fork's sound
 * system plays committed clips through the Rust audio engine (desktop) or
 * webAudio (web), and there is no clip for a tick and no sanctioned way to
 * synthesise one through that path. Inventing a side channel would bypass the
 * audio system this feature is required to extend, so the tick is silence: the
 * words are the warning. §3's schedule is otherwise kept exactly.
 *
 * Only values 1..99 have wording. The speak window (countdown.ts) keeps the
 * engine inside that range.
 */

/** The language a countdown speaks. `es-VE` is the app's people; `en-US` is
 *  the documented fallback (docs/audio-alerting.md §0). */
export type CountdownLang = "es-VE" | "en-US";

export const COUNTDOWN_PRIMARY: CountdownLang = "es-VE";

/**
 * The committed wording, verbatim from `assets/audio/es-VE/lines.txt` PART 1.
 * Keys are the ETA value ("1".."10", "20", "30") or "arrive".
 *
 * These exact strings are what the prototype rendered with the §5 pipeline;
 * a grammar that paraphrased them would speak wording no one reviewed.
 * `countdownText.test.ts` re-parses lines.txt and fails this file if they
 * drift.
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
 * English mirror for the fallback. Not from lines.txt (the prototype is es-VE
 * only); same structure, plain numerals, arrival cue parallel to "llegó el
 * sismo".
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

// --- numerals for the values the committed table does not cover -----------
//
// The FIRST announced value can be anything the speak window allows (up to
// 90 s), and it is spoken in full (§3). Rather than staying silent for seven
// seconds and then saying "veinte", the first value gets a generated
// whole-phrase numeral — still one string in one utterance, so §7.1 holds.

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
 *  doc itself calls out in §7.1. Only reached for values outside
 *  `COMMITTED_ES` (11..19, 21..29, 31..99). */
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
export function countdownPhrase(n: number, lang: CountdownLang): string | null {
  if (!Number.isInteger(n) || n < 1 || n > 99) return null;
  const committed = (lang === COUNTDOWN_PRIMARY ? COMMITTED_ES : COMMITTED_EN)[String(n)];
  if (committed) return committed;
  if (lang === COUNTDOWN_PRIMARY) {
    if (n <= 10) return ES_UNITS[n] ?? null;
    return `${esNumeral(n)} segundos`;
  }
  if (n <= 10) return EN_UNITS[n] ?? null;
  return `${enNumeral(n)} seconds`;
}

/** The arrival cue (§3: eta 0). */
export function countdownArrival(lang: CountdownLang): string {
  return (lang === COUNTDOWN_PRIMARY ? COMMITTED_ES : COMMITTED_EN).arrive;
}

/** One tick of the long countdown, decided (§3). `first` marks the first
 *  announced value of a run — spoken in full whatever it is. A fresh run also
 *  re-arms `first` when the ETA climbs (a revision): the new value is spoken
 *  in full again rather than falling back to silence. */
export type TickPlan =
  | { kind: "speak"; text: string }
  | { kind: "tick" }
  | { kind: "arrive"; text: string };

export function countdownPlan(remainingS: number, first: boolean, lang: CountdownLang): TickPlan {
  const n = Math.floor(remainingS);
  if (n <= 0) return { kind: "arrive", text: countdownArrival(lang) };
  if (first || n <= 10 || n % 10 === 0) {
    const text = countdownPhrase(n, lang);
    if (text) return { kind: "speak", text };
    return { kind: "tick" };
  }
  return { kind: "tick" };
}

/**
 * The announcement a run starts with (§4: the countdown and the announcement
 * start together). The four prototype lines reduce to the two the tiers
 * produce: `soft` (MMI IV) says shaking is expected; `alert` (MMI V+) says
 * what to do. Wording is lines.txt PART 2 — still a proposal pending review
 * (docs/audio-alerting.md §7.3.1), which is exactly why it lives in one
 * table here.
 */
export function countdownAnnouncement(tier: "soft" | "alert", lang: CountdownLang): string {
  if (lang === COUNTDOWN_PRIMARY) {
    return tier === "alert" ? "aléjate de las ventanas" : "se esperan sacudidas";
  }
  return tier === "alert" ? "move away from the windows" : "shaking expected";
}