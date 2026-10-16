/** Core domain types — loosely modeled from the ExpTech API payloads. */

import type { FeltStreamReport } from "@/vrem/felt";

export interface Eq {
  lat: number;
  lon: number;
  depth: number;
  mag: number;
  max: number;
  loc: string;
  time: number;
  area?: Record<number, number[]>;
}

export interface EewData {
  id: string;
  author: string;
  serial: number;
  status: number; // 0 warn, 1 alert, 3 cancel
  final?: number;
  eq: Eq;
  time?: number;
  dist?: { p_dist: number; s_dist: number; s_t: number };
  // lifecycle flags set by DataManager
  EewEnd?: boolean;
  status3Time?: number;
}

export interface RtsStation {
  pga: number;
  i: number;
  alert: boolean;
}

export interface RtsData {
  station: Record<string, RtsStation>;
  box: Record<string, number>;
  int: { code: number; i: number }[];
  time: number;
  /** Earthquakes the server is tracking, from rts.v1's `eq` (see data/rtsV1.ts). */
  eq?: RtsEq[];
}

/** One earthquake of rts.v1's `eq`: latitude, longitude, depth in km, origin in unix seconds. */
export type RtsEq = [lat: number, lon: number, depth: number, origin: number];

export interface StationInfo {
  code: number;
  lon: number;
  lat: number;
}

export interface Station {
  info: StationInfo[];
  net?: string;
  work?: boolean;
}

export interface ReportListItem {
  id: string;
  lat: number;
  lon: number;
  depth: number;
  loc: string;
  mag: number;
  time: number;
  trem?: number;
  int?: number;
  /** content fingerprint from the report list — used to detect new reports */
  md5?: string;
  /** The event's own page at the authority that published it (USGS/EMSC),
   *  when one exists. A node detection has none and its row shows no button. */
  sourceUrl?: string;
  /** False for rows a replay cannot honour (VREM records: HTTP replay has no
   *  source). The panel hides its replay control for them. */
  replayable?: boolean;
  list?: Record<string, { int: number; town: Record<string, { int: number; lon: number; lat: number }> }>;
}

/** Envelope used across most events (mirrors the old `ans` shape). */
export interface Ans<T = unknown> {
  data: T;
  [k: string]: unknown;
}

/** What the map shows while no earthquake holds it. */
export type IdleMap = "report" | "rts";

/** Config shape mirrors default.yml. */
export interface TremConfig {
  ver: number;
  /** A hex device id of the rts.v1 station list. */
  "realtime-station-id": string;
  /**
   * Idle map. `report` plots the latest earthquake report (the historical
   * default); `rts` keeps the live station dots and leaves the report off the map.
   */
  "idle-map": IdleMap;
  "check-box": Record<string, boolean>;
}

/** mitt event map — event names preserved from the Electron app. */
export type TremEvents = {
  /** Un reporte "¿Lo sentiste?" aceptado por la NET (event: felt). Un reporte
   *  es una observación, nunca una alerta: sólo alimenta el overlay y su
   *  panel (docs/felt-reports.md). */
  FeltReport: FeltStreamReport;
  MapLoad: void;
  /** 自動聚焦鎖定狀態改變（使用者手動平移/縮放 → true；按定位鈕 → false）。 */
  FocusLockChange: boolean;
  /** EEW 資訊卡（ui.currentEew）內容更新，供 EewInfoBox 事件驅動刷新。 */
  EewDisplayUpdate: void;
  /** 斷線旗標（ui.internetError）改變，供 WarningBanners 事件驅動刷新。 */
  InternetErrorChange: boolean;
  /** An update is downloaded and waits for a restart; its version label. */
  UpdateReady: string;
  /** The main window was hidden (tray, minimised) or shown again. */
  MainWindowHidden: boolean;

  DataRts: Ans<RtsData | null>;
  /** Clears module-local RTS/UI history at a live/replay mode boundary. */
  DataModeReset: void;

  EewRelease: Ans<EewData>;
  EewUpdate: Ans<EewData>;
  EewEnd: Ans<EewData>;
  EewAlert: Ans<EewData>;
  EewCancel: Ans<EewData>;
  EewNewAreaAlert: Ans<{ city_alert_list: string[] }>;

  IntensityRelease: Ans<{ id: number; max: number; area: Record<number, number[]> }>;
  IntensityUpdate: Ans<{ id: number; max: number; area: Record<number, number[]> }>;
  IntensityEnd: Ans<unknown>;

  LpgmRelease: Ans<{ id: number; time: number; list: { id: number; lpgm: number }[] }>;

  /** `update`: a report already released whose earthquake CWA has revised. */
  ReportRelease: Ans<ReportListItem> & { update?: boolean };
  /** An update's announcement is over — spoken, cut off, or never started. */
  ReportSpeechEnd: { id: string };
  /** UI 刷新訊號：報告列表（variable.data.report）內容有更新時發出。 */
  ReportListUpdate: void;
  /** 重播模式切換；reportId 只在由報告列啟動的 HTTP 重播存在。 */
  ReplayStateChange: { active: boolean; reportId?: string };

  RtsPga1: void;
  RtsPga2: void;
  RtsShindo0: void;
  RtsShindo1: void;
  RtsShindo2: void;

  TsunamiRelease: Ans<unknown>;
};
