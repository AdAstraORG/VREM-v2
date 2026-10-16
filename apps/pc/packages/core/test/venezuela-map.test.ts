/**
 * The Venezuela geometry layer''s contract: the files, their source ids, and
 * the paint order the map stacks them in. The order IS the map — land under
 * states under municipio lines, faults on top — and a reordering that puts a
 * fill over the borders it should sit under is exactly the kind of thing
 * nobody notices until someone asks where the borders went.
 */

import { describe, expect, test } from "bun:test";

import { VENEZUELA_LAYERS } from "../src/features/map/venezuela";
import { COLOR } from "../src/lib/constants";

describe("the Venezuela geometry layer", () => {
  test("paints the four repository files, land first and faults last", () => {
    expect(VENEZUELA_LAYERS.map((l) => l.file)).toEqual([
      "world.json",
      "ve-states.json",
      "ve-municipios.json",
      "venezuela-faults.json",
    ]);
  });

  test("every source id is unique and names its file", () => {
    const ids = VENEZUELA_LAYERS.map((l) => l.source);
    expect(new Set(ids).size).toBe(ids.length);
    for (const { file, source } of VENEZUELA_LAYERS) {
      expect(source.startsWith("vrem-")).toBe(true);
      expect(file.endsWith(".json")).toBe(true);
    }
  });

  test("the palette is defined for every surface the layers paint", () => {
    for (const key of ["VE_LAND", "VE_STATE_FILL", "VE_STATE_OUTLINE", "VE_MUNICIPIO_OUTLINE", "VE_FAULT"] as const) {
      expect(COLOR.MAP[key]).toMatch(/^#[0-9a-f]{6}$/);
    }
  });
});
