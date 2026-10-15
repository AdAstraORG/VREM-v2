/** The map surface: repo geography underneath, VREM-NET records on top.
 *
 * MARKERS ARE DOM, NOT GL
 * ------------------------
 * Every event marker is an HTML element, not a `circle` layer. Three of the
 * product's requirements cannot be met with circles:
 *
 *  1. `PRODUCT.md` requires colour to be paired with text or shape. A circle
 *     layer has one shape; here each intensity class has a distinct outline
 *     (`app.css` masks) plus a glyph plus a text label.
 *  2. Records must be individually focusable and activatable by keyboard — an
 *     earthquake list is read by screen readers and by people who cannot aim.
 *  3. State labels must be drawn without a glyphs endpoint, which rules out
 *     `symbol` layers entirely (see `style.ts`).
 *
 * The cost is one DOM node per visible record. The NET snapshots 50 and the
 * client caps at `MAX_RECORDS`, so that is a bounded, cheap cost — and it buys
 * accessible, inspectable, correctly-labelled markers.
 *
 * THE SCALE BAR AND THE GRATICULE ARE NOT DECORATION
 * --------------------------------------------------
 * The anti-reference is a visualisation that hides scale, units and connection
 * state. So the map carries a metric `ScaleControl` at all times, and the
 * distance from the viewer's point to the selected epicentre is drawn **as a
 * measured line** with its kilometre value on it, rather than implied by
 * proximity. */

// Named imports only: `maplibre-gl.mjs` has no default export (verified
// against its export statement in dist), and a default import fails at bundle
// time with a message that points at the wrong file.
import {
  AttributionControl,
  Map as MapLibreMap,
  Marker,
  NavigationControl,
  ScaleControl,
  type GeoJSONSource,
} from "maplibre-gl";
import type { FrontsGeo } from "./fronts";
import { CLASS_STYLE, markerSize, type IntensityClass } from "./intensity";
import type { AlertRecord, DatumFreshness, NodeHealthView, Point, Translator } from "./types";
import { HISTORY_AFTER_S } from "./model";
import { boundsOf, buildStyle, labelAnchor } from "./style";

export interface GeoCollection {
  features?: Array<{ type?: string; properties?: Record<string, unknown>; geometry?: unknown }>;
}

/** What one `render()` needs. Passed in whole rather than reaching for module
 *  state, so the map can be redrawn after a locale change without the caller
 *  having to reconstruct anything. */
export interface RenderContext {
  records: AlertRecord[];
  selectedId: string | null;
  viewerPoint: Point | null;
  now: number;
  /** `null` means "do not draw this record at all". */
  markerClass: (record: AlertRecord, mmi: number, now: number) => IntensityClass | null;
  markerMmi: (record: AlertRecord) => number | null;
}

export interface MapViewOptions {
  container: HTMLElement;
  world: GeoCollection;
  states: GeoCollection;
  municipios: GeoCollection;
  t: Translator;
  locale: string;
  /** Fired when the user clicks the map while pick mode is on. */
  onPickPoint?: (point: Point) => void;
  onSelect?: (recordId: string) => void;
  onMarkerContext?: (recordId: string | null) => void;
  /** Fired once the style is live and the camera is settled. */
  onReady?: (map: MapLibreMap) => void;
}

const DISTANCE_SOURCE = "vrem-distance";
const DISTANCE_LAYER = "vrem-distance-line";
const FRONTS_SOURCE = "vrem-fronts";

export class MapView {
  readonly map: MapLibreMap;
  private markers = new Map<string, Marker>();
  private elFor = new Map<string, HTMLElement>();
  private labels: Marker[] = [];
  private viewerMarker: Marker | null = null;
  private viewerEl: HTMLElement | null = null;
  private pickMarker: Marker | null = null;
  private nodeMarkers = new Map<string, Marker>();
  private nodeEls = new Map<string, HTMLElement>();
  private distanceMarker: Marker | null = null;
  private distanceLayerAdded = false;
  private frontsAdded = false;
  private picking = false;
  private selectedId: string | null = null;
  private opts: MapViewOptions;
  private initialised = false;
  private lastCtx: RenderContext | null = null;

  constructor(opts: MapViewOptions) {
    this.opts = opts;
    // The initial camera is derived from the states' own extent, not from a
    // hard-coded box, so the map always opens on the geography it was given.
    const bounds = boundsOf(opts.states) ?? [
      [-73.4, 0.6],
      [-59.8, 12.2],
    ];
    this.map = new MapLibreMap({
      container: opts.container,
      // Built lazily in `boot()` once the geography has loaded; a placeholder
      // keeps the constructor cheap and testable.
      style: { version: 8, sources: {}, layers: [] },
      ...(bounds
        ? { // `padding` is asymmetric on purpose: the bottom of the viewport is covered by
      // the control strip, and a centred fit would put the region's southern
      // edge (where most of the seismic activity is) behind it.
      bounds,
      fitBoundsOptions: { padding: { top: 24, bottom: 72, left: 24, right: 24 }, maxZoom: 7 }, }
        : { center: [-66.9, 7.4] as [number, number], zoom: 5 }),
      minZoom: 3,
      maxZoom: 12,
      attributionControl: false,
      fadeDuration: 0,
      // A map that flies when someone is trying to read a number is a map that
      // got in the way. Nothing here animates except the marker fade.
      dragRotate: false,
      pitchWithRotate: false,
      touchZoomRotate: true,
    });
    this.map.addControl(
      new NavigationControl({ showCompass: false, visualizePitch: false }),
      "top-right",
    );
    this.map.addControl(
      new ScaleControl({ maxWidth: 110, unit: "metric" }),
      "bottom-left",
    );
    // Attribution for the two public-domain datasets that build the basemap.
    // Named in-repo rather than to a tile host, because that is where they
    // come from — see `style.ts`.
    this.map.addControl(
      new AttributionControl({
        compact: true,
        customAttribution: "Natural Earth 110m · geoBoundaries ADM1/ADM2 — <code>data/</code>",
      }),
      "bottom-right",
    );
    this.map.on("load", () => {
      this.boot();
    });
  }

  /** Called by the map's `load` handler with the geography attached. */
  async boot(): Promise<void> {
    if (this.initialised) return;
    this.initialised = true;
    this.map.setStyle(
      buildStyle({
        world: this.opts.world as never,
        states: this.opts.states as never,
        municipios: this.opts.municipios as never,
      }) as never,
      { diff: false },
    );
    this.map.on("style.load", () => {
      this.addDistanceLayer();
      this.addFrontsLayers();
      this.addStateLabels();
      this.opts.onReady?.(this.map);
    });
    this.map.on("click", (e) => {
      if (!this.picking) return;
      this.opts.onPickPoint?.({ latitude: e.lngLat.lat, longitude: e.lngLat.lng });
    });
  }

  private addDistanceLayer(): void {
    if (this.distanceLayerAdded) return;
    if (!this.map.getSource(DISTANCE_SOURCE)) {
      this.map.addSource(DISTANCE_SOURCE, {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });
    }
    this.map.addLayer({
      id: DISTANCE_LAYER,
      type: "line",
      source: DISTANCE_SOURCE,
      layout: { "line-cap": "butt", "line-join": "miter" },
      paint: {
        "line-color": "#8fb3d9",
        "line-width": 2,
        "line-dasharray": [3, 2],
        "line-opacity": 0.9,
      },
    });
    this.distanceLayerAdded = true;
  }

  /** Wavefront rings (P blue, S red) and the predicted felt-area fill, one
   *  feature per fresh event, written wholesale by `renderFronts`. The fill
   *  goes in first so the rings draw on top of it. */
  private addFrontsLayers(): void {
    if (this.frontsAdded) return;
    this.frontsAdded = true;
    if (!this.map.getSource(FRONTS_SOURCE)) {
      this.map.addSource(FRONTS_SOURCE, {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });
    }
    this.map.addLayer({
      id: "vrem-shake-fill",
      type: "fill",
      source: FRONTS_SOURCE,
      filter: ["==", ["get", "kind"], "shake"],
      paint: { "fill-color": "#8fa3bd", "fill-opacity": 0.22 },
    });
    this.map.addLayer({
      id: "vrem-front-p",
      type: "line",
      source: FRONTS_SOURCE,
      filter: ["==", ["get", "kind"], "p"],
      paint: { "line-color": "#4f8ef7", "line-width": 2.5, "line-opacity": 0.85 },
    });
    this.map.addLayer({
      id: "vrem-front-s",
      type: "line",
      source: FRONTS_SOURCE,
      filter: ["==", ["get", "kind"], "s"],
      paint: { "line-color": "#e05252", "line-width": 2.5, "line-opacity": 0.9 },
    });
  }

  /** Wholesale repaint of the fronts layer. Called at ~1 Hz: the P front moves
   *  ~8 km per second, so a second of granularity is honest at any zoom this
   *  map allows, and the geometry cost stays bounded. */
  renderFronts(collection: FrontsGeo): void {
    if (!this.frontsAdded) return;
    const src = this.map.getSource(FRONTS_SOURCE) as GeoJSONSource | undefined;
    src?.setData(collection as never);
  }

  private addStateLabels(): void {
    if (this.labels.length > 0) return;
    const t = this.opts.t;
    for (const feature of this.opts.states.features ?? []) {
      const anchor = labelAnchor(feature);
      const name = String(feature.properties?.["NAME"] ?? feature.properties?.["STATE"] ?? "");
      if (!anchor || !name) continue;
      const el = document.createElement("span");
      el.className = "map-label";
      el.lang = "es-VE";
      el.textContent = name;
      this.labels.push(
        new Marker({ element: el, anchor: "center" })
          .setLngLat([anchor[1], anchor[0]])
          .addTo(this.map),
      );
    }
    void t;
  }

  // --- public surface ----------------------------------------------------

  setLocale(locale: string, t: Translator): void {
    this.opts.locale = locale;
    this.opts.t = t;
    if (this.lastCtx) this.render(this.lastCtx);
  }

  setPicking(on: boolean): void {
    this.picking = on;
    this.map.getCanvas().classList.toggle("is-picking", on);
    if (!on) this.removePickMarker();
  }

  /** Everything on the map at once. Cheap enough to call on every tick
   *  because markers are diffed by `record_id` and only text that changed is
   *  touched. */
  render(ctx: RenderContext): void {
    this.lastCtx = ctx;
    this.selectedId = ctx.selectedId;
    const seen = new Set<string>();
    for (const record of ctx.records) {
      const id = record.record_id;
      seen.add(id);
      const mmi = ctx.markerMmi(record);
      const cls = ctx.markerClass(record, mmi ?? Number.NaN, ctx.now);
      if (!cls) {
        this.removeMarker(id);
        continue;
      }
      this.upsertMarker(id, record, cls, mmi ?? 0, ctx.now, ctx.selectedId === id);
    }
    for (const id of [...this.markers.keys()]) {
      if (!seen.has(id)) this.removeMarker(id);
    }
    this.renderViewer(ctx.viewerPoint);
    this.renderDistance(ctx);
  }

  /** Node-coverage markers (N13): one triangle per registered node at its
   *  registered position. Coordinates are the registry's — public by design
   *  (node-transport.md 2) — and an unregistered node carries none, so it is
   *  never placed. Diffed by node_id, exactly like the record markers. */
  setNodeMarkers(views: NodeHealthView[]): void {
    const seen = new Set<string>();
    for (const v of views) {
      if (v.latitude === null || v.longitude === null) continue;
      seen.add(v.node_id);
      let el = this.nodeEls.get(v.node_id);
      if (!el) {
        el = document.createElement("div");
        el.className = "node-marker";
        el.textContent = "▲";
        const marker = new Marker({ element: el, anchor: "center" })
          .setLngLat([v.longitude, v.latitude])
          .addTo(this.map);
        this.nodeMarkers.set(v.node_id, marker);
        this.nodeEls.set(v.node_id, el);
      }
      el.className = `node-marker node-marker--${v.state}`;
      el.title = `${v.node_id} · ${v.trust}/${v.role} · ${v.state}`;
    }
    for (const id of [...this.nodeMarkers.keys()]) {
      if (!seen.has(id)) {
        this.nodeMarkers.get(id)!.remove();
        this.nodeMarkers.delete(id);
        this.nodeEls.delete(id);
      }
    }
  }

  private upsertMarker(
    id: string,
    record: AlertRecord,
    cls: IntensityClass,
    mmi: number,
    now: number,
    selected: boolean,
  ): void {
    const style = CLASS_STYLE[cls];
    const mag = record.event.magnitude.value;
    const freshness = worstFreshness(record);
    const history = (now - Date.parse(record.event.origin_time_utc)) / 1000 > HISTORY_AFTER_S;
    const size = markerSize(mag);

    let el = this.elFor.get(id);
    let marker = this.markers.get(id);
    if (!el || !marker) {
      el = document.createElement("button");
      el.type = "button";
      el.className = "ev";
      const shape = document.createElement("span");
      shape.className = "ev__shape";
      const magEl = document.createElement("span");
      magEl.className = "ev__mag";
      el.append(shape, magEl);
      el.addEventListener("click", (ev) => {
        ev.stopPropagation();
        this.opts.onSelect?.(id);
      });
      el.addEventListener("mouseenter", () => this.opts.onMarkerContext?.(id));
      el.addEventListener("mouseleave", () => this.opts.onMarkerContext?.(null));
      marker = new Marker({ element: el, anchor: "center" })
        .setLngLat([record.event.location.longitude, record.event.location.latitude])
        .addTo(this.map);
      this.elFor.set(id, el);
      this.markers.set(id, marker);
    }

    el.className = [
      "ev",
      style.cls,
      `ev--fresh-${freshness}`,
      history ? "ev--history" : "",
      record.status === "cancelled" ? "ev--withdrawn" : "",
      selected ? "ev--selected" : "",
    ]
      .filter(Boolean)
      .join(" ");
    el.style.setProperty("--size", `${size}px`);
    el.style.setProperty("--ev-stroke", style.stroke);
    el.style.setProperty("--ev-fill", style.fill);
    const magEl = el.querySelector(".ev__mag");
    if (magEl && magEl.textContent !== mag.toFixed(1)) magEl.textContent = mag.toFixed(1);
    const shapeEl = el.querySelector(".ev__shape");
    if (shapeEl && shapeEl.getAttribute("data-shape") !== style.shape) {
      shapeEl.setAttribute("data-shape", style.shape);
      shapeEl.textContent = style.glyph;
    }
    el.setAttribute(
      "aria-label",
      `${this.opts.t("events.selected")}: M ${mag.toFixed(1)}, ${this.describeFreshness(freshness)}`,
    );
    el.title = `M ${mag.toFixed(1)}${mmi > 0 ? ` · MMI ${mmi}` : ""}`;
  }

  private describeFreshness(f: DatumFreshness): string {
    const t = this.opts.t;
    if (f === "live") return t("fresh.live");
    if (f === "stale") return t("fresh.stale");
    return t("fresh.offline");
  }

  private removeMarker(id: string): void {
    this.markers.get(id)?.remove();
    this.markers.delete(id);
    this.elFor.delete(id);
  }

  private renderViewer(point: Point | null): void {
    if (!point) {
      this.viewerMarker?.remove();
      this.viewerMarker = null;
      this.viewerEl = null;
      return;
    }
    if (!this.viewerMarker || !this.viewerEl) {
      const el = document.createElement("div");
      el.className = "viewer-point";
      el.innerHTML = '<span class="viewer-point__dot"></span>';
      el.setAttribute("aria-hidden", "true");
      this.viewerEl = el;
      this.viewerMarker = new Marker({ element: el, anchor: "center" })
        .setLngLat([point.longitude, point.latitude])
        .addTo(this.map);
    } else {
      this.viewerMarker.setLngLat([point.longitude, point.latitude]);
    }
  }

  private removePickMarker(): void {
    this.pickMarker?.remove();
    this.pickMarker = null;
  }

  private renderDistance(ctx: {
    viewerPoint: Point | null;
    records: AlertRecord[];
    selectedId: string | null;
  }): void {
    const src = this.map.getSource(DISTANCE_SOURCE) as GeoJSONSource | undefined;
    if (!src) return;
    const record = ctx.records.find((r) => r.record_id === ctx.selectedId);
    if (!record || !ctx.viewerPoint) {
      src.setData({ type: "FeatureCollection", features: [] });
      this.distanceMarker?.remove();
      this.distanceMarker = null;
      return;
    }
    const a: [number, number] = [ctx.viewerPoint.longitude, ctx.viewerPoint.latitude];
    const b: [number, number] = [
      record.event.location.longitude,
      record.event.location.latitude,
    ];
    src.setData({
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          properties: {},
          geometry: { type: "LineString", coordinates: [a, b] },
        },
      ],
    });
    // The measured distance printed on the line, in km. Computed here rather
    // than in the style, because it is a number with a unit and it belongs to
    // the reader, not to the geometry.
    const km = haversineKm(
      ctx.viewerPoint.latitude,
      ctx.viewerPoint.longitude,
      record.event.location.latitude,
      record.event.location.longitude,
    );
    if (!this.distanceMarker) {
      const el = document.createElement("div");
      el.className = "distance-tag";
      this.distanceMarker = new Marker({ element: el, anchor: "center" })
        .setLngLat([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2])
        .addTo(this.map);
      this.distanceMarker.getElement().append(el);
    }
    const tag = this.distanceMarker.getElement().firstElementChild as HTMLElement;
    tag.textContent = `${km.toFixed(0)} km`;
  }

  focus(record: AlertRecord): void {
    this.map.easeTo({
      center: [record.event.location.longitude, record.event.location.latitude],
      zoom: Math.max(this.map.getZoom(), 6),
      duration: prefersReducedMotion() ? 0 : 300,
    });
  }

  fitRecords(bounds: [[number, number], [number, number]]): void {
    this.map.fitBounds(bounds, {
      padding: 48,
      duration: prefersReducedMotion() ? 0 : 300,
      maxZoom: 9,
    });
  }

  destroy(): void {
    for (const m of this.markers.values()) m.remove();
    this.markers.clear();
    this.elFor.clear();
    for (const l of this.labels) l.remove();
    this.labels = [];
    this.viewerMarker?.remove();
    this.distanceMarker?.remove();
    this.map.remove();
  }
}

function worstFreshness(record: AlertRecord): DatumFreshness {
  let worst: DatumFreshness = "live";
  for (const s of record.sources ?? []) {
    if (s.freshness === "offline") return "offline";
    if (s.freshness === "stale") worst = "stale";
  }
  return worst;
}

function haversineKm(latA: number, lonA: number, latB: number, lonB: number): number {
  const R = 6371.008;
  const d2r = Math.PI / 180;
  const la = latA * d2r;
  const lb = latB * d2r;
  const dLat = lb - la;
  const dLon = (lonB - lonA) * d2r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(la) * Math.cos(lb) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

// Nothing is re-exported from here on purpose: the intensity vocabulary lives
// in `./intensity` and the style vocabulary in `./style`, and offering a second
// import path for either is how two copies of a concept start disagreeing.