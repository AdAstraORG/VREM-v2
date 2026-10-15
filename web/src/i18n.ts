/** i18n — `es-VE` first, `en-US` second. Not negotiable, and not the legacy
 * `zh-TW`-first direction.
 *
 * WHY THIS FILE IS A REBUILD AND NOT A CONFIG
 * -------------------------------------------
 * `docs/legacy-fit.md` §3.2: the old estate's `i18n.tsx` (647 lines) declared
 * `"zh-TW" | "zh-CN" | "es"` and fell back to **zh-TW**. That is a
 * Taiwan-facing product with Spanish bolted on. Everything that made that file
 * wrong also makes a locale *order* wrong: the fallback is the direction the
 * product points when a string is missing, and this one points at Venezuela
 * from every direction.
 *
 * So the direction is rebuilt here, and it is enforced three ways:
 *
 *  1. `Locale` is a closed union of exactly two values. There is no third
 *     option to drift toward.
 *  2. Every entry is a **pair**, `[es, en]`, in that order, so a translation
 *     can never be added without its counterpart — the compiler rejects an
 *     entry that is not a pair.
 *  3. The default locale is `es-VE` unconditionally. It is *not* inferred from
 *     `navigator.language`: a Venezuelan running an English-locale phone must
 *     still be handed Spanish first, because Spanish is the app's own
 *     language, not a preference discovered by sniffing. `en-US` is a switch
 *     the user presses, and that choice is remembered.
 *
 * Nothing here reaches the network and nothing here loads a font: the whole
 * dictionary is small enough to sit in the bundle, which matters for a client
 * whose failure mode is "the emergency page did not load". */

/** `[es-VE, en-US]` — the order is the product decision, not a convenience. */
type Entry = readonly [es: string, en: string];

export const LOCALES = ["es-VE", "en-US"] as const;
export type LocaleOf = (typeof LOCALES)[number];

/** The app's own language. */
export const PRIMARY: LocaleOf = "es-VE";
/** The fallback everyone else reads. */
export const FALLBACK: LocaleOf = "en-US";

export const DICT = {
  // --- the app itself -----------------------------------------------------
  "app.name": ["VREM", "VREM"],
  "app.tagline": [
    "Alerta sísmica temprana comunitaria",
    "Community early earthquake warning",
  ],
  "app.langLabel": ["Idioma", "Language"],
  "app.langEs": ["Español (Venezuela)", "Spanish (Venezuela)"],
  "app.langEn": ["Inglés (EE. UU.)", "English (US)"],
  "app.showingLang": ["Mostrando: {locale}", "Showing: {locale}"],

  // --- the connection state, which is the whole point ---------------------
  "feed.label": ["Enlace con VREM-NET", "Link to VREM-NET"],
  "feed.state.connecting": ["Conectando", "Connecting"],
  "feed.state.live": ["En vivo", "Live"],
  "feed.state.stale": ["Datos retrasados", "Stale data"],
  "feed.state.offline": ["Sin enlace", "No link"],
  "feed.staleWarn": [
    "Los datos de la pantalla no se están actualizando. No son actuales.",
    "This screen is not receiving updates. What you see is not current.",
  ],
  // `age` arrives already formatted by `formatAge`, which says "hace 3 min"
  // in Spanish — so this string must not say "hace" again, or it reads
  // "hace hace 3 min". That double-preposition bug is why the durations are
  // computed by one function rather than assembled from two.
  "feed.offlineWarn": [
    "Sin enlace con VREM-NET desde {age}. Lo que ves es un registro histórico, no la actividad en curso.",
    "No link to VREM-NET for {age}. What you see is an archived record, not current activity.",
  ],
  "feed.connectingNote": [
    "Esperando el primer paquete del servidor.",
    "Waiting for the first frame from the server.",
  ],
  "feed.lastFrame": ["Última señal del servidor: {age}", "Last frame from the server: {age}"],
  "feed.reconnecting": [
    "Reintentando la conexión (intento {n})…",
    "Reconnecting (attempt {n})…",
  ],
  "feed.retryIn": ["próximo intento en {s} s", "next attempt in {s}s"],
  "feed.retryNow": ["Reconectar ahora", "Reconnect now"],
  "feed.bootChanged": [
    "VREM-NET se reinició: la lista de eventos se limpió para no mezclar dos sesiones.",
    "VREM-NET restarted: the event list was cleared so two sessions are not mixed.",
  ],
  "feed.degraded": ["Fuentes oficiales con retraso", "Official sources delayed"],
  "feed.degradedDetail": [
    "Ninguna fuente ancla o de confirmación está en vivo. VREM suspende las alertas en vez de inventarlas; lo que sigue son datos retenidos.",
    "No anchor or confirm source is live. VREM suspends alerts rather than inventing them; what follows is retained data.",
  ],
  "feed.recordCount": ["{n} eventos", "{n} events"],
  "feed.freshestLabel": ["Evento más reciente", "Most recent event"],
  "feed.frameLabel": ["Enlace", "Link"],
  "feed.countLabel": ["Eventos", "Events"],
  "front.title": ["Frentes de onda y área sentida", "Wavefronts and felt area"],
  "front.p": ["Frente de onda P (llega primero)", "P wavefront (arrives first)"],
  "front.s": ["Frente de onda S (el fuerte va después)", "S wavefront (the strong shake follows)"],
  "front.shake": ["Área donde se siente (MMI ≥ IV)", "Felt area (MMI ≥ IV)"],
  "front.caveat": [
    "Los frentes son arribos del modelo (iasp91 promedio): indican si la onda ya pasó o no, no el segundo exacto.",
    "The rings are model arrivals (iasp91 average): they say whether the wave has passed, not the exact second.",
  ],
  "detail.headingLabel": ["Detalle", "Detail"],
  "feed.freshestNone": ["ningún evento recibido", "no event received yet"],
  "feed.noEvents": [
    "Sin eventos por encima del umbral de la región (M {min}).",
    "No events above the region threshold (M {min}).",
  ],
  "feed.retryNote": [
    "Reconectando (intento {n})…",
    "Reconnecting (attempt {n})…",
  ],
  "feed.cancelledNotice": [
    "Evento cancelado por la fuente: {where}. Se mantiene visible; la fuente retiró sus datos.",
    "Event cancelled by the source: {where}. It stays visible; the source withdrew its data.",
  ],

  // --- per-source health --------------------------------------------------
  "nodes.title": ["Cobertura de nodos", "Node coverage"],
  "nodes.none": [
    "Ningún nodo registrado todavía. El primero que se registre aparece aquí y en el mapa.",
    "No registered nodes yet. The first one to register appears here and on the map.",
  ],
  "nodes.trust": ["Confianza", "Trust"],
  "nodes.role": ["Papel", "Role"],
  "nodes.state": ["Estado", "State"],
  "nodes.lastAge": ["hace {n} s", "{n} s ago"],
  "nodes.frames": ["{n} marcos aceptados", "{n} frames accepted"],
  "nodes.outage": ["interrupción abierta", "open outage"],
  "nodes.never": ["nunca", "never"],
  "nodes.state.connecting": ["conectando", "connecting"],
  "nodes.state.live": ["en vivo", "live"],
  "nodes.state.stale": ["sin datos", "stale"],
  "nodes.state.offline": ["fuera de línea", "offline"],
  "sources.title": ["Fuentes", "Sources"],
  "sources.role": ["Papel", "Role"],
  "sources.role.anchor": ["ancla", "anchor"],
  "sources.role.confirm": ["confirmación", "confirm"],
  "sources.role.verify": ["verificación", "verify"],
  "sources.role.placeholder": ["reservada", "placeholder"],
  "sources.roleNote.anchor": [
    "Puede fundamentar una alerta.",
    "May ground an alert.",
  ],
  "sources.roleNote.confirm": [
    "Puede fundamentar una alerta.",
    "May ground an alert.",
  ],
  "sources.roleNote.verify": [
    "Nunca fundamenta una alerta, aunque esté en vivo.",
    "Never grounds an alert, whatever its state.",
  ],
  "sources.roleNote.placeholder": [
    "Deshabilitada en el registro; espera a que la fuente responda.",
    "Disabled in the registry; waiting for the source to answer.",
  ],
  "sources.age": ["dato más reciente: {age}", "newest datum: {age}"],
  "sources.ageNone": ["ningún dato recibido", "no datum received yet"],
  "sources.lastSuccess": ["último contacto: {when}", "last contact: {when}"],
  "sources.neverContacted": ["nunca contactada", "never contacted"],
  "sources.failures": ["fallos seguidos: {n}", "consecutive failures: {n}"],
  "sources.disabled": ["deshabilitada", "disabled"],
  "sources.latency": [
    "tránsito {transit} ms · retención {hold} ms",
    "transit {transit}ms · hold {hold}ms",
  ],
  "sources.latencySampleNull": [
    "tránsito {transit} ms · retención {hold} ms · antigüedad de la muestra desconocida",
    "transit {transit}ms · hold {hold}ms · sample age unknown",
  ],
  "sources.state.connecting": ["conectando", "connecting"],
  "sources.state.live": ["en vivo", "live"],
  "sources.state.stale": ["retrasada", "stale"],
  "sources.state.offline": ["fuera de línea", "offline"],

  // --- events -------------------------------------------------------------
  "events.title": ["Eventos", "Events"],
  "events.empty": [
    "No hay eventos. Cuando llegue uno aparecerá aquí y en el mapa.",
    "No events. When one arrives it appears here and on the map.",
  ],
  "events.select": ["Selecciona un evento", "Select an event"],
  "events.selected": ["Evento seleccionado", "Selected event"],

  // --- per-event detail ---------------------------------------------------
  "detail.heading": ["Detalle del evento", "Event detail"],
  "detail.statusLabel": ["Estado del registro", "Record status"],
  "detail.magnitude": ["Magnitud", "Magnitude"],
  "detail.magnitudeType": ["tipo {type}", "type {type}"],
  "detail.depth": ["Profundidad", "Depth"],
  "detail.depthIsDefault": [
    "10 km es el valor por defecto del origen, no una medición.",
    "10 km is the source's default, not a measurement.",
  ],
  "detail.depthUncertain": ["profundidad estimada", "depth estimated"],
  "detail.originTime": ["Hora de origen", "Origin time"],
  "detail.epicentre": ["Epicentro", "Epicentre"],
  "detail.place": ["Lugar", "Place"],
  "detail.placeUnknown": ["nombre no publicado por la fuente", "no place name published by the source"],
  "detail.scope.venezuela-mainland": ["continente venezolano", "Venezuelan mainland"],
  "detail.scope.venezuela-offshore": ["mar territorial venezolano", "Venezuelan offshore"],
  "detail.scope.neighbour": ["país vecino", "neighbouring country"],
  "detail.scope.outside": ["fuera de la región", "outside the region"],
  "detail.nearestState": [
    "estado más cercano, a {km} km: {name}",
    "nearest state, {km} km away: {name}",
  ],
  "detail.inState": ["en {name}", "in {name}"],
  "detail.uncertainty": ["incertidumbre epicentral ±{km} km", "epicentral uncertainty ±{km} km"],
  // `provisional` is the word in both languages — it is also the wire enum in
  // `net/src/types.ts` (`RecordStatus`), and translating the enum away from its
  // value would make the screen disagree with the data it is showing.
  "detail.status.provisional": ["provisional", "provisional"],
  "detail.status.confirmed": ["confirmado", "confirmed"],
  "detail.status.revised": ["revisado", "revised"],
  "detail.status.cancelled": ["cancelado", "cancelled"],
  "detail.statusNote.cancelled": [
    "La fuente retiró o canceló este evento. Se muestra, no se borra.",
    "The source withdrew or cancelled this event. It is shown, not erased.",
  ],

  "detail.viewerTitle": ["En tu ubicación", "At your location"],
  "detail.maxIntensityTitle": ["Intensidad máxima estimada", "Estimated peak intensity"],
  "detail.mmiMax": ["MMI en el epicentro", "MMI at the epicentre"],
  "detail.notFeltAnywhere": [
    "El modelo no encuentra intensidad perceptible ni en el epicentro.",
    "The model finds nothing perceptible even at the epicentre.",
  ],
  "detail.epicentralDist": ["distancia epicentral", "epicentral distance"],
  "detail.hypocentralDist": ["distancia hypocentral", "hypocentral distance"],
  "detail.viewerPoint": ["Punto de cálculo: {lat}, {lon}", "Computation point: {lat}, {lon}"],
  "detail.viewerUnset": [
    "Sin punto de cálculo. Usa «Usar mi ubicación» o haz clic en el mapa.",
    "No computation point. Use “Use my location” or click the map.",
  ],
  "detail.mmiAtViewer": ["Intensidad Mercalli prevista", "Predicted Mercalli intensity"],
  "detail.notFeltHere": [
    "El modelo estima que aquí no se siente.",
    "The model estimates that nothing is felt here.",
  ],
  "detail.pga": ["PGA estimada", "estimated PGA"],
  "detail.epicentralKm": ["distancia epicentral {km} km", "epicentral distance {km} km"],
  "detail.hypocentralKm": ["distancia hypocentral {km} km", "hypocentral distance {km} km"],
  "detail.pgvBranch": [
    "Estimación por la rama PGV (sismo fuerte).",
    "Estimate used the PGV branch (strong event).",
  ],
  "detail.modelCaveat": [
    "Estimado por VREM, calibración parcial para Venezuela (N18): ajustada para el ramal PGV a distancia hipocentral ≥ 72 km; el ramal PGA y el campo cercano no están calibrados. El valor absoluto es aproximado; el patrón relativo sí es útil.",
    "Estimated by VREM, calibrated partial for Venezuela (N18): fitted for the PGV branch at hypocentral distance ≥ 72 km; the PGA branch and the near field are uncalibrated. The absolute value is approximate; the relative pattern is the useful part.",
  ],
  "detail.measuredCaveat": [
    "Publicado por la fuente oficial; no es una medición local.",
    "Published by the authority; not a local measurement.",
  ],

  "detail.sourcesTitle": ["De dónde viene este registro", "Where this record comes from"],
  "detail.magnitudeRaw": ["Magnitudes por fuente", "Magnitudes by source"],
  "detail.magnitudeRawNote": [
    "Se publica el valor de mayor precedencia; los demás se conservan sin convertir.",
    "The highest-precedence value is published; the others are kept unconverted.",
  ],
  "detail.derivedTitle": ["Datos derivados", "Derived data"],
  "detail.derivedEmpty": [
    "Sin datos derivados. Nada de lo que se muestra aquí fue calculado por VREM salvo la intensidad prevista.",
    "No derived data. Nothing shown here was computed by VREM except the predicted intensity.",
  ],
  "detail.derivedValue": ["valor: {value}", "value: {value}"],
  "detail.retrievedAt": ["recuperado {when}", "retrieved {when}"],
  "detail.correlated": [
    "{n} fuentes correlacionadas (dispersión temporal {s} s)",
    "{n} correlated sources (time spread {s}s)",
  ],

  // --- provenance ---------------------------------------------------------
  "prov.kind.measured": ["medido", "measured"],
  "prov.kind.source": ["publicado", "published"],
  "prov.kind.model": ["estimado", "estimated"],
  "prov.kind.measuredNote": [
    "Un instrumento lo reportó.",
    "An instrument reported it.",
  ],
  "prov.kind.sourceNote": [
    "Una autoridad lo publicó.",
    "An authority published it.",
  ],
  "prov.kind.modelNote": [
    "VREM lo calculó. No es una observación.",
    "VREM computed it. It is not an observation.",
  ],
  "prov.unknown": ["procedencia desconocida", "unknown provenance"],

  // --- intensity scale ----------------------------------------------------
  "intensity.legend": ["Mercalli modificada", "Modified Mercalli"],
  "intensity.legendNote": [
    "El color nunca va solo: cada nivel lleva número romano y forma.",
    "Colour never travels alone: every level carries a Roman numeral and a shape.",
  ],
  // `physics/mmi.ts` carries its descriptive bands in Spanish only, and that
  // module is read-only to this client (see `docs/legacy-fit.md`: the intensity
  // names are the module's whole reason to exist). Rather than restate a
  // public scale by hand — which is how the two would drift — the client shows
  // the module's text and says which language it is in.
  "intensity.descriptionLocale": [
    "Descripciones de la escala en español (fuente: physics/mmi.ts, FUNVISIS).",
    "Scale descriptions are in Spanish (source: physics/mmi.ts, FUNVISIS).",
  ],
  "intensity.band.notFelt": ["No perceptible", "Not felt"],
  "intensity.band.felt": ["Perceptible, sin aviso", "Felt, below the notice level"],
  "intensity.band.soft": ["Aviso", "Notice"],
  "intensity.band.alert": ["Alerta: daño posible", "Alert: possible damage"],
  "intensity.band.unknown": ["Sin estimación", "No estimate"],
  "intensity.band.cancelled": ["Cancelado", "Cancelled"],
  "intensity.tierSoftFrom": [
    "Aviso desde MMI {roman}; alerta desde MMI {roman}.",
    "Notice from MMI {roman}; alert from MMI {roman}.",
  ],
  "intensity.description": ["{roman} es {text}", "{roman} is {text}"],

  "fresh.legend": ["Frescura del dato", "Datum freshness"],
  "fresh.live": ["en vivo al recibirla", "live when received"],
  "fresh.stale": ["ya retrasada al recibirla", "already stale when received"],
  "fresh.offline": ["fuera de línea al recibirla", "offline when received"],
  "fresh.history": [
    "anterior a la ventana de frescura",
    "older than the freshness window",
  ],

  // --- controls -----------------------------------------------------------
  "ctl.locate": ["Usar mi ubicación", "Use my location"],
  "ctl.locating": ["Ubicando…", "Locating…"],
  "ctl.locateDenied": [
    "Permiso de ubicación denegado; el punto quedó sin cambiar.",
    "Location permission denied; the point was left unchanged.",
  ],
  "ctl.locateUnavailable": [
    "Este navegador no expone la ubicación.",
    "This browser does not expose geolocation.",
  ],
  "ctl.locateUnsupported": [
    "Ubicación no disponible; se يتطلب HTTPS.",
    "Location unavailable; HTTPS is required.",
  ],
  "ctl.locateSet": ["Punto de cálculo fijado.", "Computation point set."],
  "ctl.clearPoint": ["Quitar punto", "Clear point"],
  "ctl.legend": ["Leyenda", "Legend"],
  "ctl.close": ["Cerrar", "Close"],
  "ctl.zoom": ["Acercar", "Zoom in"],
  "ctl.reset": ["Vista de Venezuela", "Venezuela view"],
  "ctl.pickHint": [
    "Clic en el mapa para fijar el punto de cálculo.",
    "Click the map to set the computation point.",
  ],
  "ctl.pickOn": [
    "Clic en el mapa: el punto de cálculo se mueve.",
    "Click the map: the computation point moves.",
  ],

  // --- errors, and absences of data ---------------------------------------
  "err.title": ["Fallo de datos", "Data failure"],
  "err.healthFail": [
    "No se pudo leer el estado de las fuentes: {reason}",
    "Could not read source health: {reason}",
  ],
  "err.recordsFail": [
    "No se pudo leer el historial de eventos: {reason}",
    "Could not read the event history: {reason}",
  ],
  "err.mapFail": [
    "No se pudo construir el mapa: {reason}",
    "Could not build the map: {reason}",
  ],
  "err.geodataFail": [
    "No se pudo cargar la geografía del repositorio ({file}): {reason}. El mapa se dibujará sin ella; los marcadores siguen visibles.",
    "Could not load repository geography ({file}): {reason}. The map is drawn without it; markers still render.",
  ],

  // --- basemap provenance -------------------------------------------------
  "base.title": ["Base cartográfica", "Basemap"],
  "base.source": [
    "Natural Earth 110 m (data/world.json) y geoBoundaries ADM1/ADM2 (data/ve-states.json, data/ve-municipios.json), ambos en este repositorio.",
    "Natural Earth 110m (data/world.json) and geoBoundaries ADM1/ADM2 (data/ve-states.json, data/ve-municipios.json), both in this repository.",
  ],
  "base.offline": [
    "Sin teselas remotas, sin claves de API y sin atribución a terceros: el mapa funciona sin conexión a cualquier proveedor.",
    "No remote tiles, no API key and no third-party attribution: the map works with no link to any provider.",
  ],
  "base.precision": [
    "Límites de facto; no son una afirmación política (data/README.md).",
    "De facto boundaries; not a political statement (data/README.md).",
  ],

  // --- formatting ---------------------------------------------------------
  "time.utc": ["UTC", "UTC"],
  // A timezone label is the same in both languages; it is a proper noun and an
  // offset, not prose.
  "time.caracas": ["Caracas (UTC−4)", "Caracas (UTC−4)"],
  "time.age.now": ["ahora", "just now"],
  "time.age.s": ["hace {n} s", "{n}s ago"],
  "time.age.m": ["hace {n} min", "{n} min ago"],
  "time.age.h": ["hace {n} h", "{n} h ago"],
  "time.age.d": ["hace {n} d", "{n} d ago"],
  "time.never": ["nunca", "never"],
} as const satisfies Record<string, Entry>;

export type MessageKey = keyof typeof DICT;

/** Every key, in the order they were declared. Used by the parity test. */
export const KEYS = Object.keys(DICT) as MessageKey[];

export interface TranslateVars {
  [name: string]: string | number;
}

/** Substitute `{name}` placeholders. An unknown placeholder is left visible
 *  rather than blanked: a missing value must be noticeable, and a reader who
 *  sees `{km}` learns the key was wrong where a blank would hide it. */
function interpolate(template: string, vars: TranslateVars | undefined): string {
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (whole, name: string) =>
    name in vars ? String(vars[name]) : whole,
  );
}

export type Translator = (key: MessageKey, vars?: TranslateVars) => string;

/**
 * Build a translator for a locale. Resolution order is fixed and is the whole
 * point of the module: `es-VE` first, `en-US` second, and — only if both are
 * absent, which the compiler should already have made impossible — the key
 * itself, which is ugly on purpose and fails the parity test.
 */
export function makeTranslator(locale: LocaleOf): Translator {
  const primaryIndex = locale === PRIMARY ? 0 : 1;
  return (key, vars) => {
    const entry = (DICT as Record<string, readonly [string, string]>)[key];
    if (!entry) return key;
    const text = entry[primaryIndex] ?? entry[FALLBACK === PRIMARY ? 0 : 1];
    return interpolate(text, vars);
  };
}

/** Locale-aware number formatting. Grouping separators differ between the two
 *  languages' expectations and a magnitude must not be read as 1,073. */
export function formatNumber(value: number, locale: LocaleOf, digits = 1): string {
  if (!Number.isFinite(value)) return "—";
  return new Intl.NumberFormat(locale, {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(value);
}

/** A duration in seconds, in words, in the right language. `Intl.RelativeTimeFormat`
 *  is not used: its output ("hace 3 días" vs "3 days ago") does not match the
 *  terse register this screen uses, and its thresholds bucket a 45-second gap
 *  as "0 minutes", which would make a stalled feed look live. */
export function formatAge(seconds: number | null, t: Translator): string {
  if (seconds === null || !Number.isFinite(seconds)) return t("time.never");
  const s = Math.max(0, Math.floor(seconds));
  if (s < 5) return t("time.age.now");
  if (s < 60) return t("time.age.s", { n: s });
  if (s < 3600) return t("time.age.m", { n: Math.floor(s / 60) });
  if (s < 86400) return t("time.age.h", { n: Math.floor(s / 3600) });
  return t("time.age.d", { n: Math.floor(s / 86400) });
}

/** Absolute time, in both zones an operator in Venezuela needs. The wire
 *  format is UTC (decision O3) and that is what leads; Caracas time is the one
 *  people quote to each other. Neither replaces the other. */
export function formatTime(iso: string | null, locale: LocaleOf, t: Translator): string {
  if (!iso) return t("time.never");
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  const opts: Intl.DateTimeFormatOptions = {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  };
  const utc = new Intl.DateTimeFormat(locale, { ...opts, timeZone: "UTC" }).format(d);
  // Caracas has no daylight saving, so a fixed -04:00 offset is exact and
  // cheaper than asking Intl to re-derive it every frame.
  const caracas = new Intl.DateTimeFormat(locale, {
    ...opts,
    timeZone: "UTC",
  }).format(new Date(d.getTime() - 4 * 3600 * 1000));
  return `${caracas} ${t("time.caracas")} · ${utc} ${t("time.utc")}`;
}