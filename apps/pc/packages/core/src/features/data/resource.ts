// Station metadata: VREM-NET's sensor nodes.
//
// Upstream kept two ExpTech station lists — static.core's hex-id CSV (the
// rts.v1 feed's stations, `variable.station`) and api-1's decimal-id list (the
// older network, `variable.legacyStation`, still named by lpgm reports). VREM
// has one node population, and VREM-NET is its source: `/node/health` carries
// every node's registered position, and `net/src/types.ts` is explicit that it
// is null for an unregistered node — "an unverified claim gets no map
// placement, not even a guess".
//
// This module keeps its role in the station join: the **slow, cached** half.
// The fast half — the readings — is the node layer in
// `features/data/dataHttp.ts`, refreshed every few seconds and joined by
// `@/vrem/nodes.ts`. That is the same split upstream had (a station list
// refreshed every 300 s, an rts stream at ~2 Hz), with one source for both.
import { HTTP_TIMEOUT } from "@/lib/constants";
import { http } from "@/lib/http";
import { createLogger } from "@/lib/logger";
import { mark } from "@/lib/perf";
import { variable } from "@/lib/variable";
import { stationMetadata } from "@/vrem/nodes";
import { netUrl } from "@/vrem/net";
import type { NodeHealthView } from "@/vrem/types";
import type { Station } from "@/lib/types";

const log = createLogger("station");

/** localStorage key. `SettingsApp` reads it directly for its station picker. */
export const STATION_CACHE_KEY = "cache.stations";

/** How often the node list is fetched; at start too. */
const REFRESH_MS = 300_000;

/**
 * `/node/health`'s node list → the position map `variable.station` holds.
 *
 * A node with no registered position is left out entirely (see
 * `stationMetadata`), so the map joins it against nothing rather than placing
 * an unverified claim somewhere.
 */
export function stationsFromNodes(nodes: NodeHealthView[]): Record<string, Station> {
  const out: Record<string, Station> = {};
  for (const n of nodes) {
    const meta = stationMetadata(n);
    if (meta) out[n.node_id] = meta;
  }
  return out;
}

function readCache(): Record<string, Station> | null {
  try {
    const cached = localStorage.getItem(STATION_CACHE_KEY);
    return cached ? (JSON.parse(cached) as Record<string, Station>) : null;
  } catch {
    return null;
  }
}

/** Store the list for the next start; a full storage only costs that. */
function keep(list: Record<string, Station>): void {
  try {
    localStorage.setItem(STATION_CACHE_KEY, JSON.stringify(list));
  } catch {
    /* quota: the list is still in use, just not kept */
  }
}

/**
 * The node list: the last one kept, at once, then fetched now and every
 * REFRESH_MS. A failed or empty answer never replaces the list in hand; the
 * next round tries again.
 */
export function initResource(): void {
  const cached = readCache();
  if (cached) variable.station = cached;

  const fetchList = async () => {
    const res = await http.json<{ nodes: NodeHealthView[] }>(netUrl("/node/health"), {
      timeout: HTTP_TIMEOUT.RESOURCE,
      store: false,
    });
    if (!res?.nodes) {
      log.warn("節點清單取得失敗，沿用現有的");
      return;
    }
    const list = stationsFromNodes(res.nodes);
    if (!Object.keys(list).length) {
      log.warn("上游回空表，沿用現有的");
      return;
    }
    variable.station = list;
    keep(list);
    mark("station-loaded");
    log.info(`測站清單更新：${Object.keys(list).length} 站`);
  };
  void fetchList();
  setInterval(() => void fetchList(), REFRESH_MS);
}
