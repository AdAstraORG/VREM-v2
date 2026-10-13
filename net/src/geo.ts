/** Geography — decision O3's classifier, backed by the adopted datasets in
 * ../data/ (provenance in ../data/README.md).
 *
 *   outside            — outside the region bbox; never ingested
 *   venezuela-mainland — epicentre inside an ADM1 polygon (ve-states.json)
 *   venezuela-offshore — in the box, sea side of the coastline (world.json),
 *                        within nearest_fallback_km of a Venezuelan entity
 *   neighbour          — in the box, foreign land (Trinidad, Guyana, Curaçao)
 *                        or open foreign sea
 *
 * v1 honesty: the offshore "near" test uses the nearest municipio point from
 * ve-region.json (~335 points) rather than a true distance-to-polygon — coarse
 * by a few km, cheap, and stated in docs/scoping-normalisation.md. */

import { join } from "node:path";
import type { RegionConfig, ScopeClass } from "./types.ts";

const ROOT = join(import.meta.dir, "..", "..");

interface PolyFeature {
  properties: Record<string, unknown>;
  geometry: { type: string; coordinates: unknown };
}

export interface PlaceAssignment {
  scope_class: ScopeClass;
  state_code: string | null;
  state_name_es: string | null;
  nearest_state_km: number | null;
}

interface NamedPlace {
  state: string;
  lat: number;
  lon: number;
}

export class Geography {
  private states: PolyFeature[] = [];
  private land: PolyFeature[] = [];
  private places: NamedPlace[] = [];
  private codeByName = new Map<string, string>();
  private bbox: RegionConfig["bbox"];
  private fallbackKm: number;

  private constructor(region: RegionConfig) {
    this.bbox = region.bbox;
    this.fallbackKm = region.place_naming.nearest_fallback_km;
  }

  static async load(region: RegionConfig): Promise<Geography> {
    const geo = new Geography(region);
    const states = (await Bun.file(join(ROOT, "data", region.place_naming.adm1_polygons)).json()) as { features: PolyFeature[] };
    const world = (await Bun.file(join(ROOT, "data", region.place_naming.coastline)).json()) as { features: PolyFeature[] };
    const regionTable = (await Bun.file(join(ROOT, "data", region.place_naming.municipios)).json()) as Record<string, Record<string, { lat: number; lon: number }>>;
    geo.states = states.features;
    geo.land = world.features;
    for (const f of geo.states) {
      const name = f.properties["NAME"];
      if (typeof name === "string") {
        const iso = ISO_BY_NAME[normaliseName(name)];
        if (iso) geo.codeByName.set(name, iso);
      }
    }
    for (const [state, municipios] of Object.entries(regionTable)) {
      for (const m of Object.values(municipios)) {
        geo.places.push({ state, lat: m.lat, lon: m.lon });
      }
    }
    console.log(`geography loaded: ${geo.states.length} ADM1 entities, ${geo.places.length} municipios, ${geo.land.length} coastline features`);
    return geo;
  }

  classify(lat: number, lon: number): PlaceAssignment {
    const [west, south, east, north] = this.bbox;
    if (lon < west || lon > east || lat < south || lat > north) {
      return { scope_class: "outside", state_code: null, state_name_es: null, nearest_state_km: null };
    }

    const inState = this.states.find((f) => pointInGeometry(f.geometry, lat, lon));
    if (inState) {
      const name = String(inState.properties["NAME"]);
      return {
        scope_class: "venezuela-mainland",
        state_code: this.codeByName.get(name) ?? null,
        state_name_es: name,
        nearest_state_km: 0,
      };
    }

    const onForeignLand = this.land.some((f) => pointInGeometry(f.geometry, lat, lon));
    const nearest = this.nearestPlace(lat, lon);
    if (!onForeignLand && nearest !== null && nearest.km <= this.fallbackKm) {
      return {
        scope_class: "venezuela-offshore",
        state_code: this.codeByName.get(nearest.state) ?? null,
        state_name_es: nearest.state,
        nearest_state_km: Math.round(nearest.km * 10) / 10,
      };
    }
    return { scope_class: "neighbour", state_code: null, state_name_es: null, nearest_state_km: nearest ? Math.round(nearest.km * 10) / 10 : null };
  }

  private nearestPlace(lat: number, lon: number): { state: string; km: number } | null {
    let best: { state: string; km: number } | null = null;
    for (const p of this.places) {
      const km = greatCircleKm(lat, lon, p.lat, p.lon);
      if (best === null || km < best.km) best = { state: p.state, km };
    }
    return best;
  }
}

/** ISO 3166-2:VE codes, keyed by normalised state name.
 *
 * The ADM1 dataset's numeric `CODE` property (1..25) is that dataset's own
 * internal numbering (stateCode×1000+index in the generator) — NOT the ISO
 * code. The state's NAME is the join key; unknown names yield null rather
 * than a wrong code. */
const ISO_BY_NAME: Record<string, string> = {
  "distrito capital": "VE-A",
  anzoategui: "VE-B",
  apure: "VE-C",
  aragua: "VE-D",
  barinas: "VE-E",
  bolivar: "VE-F",
  carabobo: "VE-G",
  cojedes: "VE-H",
  falcon: "VE-I",
  guarico: "VE-J",
  lara: "VE-K",
  merida: "VE-L",
  miranda: "VE-M",
  monagas: "VE-N",
  "nueva esparta": "VE-O",
  portuguesa: "VE-P",
  sucre: "VE-R",
  tachira: "VE-S",
  trujillo: "VE-T",
  yaracuy: "VE-U",
  zulia: "VE-V",
  "dependencias federales": "VE-W",
  "la guaira": "VE-X",
  "delta amacuro": "VE-Y",
  amazonas: "VE-Z",
};

function normaliseName(name: string): string {
  return name
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .trim()
    .replace(/\s+/g, " ");
}

/** Ray-cast point-in-polygon over Polygon or MultiPolygon rings (lon/lat GeoJSON order). */
export function pointInGeometry(geometry: { type: string; coordinates: unknown }, lat: number, lon: number): boolean {
  if (geometry.type === "Polygon") {
    return pointInRings(geometry.coordinates as number[][][], lat, lon);
  }
  if (geometry.type === "MultiPolygon") {
    for (const poly of geometry.coordinates as number[][][][]) {
      if (pointInRings(poly, lat, lon)) return true;
    }
  }
  return false;
}

function pointInRings(rings: number[][][], lat: number, lon: number): boolean {
  if (!rings.length) return false;
  if (!pointInRing(rings[0], lat, lon)) return false;
  for (let i = 1; i < rings.length; i++) {
    if (pointInRing(rings[i], lat, lon)) return false; // inside a hole
  }
  return true;
}

function pointInRing(ring: number[][], lat: number, lon: number): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    const intersects = yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

/** Great-circle distance in km (spherical law of cosines) — the same form the
 * TREM-Lite physics uses, so the NET and the domain cannot disagree. */
export function greatCircleKm(latA: number, lonA: number, latB: number, lonB: number): number {
  const d2r = Math.PI / 180;
  const la = latA * d2r;
  const lb = latB * d2r;
  const dlon = (lonB - lonA) * d2r;
  return Math.acos(Math.sin(la) * Math.sin(lb) + Math.cos(la) * Math.cos(lb) * Math.cos(dlon)) * 6371.008;
}
