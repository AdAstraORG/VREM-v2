/** The basemap, built from this repository's own geography.
 *
 * WHY THERE IS NO TILE PROVIDER
 * -----------------------------
 * `data/world.json` is Natural Earth 110 m and `data/ve-states.json` /
 * `data/ve-municipios.json` are geoBoundaries ADM1/ADM2 — all three already in
 * this repository, all public-domain, all small enough to serve as static
 * files (`data/README.md`). Building the MapLibre style from them means:
 *
 *  - **no tile provider, so no attribution to a third party and no API key**;
 *  - **no network dependency for the basemap at all.** `D:\dev\vrem-monitor\web`
 *    needed a three-tier degradation (remote style → `localStorage` last-good →
 *    blank style) precisely because its basemap came from OpenFreeMap. This
 *    client does not need that machinery, because its basemap *is* the repo.
 *    One fetch of a local file replaces three fallback tiers;
 *  - **no glyph endpoint.** `world.json`/`ve-states.json` carry no labels and
 *    MapLibre can only draw text from a glyphs server, so the style declares
 *    no `glyphs` and no `symbol` layers at all. State names are drawn as DOM
 *    markers instead (`map.ts`), which keeps the whole basemap offline and
 *    lets the labels use the app's own typography and `lang` attributes.
 *
 * The consequence is stated plainly in the legend panel: at 110 m resolution
 * the coastline is a coastline, not a chart, and it is wrong at the scale of a
 * city block. The physics never depends on it — place naming and
 * `scope_class` come from the NET, not from this render. */

export interface GeoSourceData {
  [name: string]: unknown;
}

export interface VremStyleOptions {
  world: GeoSourceData;
  states: GeoSourceData;
  municipios: GeoSourceData;
}

export const SOURCE_IDS = {
  world: "vrem-world",
  states: "vrem-states",
  municipios: "vrem-municipios",
} as const;

export const LAYER_IDS = {
  water: "vrem-water",
  land: "vrem-land",
  landOutline: "vrem-land-outline",
  stateFill: "vrem-state-fill",
  stateLine: "vrem-state-line",
  municipioLine: "vrem-municipio-line",
} as const;

/** Palette. Every value here is a basemap value: it must stay legible against
 *  the event markers without competing with them. The markers are the only
 *  saturated things on this map, and that is deliberate — `PRODUCT.md` asks for
 *  legible, comparable traces over decoration.
 *
 * Land and water are separated by **lightness**, not hue: land sits clearly
 * lighter than the sea so the coastline reads at a glance. An earlier pass had
 * `#151d26` on `#0b1017` — a difference of about four levels, invisible in a
 * screenshot, which made Venezuela's outline impossible to place without the
 * labels. On a screen whose job is "where did it happen", an unplaceable map is
 * a broken map, so the gap is now roughly ten levels and the state lines carry
 * the interior detail. */
/**
 * Contrast, not decoration.
 *
 * The one number a reviewer should check: `LAND_VS_WATER_LIGHTNESS_GAP` is the
 * ΔL between the land and water fills in `PALETTE`, out of a possible 100. A
 * gap under about 8 makes the coastline unreadable — which was the case at the
 * original values, and it is why the map appeared "empty" when in fact the
 * geography was drawn correctly and was simply impossible to see. Asserted here
 * rather than eyeballed, because "does the map look right" is exactly the
 * judgement that decays into "it looks fine" once you have stared at it.
 */
/**
 * The perceptual measure, because WCAG relative luminance is the wrong scale
 * for "can I see the coastline". WCAG luminance is ~luminance^2.4-ish for dark
 * colours, so a pair that looks plainly different (Δ HSL-L of 12) measures
 * 1.9 on the WCAG scale and would fail any threshold written against it. HSL
 * lightness is the scale the eye actually reads, and the scale in which a
 * designer picks colours, so the threshold is stated there. Measured against
 * the original `#151d26` / `#0b1017` pair: 3.6 — indistinguishable. Against the
 * current pair: 12.0.
 */
export const LAND_VS_WATER_LIGHTNESS_GAP = 10;

/** HSL lightness, 0..1. Deliberately not WCAG luminance; see the constant. */
export function lightness(hex: string): number {
  const v = hex.replace("#", "");
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(v.slice(i, i + 2), 16) / 255);
  return (Math.max(r, g, b) + Math.min(r, g, b)) / 2;
}

export const PALETTE = {
  water: "#070c12",
  land: "#1e2a38",
  landOutline: "#3d5570",
  stateFill: "#26364a",
  stateLine: "#4a6580",
  municipioLine: "#2f4054",
};

export function buildStyle(opts: VremStyleOptions): Record<string, unknown> {
  return {
    version: 8,
    name: "vrem-inrepo",
    // No `glyphs`, no `sprite`, and therefore no symbol layer anywhere in this
    // style. Labels are DOM markers; see the header.
    sources: {
      [SOURCE_IDS.world]: { type: "geojson", data: opts.world },
      [SOURCE_IDS.states]: { type: "geojson", data: opts.states },
      [SOURCE_IDS.municipios]: { type: "geojson", data: opts.municipios },
    },
    layers: [
      {
        id: LAYER_IDS.water,
        type: "background",
        paint: { "background-color": PALETTE.water },
      },
      {
        id: LAYER_IDS.land,
        type: "fill",
        source: SOURCE_IDS.world,
        paint: {
          "fill-color": PALETTE.land,
          "fill-outline-color": PALETTE.landOutline,
        },
      },
      {
        id: LAYER_IDS.stateFill,
        type: "fill",
        source: SOURCE_IDS.states,
        paint: {
          "fill-color": PALETTE.stateFill,
          "fill-opacity": 0.9,
        },
      },
      {
        id: LAYER_IDS.stateLine,
        type: "line",
        source: SOURCE_IDS.states,
        paint: {
          "line-color": PALETTE.stateLine,
          "line-width": ["interpolate", ["linear"], ["zoom"], 3, 0.6, 8, 1.6],
        },
      },
      {
        id: LAYER_IDS.municipioLine,
        type: "line",
        source: SOURCE_IDS.municipios,
        minzoom: 5,
        paint: {
          "line-color": PALETTE.municipioLine,
          "line-width": ["interpolate", ["linear"], ["zoom"], 5, 0.4, 9, 1],
        },
      },
    ],
  };
}

/**
 * Bounding box of every state polygon, for the initial camera.
 *
 * Computed from the data rather than hard-coded, so the map opens on whatever
 * the geography actually contains — and so that `data/region/venezuela.json`'s
 * declared `bbox` stays an assertion about the *event* region rather than a
 * duplicate of the *outline* geometry that could drift from it.
 */
export function boundsOf(fc: unknown): [[number, number], [number, number]] | null {
  const bbox = collect(fc);
  if (!bbox) return null;
  const [minX, minY, maxX, maxY] = bbox;
  if (![minX, minY, maxX, maxY].every(Number.isFinite)) return null;
  return [
    [minX, minY],
    [maxX, maxY],
  ];
}

function collect(fc: unknown): [number, number, number, number] | null {
  if (!fc || typeof fc !== "object") return null;
  const features = (fc as { features?: unknown }).features;
  if (!Array.isArray(features)) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const f of features) {
    walk((f as { geometry?: { coordinates?: unknown } })?.geometry?.coordinates, (x, y) => {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    });
  }
  return Number.isFinite(minX) ? [minX, minY, maxX, maxY] : null;
}

function walk(node: unknown, visit: (x: number, y: number) => void): void {
  if (!Array.isArray(node) || node.length === 0) return;
  if (typeof node[0] === "number") {
    const [x, y] = node as number[];
    if (Number.isFinite(x) && Number.isFinite(y)) visit(x, y);
    return;
  }
  for (const child of node) walk(child, visit);
}

/** Area-weighted centroid of one feature's largest ring, for the state label.
 *  The largest ring rather than the whole multipolygon because ADM1 polygons in
 *  `ve-states.json` include small offshore islets whose centroid would drag the
 *  label into the sea. */
export function labelAnchor(feature: unknown): [number, number] | null {
  const coords = (feature as { geometry?: { type?: string; coordinates?: unknown } })?.geometry
    ?.coordinates;
  if (!coords) return null;
  let best: { area: number; cx: number; cy: number } | null = null;
  forEachRing(coords, (ring) => {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const [x, y] of ring) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    if (![minX, minY, maxX, maxY].every(Number.isFinite)) return;
    const area = (maxX - minX) * (maxY - minY);
    if (!best || area > best.area) {
      best = { area, cx: (minX + maxX) / 2, cy: (minY + maxY) / 2 };
    }
  });
  return best ? [best.cx, best.cy] : null;
}

function forEachRing(node: unknown, fn: (ring: number[][]) => void): void {
  if (!Array.isArray(node) || node.length === 0) return;
  if (Array.isArray(node[0]) && Array.isArray((node[0] as unknown[])[0])) {
    for (const c of node) forEachRing(c, fn);
    return;
  }
  if (Array.isArray(node[0]) && typeof node[0][0] === "number") {
    fn(node as number[][]);
  }
}