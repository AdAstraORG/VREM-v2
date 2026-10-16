/**
 * The Venezuela geometry layer — the country, drawn from the repository's own
 * data files, the exact files `net/src/geo.ts` classifies epicentres with.
 * One source of truth: the polygons a user sees ARE the polygons the NET
 * scopes with (data/README.md holds the provenance; nothing is duplicated
 * into the bundle).
 *
 * THE FILES, IN PAINT ORDER (first = bottom):
 *
 *   world.json            land/coastline polygons — the base shape, in the
 *                         theme's own dark, over the global raster basemap;
 *   ve-states.json        the 25 ADM1 polygons, filled, with their borders —
 *                         the states the report list names;
 *   ve-municipios.json    335 ADM2 polygons as thin border LINES only (a
 *                         fill at this density would be mud);
 *   venezuela-faults.json the fault traces, a distinct warm line — the
 *                         reason the country shakes, worth seeing.
 *
 * They are fetched same-origin from `/data/<file>` — the dev server and the
 * production reverse proxy mount the repo's `data/` directory there. A file
 * that fails (a desktop shell with no /data mount, say) degrades alone: the
 * rest of the layer draws, the failure is logged, and nothing throws — the
 * basemap tiles carry the picture until the polygons arrive.
 *
 * This module subscribes to `MapLoad` FIRST among the features (see
 * `features/index.ts`), so its layers sit at the bottom of the stack and
 * every data layer — felt circles, report markers, EEW rings — paints above
 * the geography.
 */

import type { LayerSpecification } from "maplibre-gl";

import { COLOR } from "@/lib/constants";
import { events } from "@/lib/events";
import { http } from "@/lib/http";
import { createLogger } from "@/lib/logger";
import { variable } from "@/lib/variable";

const log = createLogger("venezuela");

/** The files and their source ids, in the paint order the layers are added.
 *  Exported for the test that pins the order against the files. */
export const VENEZUELA_LAYERS = [
  { file: "world.json", source: "vrem-world" },
  { file: "ve-states.json", source: "vrem-states" },
  { file: "ve-municipios.json", source: "vrem-municipios" },
  { file: "venezuela-faults.json", source: "vrem-faults" },
] as const;

/** The map's layers, per source. Fill for the polygons, line for the
 *  boundaries and the faults. */
function layersFor(source: string): LayerSpecification[] {
  switch (source) {
    case "vrem-world":
      return [
        { id: "vrem-world-fill", type: "fill", source, paint: { "fill-color": COLOR.MAP.VE_LAND, "fill-opacity": 1 } },
      ];
    case "vrem-states":
      return [
        { id: "vrem-states-fill", type: "fill", source, paint: { "fill-color": COLOR.MAP.VE_STATE_FILL, "fill-opacity": 1 } },
        { id: "vrem-states-outline", type: "line", source, paint: { "line-color": COLOR.MAP.VE_STATE_OUTLINE, "line-width": 0.9 } },
      ];
    case "vrem-municipios":
      return [
        { id: "vrem-municipios-outline", type: "line", source, paint: { "line-color": COLOR.MAP.VE_MUNICIPIO_OUTLINE, "line-width": 0.4, "line-opacity": 0.8 } },
      ];
    case "vrem-faults":
      return [
        { id: "vrem-faults-line", type: "line", source, paint: { "line-color": COLOR.MAP.VE_FAULT, "line-width": 1.3, "line-opacity": 0.65 } },
      ];
    default:
      return [];
  }
}

let initialized = false;

export function initVenezuelaMap(): void {
  if (initialized) return;
  initialized = true;

  events.on("MapLoad", () => {
    const map = variable.map;
    if (!map) return;
    void (async () => {
      for (const { file, source } of VENEZUELA_LAYERS) {
        const geo = await http.json<GeoJSON.FeatureCollection>(`/data/${file}`, { timeout: 10_000, store: false });
        if (!geo?.features?.length) {
          log.warn(`geometría ${file} no disponible: el mapa se dibuja sin ella (tiles siguen de fondo)`);
          continue;
        }
        if (map.getSource(source)) continue;
        map.addSource(source, { type: "geojson", data: geo });
        for (const layer of layersFor(source)) map.addLayer(layer);
        log.info(`${file}: ${geo.features.length} elementos en el mapa`);
      }
    })();
  });
}
