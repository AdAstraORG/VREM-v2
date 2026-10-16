/**
 * SSE + node polling — the app's one live transport.
 *
 * Everything here is realtime: the SSE stream never ends, and the polling path
 * is kept for the modes that still have a source.
 *
 * ONE stream — VREM-NET's `/stream`. TREM-Lite had two, both ExpTech's:
 *
 *   trem  api/v1/trem/sse?topics=… — RTS + intensity, base64(gzip(…)) frames
 *   eew   api/v2/eq/eew?sse=1      — the agencies' EEWs, plain JSON
 *
 * VREM-NET publishes one (`net/src/index.ts`): `event: record|alert|health`,
 * each `data:` a `StreamEvent`. So the two connections collapse into one. The
 * mapping from a `StreamEvent` to the fork's `EewData` lives in
 * `@/vrem/stream.ts`; this file is the transport and knows no record shape.
 *
 * The connection model is upstream's, unchanged, because none of it is
 * Taiwan-specific: READY_MS (a connect that brings no frame is dropped),
 * STALE_MS (the server heartbeats each 60 s, so 1.5 of them is a dead
 * connection that looks open), doubling backoff to BACKOFF_MAX_MS, and
 * make-before-break handover on a wake or a network change.
 *
 * WHAT THE NET DOES NOT SEND, STATED RATHER THAN IMPLIED
 * ------------------------------------------------------
 * No `: ping` heartbeat, so `adoptServerTime` never fires from here and the
 * clock stays the client's own (`lib/ntp.ts`'s SNTP sync). That is the decided
 * behaviour — the clock is a client concern — and the `:`-comment handling is
 * kept because a comment is valid SSE, not because a ping is expected.
 *
 * The station layer is NOT on the stream. Positions and readings come from
 * `/node/health` and `/node/observations`, polled by the node layer below and
 * joined by `@/vrem/nodes.ts`.
 */

import { HTTP_TIMEOUT } from "@/lib/constants";
import { http } from "@/lib/http";
import { createLogger, fmtBytes, fmtDur } from "@/lib/logger";
import { adoptServerTime, realNow } from "@/lib/ntp";
import { mark } from "@/lib/perf";
import type { RtsData } from "@/lib/types";
import { netUrl } from "@/vrem/net";
import { rtsFromNodes } from "@/vrem/nodes";
import { AlertSerial, dispatchStreamEvent, parseStreamEvent } from "@/vrem/stream";
import type { NodeCoverage, NodeHealthView } from "@/vrem/types";

let sseController: AbortController | null = null;

const log = createLogger("sse");

/**
 * The server comments `: ping` into every stream each 60 s. Silence for one
 * and a half of those means the connection is dead even if it looks open.
 * (VREM-NET sends no ping — see the header — but its health frames arrive
 * every 30 s, well inside this window.)
 */
const STALE_MS = 90_000;
/**
 * A connection is up once it brings its first frame — the `/stream` snapshot
 * arrives immediately, so this only bounds a hung connect. Until then a
 * handover keeps the connection it would replace; a connect that brings
 * nothing in this long is dropped rather than held open alongside it.
 */
const READY_MS = 10_000;
/**
 * Reconnect delays double from `reconnectDelay` up to this. Kept short: the
 * alert path is the point of the app, and a node that comes back must not sit
 * unused for a minute.
 */
const BACKOFF_MAX_MS = 15_000;

/** 每條連線每隔多久在日誌寫一次統計。 */
const SUMMARY_EVERY_MS = 300_000;
/** 心跳間隔超過這個才記警告（伺服器固定 60 秒送一次）。 */
const PING_GAP_WARN_MS = 75_000;
/** 心跳時間戳跟本機（已對時）差超過這麼多秒才記警告。 */
const PING_SKEW_WARN_S = 5;

/** 測站層輪詢的間隔；健康狀態超過這麼久沒更新就算異常。 */
const NODE_POLL_MS = 5000;
const NODE_STALE_MS = NODE_POLL_MS * 3;

let connSeq = 0;

/**
 * 一條連線從撥出到結束的紀錄，照 trem-monitor（live.rs 的 ConnLog）：撥出、HTTP、
 * 問候、心跳、每 5 分鐘的統計，結束時一行總結——被交接或停止收掉的也有，所以
 * 日誌裡每條連線都有頭有尾。
 */
class ConnLog {
  readonly label: string;
  private readonly started = performance.now();
  private ready: number | null = null;
  private readonly frames = new Map<string, { n: number; bytes: number }>();
  private pings = 0;
  private lastPing: number | null = null;
  private lastSummary = performance.now();
  /** 失敗的原因；沒有＝被我們收掉（交接、切模式、進重播）。 */
  outcome: string | null = null;

  constructor(stream: string, url: string) {
    this.label = `${stream}#${++connSeq}`;
    log.info(`${this.label} 撥出 ${url}`);
  }

  since(): string {
    return fmtDur(performance.now() - this.started);
  }

  http(res: Response): void {
    // A browser only shows these where CORS exposes them: named when present.
    const seen = ["x-served-by", "cf-ray"]
      .map((name) => [name, res.headers.get(name)] as const)
      .filter(([, value]) => value)
      .map(([name, value]) => `，${name}=${value}`)
      .join("");
    log.info(`${this.label} HTTP ${res.status}（撥出後 ${this.since()}${seen}）`);
  }

  /** `event: info` 的內容。VREM-NET 沒有問候，這條路徑是為了相容一般 SSE。 */
  greeting(data: string): void {
    log.info(`${this.label} 問候（撥出後 ${this.since()}）：${data}`);
  }

  up(): void {
    this.ready = performance.now();
  }

  frame(kind: string, bytes: number): void {
    const f = this.frames.get(kind) ?? { n: 0, bytes: 0 };
    f.n++;
    f.bytes += bytes;
    this.frames.set(kind, f);
    this.maybeSummary();
  }

  /** `: ping <unix 秒>`：記間隔，順便比對伺服器時間。 */
  ping(text: string): void {
    const now = performance.now();
    if (this.lastPing !== null && now - this.lastPing > PING_GAP_WARN_MS) {
      log.warn(`${this.label} 心跳間隔 ${fmtDur(now - this.lastPing)}（正常 60s）`);
    }
    const ts = Number(text.replace(/^ping\s*/, ""));
    if (Number.isFinite(ts) && ts > 0) {
      const skew = Math.round(realNow() / 1000 - ts);
      if (Math.abs(skew) > PING_SKEW_WARN_S) {
        log.warn(`${this.label} 心跳時間戳跟本機差 ${skew}s（伺服器 ${ts}）：傳輸延遲或時鐘不準`);
        // Only when calibration has not been working (see ntp.ts).
        adoptServerTime(ts * 1000, ` ${this.label} 心跳`);
      }
    }
    this.pings++;
    this.lastPing = now;
    this.maybeSummary();
  }

  private stats(): string {
    const perTopic = [...this.frames].map(([k, f]) => `${k} ${f.n} 筆／${fmtBytes(f.bytes)}`).join("、") || "沒有資料";
    const last = this.lastPing === null ? "" : `，最後一次 ${fmtDur(performance.now() - this.lastPing)} 前`;
    return `${perTopic}；心跳 ${this.pings} 次${last}`;
  }

  private maybeSummary(): void {
    if (performance.now() - this.lastSummary < SUMMARY_EVERY_MS) return;
    this.lastSummary = performance.now();
    log.info(`${this.label} 統計（已連 ${this.since()}）：${this.stats()}`);
  }

  end(): void {
    const why = this.outcome ?? "被收掉（交接、切換模式、進入重播或停止）";
    const write = this.outcome ? log.warn : log.info;
    if (this.ready !== null) {
      write(
        `${this.label} 結束：${why}。歷時 ${this.since()}（連上 ${fmtDur(performance.now() - this.ready)}），${this.stats()}`,
      );
    } else {
      write(`${this.label} 結束（沒連上）：${why}。歷時 ${this.since()}`);
    }
  }
}

/** A frame that failed to process, logged once a minute per error. */
const frameFailures = new Map<string, { at: number; again: number }>();

function frameFailed(label: string, kind: string, e: unknown): void {
  const key = `${kind}|${e instanceof Error ? e.message : String(e)}`;
  const now = performance.now();
  const seen = frameFailures.get(key);
  if (seen && now - seen.at < 60_000) {
    seen.again++;
    return;
  }
  const again = seen?.again ? `（前 60s 又發生 ${seen.again} 次）` : "";
  frameFailures.set(key, { at: now, again: 0 });
  log.error(`${label} 處理 ${kind} 時出錯，連線保留${again}：`, e);
}

/** A stream's state, for the status lights next to the clock (TimeBar). */
interface Health {
  /** The connection in use has had its first frame and has not ended since. */
  up: boolean;
  /** performance.now() of its last byte: a frame or a heartbeat. */
  last: number;
}

const health: Record<string, Health> = {};

/**
 * Whether a path is working. Two names, because TimeBar has two lights
 * (EEW, RTS) and both are real:
 *
 *   eew  — the alert path: the `/stream` connection, connected and heard from
 *          within STALE_MS.
 *   trem — the station path: the node layer, whose last `/node/health` poll
 *          succeeded and is recent.
 *
 * Upstream answered both from two ExpTech SSE connections. VREM has one stream,
 * so the alert light follows it directly and the station light follows the poll
 * that actually produces station data — which is what the RTS light was always
 * about.
 */
export function streamStatus(name: "trem" | "eew"): { ok: boolean; why: string } {
  if (name === "trem") return nodeLayerStatus();
  const h = health["vrem"];
  if (!h?.up) return { ok: false, why: h ? "連線中斷，重連中" : "尚未連線" };
  const quiet = performance.now() - h.last;
  if (quiet > STALE_MS) return { ok: false, why: `${fmtDur(quiet)} 沒有收到任何資料` };
  return { ok: true, why: "" };
}

export function abortAll(): void {
  if (sseController) {
    sseController.abort();
    sseController = null;
  }
  stopNodeLayer();
}

export interface SseHandlers {
  onRts?: (v: RtsData) => void;
  onEew?: (v: unknown) => void;
  onIntensity?: (v: unknown[]) => void;
  reconnectDelay?: number;
  /** Start asleep: kept for the UI's sake. VREM-NET has no filtered variant. */
  background?: boolean;
}

export interface SseManager {
  abort: () => void;
  /** Sleep (true) or wake the station layer's display state. */
  setBackground: (background: boolean) => void;
}

interface SseFrame {
  event?: string;
  data: string;
  /** A `:` comment line — an SSE heartbeat, if the server sends one. */
  comment?: string;
}

/** One SSE block. `:` comments (the server's `: ping`) carry no data. */
function parseFrame(block: string): SseFrame {
  let event: string | undefined;
  let comment: string | undefined;
  const data: string[] = [];
  for (const line of block.split("\n")) {
    if (!line) continue;
    if (line.startsWith(":")) {
      comment = line.slice(1).trim();
      continue;
    }
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "event") event = value;
    else if (field === "data") data.push(value);
  }
  return { event, data: data.join("\n"), comment };
}

/** Splits a byte stream into SSE frames, holding a partial one for the next chunk. */
function frameReader() {
  let buffer = "";
  const decoder = new TextDecoder();
  return (chunk: Uint8Array): SseFrame[] => {
    buffer += decoder.decode(chunk, { stream: true }).replace(/\r/g, "");
    const blocks = buffer.split("\n\n");
    buffer = blocks.pop() ?? "";
    return blocks.map(parseFrame);
  };
}

interface Stream {
  name: string;
  /** Read at every connection, so a reconnect or handover takes the current mode. */
  url: () => string;
  onFrame: (frame: SseFrame, conn: ConnLog) => void;
}

/**
 * Keep one stream open until `signal` aborts, reconnecting with backoff.
 * `handover()` opens a second connection and closes the first once the new one
 * is up (READY_MS); should the new one fail first, the old one carries on and
 * the handover is tried again.
 */
function openStream(s: Stream, signal: AbortSignal, reconnectDelay: number): { handover: () => void } {
  let failures = 0;
  /** The connection in use, and one taking over from it. */
  let active: AbortController | null = null;
  let pending: AbortController | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;

  /** The connection in use, for the handover's log line. */
  let activeLabel = "";
  const state: Health = (health[s.name] = { up: false, last: 0 });
  signal.addEventListener("abort", () => (state.up = false), { once: true });

  const later = (handover: boolean) => {
    if (signal.aborted) return;
    if (retryTimer) clearTimeout(retryTimer);
    const delay = Math.min(reconnectDelay * 2 ** failures, BACKOFF_MAX_MS);
    log.info(`${s.name} ${fmtDur(delay)} 後${handover ? "再試交接" : "重連"}（連續失敗 ${failures + 1} 次）`);
    retryTimer = setTimeout(() => connect(handover), delay);
    failures++;
  };

  function connect(handover: boolean) {
    if (signal.aborted) return;
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = null;
    const attempt = new AbortController();
    if (handover && active && !active.signal.aborted) {
      pending?.abort();
      pending = attempt;
    } else {
      pending?.abort();
      pending = null;
      active?.abort();
      active = attempt;
    }
    const end = () => attempt.abort();
    signal.addEventListener("abort", end, { once: true });
    const url = s.url();
    const conn = new ConnLog(s.name, url);
    const waited = performance.now();
    let stale: ReturnType<typeof setTimeout> | undefined;
    const alive = () => {
      clearTimeout(stale);
      stale = setTimeout(() => {
        conn.outcome = `${fmtDur(STALE_MS)} 沒有任何資料（心跳 60s 一次），視為斷線`;
        attempt.abort();
      }, STALE_MS);
    };
    let up = false;
    const notReady = setTimeout(() => {
      conn.outcome = `${fmtDur(READY_MS)} 內沒有收到任何訊框，放棄這條連線`;
      attempt.abort();
    }, READY_MS);

    http
      .stream(url, {
        signal: attempt.signal,
        headers: { Accept: "text/event-stream", "Cache-Control": "no-cache" },
      })
      .then(async (res) => {
        conn.http(res);
        if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
        mark(`sse-${s.name}-connected`);
        alive();
        const reader = res.body.getReader();
        const split = frameReader();
        for (;;) {
          const { value, done } = await reader.read();
          if (done) throw new Error("stream ended");
          alive();
          if (attempt === active) state.last = performance.now();
          for (const frame of split(value)) {
            if (frame.comment?.startsWith("ping")) conn.ping(frame.comment);
            if (!frame.data && !frame.event) continue;
            if (!up) {
              up = true;
              conn.up();
              clearTimeout(notReady);
              failures = 0;
              if (pending === attempt) {
                log.info(
                  `交接完成：${conn.label} 就緒（等了 ${fmtDur(performance.now() - waited)}），關閉舊連線 ${activeLabel}`,
                );
                // Also drops a reconnect the replaced connection had asked for.
                if (retryTimer) clearTimeout(retryTimer);
                retryTimer = null;
                active?.abort();
                active = attempt;
                pending = null;
              }
              activeLabel = conn.label;
              state.up = true;
              state.last = performance.now();
            }
            conn.frame(frame.event ?? "message", frame.data.length);
            if (frame.event === "info") conn.greeting(frame.data);
            try {
              s.onFrame(frame, conn);
            } catch (e) {
              // A frame this app failed to process is the app's fault, not
              // the connection's: dropping it would lose every frame after.
              frameFailed(conn.label, frame.event ?? "message", e);
            }
          }
        }
      })
      .catch((e) => {
        // Entering replay aborts the stream on purpose, and a handover
        // closes the connection it replaced. Neither is a failure: no warning,
        // no reconnect. (Node health is the HTTP layer's; it ignores aborts too.)
        if (!attempt.signal.aborted) conn.outcome = e instanceof Error ? e.message : String(e);
        if (signal.aborted) return;
        if (pending === attempt && !up) {
          log.warn(`交接失敗：新連線 ${conn.label} 在就緒前就結束，保留目前的連線 ${activeLabel}`);
          pending = null;
          later(true);
          return;
        }
        if (attempt !== active) return;
        later(false);
      })
      .finally(() => {
        clearTimeout(stale);
        clearTimeout(notReady);
        signal.removeEventListener("abort", end);
        // The connection in use ended (not one a handover replaced).
        if (attempt === active) state.up = false;
        conn.end();
      });
  }

  connect(false);
  return { handover: () => connect(true) };
}

/** Open the live stream and dispatch parsed events. */
export function init(options: SseHandlers = {}): SseManager {
  const { onRts, onEew, reconnectDelay = 3000 } = options;
  let background = !!options.background;

  if (sseController) sseController.abort();
  const controller = new AbortController();
  sseController = controller;
  const { signal } = controller;
  const serial = new AlertSerial();
  log.info(`啟動即時連線：${netUrl("/stream")}`);

  const vrem = openStream(
    {
      name: "vrem",
      url: () => netUrl("/stream"),
      onFrame: (frame, conn) => {
        if (!frame.data) return;
        const evt = parseStreamEvent(frame.data);
        if (!evt) {
          log.info(`${conn.label} 略過不認得的訊框（${fmtBytes(frame.data.length)}）`);
          return;
        }
        const action = dispatchStreamEvent(evt, serial);
        switch (action.kind) {
          case "eew": {
            const { eew, magnitude } = action.mapped;
            log.info(
              `${conn.label} 收到 ${action.event}：${eew.id} 第 ${eew.serial} 報 M${eew.eq.mag}` +
                `${magnitude.uncalibrated ? "（未校準）" : ""} ${eew.eq.loc}（${fmtBytes(frame.data.length)}）`,
            );
            onEew?.([eew]);
            return;
          }
          case "health": {
            const live = action.sources.filter((s) => s.state === "live").length;
            log.info(`${conn.label} 來源健康：${live}/${action.sources.length} 個 live`);
            return;
          }
          case "ignore": {
            log.info(`${conn.label} 略過：${action.why}`);
            return;
          }
        }
      },
    },
    signal,
    reconnectDelay,
  );

  startNodeLayer(onRts, signal);

  // A network that comes back (another Wi-Fi, the machine waking) can leave
  // a connection that looks open and is dead, which STALE_MS takes a minute
  // and a half to notice, or one still waiting out its backoff. A fresh
  // connection is taken at once, keeping the old one until the new is up.
  if (typeof window !== "undefined") {
    const renew = () => {
      log.info("網路恢復：建立新連線，舊的留到交接完成");
      vrem.handover();
    };
    window.addEventListener("online", renew);
    signal.addEventListener("abort", () => window.removeEventListener("online", renew), { once: true });
  }

  return {
    abort: () => {
      if (!signal.aborted) log.info("停止即時連線（進入重播或重設）");
      controller.abort();
      if (sseController === controller) sseController = null;
    },
    setBackground: (value) => {
      if (value === background || signal.aborted) return;
      background = value;
      // VREM-NET has one stream and no `mode=live`/filtered variant, so the
      // sleep/wake does not change the URL and no handover is needed. The
      // state is kept for the UI's sake and for a future NET-side filter.
      log.info(`切成${background ? "休眠" : " live "}模式：VREM-NET 只有一條串流，連線不變`);
    },
  };
}

// --- the station layer: positions and readings ------------------------------

/** The node layer's state, for the RTS light (`streamStatus("trem")`). */
const nodeHealth: Health = { up: false, last: 0 };
let nodeTimer: ReturnType<typeof setInterval> | null = null;
let nodeController: AbortController | null = null;
let nodeInFlight = false;

/**
 * One poll: `/node/health` for positions and states, then
 * `/node/observations?node_id=` for each node's coverage. Joined by
 * `@/vrem/nodes.ts` and handed to `onRts`; the positions also become
 * `variable.station`, which the map joins against `rts.station`.
 *
 * `variable.station` used to be `features/data/resource.ts`'s, filled from
 * ExpTech's station CSV. VREM-NET is the station source now, so the node layer
 * owns it — one poll for both halves of the join, so the two maps cannot
 * disagree about which ids exist.
 */
async function pollNodes(onRts: ((rts: RtsData) => void) | undefined, signal: AbortSignal): Promise<void> {
  if (nodeInFlight || signal.aborted) return;
  nodeInFlight = true;
  try {
    const healthRes = await http.json<{ nodes: NodeHealthView[] }>(netUrl("/node/health"), {
      timeout: HTTP_TIMEOUT.RESOURCE,
      signal,
      store: false,
    });
    if (!healthRes?.nodes) {
      nodeHealth.up = false;
      return;
    }

    const coverage: Record<string, NodeCoverage> = {};
    await Promise.all(
      healthRes.nodes.map(async (n) => {
        const res = await http.json<{ coverage: NodeCoverage }>(
          netUrl(`/node/observations?node_id=${encodeURIComponent(n.node_id)}`),
          { timeout: HTTP_TIMEOUT.RESOURCE, signal, store: false },
        );
        if (res?.coverage) coverage[n.node_id] = res.coverage;
      }),
    );
    if (signal.aborted) return;

    const result = rtsFromNodes({ health: healthRes.nodes, coverage, time: realNow() });
    nodeHealth.up = true;
    nodeHealth.last = performance.now();
    if (result.absent.length) {
      const reasons = result.absent.map((a) => `${a.node_id}:${a.reason}`).join("、");
      log.info(`測站：${Object.keys(result.rts.station).length} 站有讀數，${result.absent.length} 站沒有（${reasons}）`);
    }
    onRts?.(result.rts);
  } catch (e) {
    nodeHealth.up = false;
    log.warn("節點健康取得失敗，沿用目前的測站清單：", e);
  } finally {
    nodeInFlight = false;
  }
}

/** Poll the node layer until `signal` aborts. */
function startNodeLayer(onRts: ((rts: RtsData) => void) | undefined, signal: AbortSignal): void {
  stopNodeLayer();
  nodeController = new AbortController();
  const { signal: nodeSignal } = nodeController;
  signal.addEventListener("abort", () => stopNodeLayer(), { once: true });
  const tick = () => void pollNodes(onRts, nodeSignal);
  tick();
  nodeTimer = setInterval(tick, NODE_POLL_MS);
}

function stopNodeLayer(): void {
  if (nodeTimer) clearInterval(nodeTimer);
  nodeTimer = null;
  nodeController?.abort();
  nodeController = null;
  nodeHealth.up = false;
}

function nodeLayerStatus(): { ok: boolean; why: string } {
  if (!nodeHealth.up) return { ok: false, why: "尚未取得測站資料" };
  const quiet = performance.now() - nodeHealth.last;
  if (quiet > NODE_STALE_MS) return { ok: false, why: `${fmtDur(quiet)} 沒有更新測站資料` };
  return { ok: true, why: "" };
}

export interface PolledData {
  rts: RtsData | null;
  eew: unknown[] | null;
  intensity: unknown[] | null;
  lpgm: unknown[] | null;
}

let warnedNoReplaySource = false;

/**
 * HTTP replay's poll — and its honest empty state.
 *
 * Upstream polled ExpTech's v3 archives (`/api/v3/trem/rts/{s}`,
 * `/api/v2/eq/eew/{s}`, `/api/v3/trem/intensity/{s}`, `api-1…/lpgm/{s}`) at the
 * replay clock's second. VREM-NET publishes no time-indexed archive — its
 * `/records` is the current store, not a history — so there is nothing to poll.
 *
 * Returning the ExpTech archives here would replay **Taiwan** data inside a
 * Venezuela client, which is the one outcome this house does not accept. So
 * this returns the empty frame and says why, once. File replay (mode 3) is
 * unaffected: it reads local frames, the replay path that still has a source.
 */
export async function getData(_time: number): Promise<PolledData> {
  if (!warnedNoReplaySource) {
    warnedNoReplaySource = true;
    log.warn(
      "HTTP 重播沒有資料來源：VREM-NET 不提供時間索引的歷史檔案（/records 是目前的存放庫，不是歷史）。重播請用檔案模式",
    );
  }
  return { rts: null, eew: null, intensity: null, lpgm: null };
}
