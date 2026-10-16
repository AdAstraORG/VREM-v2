/**
 * Static app constants — ported from legacy/src/js/index/constant.js `TREM.constant`.
 * Colors are the single source of truth shared with styles/globals.css tokens.
 */

export const COLOR = {
  MAP: {
    // The raster basemap carries its own colours; this is the canvas behind
    // it, shown while tiles travel. The Taiwan town/county fills died with
    // the vector tiles they coloured. The VE_* palette paints the
    // repository's own geometry (features/map/venezuela.ts): the country in
    // the theme's dark, states a step lighter, municipios as whispers, and
    // the faults in the warm accent that says "this is why it shakes".
    BACKGROUND: "#1f2025",
    VE_LAND: "#20262e",
    VE_STATE_FILL: "#2a3340",
    VE_STATE_OUTLINE: "#8fa3bd",
    VE_MUNICIPIO_OUTLINE: "#3d4854",
    VE_FAULT: "#d97742",
  },
  INTENSITY: {
    0: "#202020",
    1: "#003264",
    2: "#0064c8",
    3: "#1e9632",
    4: "#ffc800",
    5: "#ff9600",
    6: "#ff6400",
    7: "#ff0000",
    8: "#c00000",
    9: "#9600c8",
  } as Record<number, string>,
  INTENSITY_TEXT: {
    0: "#ffffff",
    1: "#ffffff",
    2: "#ffffff",
    3: "#ffffff",
    4: "#000000",
    5: "#000000",
    6: "#000000",
    7: "#ffffff",
    8: "#ffffff",
    9: "#ffffff",
  } as Record<number, string>,
  LPGM: {
    1: "#0040ff",
    2: "#ffe600",
    3: "#ff2800",
    4: "#a50021",
  } as Record<number, string>,
  LPGM_TEXT: {
    1: "#ffffff",
    2: "#000000",
    3: "#ffffff",
    4: "#ffffff",
  } as Record<number, string>,
  EEW: {
    S: {
      WARN: "#ffaa00",
      ALERT: "#ff0000",
    },
    P: "#00CACA",
  },
  BOX: {
    0: "#00DB00",
    1: "#EAC100",
    2: "#FF0000",
  } as Record<number, string>,
} as const;

/** Logical clip names — playback happens in Rust (see lib/audioClient.ts). */
export const AUDIO = {
  ALERT: "ALERT",
  EEW: "EEW",
  INTENSITY: "INTENSITY",
  PGA1: "PGA1",
  PGA2: "PGA2",
  REPORT: "REPORT",
  SHINDO0: "SHINDO0",
  SHINDO1: "SHINDO1",
  SHINDO2: "SHINDO2",
  TSUNAMI: "TSUNAMI",
  UPDATE: "UPDATE",
} as const;

export const HTTP_TIMEOUT = {
  LOOP: 1000,
  RESOURCE: 3500,
  RTS: 1000,
  EEW: 1000,
  REPORT: 5000,
  INTENSITY: 1000,
  LPGM: 1000,
} as const;

export const LAST_DATA_TIMEOUT_ERROR = 3000;
/**
 * The EEWs this app shows.
 *
 * Upstream shipped `["cwa"]`: the Taiwan feed carries several agencies' EEWs
 * and the app shows the weather bureau's. On VREM the feed is VREM-NET, whose
 * own trigger policy has already decided what is worth showing — `mayTrigger`
 * admits anchor/confirm sources at `live`, and a `verify` source never triggers
 * whatever its state. So the client admits the one author that can appear: the
 * NET itself, which is the issuer to the client under D1.
 *
 * Leaving `["cwa"]` here would silently drop **every** VREM alert, because the
 * mapped record's author is `vrem` and not an agency name (`vrem/record.ts`).
 * The upstream agency is not lost — it rides in `AlertRecord.sources[]`.
 */
export const EEW_AUTHOR = ["vrem"] as const;
/** Reports in the list: the panel's length, and each full fetch's. */
export const REPORT_LIMIT = 75;

export const MAP = {
  // Venezuela mainland + Guayana Esequiba, [lon, lat] like upstream's Taiwan
  // box. The default view IS the territory this client serves.
  BOUNDS: [
    [-73.4, 0.65],
    [-59.8, 12.2],
  ] as [[number, number], [number, number]],
  // Boot camera before the first fit settles (upstream hardcoded Taipei).
  CENTER: [-66.6, 6.43] as [number, number],
  OPTIONS: { padding: 20, duration: 0 },
} as const;

export const SHOW_REPORT = true;

/**
 * Intensity labels, indexed 0..9 — **MMI, not CWA shindo**.
 *
 * Upstream shipped `["0","1","2","3","4","5⁻","5⁺","6⁻","6⁺","7"]`: the Chinese
 * weather bureau's grades, with half-step sub-grades. VREM computes MMI, the
 * scale FUNVISIS publishes. The sub-grades do not exist in it, so carrying them
 * would assert a resolution no VREM measurement produces; the em dash at 0 is
 * `physics/mmi.ts`'s deliberate marker for "not a Mercalli level", because "0"
 * is not one.
 *
 * Written out rather than imported from `vrem/intensity.ts` because this module
 * is a leaf that most of the app pulls in, and that import reaches outside the
 * fork's own tree. The two tables are pinned together by `scale-lockstep.test.ts`
 * — the discipline `test_code_lockstep` applies to the D6 vocabulary — so they
 * cannot drift apart in silence.
 */
export const INTENSITY_LIST = ["—", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X"];

