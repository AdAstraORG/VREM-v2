/** Tests for the countdown grammar (docs/audio-alerting.md §3, §7.1).
 *
 *  The load-bearing one is the LINES.TXT PARITY block at the bottom: the
 *  committed wording in `assets/audio/es-VE/lines.txt` is what the rendered
 *  prototype speaks, and COMMITTED_ES must repeat it character for character.
 *  A paraphrase here would put unreviewed wording on a safety surface.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "bun:test";

import {
  COMMITTED_ES,
  countdownAnnouncement,
  countdownArrival,
  countdownPhrase,
  countdownPlan,
} from "../src/vrem/countdownText";

const ES = "es-VE" as const;
const EN = "en-US" as const;

describe("countdownText — committed es-VE wording (lines.txt PART 1)", () => {
  it("speaks the tens with the noun", () => {
    expect(countdownPhrase(30, ES)).toBe("treinta segundos");
    expect(countdownPhrase(20, ES)).toBe("veinte segundos");
  });

  it("speaks the final ten as bare digits", () => {
    const digits = [10, 9, 8, 7, 6, 5, 4, 3, 2, 1];
    expect(digits.map((n) => countdownPhrase(n, ES))).toEqual([
      "diez", "nueve", "ocho", "siete", "seis",
      "cinco", "cuatro", "tres", "dos", "uno",
    ]);
  });

  it("has the arrival cue", () => {
    expect(countdownArrival(ES)).toBe("llegó el sismo");
  });

  it("generates whole phrases for the first-value range the table omits", () => {
    // §7.1: whole phrases, never assembled. The apocopated forms are the
    // ones the doc itself calls out.
    expect(countdownPhrase(27, ES)).toBe("veintisiete segundos");
    expect(countdownPhrase(21, ES)).toBe("veintiún segundos");
    expect(countdownPhrase(22, ES)).toBe("veintidós segundos");
    expect(countdownPhrase(23, ES)).toBe("veintitrés segundos");
    expect(countdownPhrase(26, ES)).toBe("veintiséis segundos");
    expect(countdownPhrase(16, ES)).toBe("dieciséis segundos");
    expect(countdownPhrase(45, ES)).toBe("cuarenta y cinco segundos");
    expect(countdownPhrase(31, ES)).toBe("treinta y un segundos");
    expect(countdownPhrase(60, ES)).toBe("sesenta segundos");
    expect(countdownPhrase(90, ES)).toBe("noventa segundos");
  });

  it("refuses values outside 1..99 instead of guessing", () => {
    expect(countdownPhrase(0, ES)).toBe(null);
    expect(countdownPhrase(100, ES)).toBe(null);
    expect(countdownPhrase(27.5, ES)).toBe(null);
    expect(countdownPhrase(-3, EN)).toBe(null);
  });

  it("repeats every committed entry exactly (the whole table)", () => {
    for (const [key, expected] of Object.entries(COMMITTED_ES)) {
      if (key === "arrive") continue;
      expect(countdownPhrase(Number(key), ES)).toBe(expected);
    }
  });
});

describe("countdownText — en-US fallback", () => {
  it("mirrors the committed structure in English", () => {
    expect(countdownPhrase(30, EN)).toBe("thirty seconds");
    expect(countdownPhrase(10, EN)).toBe("ten");
    expect(countdownPhrase(9, EN)).toBe("nine");
    expect(countdownPhrase(1, EN)).toBe("one");
    expect(countdownArrival(EN)).toBe("the earthquake arrived");
  });

  it("generates the first-value range", () => {
    expect(countdownPhrase(27, EN)).toBe("twenty-seven seconds");
    expect(countdownPhrase(45, EN)).toBe("forty-five seconds");
    expect(countdownPhrase(90, EN)).toBe("ninety seconds");
  });
});

describe("countdownText — the long-countdown plan (§3)", () => {
  it("speaks the first announced value in full, whatever it is", () => {
    expect(countdownPlan(27, true, ES)).toEqual({ kind: "speak", text: "veintisiete segundos" });
    expect(countdownPlan(45, true, ES)).toEqual({ kind: "speak", text: "cuarenta y cinco segundos" });
    expect(countdownPlan(30, true, ES)).toEqual({ kind: "speak", text: "treinta segundos" });
  });

  it("ticks the seconds between the multiples of ten", () => {
    for (const n of [29, 28, 27, 26, 25, 24, 23, 22, 21, 19, 15, 11]) {
      expect(countdownPlan(n, false, ES)).toEqual({ kind: "tick" });
    }
  });

  it("speaks the multiples of ten in full", () => {
    expect(countdownPlan(30, false, ES)).toEqual({ kind: "speak", text: "treinta segundos" });
    expect(countdownPlan(20, false, ES)).toEqual({ kind: "speak", text: "veinte segundos" });
  });

  it("speaks every second of the final ten", () => {
    for (let n = 10; n >= 1; n -= 1) {
      expect(countdownPlan(n, false, ES).kind).toBe("speak");
    }
    expect(countdownPlan(9, false, ES)).toEqual({ kind: "speak", text: "nueve" });
  });

  it("arrives at zero, once", () => {
    expect(countdownPlan(0, false, ES)).toEqual({ kind: "arrive", text: "llegó el sismo" });
    expect(countdownPlan(-2, true, EN)).toEqual({ kind: "arrive", text: "the earthquake arrived" });
  });
});

describe("countdownText — the announcements (lines.txt PART 2)", () => {
  it("pairs the tier with the prototype line", () => {
    expect(countdownAnnouncement("soft", ES)).toBe("se esperan sacudidas");
    expect(countdownAnnouncement("alert", ES)).toBe("aléjate de las ventanas");
  });

  it("has an English parallel", () => {
    expect(countdownAnnouncement("soft", EN)).toBe("shaking expected");
    expect(countdownAnnouncement("alert", EN)).toBe("move away from the windows");
  });
});

describe("countdownText — parity with assets/audio/es-VE/lines.txt", () => {
  const linesPath = join(import.meta.dir, "..", "..", "..", "..", "..", "assets", "audio", "es-VE", "lines.txt");
  const text = readFileSync(linesPath, "utf8");

  /** Parse PART 1 of lines.txt: `value = phrase` rows above the PART 2 marker. */
  function committed(): Map<string, string> {
    const map = new Map<string, string>();
    for (const line of text.split(/\r?\n/)) {
      if (line.includes("PART 2")) break;
      const row = line.match(/^\s*(\d+|arrive)\s*=\s*(.+?)\s*$/);
      if (row) map.set(row[1], row[2]);
    }
    return map;
  }

  it("the engine repeats the committed wording character for character", () => {
    const table = committed();
    expect(table.size).toBeGreaterThanOrEqual(13); // 12 values + arrive
    for (const [key, expected] of table) {
      if (key === "arrive") {
        expect(countdownArrival(ES)).toBe(expected);
      } else {
        expect(countdownPhrase(Number(key), ES)).toBe(expected);
      }
    }
  });

  it("PART 2's countdown-adjacent lines stay in the announcement table", () => {
    expect(text).toContain("felt        = se esperan sacudidas");
    expect(text).toContain("felt_strong = aléjate de las ventanas");
  });
});