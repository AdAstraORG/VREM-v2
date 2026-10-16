/** i18n layer tests — the sweep's regression gate.
 *
 * The layer's whole contract, measured:
 *   1. PARITY — every key carries BOTH halves: non-empty es-VE and the
 *      retained zh-TW original. An entry missing a half fails here, not on a
 *      volunteer's screen.
 *   2. NO LEAK — the app speaks es-VE: t() of every key contains no CJK. A
 *      Chinese glyph reaching a default surface through the layer is the
 *      exact failure the sweep exists to prevent, so it is asserted for all
 *      keys at once.
 *   3. FAIL LOUD — an empty or missing es slot yields the KEY, never the
 *      zh-TW half. zh-TW is data, not a fallback.
 *   4. INTERPOLATION — {name} substitutes, an unknown placeholder stays
 *      visible, and a missing vars object leaves the template intact. */

import { describe, expect, test } from "bun:test";

import { DICT, KEYS, makeTranslator, t, type Entry, type MessageKey } from "../src/vrem/i18n";

const CJK = /[\u3400-\u4dbf\u4e00-\u9fff\u3040-\u309f\u30a0-\u30ff]/;

describe("i18n dictionary parity", () => {
  test("every key carries a non-empty es-VE value and the retained zh-TW value", () => {
    const missing: string[] = [];
    for (const key of KEYS) {
      const [es, zh] = DICT[key] as Entry;
      if (!es?.trim()) missing.push(`${key}: empty es-VE`);
      if (!zh?.trim()) missing.push(`${key}: empty zh-TW (the retained original must stay)`);
    }
    expect(missing).toEqual([]);
  });

  test("keys are dotted, lowercase, namespaced by surface", () => {
    const bad = KEYS.filter((k) => !/^[a-z][a-z0-9]*(\.[a-z0-9]+)+$/.test(k));
    expect(bad).toEqual([]);
  });

  test("the retained zh-TW originals are recoverable under their own keys", () => {
    // Spot-checks pin the retention rule: the same key carries upstream's
    // wording, so the fork loses nothing.
    expect((DICT["ui.settings.tab.general"] as Entry)[1]).toBe("一般");
    expect((DICT["ui.eew.idle"] as Entry)[1]).toBe("暫無生效中的地震預警");
    expect((DICT["state.connection.lost"] as Entry)[1]).toBe("連線中斷，重連中");
  });
});

describe("the app speaks es-VE", () => {
  test("t() of EVERY key is CJK-free — no Chinese can reach a default surface through the layer", () => {
    const leaking = KEYS.filter((key) => CJK.test(t(key)));
    expect(leaking).toEqual([]);
  });

  test("intensity wording rides the roman-numeral table, not authored copy", () => {
    // The spec's zero-new-intensity-strings rule: the layer's templates take
    // {roman} from the shared table; none of them hardcode a band.
    const withRoman = KEYS.map((k) => (DICT[k] as Entry)[0]).filter((s) => s.includes("{roman}"));
    expect(withRoman.length).toBeGreaterThan(0);
    expect(t("ui.eew.max.intensity")).toBe("Intensidad máxima estimada");
  });
});

describe("interpolation", () => {
  test("substitutes {name} placeholders", () => {
    expect(t("ui.picker.count", { n: 3 })).toBe("3 estaciones");
    expect(t("ui.timebar.update.ready", { version: "26.2" })).toBe("Nueva versión 26.2 descargada · toca para reiniciar");
  });

  test("an unknown placeholder stays visible rather than blanking", () => {
    expect(t("ui.picker.count", {})).toContain("{n}");
    expect(t("ui.picker.count")).toContain("{n}");
  });
});

describe("fail loud", () => {
  test("an empty es slot yields the key, never the retained zh-TW", () => {
    const broken = makeTranslator({ "broken.key": ["", "中文"] });
    expect(broken("broken.key" as MessageKey)).toBe("broken.key");
  });

  test("a missing key yields the key itself", () => {
    const empty = makeTranslator({});
    expect(empty("no.such.key" as MessageKey)).toBe("no.such.key");
  });
});
