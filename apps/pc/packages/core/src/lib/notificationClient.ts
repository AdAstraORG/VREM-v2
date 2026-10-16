/** Desktop notifications ported from legacy core/audio.js. */
import {
  isPermissionGranted,
  requestPermission,
  sendNotification,
} from "@tauri-apps/plugin-notification";

import { formatTimestamp, int_to_string, search_loc_name } from "@/domain/utils";
import { inTauri } from "./env";
import { events } from "./events";
import { createLogger } from "./logger";
import type { EewData, ReportListItem } from "./types";
import { variable } from "./variable";
import { t } from "@/vrem/i18n";
import { VREM_AUTHOR } from "@/vrem/record";

let initialized = false;
let permission: boolean | null = null;

const log = createLogger("notify");

export async function sendDesktopNotification(title: string, body: string): Promise<void> {
  if (!inTauri) return;
  try {
    if (permission == null) {
      permission = await isPermissionGranted();
      if (!permission) permission = (await requestPermission()) === "granted";
      if (!permission) log.warn("系統通知權限被拒：之後不會跳出系統通知");
    }
    if (permission) {
      log.info(`系統通知：${title}｜${body.replace(/\n/g, " ")}`);
      sendNotification({ title, body });
    } else {
      log.debug(`沒有通知權限，略過：${title}`);
    }
  } catch (e) {
    // Notifications are supplementary; a denied OS permission must not affect alerts.
    log.warn(`系統通知送不出去（${title}）：`, e);
  }
}

function reportMaximum(report: ReportListItem): { intensity: number; county: string } {
  let intensity = 0;
  let county = "";
  for (const [name, value] of Object.entries(report.list ?? {})) {
    if (value.int > intensity) {
      intensity = value.int;
      county = name;
    }
  }
  return { intensity, county };
}

function intensityCities(area: Record<number, number[]>): { intensity: number; cities: string[] } {
  const intensity = Math.max(0, ...Object.keys(area).map(Number));
  const cities = new Set<string>();
  for (const code of area[intensity] ?? []) {
    const location = search_loc_name(code);
    if (location) cities.add(location.city);
  }
  return { intensity, cities: [...cities] };
}

export function initNotifications(): void {
  if (initialized) return;
  initialized = true;

  const eewNotice = (data: EewData) => {
    // VREM-authored alerts are announced by @/vrem/appPush with the push
    // contract's grammar and ladder (docs/push.md); this upstream renderer
    // keeps the Taiwan announcements, which are inert while the only author
    // is VREM-NET.
    if (data.author === VREM_AUTHOR) return;
    const kind = data.status === 1 ? t("notice.eew.urgent") : t("notice.eew.warning");
    void sendDesktopNotification(
      t("notice.eew.title", { kind, n: data.serial }),
      t("notice.eew.body", {
        time: formatTimestamp(data.eq.time),
        roman: int_to_string(data.eq.max),
        loc: data.eq.loc,
        mag: data.eq.mag,
        depth: data.eq.depth,
      }),
    );
  };

  events.on("EewRelease", ({ data }) => eewNotice(data));
  events.on("EewUpdate", ({ data }) => eewNotice(data));
  events.on("EewCancel", ({ data }) => {
    if (data.author === VREM_AUTHOR) return; // see eewNotice
    void sendDesktopNotification(
      t("notice.eew.cancel.title", { n: data.serial }),
      t("notice.eew.cancel.body", { time: formatTimestamp(data.eq.time), loc: data.eq.loc }),
    );
  });

  events.on("RtsShindo2", () => void sendDesktopNotification(t("notice.trigger.strong"), t("notice.trigger.body")));
  events.on("RtsShindo1", () => void sendDesktopNotification(t("notice.trigger.mid"), t("notice.trigger.body")));
  events.on("RtsShindo0", () => void sendDesktopNotification(t("notice.trigger.soft"), t("notice.trigger.body")));

  events.on("ReportRelease", ({ data, update }) => {
    const maximum = reportMaximum(data);
    const id = data.id.split("-")[0];
    const label = id.includes("000") ? t("notice.report.local") : id;
    void sendDesktopNotification(
      `🔔 ${update ? t("notice.report.updated") : t("notice.report.new")} [${label}]`,
      t("notice.report.body", {
        time: formatTimestamp(data.time),
        loc: data.loc,
        mag: data.mag.toFixed(1),
        county: maximum.county,
        roman: int_to_string(maximum.intensity),
      }),
    );
  });

  const intensityNotice = (data: { id: number; max: number; area: Record<number, number[]> }) => {
    if (variable.cache.intensity.max >= data.max) return;
    const maximum = intensityCities(data.area);
    void sendDesktopNotification(
      t("notice.intensity.title", { time: formatTimestamp(data.id) }),
      t("notice.intensity.body", { roman: int_to_string(maximum.intensity), cities: maximum.cities.join(", ") }),
    );
  };
  events.on("IntensityRelease", ({ data }) => intensityNotice(data));
  events.on("IntensityUpdate", ({ data }) => intensityNotice(data));

  events.on("LpgmRelease", ({ data }) => {
    let max = 0;
    let city = "";
    for (const item of data.list) {
      if (item.lpgm <= max) continue;
      const station = variable.legacyStation?.[item.id]?.info.at(-1);
      const location = station ? search_loc_name(station.code) : null;
      max = item.lpgm;
      city = location?.city ?? city;
    }
    void sendDesktopNotification(t("notice.lpgm.title"), t("notice.lpgm.body", { city, level: max }));
  });
}
