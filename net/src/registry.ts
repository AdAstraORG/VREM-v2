/** The source registry and region rules, loaded as data.
 *
 * Decision O2: adding a source is editing config/sources.json, not code. The
 * registry is re-checked on every poll cycle — an mtime change hot-reloads it,
 * so `enabled` flips and threshold tweaks land without a restart. */

import { join } from "node:path";
import { iso, RegionConfig, SourceDescriptor, SourceRegistry } from "./types.ts";

const ROOT = join(import.meta.dir, "..", "..");
export const REGISTRY_PATH = join(ROOT, "config", "sources.json");
export const REGION_PATH = join(ROOT, "data", "region", "venezuela.json");

export interface LoadedConfig {
  registry: SourceRegistry;
  region: RegionConfig;
  /** mtime of each file when loaded, for the hot-reload check. */
  mtimes: Map<string, number>;
}

async function statMtime(path: string): Promise<number> {
  const f = Bun.file(path);
  return (await f.stat()).mtimeMs;
}

export async function loadConfig(): Promise<LoadedConfig> {
  const registry = (await Bun.file(REGISTRY_PATH).json()) as SourceRegistry;
  const region = (await Bun.file(REGION_PATH).json()) as RegionConfig;
  const mtimes = new Map<string, number>([
    [REGISTRY_PATH, await statMtime(REGISTRY_PATH)],
    [REGION_PATH, await statMtime(REGION_PATH)],
  ]);
  return { registry, region, mtimes };
}

/** Re-read the config files when their mtime moved. Returns the previous
 * config untouched on any error — a half-written file must not take the NET
 * down (health-model.md: degraded, not dead). */
export async function reloadIfChanged(prev: LoadedConfig): Promise<LoadedConfig> {
  try {
    for (const [path, mtime] of prev.mtimes) {
      if ((await statMtime(path)) !== mtime) {
        const next = await loadConfig();
        console.log(`${iso(new Date())} config reloaded (registry v${next.registry.registry_version}, region v${next.region.region_version})`);
        return next;
      }
    }
  } catch (err) {
    console.error(`${iso(new Date())} config reload failed, keeping previous: ${err}`);
  }
  return prev;
}

/** One poller per enabled upstream — never one per client (decision D1). */
export function enabledSources(cfg: LoadedConfig): SourceDescriptor[] {
  return cfg.registry.sources.filter((s) => s.enabled);
}

export { iso };
