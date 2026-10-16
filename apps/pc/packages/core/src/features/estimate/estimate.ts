// Ported from legacy/src/js/index/core/estimate.js

import { INTENSITY_LIST } from "@/lib/constants";
import { events } from "@/lib/events";
import { createLogger, fmtDur } from "@/lib/logger";
import type { Ans, EewData } from "@/lib/types";
import { variable } from "@/lib/variable";
import type { EewArea } from "@/domain/eewMath";
import { search_loc_name, townColors } from "@/domain/utils";
import { paintTowns } from "@/lib/mapSource";
import { vremAreaIntensity, type AreaEstimate, type AreaProvenance } from "@/vrem/area";

/** Predicted level for one town after merging the eq's reported area. */
interface MergedTown {
  I: number;
  dist: number;
}

/** Per-eew merged town map, plus the derived `max_i`. Stored in the cache. */
interface MergedArea {
  max_i: number;
  [code: string]: MergedTown | number;
}

const log = createLogger("estimate");

/** Cities we've already fired an `EewNewAreaAlert` for this episode. */
const alertedCities = new Set<string>();

/** Whether the model's provenance has been stated this session. */
let provenanceStated = false;

/**
 * N18 travels with the numbers.
 *
 * The predicted field is calibrated for Venezuela only partial, and a screen
 * that shows it without saying so implies a precision the model does not have.
 * Stated once per session, at info, so it sits in the log beside every run
 * rather than repeated under each report — the caveat is a property of the
 * model, not of one earthquake.
 */
function stateProvenance(provenance: AreaProvenance): void {
  if (provenanceStated) return;
  provenanceStated = true;
  log.info(
    `${provenance.ref}（${provenance.note}）：校準 ${provenance.calibrated}；未校準 ${provenance.uncalibrated.join("、")}`,
  );
}

async function updateEewArea(ans: Ans<EewData>): Promise<void> {
  // The predicted field is VREM's own closed-form attenuation over the
  // Venezuelan municipio grid (`vrem/area.ts`). The Taiwan ONNX model this used
  // to call — and the 14 MB download it needed at startup — is out of the
  // delivery path.
  let estimate: AreaEstimate;
  const started = performance.now();
  const which = `預警 ${ans.data.id} 第 ${ans.data.serial} 報`;
  try {
    estimate = await vremAreaIntensity(
      ans.data.eq.lat,
      ans.data.eq.lon,
      ans.data.eq.depth,
      ans.data.eq.mag,
    );
  } catch (e) {
    log.warn(`${which} 的預估震度算不出來，地圖不上色：`, e);
    return;
  }
  const { area } = estimate;
  stateProvenance(estimate.provenance);

  // The calculation can finish after an update, end, or replay transition.
  // Only the still-active matching serial is allowed to repaint the new mode.
  const stillActive = variable.data.eew.some(
    (item) => item.id === ans.data.id && item.serial === ans.data.serial && !item.EewEnd,
  );
  if (!stillActive) {
    log.debug(`${which} 的預估震度算完時，這一報已被更新或結束，丟棄`);
    return;
  }

  const mergedArea = mergeEqArea(area, ans.data.eq.area ?? {});
  const felt = Object.entries(area).filter(([, t]) => t.level > 0);
  const top = [...felt]
    .sort(([, a], [, b]) => b.level - a.level || a.dist - b.dist)
    .slice(0, 8)
    .map(([code, t]) => {
      const place = search_loc_name(Number(code));
      return `${place ? `${place.city}${place.town}` : code} ${INTENSITY_LIST[t.level] ?? t.level}`;
    })
    .join("、");
  log.info(
    `${which} 預估震度：${felt.length} 個鄉鎮有感，最大 ${INTENSITY_LIST[mergedArea.max_i] ?? mergedArea.max_i}｜${top || "無"}｜計算 ${fmtDur(performance.now() - started)}`,
  );
  variable.cache.eewIntensityArea[ans.data.id] = mergedArea;
  drawEewArea();
}

/** Repaint the "town" fill-color for the currently active eew intensity areas. */
export function drawEewArea(end = false): void {
  if (variable.cache.show_lpgm || variable.cache.show_intensity) {
    return;
  }

  const map = variable.map;
  if (!map) {
    return;
  }

  if (!Object.keys(variable.cache.eewIntensityArea).length) {
    paintTowns(map, null);
    return;
  }

  const eewArea = processIntensityAreas();
  const highIntensityCities = new Set<string>();

  Object.entries(eewArea).forEach(([code, intensity]) => {
    if (intensity >= 5) {
      const location = search_loc_name(parseInt(code));
      if (location) {
        highIntensityCities.add(location.city);
      }
    }
  });

  const newHighIntensityCities = new Set(
    [...highIntensityCities].filter((city) => !alertedCities.has(city)),
  );

  if (newHighIntensityCities.size > 0) {
    const payload = {
      info: {},
      data: {
        city_alert_list: Array.from(highIntensityCities),
        new_city_alert_list: Array.from(newHighIntensityCities),
      },
    };
    events.emit("EewNewAreaAlert", payload);
    newHighIntensityCities.forEach((city) => alertedCities.add(city));
  }

  // The last EEW ending returns the towns to the base colour.
  paintTowns(map, !variable.data.eew.length && end ? null : townColors(eewArea));

  if (end) {
    alertedCities.clear();
  }
}

function mergeEqArea(
  area: EewArea["area"],
  eqArea: Record<number, number[]>,
): MergedArea {
  const mergedArea: MergedArea = { max_i: 0 };

  Object.entries(area).forEach(([code, data]) => {
    mergedArea[code] = {
      I: data.level,
      dist: data.dist,
    };
  });

  Object.entries(eqArea).forEach(([intensity, codes]) => {
    const intensityFloat = parseFloat(intensity);
    codes.forEach((code) => {
      const town = mergedArea[code];
      if (town && typeof town !== "number" && town.I < intensityFloat) {
        town.I = intensityFloat;
      }
    });
  });

  let maxI = 0;
  Object.entries(mergedArea).forEach(([code, data]) => {
    if (code !== "max_i" && typeof data !== "number" && data.I > maxI) {
      maxI = data.I;
    }
  });
  mergedArea.max_i = maxI;

  return mergedArea;
}

/** Collapse every active eew's towns into a single code -> max intensity map. */
function processIntensityAreas(): Record<string, number> {
  const eewArea: Record<string, number> = {};

  Object.values(variable.cache.eewIntensityArea).forEach((intensity) => {
    Object.entries(intensity as MergedArea).forEach(([name, value]) => {
      if (name !== "max_i" && typeof value !== "number") {
        if (!eewArea[name] || eewArea[name] < value.I) {
          eewArea[name] = value.I;
        }
      }
    });
  });

  return eewArea;
}

/** Register the eew lifecycle subscriptions (was the require-time singleton). */
export function initEstimate(): void {
  // Nothing is prepared at startup any more: the predictor is a closed form
  // over the region grid, so there is no model to fetch and no 14 MB download
  // to warm before the first earthquake.
  events.on("EewRelease", (ans) => void updateEewArea(ans));
  events.on("EewUpdate", (ans) => void updateEewArea(ans));
  events.on("EewEnd", (ans) => {
    delete variable.cache.eewIntensityArea[ans.data.id];
    drawEewArea(true);
  });
}
