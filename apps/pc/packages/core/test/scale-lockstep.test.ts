/**
 * The lockstep test for the intensity table.
 *
 * `lib/constants.ts` and `vrem/intensity.ts` both carry the ten labels, on
 * purpose: `constants.ts` is a leaf that most of the app pulls in and must not
 * reach outside the fork's tree, while `vrem/intensity.ts` derives its table
 * from `physics/mmi.ts` so it cannot drift from the model. Two tables, one
 * truth — so they are pinned together here.
 *
 * This is the discipline `test_code_lockstep` applies to the D6 calibration
 * vocabulary across its four sources, applied to the one vocabulary the PC
 * client renders. A drift is a red test, not a silent divergence between the
 * legend and the alert.
 *
 * `domain/utils.ts`'s `int_to_string()` also delegates to `vrem/intensity.ts`,
 * but it is not exercised here: it imports `./region`, which imports a Vite
 * `?url` asset and the HTTP layer, so it cannot be loaded by `bun test` without
 * an install. Its body is a one-line delegation, and the function it delegates
 * to is what these tests cover.
 */

import { describe, expect, test } from "bun:test";

import { INTENSITY_LIST } from "../src/lib/constants";
import { DISPLAY_INDEX_MAX, INTENSITY_LABELS, labelForDisplayIndex } from "../src/vrem/intensity";

describe("the two intensity tables are one table", () => {
  test("same length", () => {
    expect(INTENSITY_LIST.length).toBe(INTENSITY_LABELS.length);
    expect(INTENSITY_LIST.length).toBe(10);
  });

  test("element for element", () => {
    expect([...INTENSITY_LIST]).toEqual([...INTENSITY_LABELS]);
  });

  test("the label function agrees with the constant at every index", () => {
    for (let index = 0; index <= DISPLAY_INDEX_MAX; index++) {
      expect(labelForDisplayIndex(index)).toBe(INTENSITY_LIST[index]);
    }
  });
});

describe("no CWA grade survives in the shipped table", () => {
  test("no sub-grade, no Chinese grade name", () => {
    for (const label of INTENSITY_LIST) {
      expect(label).not.toContain("⁻");
      expect(label).not.toContain("⁺");
      expect(label).not.toContain("弱");
      expect(label).not.toContain("強");
      expect(label).not.toContain("級");
    }
  });

  test("the digits upstream used are gone", () => {
    // `["0".."4","5⁻".."7"]` — indices 1..4 were the literal digits.
    for (let index = 1; index <= DISPLAY_INDEX_MAX; index++) {
      expect(INTENSITY_LIST[index]).not.toBe(String(index));
    }
  });

  test("the ceiling is MMI X, not CWA 7", () => {
    expect(INTENSITY_LIST[DISPLAY_INDEX_MAX]).toBe("X");
  });
});
