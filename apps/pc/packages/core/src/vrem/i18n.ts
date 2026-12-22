/** i18n — the pc shell key-based string layer. es-VE by default; zh-TW kept
 * as data. Spec: docs/pc-i18n.md (the lead-approved inventory + key scheme).
 *
 * WHY A LAYER AT ALL: packages/core is the TREM-Lite fork and carried no i18n
 * at all — every user-visible string was a literal. VREM own language is
 * es-VE (commit.md), so the sweep routes every volunteer-visible literal
 * through here. The call-site rule from the spec holds and is unchanged:
 * CJK inside log/logger/logStore/console .info/.warn/.error/.debug calls and
 * inside comments is DEVELOPER-facing and stays as-is — it never routes
 * through this layer, and this layer never feeds a log line.
 *
 * SHAPE, deliberately the same as web/src/i18n.ts (the house pattern):
 *
 *   1. Every entry is a PAIR, [es-VE, zh-TW], in that order — a string can
 *      not be added without its counterpart. The retained zh-TW value is
 *      data, not a fallback: upstream wording stays recoverable under the
 *      same key.
 *   2. es-VE is the default unconditionally. There is NO switcher (the spec
 *      ruling): nothing reads navigator.language, nothing selects zh-TW.
 *   3. A missing or empty es-VE value FAILS LOUD: the translator returns the
 *      KEY — ugly on purpose, visible in a screenshot, and caught by the
 *      parity test — never the Chinese half. Silent zh-TW fallback would put
 *      Chinese back on a volunteer screen, which is the exact leak the
 *      visual gate checks for.
 *
 * Interpolation is {name} placeholders; an unknown placeholder is left
 * visible rather than blanked, so a wrong key announces itself. */

/** [es-VE, zh-TW] — es first because es-VE is the app own language; zh
 * second because it is the retained original, not a preference. */
export type Entry = readonly [es: string, zh: string];

/** The app own language, and the only one the shell speaks today. */
export const PRIMARY = "es-VE" as const;
/** The retained source language: data under the same key, never selected. */
export const RETAINED = "zh-TW" as const;

export const DICT = {
  // --- the app shell ---------------------------------------------------
  "ui.app.loading": ["Cargando…", "載入中…"],
  // app-push banner (docs/push.md grammar): the only authored copy on the
  // banner is the dismissal control — title and headline are wire data.
  "ui.apppush.dismiss": ["Cerrar aviso", "關閉通知"],

  // --- window identity (the brief product-identity sites) --------------
  "ui.window.settings": ["Configuración de VREM", "TREM-Lite 設定"],
  "ui.window.pip": ["VREM PiP", "TREM Lite PiP"],

  // --- connection state, rendered next to the clock (TimeBar) ----------
  "state.connection.lost": ["Conexión perdida; reconectando", "連線中斷，重連中"],
  "state.connection.never": ["Aún sin conexión", "尚未連線"],
  // `dur` arrives already formatted (e.g. "90 s"); es word order puts the
  // duration first, so the template keeps it there.
  "state.connection.quiet": ["{dur} sin recibir datos", "{dur} 沒有收到任何資料"],
  "state.connection.stale": [
    "{dur} sin ningún dato (marco de salud cada 30 s): se considera desconectado",
    "{dur} 沒有任何資料（健康訊框每 30 秒一次），視為斷線",
  ],
  "state.connection.giveup": [
    "Sin marcos durante {dur}: se abandona esta conexión",
    "{dur} 內沒有收到任何訊框，放棄這條連線",
  ],
  "state.connection.station.none": ["aún sin datos de la estación", "尚未取得測站資料"],
  "state.connection.station.quiet": ["{dur} sin actualizar los datos de la estación", "{dur} 沒有更新測站資料"],

  // --- stream mapper (the diagnostic `why` that can reach a tooltip) ---
  "stream.ignore.why": ["los datos de {type} no son un record", "{type} 的 data 不是一筆 record"],

  // --- EEW card (EewInfoBox, shared with PiP) ----------------------------
  "ui.eew.idle": ["Sin alerta temprana activa", "暫無生效中的地震預警"],
  "ui.eew.max.intensity": ["Intensidad máxima estimada", "預估最大震度"],
  "ui.eew.origin": ["Origen", "發震"],
  "ui.eew.magnitude": ["Magnitud", "規模"],
  "ui.eew.depth": ["Profundidad", "深度"],
  "ui.eew.urgent": ["Alerta sísmica urgente", "緊急地震速報"],
  "ui.eew.prefix.cancel": ["Aviso cancelado", "取消報"],
  "ui.eew.prefix.warning": ["Aviso sísmico", "地震速報"],
  "ui.eew.suffix.cancel": ["(cancelado)", "(取消)"],
  "ui.eew.suffix.final": ["(final)", "(最終報)"],
  "ui.eew.report.no": ["informe {n}{suffix}", "第{n}報{suffix}"],
  "ui.eew.trigger.strong": ["Sismo fuerte detectado", "強震檢測"],
  "ui.eew.trigger.mid": ["Vibración detectada", "震動檢測"],
  "ui.eew.trigger.soft": ["Reacción leve", "弱反應"],

  // --- the clock bar (TimeBar) -------------------------------------------
  "ui.timebar.rts.stale": ["más de 3 s sin datos de estaciones", "超過 3 秒沒有即時測站資料"],
  "ui.timebar.replay.paused": ["Reproducción: la conexión en vivo de {name} está en pausa", "重播中，{name} 即時連線暫停"],
  "ui.timebar.ok": ["{name}: conexión correcta", "{name} 連線正常"],
  "ui.timebar.down": ["{name} con fallas: {why}", "{name} 異常：{why}"],
  "ui.timebar.restart": ["Reiniciar para aplicar la actualización", "重新啟動以完成更新"],
  "ui.timebar.update.ready": ["Nueva versión {version} descargada · toca para reiniciar", "新版本 {version} 已下載・點此重新啟動"],
  "ui.timebar.lost.at": ["hora en que se perdió la conexión", "連線中斷的時間"],

  // --- warning banners -----------------------------------------------------
  "ui.banners.net.title": ["Falla de red", "網路異常"],
  "ui.banners.net.line1": ["La conexión de red tiene fallas", "網路連線異常"],
  "ui.banners.net.line2": ["Espera un momento y vuelve a intentarlo", "請待稍後重試"],
  "ui.banners.unstable.title": ["Inestable", "不穩定"],
  "ui.banners.unstable.line1": ["Por la actividad sísmica", "受地震活動的影響"],
  "ui.banners.unstable.line2": ["los puntos de observación pueden estar inestables", "觀測點可能不穩定"],

  // --- report panel ----------------------------------------------------------
  "ui.reports.title": ["Reportes sísmicos", "地震報告"],
  "ui.reports.observed.max": ["Intensidad máxima observada", "觀測最大震度"],
  "ui.reports.surveying": ["Investigando el hipocentro", "震源調查中"],
  "ui.reports.detect": ["Detección", "檢知"],
  "ui.reports.report": ["Reporte", "報告"],
  "ui.reports.replay": ["Reproducir", "重播"],

  // --- nav bar -----------------------------------------------------------------
  "ui.nav.settings": ["Configuración", "設定"],
  "ui.nav.locate": ["Ubicar", "定位"],
  "ui.nav.locate.locked": ["Ubicar (seguimiento automático en pausa; toca para reanudar)", "定位（自動追蹤已暫停，點按恢復）"],

  // --- PWA (install / offline / update) -----------------------------------------
  "ui.pwa.install": ["Instalar VREM en este dispositivo", "安裝 VREM 到此裝置"],
  "ui.pwa.update.title": ["Nueva versión lista", "新版本已就緒"],
  "ui.pwa.update.body": ["La actualización ya está descargada; se aplica al recargar.", "更新已下載完成，重新整理後套用。"],
  "ui.pwa.update.action": ["Actualizar ahora", "立即更新"],
  "ui.pwa.offline": ["Sin conexión · usando datos guardados", "離線中，使用快取資料"],

  // --- readouts ------------------------------------------------------------------
  "ui.max.intensity": ["Intensidad máxima observada", "最大觀測震度"],
  "ui.max.pga": ["Aceleración máxima", "最大加速度"],
  "ui.station.intensity": ["Intensidad", "震度"],
  "ui.station.pga": ["Aceleración", "加速度"],
  "ui.rtslist.title": ["Intensidades por entidad", "各地震度排序"],

  // --- web welcome (product identity + honest VREM copy) -----------------------
  "ui.welcome.title": ["VREM", "TREM Lite"],
  "ui.welcome.tagline": ["Monitoramiento sísmico en tiempo real de Venezuela", "臺灣即時地震監測"],
  "ui.welcome.body": [
    "Software libre de alerta sísmica temprana: muestra la intensidad estimada por la red comunitaria de nodos VREM y recoge en el primer instante los reportes de las fuentes autoritativas (USGS · EMSC).",
    "開源的地震速報軟體：以自建的測站網顯示各地即時震度，並在地震發生的第一時間，接收中央氣象署發布的強震即時警報與地震報告。",
  ],
  "ui.welcome.unlock": [
    "El navegador necesita un clic antes de poder sonar. Tras pulsar «Comenzar» se activan la alarma y los anuncios por voz.",
    "瀏覽器要先點一下頁面才能發出聲音。按「開始使用」後，警報音效與語音播報才會啟用。",
  ],
  "ui.welcome.start": ["Comenzar", "開始使用"],
  "ui.welcome.github": ["GitHub: código fuente y descargas", "GitHub：原始碼與桌面版下載"],
  "ui.welcome.disclaimer": [
    "Información referencial; sigue las indicaciones de FUNVISIS y de Protección Civil.",
    "資訊僅供參考，實際情況請以中央氣象署發布為準。",
  ],

  // --- PiP window controls ---------------------------------------------------
  "ui.pip.focus.main": ["Volver a la ventana principal", "返回主視窗"],
  "ui.pip.close": ["Cerrar la ventana PiP", "關閉子母畫面"],

  // --- station picker ------------------------------------------------------------
  "ui.picker.loading": ["Cargando la lista de estaciones; vuelve a abrir la configuración en un momento", "測站清單載入中，請稍後再開啟設定"],
  "ui.picker.station": ["Estación", "測站"],
  "ui.picker.placeholder": ["Selecciona", "請選擇"],
  "ui.picker.title": ["Elegir estación", "選擇測站"],
  "ui.picker.city": ["Entidad", "縣市"],
  "ui.picker.town": ["Municipio", "鄉鎮市區"],
  "ui.picker.count": ["{n} estaciones", "{n} 站"],

  // --- settings ---------------------------------------------------------------------
  "ui.settings.title": ["Configuración", "設定"],
  "ui.settings.brand": ["VREM", "TREM Lite"],
  "ui.settings.loading": ["Cargando…", "載入中…"],
  "ui.settings.close": ["Cerrar", "關閉"],
  "ui.settings.minimize": ["Minimizar", "最小化"],
  "ui.settings.tab.general": ["General", "一般"],
  "ui.settings.tab.alerts": ["Alertas", "警報"],
  "ui.settings.tab.sound": ["Sonido", "音效"],
  "ui.settings.tab.about": ["Acerca de", "關於"],

  "ui.settings.station.group": ["Mi estación", "我的測站"],
  "ui.settings.station.note": [
    "La pantalla principal muestra la intensidad y la aceleración de esta estación.",
    "主畫面顯示這個測站的即時震度與加速度。",
  ],
  "ui.settings.group.map": ["Mapa", "地圖"],
  "ui.settings.idle.label": ["Lo que se muestra sin sismos", "無地震時顯示"],
  "ui.settings.idle.hint": [
    "Lo que el mapa muestra por defecto cuando no hay alerta temprana, detección ni reporte rápido de intensidad.",
    "沒有地震預警、檢知或震度速報時，地圖上預設看到的內容",
  ],
  "ui.settings.idle.report": ["Reporte sísmico", "地震報告"],
  "ui.settings.idle.rts": ["Estaciones en tiempo real (RTS)", "即時測站（RTS）"],
  "ui.settings.autozoom.label": ["Autoencuadre ante eventos", "自動縮放到事件"],
  "ui.settings.autozoom.hint": [
    "Con alerta temprana, detección o reporte, el mapa se mueve solo hacia la zona del evento.",
    "有地震預警、檢知或報告時，地圖自動移到相關區域",
  ],
  "ui.settings.group.system": ["Sistema", "系統"],
  "ui.settings.autostart.label": ["Iniciar con el sistema", "開機時自動啟動"],
  "ui.settings.autostart.hint": ["Arranca en segundo plano al iniciar sesión, minimizado en la bandeja", "登入後在背景啟動，縮在系統匣"],

  "ui.settings.group.front": ["Traer la ventana principal al frente", "跳出主視窗"],
  "ui.settings.group.front.note": [
    "Si la ventana principal está minimizada u oculta, estos eventos la traen al frente.",
    "主視窗縮小或隱藏時，發生以下事件會把它叫回前景。",
  ],
  "ui.settings.windowevent.eew": ["Alerta temprana", "地震預警"],
  "ui.settings.windowevent.detect": ["Detección", "地震檢知"],
  "ui.settings.windowevent.rts.intensity": ["Reporte rápido de intensidad", "震度速報"],
  "ui.settings.windowevent.report": ["Reporte sísmico", "地震報告"],

  "ui.settings.group.speech": ["Voz", "語音"],
  "ui.settings.tts.label": ["Anuncios por voz", "語音播報"],
  "ui.settings.tts.hint": [
    "Lee en voz alta la alerta temprana, el reporte rápido de intensidad y el reporte sísmico",
    "朗讀地震預警、震度速報與地震報告的內容",
  ],

  "ui.settings.sounds.group.eew": ["Alerta temprana", "地震預警"],
  "ui.settings.sounds.eew.label": ["Alerta temprana", "地震預警"],
  "ui.settings.sounds.eew.when": ["Al recibir una alerta temprana", "收到地震預警時"],
  "ui.settings.sounds.eew2.label": ["Alerta sísmica urgente", "緊急地震速報"],
  "ui.settings.sounds.eew2.when": ["Cuando el aviso sube a alerta", "預警升級為警報時"],
  "ui.settings.sounds.update.label": ["Aviso actualizado", "預警更新"],
  "ui.settings.sounds.update.when": ["Cuando el contenido del aviso se actualiza", "預警內容更新時"],
  "ui.settings.sounds.group.detect": ["Detección", "地震檢知"],
  "ui.settings.sounds.shindo0.label": ["Detección leve", "檢知・弱"],
  "ui.settings.sounds.shindo0.when": ["Una estación detectó sacudida", "測站偵測到搖晃"],
  "ui.settings.sounds.shindo1.label": ["Detección moderada", "檢知・中"],
  "ui.settings.sounds.shindo1.when": ["Intensidad de estación {roman} o más", "測站震度 2 以上"],
  "ui.settings.sounds.shindo2.label": ["Detección fuerte", "檢知・強"],
  "ui.settings.sounds.shindo2.when": ["Intensidad de estación {roman} o más", "測站震度 4 以上"],
  "ui.settings.sounds.pga1.label": ["Aceleración moderada", "加速度・中"],
  "ui.settings.sounds.pga1.when": ["Aceleración de estación sobre 8 gal", "測站加速度超過 8 gal"],
  "ui.settings.sounds.pga2.label": ["Aceleración fuerte", "加速度・強"],
  "ui.settings.sounds.pga2.when": ["Aceleración de estación sobre 200 gal", "測站加速度超過 200 gal"],
  "ui.settings.sounds.group.report": ["Reportes", "報告"],
  "ui.settings.sounds.intensity.label": ["Reporte rápido de intensidad", "震度速報"],
  "ui.settings.sounds.intensity.when": ["Al recibir un reporte rápido o movimiento de período largo", "收到震度速報或長週期地震動時"],
  "ui.settings.sounds.report.label": ["Reporte sísmico", "地震報告"],
  "ui.settings.sounds.report.when": ["Al recibir un reporte sísmico", "收到地震報告時"],
  "ui.settings.preview": ["Probar", "試聽"],

  "ui.settings.group.version": ["Versión", "版本"],
  "ui.settings.version.note": ["Las versiones nuevas se descargan en segundo plano", "新版本會在背景自動下載。"],
  "ui.settings.version.web": ["web", "網頁版"],
  "ui.settings.check.update": ["Buscar actualizaciones", "檢查更新"],
  "ui.settings.save.failed": ["No se pudo guardar: {error}", "儲存失敗：{error}"],
  "ui.settings.autostart.failed": ["No se pudo cambiar el inicio con el sistema: {error}", "開機啟動設定失敗：{error}"],
  "ui.settings.checking": ["Buscando actualizaciones…", "正在檢查更新…"],
  "ui.settings.downloading": ["Descargando actualización…{progress}", "下載更新中…{progress}"],
  "ui.settings.update.staged": ["Se descargó {version}; se aplicará al reiniciar", "已下載 {version}，下次啟動時更新"],
  "ui.settings.uptodate": ["Ya tienes la versión más reciente ({version})", "已是最新版本（{version}）"],
  "ui.settings.update.failed": ["Falló la búsqueda de actualizaciones: {error}", "檢查更新失敗：{error}"],
  "ui.settings.autorestart.label": ["Reiniciar automáticamente para aplicar la actualización", "自動重新啟動以完成更新"],
  "ui.settings.autorestart.hint": [
    "Tras descargar, reinicia y aplica cuando no haya un sismo en curso; si lo desactivas, se aplica la próxima vez que abras la app",
    "新版本下載後，在沒有地震事件時自動重新啟動並套用；關閉則等下次開啟時套用",
  ],
  "ui.settings.system.row": ["Sistema", "系統"],
  "ui.settings.copyinfo.row": ["Incluye la versión y el sistema al reportar problemas", "回報問題時附上版本與系統"],
  "ui.settings.copy": ["Copiar", "複製"],
  "ui.settings.copied": ["Información de versión copiada", "已複製版本資訊"],
  "ui.settings.copy.failed": ["No se pudo copiar", "複製失敗"],
  "ui.settings.logs.desktop": ["Registros (últimos 7 días, uno por hora)", "日誌（最近 7 天，每小時一份）"],
  "ui.settings.logs.web": ["Registros (en este navegador, últimos 7 días)", "日誌（存在這個瀏覽器，最近 7 天內）"],
  "ui.settings.folder.open": ["Abrir carpeta", "開啟資料夾"],
  "ui.settings.download": ["Descargar", "下載"],
  "ui.settings.folder.failed": ["No se pudo abrir la carpeta de registros", "無法開啟日誌資料夾"],
  "ui.settings.logs.none": ["Aún no hay registros", "還沒有日誌"],

  "ui.settings.group.sources": ["Fuentes de datos", "資料來源"],
  "ui.settings.sources.alerts.label": ["Alerta temprana y reportes sísmicos", "地震預警、地震報告"],
  "ui.settings.sources.alerts.value": ["USGS · EMSC (fuentes autoritativas)", "交通部中央氣象署"],
  "ui.settings.sources.stations.label": ["Estaciones en tiempo real e intensidad", "即時測站、震度速報"],
  "ui.settings.sources.stations.value": ["Red comunitaria VREM · red TREM de ExpTech Studio", "ExpTech Studio（TREM 測站網）"],

  "ui.settings.group.links": ["Enlaces", "連結"],
  "ui.settings.links.source": ["Código fuente y reporte de problemas", "原始碼與問題回報"],
  "ui.settings.group.contributors": ["Contribuciones", "貢獻者"],
  "ui.settings.contributors.view": ["Ver", "查看"],

  "ui.settings.group.reset": ["Restaurar", "還原"],
  "ui.settings.reset.row": ["Restaurar toda la configuración a los valores por defecto", "將所有設定還原為預設值"],
  "ui.settings.reset.cancel": ["Cancelar", "取消"],
  "ui.settings.reset.confirm": ["Sí, restaurar", "確定還原"],
  "ui.settings.reset.button": ["Restaurar por defecto", "還原預設"],
  "ui.settings.reset.done": ["Configuración restaurada", "已還原預設設定"],

  // --- desktop notifications ------------------------------------------------
  "notice.eew.urgent": ["🚨 Alerta sísmica urgente", "🚨 緊急地震速報"],
  "notice.eew.warning": ["⚠️ Aviso sísmico", "⚠️ 地震速報"],
  "notice.eew.title": ["{kind} · informe {n}", "{kind} {n}報"],
  "notice.eew.body": [
    "{time} intensidad máx. estimada {roman}\n{loc} M{mag} {depth}km",
    "{time} 最大預估 {roman}\n{loc} M{mag} {depth}km",
  ],
  "notice.eew.cancel.title": ["⚠️ Aviso sísmico · informe {n} (cancelado)", "⚠️ 地震速報 {n}報（取消）"],
  "notice.eew.cancel.body": ["{time} intensidad máxima estimada desconocida\n{loc}", "{time} 最大預估不明\n{loc}"],
  "notice.trigger.strong": ["🟥 Sismo fuerte detectado", "🟥 強震檢測"],
  "notice.trigger.mid": ["🟧 Vibración detectada", "🟧 震動檢測"],
  "notice.trigger.soft": ["🟩 Reacción leve", "🟩 弱反應"],
  "notice.trigger.body": ["Atención a la información que siga.", "請注意今後的資訊。"],
  "notice.report.local": ["sismo menor perceptible", "小區域有感地震"],
  "notice.report.updated": ["Reporte sísmico actualizado", "地震報告更新"],
  "notice.report.new": ["Reporte sísmico", "地震報告"],
  "notice.report.body": [
    "{time} {loc} M{mag}, intensidad máxima {roman} en {county}.",
    "{time} {loc} M{mag}，{county}最大震度{roman}。",
  ],
  "notice.intensity.title": ["📨 Reporte rápido de intensidad [{time}]", "📨 震度速報 [{time}]"],
  "notice.intensity.body": ["intensidad {roman}: {cities}", "震度{roman} {cities}"],
  "notice.lpgm.title": ["🔔 Movimiento de período largo", "🔔 長週期地震動"],
  "notice.lpgm.body": [
    "{city} observó el nivel máximo {level} de movimiento de período largo.",
    "{city}觀測到最大長週期地震動階級{max}。",
  ],

  // --- speech (the TTS copy; the voice rides with the text) -----------------
  "speech.time": [
    "{date} del mes {month}, a las {hour} horas con {minute} minutos",
    "{month}月{date}日{hour}點{minute}分",
  ],
  "speech.report.new": ["Reporte sísmico", "地震報告"],
  "speech.report.updated": ["Reporte sísmico actualizado", "地震報告更新"],
  "speech.report.max.intensity": ["ocurrió un sismo con intensidad máxima {roman}", "發生最大震度 {roman} 地震"],
  "speech.report.epicentre": ["epicentro en {loc}", "震央位於 {loc}"],
  "speech.report.depth": ["profundidad de {depth} kilómetros", "震央深度為 {depth}公里"],
  "speech.report.magnitude": ["magnitud {mag}", "地震規模為 {mag}"],
  "speech.report.area.first": ["con intensidad {roman} en {places}", "這次地震，最大震度 {roman} 地區 {places}"],
  "speech.report.area.more": ["además, intensidad {roman} en {places}", "此外，震度 {roman} 地區 {places}"],
  "speech.report.area.extra": ["intensidad {roman} en {places}", "震度 {roman} 地區 {places}"],
  "speech.lpgm.head": [
    "Información de movimiento de período largo: {time}, {city} observó el nivel máximo {level}",
    "長週期地震動觀測資訊，{time}，{city}觀測到最大長週期地震動階級{level}",
  ],
  "speech.lpgm.area.first": ["con nivel {level} de período largo en {places}", "這次地震，最大長週期地震動階級 {level} 地區 {places}"],
  "speech.lpgm.area.more": ["además, nivel {level} en {places}", "此外，長週期地震動階級 {level} 地區 {places}"],
  "speech.lpgm.area.extra": ["nivel {level} en {places}", "長週期地震動階級 {level} 地區 {places}"],
  "speech.eew.area.alert": [
    "Alerta sísmica urgente: {places}. Protéjanse de las sacudidas fuertes.",
    "緊急地震速報，{places}，慎防強烈搖晃",
  ],
  "speech.intensity.head": ["Reporte rápido de intensidad: intensidad {roman}", "震度速報，震度{roman}"],
  "speech.intensity.places": [", en {places}", "，{places}"],
  "speech.eew.loc.event": ["{loc}: ocurrió un sismo", "{loc}發生地震"],
  "speech.unknown": ["desconocida", "不明"],
  "speech.max.estimate": ["intensidad máxima estimada {roman}", "預估最大震度{intensity}"],
} as const satisfies Record<string, Entry>;

export type MessageKey = keyof typeof DICT;

/** Every key, in declaration order. Used by the parity and leak tests. */
export const KEYS = Object.keys(DICT) as MessageKey[];

export interface TranslateVars {
  [name: string]: string | number;
}

/** Substitute {name} placeholders. An unknown placeholder is left visible
 *  rather than blanked — a missing value must be noticeable, same as web. */
function interpolate(template: string, vars: TranslateVars | undefined): string {
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (whole, name: string) =>
    name in vars ? String(vars[name]) : whole,
  );
}

export type Translator = (key: MessageKey, vars?: TranslateVars) => string;

/** The shell speaks exactly one language: es-VE, the app own (PRIMARY).
 *  Resolution is fixed: the es slot; an EMPTY or missing es slot returns the
 *  key itself — loud, visible, test-caught — and NEVER the retained zh-TW
 *  slot, which exists as data so upstream wording stays recoverable, not as
 *  a fallback that could put Chinese back on a volunteer screen. */
function translate(dict: Record<string, Entry>, key: string, vars?: TranslateVars): string {
  const es = dict[key]?.[0];
  return es ? interpolate(es, vars) : key;
}

/** The app translator, over the shipped dictionary. */
export const t: Translator = (key, vars) => translate(DICT as Record<string, Entry>, key, vars);

/** Build a translator over a given dictionary — the seam the tests use to
 *  prove the fail-loud rule against broken data without shipping broken data. */
export function makeTranslator(dict: Record<string, Entry>): Translator {
  return (key, vars) => translate(dict, String(key), vars);
}
