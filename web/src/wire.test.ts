/** Wiring tests — the failure mode that has no unit test and no stack trace:
 *  a renamed element id or a mistyped dictionary key, which makes the whole
 *  client throw on boot and leaves a blank page. Both are checked here against
 *  the real `index.html` and the real `app.css`. */

import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DICT, KEYS } from "./i18n";
import { CLASS_ORDER, CLASS_STYLE } from "./intensity";

const WEB = join(fileURLToPath(import.meta.url), "..", "..");
const SRC = await Bun.file(join(WEB, "src", "main.ts")).text();
const HTML = await Bun.file(join(WEB, "public", "index.html")).text();
const CSS = await Bun.file(join(WEB, "public", "app.css")).text();

describe("element ids", () => {
  const referenced = new Set(
    [...SRC.matchAll(/\$\<?[A-Za-z]*>?\(["']([\w-]+)["']\)/g)].map((m) => m[1]),
  );
  const declared = new Set([...HTML.matchAll(/\bid=["']([\w-]+)["']/g)].map((m) => m[1]));

  test("every id main.ts reaches for exists in the HTML", () => {
    const missing = [...referenced].filter((id) => !declared.has(id));
    expect(missing).toEqual([]);
  });

  test("the check actually found the ids", () => {
    // A regex that silently matched nothing would make the test above vacuous.
    expect(referenced.size).toBeGreaterThan(20);
  });
});

describe("dictionary keys", () => {
  test("every literal t() key exists", () => {
    const literal = new Set([...SRC.matchAll(/\bt\(\s*["']([\w.]+)["']/g)].map((m) => m[1]));
    expect(literal.size).toBeGreaterThan(10);
    expect([...literal].filter((k) => !(k in DICT))).toEqual([]);
  });

  test("every template-literal key prefix matches at least one entry", () => {
    const prefixes = new Set([...SRC.matchAll(/\bt\(\s*`([\w.]+)\$\{/g)].map((m) => m[1]));
    expect(prefixes.size).toBeGreaterThan(0);
    for (const prefix of prefixes) {
      expect(
        KEYS.some((k) => k.startsWith(prefix)),
        `no entry matches "${prefix}…"`,
      ).toBe(true);
    }
  });

  test("the four health states and the four record statuses are all addressable", () => {
    // The dynamic keys above are only safe if each interpolates to a real
    // entry for every value the code can pass in.
    for (const s of ["connecting", "live", "stale", "offline"]) {
      expect(`feed.state.${s}` in DICT).toBe(true);
      expect(`sources.state.${s}` in DICT).toBe(true);
    }
    for (const s of ["provisional", "confirmed", "revised", "cancelled"]) {
      expect(`detail.status.${s}` in DICT).toBe(true);
    }
    for (const r of ["anchor", "confirm", "verify", "placeholder"]) {
      expect(`sources.role.${r}` in DICT).toBe(true);
      expect(`sources.roleNote.${r}` in DICT).toBe(true);
    }
  });
});

describe("CSS has the rules the TS assumes", () => {
  test("every intensity shape is drawn somewhere in the stylesheet", () => {
    // map.ts and main.ts both set data-shape and rely on CSS to honour it. A
    // shape with no rule renders as an invisible box.
    const shapes = new Set([...CSS.matchAll(/data-shape="(\w+)"/g)].map((m) => m[1]));
    for (const c of CLASS_ORDER) {
      expect(shapes.has(CLASS_STYLE[c].shape), `no CSS rule for shape "${CLASS_STYLE[c].shape}"`).toBe(true);
    }
  });

  test("every feed state has a badge style", () => {
    for (const s of ["connecting", "live", "stale", "offline"]) {
      expect(CSS).toContain(`.feed-badge--${s}`);
    }
  });

  test("each feed state changes more than a hue", () => {
    // `PRODUCT.md` forbids colour-only signalling. Each non-live badge must
    // differ from `live` in background as well as colour.
    const badge = (s: string) => {
      const block = CSS.match(new RegExp(`\\.feed-badge--${s}\\s*\\{[^}]*\\}`))?.[0] ?? "";
      return { color: /color:\s*(#[0-9a-f]{3,8}|\w+)/i.exec(block)?.[1], bg: /background:\s*([^;]+)/i.exec(block)?.[1] };
    };
    const live = badge("live");
    for (const s of ["stale", "offline", "connecting"]) {
      expect(badge(s).bg, `${s} has no background`).toBeDefined();
      expect(`${badge(s).bg}`, `${s} looks identical to live`).not.toBe(`${live.bg}`);
    }
  });

  test("the non-live dimming is not silently overridden", () => {
    // MapLibre writes an inline `opacity` on every marker for terrain
    // occlusion, and an inline value outranks any stylesheet rule — so the
    // staleness dimming has to win explicitly or it does nothing at all while
    // the badge says the feed is stale. Observed failing exactly that way.
    const dim = CSS.match(/body:not\(\[data-feed="live"\]\)\s*\.map\s*\.ev\s*\{[^}]*\}/)?.[0] ?? "";
    expect(dim).not.toBe("");
    expect(dim).toContain("opacity:");
    expect(dim).toMatch(/opacity:[^;]*!important/);
  });

  test("a stale feed dims the map and not the status bar", () => {
    // The bar must stay fully legible; it is the thing telling you the data
    // is old, and dimming it would defeat its purpose.
    expect(CSS).not.toMatch(/body:not\(\[data-feed="live"\]\)\s*\.topbar\s*\{[^}]*opacity/);
  });

  test("prefers-reduced-motion is honoured", () => {
    expect(CSS).toContain("prefers-reduced-motion: reduce");
  });
});