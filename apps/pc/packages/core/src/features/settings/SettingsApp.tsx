import { useEffect, useId, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { getVersion } from "@tauri-apps/api/app";
import { Channel, invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { disable as disableAutostart, enable as enableAutostart } from "@tauri-apps/plugin-autostart";
import { arch, type as osType, version as osVersion } from "@tauri-apps/plugin-os";
import { BellRing, ChevronDown, Copy, Download, FolderOpen, Info, Minus, Play, SlidersHorizontal, Volume2, X } from "lucide-react";

import { region, regionReady } from "@/domain/region";
import { search_loc_name } from "@/domain/utils";
import { STATION_CACHE_KEY } from "@/features/data/resource";
import { preview } from "@/lib/audioClient";
import { loadConfig, onConfigUpdated, resetConfig, writeConfig } from "@/lib/config";
import { AUDIO, INTENSITY_LIST } from "@/lib/constants";
import { inTauri } from "@/lib/env";
import { exportLogs } from "@/lib/logStore";
import type { IdleMap, Station, TremConfig } from "@/lib/types";
import { versionLabel } from "@/lib/version";
import { t } from "@/vrem/i18n";

import { StationPicker, type CityStations } from "./StationPicker";

/**
 * The settings window. Four pages, each only what is used:
 *
 *   一般  the station shown on the map, what an idle map shows, starting
 *         with the system, the map's automatic zoom
 *   警報  which events bring the window forward, speech announcements
 *   音效  each sound effect, on or off
 *   關於  version and updates, data sources, links, and the reset
 *
 * Every change is saved at once (config.rs broadcasts it to the main window).
 * The page also follows changes made elsewhere — the main window moves the
 * station when its list changes — so it never writes back an old copy.
 *
 * The web has no second window: the same page opens over the map
 * (`SettingsModal`), without what only the desktop does — bringing a window
 * forward, starting with the system, updating itself.
 */
const TABS = [
  { id: "general", label: t("ui.settings.tab.general"), icon: SlidersHorizontal },
  { id: "alerts", label: t("ui.settings.tab.alerts"), icon: BellRing },
  { id: "sound", label: t("ui.settings.tab.sound"), icon: Volume2 },
  { id: "about", label: t("ui.settings.tab.about"), icon: Info },
] as const;
type TabId = (typeof TABS)[number]["id"];

/** The sound effects by group: [config key, name, when it plays, clip]. */
const SOUNDS: [string, [string, string, string, string][]][] = [
  [
    t("ui.settings.sounds.group.eew"),
    [
      ["sound-effects-EEW", t("ui.settings.sounds.eew.label"), t("ui.settings.sounds.eew.when"), AUDIO.EEW],
      ["sound-effects-EEW2", t("ui.settings.sounds.eew2.label"), t("ui.settings.sounds.eew2.when"), AUDIO.ALERT],
      ["sound-effects-Update", t("ui.settings.sounds.update.label"), t("ui.settings.sounds.update.when"), AUDIO.UPDATE],
    ],
  ],
  [
    t("ui.settings.sounds.group.detect"),
    [
      ["sound-effects-Shindo0", t("ui.settings.sounds.shindo0.label"), t("ui.settings.sounds.shindo0.when"), AUDIO.SHINDO0],
      ["sound-effects-Shindo1", t("ui.settings.sounds.shindo1.label"), t("ui.settings.sounds.shindo1.when", { roman: INTENSITY_LIST[2] }), AUDIO.SHINDO1],
      ["sound-effects-Shindo2", t("ui.settings.sounds.shindo2.label"), t("ui.settings.sounds.shindo2.when", { roman: INTENSITY_LIST[4] }), AUDIO.SHINDO2],
      ["sound-effects-PGA1", t("ui.settings.sounds.pga1.label"), t("ui.settings.sounds.pga1.when"), AUDIO.PGA1],
      ["sound-effects-PGA2", t("ui.settings.sounds.pga2.label"), t("ui.settings.sounds.pga2.when"), AUDIO.PGA2],
    ],
  ],
  [
    t("ui.settings.sounds.group.report"),
    [
      ["sound-effects-PAlert", t("ui.settings.sounds.intensity.label"), t("ui.settings.sounds.intensity.when"), AUDIO.INTENSITY],
      ["sound-effects-Report", t("ui.settings.sounds.report.label"), t("ui.settings.sounds.report.when"), AUDIO.REPORT],
    ],
  ],
];

const WINDOW_EVENTS: [string, string][] = [
  ["show-window-eew", t("ui.settings.windowevent.eew")],
  ["show-window-detect", t("ui.settings.windowevent.detect")],
  ["show-window-rts-intensity", t("ui.settings.windowevent.rts.intensity")],
  ["show-window-report", t("ui.settings.windowevent.report")],
];

const REPO = "https://github.com/ExpTechTW/TREM-Lite";

function loadCachedStations(): Record<string, Station> {
  try {
    const cached = localStorage.getItem(STATION_CACHE_KEY);
    return cached ? (JSON.parse(cached) as Record<string, Station>) : {};
  } catch {
    return {};
  }
}

export function SettingsApp({ onClose }: { onClose?: () => void }) {
  const [tab, setTab] = useState<TabId>(() => {
    const savedTab = localStorage.getItem("setting-tab");
    return TABS.find((t) => t.id === savedTab)?.id ?? "general";
  });
  const [config, setConfig] = useState<TremConfig | null>(null);
  const [version, setVersion] = useState("");
  const [system] = useState(() => {
    if (!inTauri) return "";
    try {
      return `${osType()} ${osVersion()} (${arch()})`;
    } catch {
      return ""; // unavailable for a moment during a dev reload
    }
  });
  const [status, setStatus] = useState("");
  const [confirmReset, setConfirmReset] = useState(false);
  const [regionLoaded, setRegionLoaded] = useState(false);
  const [stationData] = useState(loadCachedStations);

  useEffect(() => {
    void loadConfig(true).then(setConfig);
    const unlisten = onConfigUpdated(setConfig);
    void regionReady.then(() => setRegionLoaded(true));
    if (inTauri) {
      void getVersion()
        .then((v) => setVersion(versionLabel(v)))
        .catch(() => {});
    }
    return () => void unlisten.then((un) => un());
  }, []);

  // A message fades after a few seconds.
  useEffect(() => {
    if (!status) return;
    const timer = setTimeout(() => setStatus(""), 3500);
    return () => clearTimeout(timer);
  }, [status]);

  const station = config ? String(config["realtime-station-id"]) : "";
  const stationTree = useMemo(() => stationsByPlace(stationData, station, regionLoaded), [stationData, station, regionLoaded]);

  if (!config) {
    return <div className="settings-loading">{t("ui.settings.loading")}</div>;
  }

  const save = (next: TremConfig) => {
    setConfig(next);
    void writeConfig(next).catch((error) => setStatus(t("ui.settings.save.failed", { error: String(error) })));
  };
  const check = (key: string) => !!config["check-box"][key];
  const setCheck = (key: string, value: boolean) =>
    save({ ...config, "check-box": { ...config["check-box"], [key]: value } });

  const selectTab = (next: TabId) => {
    setTab(next);
    setConfirmReset(false);
    localStorage.setItem("setting-tab", next);
  };

  const toggleAutostart = async (on: boolean) => {
    try {
      if (inTauri) await (on ? enableAutostart() : disableAutostart());
      setCheck("other-auto-start", on);
    } catch (error) {
      setStatus(t("ui.settings.autostart.failed", { error: String(error) }));
    }
  };

  const checkUpdate = async () => {
    setStatus(t("ui.settings.checking"));
    try {
      const progress = new Channel<{ downloaded: number; total: number | null }>();
      progress.onmessage = ({ downloaded, total }) =>
        setStatus(t("ui.settings.downloading", { progress: total ? ` ${Math.round((downloaded / total) * 100)}%` : "" }));
      const result = await invoke<{ status: "upToDate"; current: string } | { status: "staged"; version: string }>(
        "update_check",
        { onProgress: progress },
      );
      setStatus(
        result.status === "staged"
          ? t("ui.settings.update.staged", { version: versionLabel(result.version) })
          : t("ui.settings.uptodate", { version: versionLabel(result.current) }),
      );
    } catch (error) {
      setStatus(t("ui.settings.update.failed", { error: String(error) }));
    }
  };

  const copyInfo = async () => {
    const text = `VREM ${version || "(web)"}\n${system || navigator.userAgent}`;
    try {
      await navigator.clipboard.writeText(text);
      setStatus(t("ui.settings.copied"));
    } catch {
      setStatus(t("ui.settings.copy.failed"));
    }
  };

  /** Desktop: the log folder. Web: every hour kept, in one file. */
  const openLogs = async () => {
    if (inTauri) {
      try {
        await invoke("logs_open");
      } catch {
        setStatus(t("ui.settings.folder.failed"));
      }
      return;
    }
    const text = await exportLogs();
    if (!text) return setStatus(t("ui.settings.logs.none"));
    const d = new Date();
    const two = (n: number) => String(n).padStart(2, "0");
    const stamp = `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}`;
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
    link.download = `trem-lite-${stamp}.log`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
  };

  const reset = async () => {
    setConfirmReset(false);
    setConfig(await resetConfig());
    setStatus(t("ui.settings.reset.done"));
  };

  return (
    <div className={onClose ? "settings-shell is-embedded" : "settings-shell"}>
      <aside className="settings-sidebar" data-tauri-drag-region>
        <div className="settings-brand" data-tauri-drag-region>
          {t("ui.settings.brand")}
        </div>
        <nav>
          {TABS.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              className={tab === id ? "is-active" : undefined}
              onClick={() => selectTab(id)}
            >
              <Icon aria-hidden />
              {label}
            </button>
          ))}
        </nav>
      </aside>

      <main className="settings-main">
        <header className="settings-header" data-tauri-drag-region>
          <h1 data-tauri-drag-region>{TABS.find((t) => t.id === tab)?.label}</h1>
          {onClose ? (
            <div className="settings-window-controls">
              <button type="button" aria-label={t("ui.settings.close")} onClick={onClose}>
                <X />
              </button>
            </div>
          ) : (
            inTauri && (
              <div className="settings-window-controls">
                <button type="button" aria-label={t("ui.settings.minimize")} onClick={() => void getCurrentWindow().minimize()}>
                  <Minus />
                </button>
                <button type="button" aria-label={t("ui.settings.close")} onClick={() => void getCurrentWindow().close()}>
                  <X />
                </button>
              </div>
            )
          )}
        </header>

        <div className="settings-scroll">
          {tab === "general" && (
            <>
              <Group title={t("ui.settings.station.group")} note={t("ui.settings.station.note")}>
                <StationPicker
                  tree={stationTree}
                  value={station}
                  onPick={(id) => save({ ...config, "realtime-station-id": id })}
                />
              </Group>
              <Group title={t("ui.settings.group.map")}>
                <Select
                  label={t("ui.settings.idle.label")}
                  hint={t("ui.settings.idle.hint")}
                  value={config["idle-map"] === "rts" ? "rts" : "report"}
                  options={[
                    ["report", t("ui.settings.idle.report")],
                    ["rts", t("ui.settings.idle.rts")],
                  ]}
                  onChange={(value) => save({ ...config, "idle-map": value })}
                />
                <Toggle
                  label={t("ui.settings.autozoom.label")}
                  hint={t("ui.settings.autozoom.hint")}
                  checked={!check("graphics-block-auto-zoom")}
                  onChange={(on) => setCheck("graphics-block-auto-zoom", !on)}
                />
              </Group>
              {inTauri && (
                <Group title={t("ui.settings.group.system")}>
                  <Toggle
                    label={t("ui.settings.autostart.label")}
                    hint={t("ui.settings.autostart.hint")}
                    checked={check("other-auto-start")}
                    onChange={(on) => void toggleAutostart(on)}
                  />
                </Group>
              )}
            </>
          )}

          {tab === "alerts" && (
            <>
              {inTauri && (
                <Group title={t("ui.settings.group.front")} note={t("ui.settings.group.front.note")}>
                  {WINDOW_EVENTS.map(([key, label]) => (
                    <Toggle key={key} label={label} checked={check(key)} onChange={(on) => setCheck(key, on)} />
                  ))}
                </Group>
              )}
              <Group title={t("ui.settings.group.speech")}>
                <Toggle
                  label={t("ui.settings.tts.label")}
                  hint={t("ui.settings.tts.hint")}
                  checked={check("other-tts")}
                  onChange={(on) => setCheck("other-tts", on)}
                />
              </Group>
            </>
          )}

          {tab === "sound" &&
            SOUNDS.map(([group, sounds]) => (
              <Group key={group} title={group}>
                {sounds.map(([key, label, hint, clip]) => (
                  <Toggle
                    key={key}
                    label={label}
                    hint={hint}
                    checked={check(key)}
                    onChange={(on) => setCheck(key, on)}
                    extra={<PreviewButton sound={clip} />}
                  />
                ))}
              </Group>
            ))}

          {tab === "about" && (
            <>
              <Group title={t("ui.settings.group.version")} note={inTauri ? t("ui.settings.version.note") : undefined}>
                <Row label={t("ui.settings.brand")}>
                  <div className="settings-actions">
                    <span className="settings-value">{version || t("ui.settings.version.web")}</span>
                    {inTauri && (
                      <button type="button" onClick={() => void checkUpdate()}>
                        {t("ui.settings.check.update")}
                      </button>
                    )}
                  </div>
                </Row>
                {inTauri && (
                  <Toggle
                    label={t("ui.settings.autorestart.label")}
                    hint={t("ui.settings.autorestart.hint")}
                    checked={check("update-auto-restart")}
                    onChange={(on) => setCheck("update-auto-restart", on)}
                  />
                )}
                {system && (
                  <Row label={t("ui.settings.system.row")}>
                    <span className="settings-value">{system}</span>
                  </Row>
                )}
                <Row label={t("ui.settings.copyinfo.row")}>
                  <button type="button" onClick={() => void copyInfo()}>
                    <Copy aria-hidden />
                    {t("ui.settings.copy")}
                  </button>
                </Row>
                <Row label={inTauri ? t("ui.settings.logs.desktop") : t("ui.settings.logs.web")}>
                  <button type="button" onClick={() => void openLogs()}>
                    {inTauri ? <FolderOpen aria-hidden /> : <Download aria-hidden />}
                    {inTauri ? t("ui.settings.folder.open") : t("ui.settings.download")}
                  </button>
                </Row>
              </Group>
              <Group title={t("ui.settings.group.sources")}>
                <Row label={t("ui.settings.sources.alerts.label")}>
                  <span className="settings-value">{t("ui.settings.sources.alerts.value")}</span>
                </Row>
                <Row label={t("ui.settings.sources.stations.label")}>
                  <span className="settings-value">{t("ui.settings.sources.stations.value")}</span>
                </Row>
              </Group>
              <Group title={t("ui.settings.group.links")}>
                <Row label={t("ui.settings.links.source")}>
                  <a href={REPO} target="_blank" rel="noreferrer">
                    GitHub
                  </a>
                </Row>
                <Row label={t("ui.settings.group.contributors")}>
                  <a href={`${REPO}/graphs/contributors`} target="_blank" rel="noreferrer">
                    {t("ui.settings.contributors.view")}
                  </a>
                </Row>
              </Group>
              <Group title={t("ui.settings.group.reset")}>
                <Row label={t("ui.settings.reset.row")}>
                  {confirmReset ? (
                    <div className="settings-actions">
                      <button type="button" onClick={() => setConfirmReset(false)}>
                        {t("ui.settings.reset.cancel")}
                      </button>
                      <button type="button" className="is-danger" onClick={() => void reset()}>
                        {t("ui.settings.reset.confirm")}
                      </button>
                    </div>
                  ) : (
                    <button type="button" className="is-danger" onClick={() => setConfirmReset(true)}>
                      {t("ui.settings.reset.button")}
                    </button>
                  )}
                </Row>
              </Group>
            </>
          )}
        </div>

        {status && (
          <div className="settings-toast" role="status">
            {status}
          </div>
        )}
      </main>
    </div>
  );
}

/**
 * The settings page over the map, for the web. Esc or a click outside closes
 * it. Portalled to <body>: under the nav bar it would stay within the bar's
 * stacking context, below the map's other overlays.
 */
export function SettingsModal({ onClose }: { onClose: () => void }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return createPortal(
    <div
      className="settings-modal"
      role="dialog"
      aria-modal="true"
      aria-label={t("ui.settings.title")}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <SettingsApp onClose={onClose} />
    </div>,
    document.body,
  );
}

function Group({ title, note, children }: { title: string; note?: string; children: React.ReactNode }) {
  return (
    <section className="settings-group">
      <h2>{title}</h2>
      <div className="settings-card">{children}</div>
      {note && <p className="settings-note">{note}</p>}
    </section>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="settings-row">
      <span className="settings-label">{label}</span>
      {children}
    </div>
  );
}

/** 試聽: plays the clip once; a second press cuts the first off. */
function PreviewButton({ sound }: { sound: string }) {
  return (
    <button type="button" className="settings-preview" onClick={() => preview(sound)}>
      <Play aria-hidden />
      {t("ui.settings.preview")}
    </button>
  );
}

/**
 * The stations to choose from, by city and town in the region table's order
 * (north to south). Only those the server takes data from (`work`): a station
 * out of service would show nothing. The one chosen is listed even so.
 */
function stationsByPlace(stations: Record<string, Station>, chosen: string, regionLoaded: boolean): CityStations[] {
  if (!regionLoaded) return [];
  const byTown = new Map<string, string[]>();
  for (const [id, s] of Object.entries(stations)) {
    if (s.work === false && id !== chosen) continue;
    const code = s.info.at(-1)?.code;
    const place = code ? search_loc_name(code) : null;
    if (!place) continue;
    const key = `${place.city}|${place.town}`;
    byTown.set(key, [...(byTown.get(key) ?? []), id]);
  }
  return Object.keys(region).flatMap((city) => {
    const towns = Object.keys(region[city]).flatMap((town) => {
      const ids = byTown.get(`${city}|${town}`);
      return ids ? [{ town, ids: ids.sort() }] : [];
    });
    return towns.length ? [{ city, towns }] : [];
  });
}

function Select({
  label,
  hint,
  value,
  options,
  onChange,
}: {
  label: string;
  hint?: string;
  value: IdleMap;
  options: readonly (readonly [IdleMap, string])[];
  onChange: (value: IdleMap) => void;
}) {
  const id = useId();
  return (
    <div className="settings-row settings-select-row">
      <label htmlFor={id} className="settings-label">
        {label}
        {hint && <small>{hint}</small>}
      </label>
      <div className="settings-select-wrap">
        <select
          id={id}
          className="settings-select"
          value={value}
          onChange={(event) => {
            const next = event.target.value;
            if (next === "report" || next === "rts") onChange(next);
          }}
        >
          {options.map(([option, text]) => (
            <option key={option} value={option}>
              {text}
            </option>
          ))}
        </select>
        <ChevronDown aria-hidden />
      </div>
    </div>
  );
}

function Toggle({
  label,
  hint,
  checked,
  onChange,
  extra,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  /** Placed between the label and the switch, outside the label's click. */
  extra?: React.ReactNode;
}) {
  const id = useId();
  return (
    <div className="settings-row settings-toggle-row">
      <label htmlFor={id} className="settings-label">
        {label}
        {hint && <small>{hint}</small>}
      </label>
      {extra}
      <input
        id={id}
        type="checkbox"
        role="switch"
        className="settings-switch"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
      />
    </div>
  );
}
