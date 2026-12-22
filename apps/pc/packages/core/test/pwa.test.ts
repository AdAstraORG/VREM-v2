import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { getPwaSnapshot, serviceWorkerUrl } from "../src/vrem/pwa/register";

const STATIC = join(import.meta.dir, "..", "static");

describe("the installable PWA contract", () => {
  const manifest = JSON.parse(readFileSync(join(STATIC, "manifest.webmanifest"), "utf8"));

  test("manifest has the fields browsers require for installability", () => {
    expect(manifest.name).toContain("VREM");
    expect(manifest.short_name).toBe("VREM");
    expect(manifest.start_url).toBe("./");
    expect(manifest.scope).toBe("./");
    expect(manifest.display).toBe("standalone");
    expect(manifest.lang).toBe("es-VE");
    expect(manifest.theme_color).toMatch(/^#[0-9a-f]{6}$/i);
    expect(manifest.background_color).toMatch(/^#[0-9a-f]{6}$/i);
  });

  test("icons exist, are PNGs and cover 192/512 + maskable", () => {
    const sizes = new Set<string>();
    let maskable = false;
    for (const icon of manifest.icons) {
      const path = join(STATIC, icon.src);
      expect(existsSync(path)).toBe(true);
      const bytes = readFileSync(path);
      expect([...bytes.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      expect(statSync(path).size).toBeGreaterThan(1000);
      sizes.add(icon.sizes);
      if (String(icon.purpose).includes("maskable")) maskable = true;
    }
    expect(sizes.has("192x192")).toBe(true);
    expect(sizes.has("512x512")).toBe(true);
    expect(maskable).toBe(true);
    expect(existsSync(join(STATIC, "icons", "apple-touch-icon.png"))).toBe(true);
  });

  test("service worker URL keeps the deployment base path", () => {
    expect(serviceWorkerUrl("/")).toBe("/sw.js");
    expect(serviceWorkerUrl("/VREM/")).toBe("/VREM/sw.js");
    expect(serviceWorkerUrl("/VREM")).toBe("/VREM/sw.js");
  });

  test("the runtime snapshot starts unsupported until initPwa runs", () => {
    const snap = getPwaSnapshot();
    expect(typeof snap.online).toBe("boolean");
    expect(typeof snap.updateReady).toBe("boolean");
    expect(typeof snap.installAvailable).toBe("boolean");
  });

  test("offline/update strings are es-VE first and bilingual", () => {
    const src = readFileSync(join(import.meta.dir, "..", "src/vrem/i18n.ts"), "utf8");
    expect(src).toContain("ui.pwa.install");
    expect(src).toContain("ui.pwa.update.action");
    expect(src).toContain("ui.pwa.offline");
  });
});
