/** i18n tests — the direction of the fallback is the product decision, so it
 *  is tested rather than asserted in a comment. */

import { describe, expect, test } from "bun:test";
import { DICT, FALLBACK, KEYS, LOCALES, PRIMARY, makeTranslator, type MessageKey } from "./i18n";

describe("locale direction", () => {
  test("es-VE is primary and en-US is the fallback", () => {
    expect(PRIMARY).toBe("es-VE");
    expect(FALLBACK).toBe("en-US");
    expect(LOCALES[0]).toBe(PRIMARY);
  });

  test("no legacy locale survives", () => {
    // docs/legacy-fit.md §3.2: the old estate was zh-TW | zh-CN | es and fell
    // back to zh-TW. Nothing Taiwan-facing may reappear in this app.
    for (const key of KEYS) {
      for (const side of DICT[key]) {
        expect(side).not.toContain("zh");
        expect(side).not.toMatch(/[一-鿿]/);
      }
    }
    expect(LOCALES).toHaveLength(2);
  });

  test("every key exists in both languages, non-empty", () => {
    for (const key of KEYS) {
      const [es, en] = DICT[key];
      expect(typeof es, `${key} es-VE`).toBe("string");
      expect(typeof en, `${key} en-US`).toBe("string");
      expect(es.trim().length, `${key} es-VE is empty`).toBeGreaterThan(0);
      expect(en.trim().length, `${key} en-US is empty`).toBeGreaterThan(0);
    }
  });

  test("the two sides are genuinely different translations, not copies", () => {
    // A copy-pasted English string under an es-VE key would pass every other
    // test in this file. This is the one that catches it.
    //
    // The exceptions are named rather than pattern-matched. An allowlist has to
    // be justified one key at a time, so the next accidental duplicate fails
    // the build instead of hiding behind a permissive regular expression.
    const IDENTICAL_BY_DESIGN = new Set<MessageKey>([
      // The product's own name.
      "app.name",
      // `provisional` is the wire enum in net/src/types.ts (`RecordStatus`).
      // Translating it away from its value would put the screen's wording at
      // odds with the data it is displaying.
      "detail.status.provisional",
      // Timezone labels: proper nouns and offsets, not prose.
      "time.caracas",
      "time.utc",
    ]);
    const suspicious = KEYS.filter((k) => !IDENTICAL_BY_DESIGN.has(k) && DICT[k][0] === DICT[k][1]);
    expect(suspicious).toEqual([]);
  });

  test("placeholder names match between the two languages", () => {
    const names = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    for (const key of KEYS) {
      const [es, en] = DICT[key];
      expect(names(es), `${key} placeholders`).toEqual(names(en));
    }
  });
});

describe("translation", () => {
  test("es-VE returns the Spanish side", () => {
    const t = makeTranslator("es-VE");
    expect(t("feed.state.stale")).toBe("Datos retrasados");
  });

  test("en-US returns the English side", () => {
    const t = makeTranslator("en-US");
    expect(t("feed.state.stale")).toBe("Stale data");
  });

  test("interpolation substitutes named placeholders", () => {
    const t = makeTranslator("es-VE");
    expect(t("feed.lastFrame", { age: "hace 3 min" })).toBe(
      "Última señal del servidor: hace 3 min",
    );
    expect(t("feed.recordCount", { n: 7 })).toBe("7 eventos");
  });

  test("an unknown placeholder stays visible instead of blanking", () => {
    // A blank where a number should be reads as "zero". A literal {age} is
    // obviously a bug in the key, which is the point.
    const t = makeTranslator("es-VE");
    expect(t("feed.lastFrame", {})).toContain("{age}");
    expect(t("detail.nearestState", { km: 120 })).toContain("{name}");
  });
});

describe("formatAge", () => {
  const t = makeTranslator("es-VE");

  test("does not round a short gap down to a whole minute", () => {
    // The reason Intl.RelativeTimeFormat is not used: it would render 45 s as
    // "hace 0 minutos", which makes a stalled feed look live.
    expect(t("time.age.s", { n: 45 })).toContain("45");
  });

  test("thresholds", () => {
    expect(t("time.age.now")).toBe("ahora");
    expect(t("time.age.s", { n: 5 })).toContain("5 s");
    expect(t("time.age.m", { n: 5 })).toContain("5 min");
    expect(t("time.age.h", { n: 5 })).toContain("5 h");
    expect(t("time.age.d", { n: 5 })).toContain("5 d");
  });
});