/** Basemap style tests.
 *
 *  The basemap is built from this repository's own geography
 *  (`data/world.json`, `data/ve-states.json`, `data/ve-municipios.json`) rather
 *  than a remote tile provider. That decision removes a whole class of problem
 *  — no API key, no attribution to a third party, no offline degradation ladder
 *  — and introduces one of its own: if the style is wrong the map is blank or
 *  unreadable, and nothing else on the screen complains. These tests are the
 *  guard for that. */

import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  LAYER_IDS,
  LAND_VS_WATER_LIGHTNESS_GAP,
  PALETTE,
  SOURCE_IDS,
  boundsOf,
  buildStyle,
  labelAnchor,
  lightness,
} from "./style";

const DATA = join(fileURLToPath(import.meta.url), "..", "..", "..", "data");

const world = JSON.parse(await Bun.file(join(DATA, "world.json")).text());
const states = JSON.parse(await Bun.file(join(DATA, "ve-states.json")).text());
const municipios = JSON.parse(await Bun.file(join(DATA, "ve-municipios.json")).text());

/** WCAG relative luminance, so "is this light enough to read?" is a number. */
function luminance(hex: string): number {
  const v = hex.replace("#", "");
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(v.slice(i, i + 2), 16) / 255);
  const lin = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

describe("the basemap is built from the repository, not a tile host", () => {
  test("every source is inline GeoJSON from data/", () => {
    const style = buildStyle({ world, states, municipios }) as {
      sources: Record<string, { type: string; data: { features?: unknown[] } }>;
    };
    const sourceIds = Object.keys(style.sources);
    expect(sourceIds.sort()).toEqual(
      [SOURCE_IDS.world, SOURCE_IDS.states, SOURCE_IDS.municipios].sort(),
    );
    for (const [id, s] of Object.entries(style.sources)) {
      expect(s.type, `${id} is not geojson`).toBe("geojson");
      expect(Array.isArray(s.data.features), `${id} carries no features`).toBe(true);
      expect(s.data.features!.length, `${id} is empty`).toBeGreaterThan(0);
      // Nothing in the style may reference a URL: no glyphs, no sprite, no
      // tile host. This is the whole offline argument, as an assertion.
      expect(JSON.stringify(s)).not.toMatch(/https?:\/\//);
    }
  });

  test("the style declares no glyphs or sprite endpoint", () => {
    // MapLibre can only draw text from a glyphs server. The repo's geography
    // carries no labels, so the style must have no symbol layers at all and no
    // glyphs key — otherwise MapLibre tries to fetch one from nowhere and the
    // whole style fails to load, taking the map with it.
    const style = buildStyle({ world, states, municipios }) as {
      glyphs?: unknown;
      sprite?: unknown;
      layers: Array<{ type: string }>;
    };
    expect(style.glyphs).toBeUndefined();
    expect(style.sprite).toBeUndefined();
    expect(style.layers.filter((l) => l.type === "symbol")).toEqual([]);
  });

  test("no layer references a remote URL", () => {
    const style = buildStyle({ world, states, municipios });
    expect(JSON.stringify(style.layers)).not.toMatch(/https?:\/\//);
  });

  test("state labels come from DOM markers instead", () => {
    // The style has no symbol layers, so state names must be drawn another
    // way. `map.ts` uses `labelAnchor`; check it produces one usable anchor per
    // state rather than an off-map point.
    let anchored = 0;
    for (const f of states.features) {
      const a = labelAnchor(f);
      if (!a) continue;
      anchored += 1;
      expect(Number.isFinite(a[0]), f.properties?.NAME).toBe(true);
      expect(Number.isFinite(a[1]), f.properties?.NAME).toBe(true);
      // Inside the region's own bbox, not off in the ocean or the Arctic.
      expect(a[0]).toBeGreaterThan(-74);
      expect(a[0]).toBeLessThan(-59);
      expect(a[1]).toBeGreaterThan(0);
      expect(a[1]).toBeLessThan(13);
    }
    expect(anchored).toBe(states.features.length);
  });
});

describe("the map is legible", () => {
  test("land is visibly lighter than water", () => {
    // The original palette put them ~4/100 apart on the HSL lightness scale and
    // the coastline was unreadable — the map looked empty when the geography
    // was in fact drawn correctly. This is the number that must not regress.
    const gap = (lightness(PALETTE.land) - lightness(PALETTE.water)) * 100;
    expect(
      gap,
      `land/water lightness gap is ${gap.toFixed(1)}/100, too close to read`,
    ).toBeGreaterThanOrEqual(LAND_VS_WATER_LIGHTNESS_GAP);
  });

  test("state and municipality lines are lighter than their own fills", () => {
    expect(lightness(PALETTE.stateLine)).toBeGreaterThan(lightness(PALETTE.stateFill));
    expect(lightness(PALETTE.municipioLine)).toBeGreaterThan(lightness(PALETTE.stateFill));
    expect(lightness(PALETTE.landOutline)).toBeGreaterThan(lightness(PALETTE.land));
  });

  test("the basemap stays dark enough for saturated markers to read on it", () => {
    // Every marker stroke must clear the background it sits on, or the one
    // thing that matters becomes the one thing you cannot see. Measured on the
    // WCAG scale here, because "will a reader see this" is a contrast question.
    for (const hex of [PALETTE.land, PALETTE.stateFill, PALETTE.water]) {
      expect(luminance(hex), `${hex} is too bright to carry a marker`).toBeLessThan(0.06);
    }
  });

  test("the alert marker clears the basemap on contrast", () => {
    // The one marker that must never be missed, against the worst background
    // it can sit on. 3:1 is the non-text minimum; anything less and the marker
    // disappears on a bright screen or in daylight.
    const onLand = (luminance("#ff4b2b") + 0.05) / (luminance(PALETTE.stateFill) + 0.05);
    expect(onLand).toBeGreaterThan(3);
  });

  test("the layer order puts water under land and land under the borders", () => {
    const style = buildStyle({ world, states, municipios }) as {
      layers: Array<{ id: string; type: string }>;
    };
    const order = style.layers.map((l) => l.id);
    expect(order[0]).toBe(LAYER_IDS.water);
    expect(order.indexOf(LAYER_IDS.land)).toBeLessThan(order.indexOf(LAYER_IDS.stateFill));
    expect(order.indexOf(LAYER_IDS.stateFill)).toBeLessThan(order.indexOf(LAYER_IDS.stateLine));
  });
});

describe("geography helpers", () => {
  test("boundsOf finds Venezuela's extent, not the world's", () => {
    const b = boundsOf(states) as [[number, number], [number, number]];
    expect(b).not.toBeNull();
    expect(b[0][0]).toBeGreaterThan(-74); // west
    expect(b[0][0]).toBeLessThan(-73); // west, inside the region
    expect(b[1][1]).toBeGreaterThan(12); // north
    expect(b[1][1]).toBeLessThan(13);
    // The camera is fitted from this, so it must enclose the region rather
    // than a single point.
    expect(b[1][0] - b[0][0]).toBeGreaterThan(10);
    expect(b[1][1] - b[0][1]).toBeGreaterThan(10);
  });

  test("boundsOf on the world file spans the world", () => {
    const b = boundsOf(world) as [[number, number], [number, number]];
    expect(b[0][0]).toBe(-180);
    expect(b[1][0]).toBe(180);
  });

  test("boundsOf rejects nonsense instead of returning a NaN camera", () => {
    // A NaN in the camera throws inside MapLibre and takes the map with it.
    expect(boundsOf(null)).toBeNull();
    expect(boundsOf({})).toBeNull();
    expect(boundsOf({ features: [] })).toBeNull();
    expect(boundsOf({ features: [{ geometry: { type: "Point", coordinates: [1, 2] } }] })).toEqual([
      [1, 2],
      [1, 2],
    ]);
  });

  test("labelAnchor picks the largest ring, not a stray islet", () => {
    // ADM1 polygons include offshore islets whose own centroid would drag a
    // label into the sea. Anguilla and a mainland state both have islets.
    const multi = {
      geometry: {
        type: "MultiPolygon",
        coordinates: [
          [[[0, 0], [0, 1], [1, 1], [1, 0], [0, 0]]],
          [[[50, 50], [50, 50.1], [50.1, 50.1], [50.1, 50], [50, 50]]],
        ],
      },
    };
    const a = labelAnchor(multi) as [number, number];
    expect(a[0]).toBeCloseTo(0.5, 1);
    expect(a[1]).toBeCloseTo(0.5, 1);
  });

  test("labelAnchor returns null rather than throwing on a feature with no geometry", () => {
    expect(labelAnchor({})).toBeNull();
    expect(labelAnchor({ geometry: { type: "Point", coordinates: [1, 2] } })).toBeNull();
  });
});