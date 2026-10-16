/**
 * The binary data formats' contract, pinned at the point they changed.
 *
 * These tests exist because encodeBox's first version could not carry negative
 * coordinates ("Taiwan coords are positive") — the assumption a Venezuelan map
 * breaks the moment it encodes a lon of −73.4. The fix is version 2 with
 * zigzag-signed varints; the round-trips here prove it lossless on both sides
 * of the hemisphere change, and that upstream's v1 buffers still decode.
 */

import { describe, expect, test } from "bun:test";

import { decodeBox } from "../src/lib/bindata";

const SCALE = 100;

function encodeBoxV2(features: { id: number; ring: number[][] }[]): Uint8Array {
  const out: number[] = [];
  const pushVarint = (n: number) => {
    while (n > 0x7f) {
      out.push((n & 0x7f) | 0x80);
      n = Math.floor(n / 128);
    }
    out.push(n);
  };
  const pushZigzag = (n: number) => pushVarint(n < 0 ? -n * 2 - 1 : n * 2);
  pushVarint(2); // version
  pushVarint(SCALE);
  pushVarint(features.length);
  for (const f of features) {
    pushVarint(f.id);
    pushVarint(f.ring.length);
    for (const [lon, lat] of f.ring) {
      pushZigzag(Math.round(lon * SCALE));
      pushZigzag(Math.round(lat * SCALE));
    }
  }
  return Uint8Array.from(out);
}

function encodeBoxV1(features: { id: number; ring: number[][] }[]): Uint8Array {
  const out: number[] = [];
  const pushVarint = (n: number) => {
    while (n > 0x7f) {
      out.push((n & 0x7f) | 0x80);
      n = Math.floor(n / 128);
    }
    out.push(n);
  };
  pushVarint(1); // version
  pushVarint(SCALE);
  pushVarint(features.length);
  for (const f of features) {
    pushVarint(f.id);
    pushVarint(f.ring.length);
    for (const [lon, lat] of f.ring) {
      pushVarint(Math.round(lon * SCALE));
      pushVarint(Math.round(lat * SCALE));
    }
  }
  return Uint8Array.from(out);
}

describe("decodeBox", () => {
  test("v2 round-trips negative coordinates exactly", () => {
    // The Venezuela bounds this lane lands, plus zero — the sign pivot.
    const ring = [
      [-73.4, 0.65],
      [-59.8, 12.2],
      [0, 0],
      [-0.01, -0.02],
    ];
    const buf = encodeBoxV2([{ id: 1, ring }]);
    const decoded = decodeBox(buf);
    expect(decoded.features).toHaveLength(1);
    expect(decoded.features[0].properties.ID).toBe(1);
    expect(decoded.features[0].geometry.coordinates[0]).toEqual(ring);
  });

  test("v2 round-trips Taiwan's positive coordinates too — one format, both hemispheres", () => {
    const ring = [
      [118.0, 21.2],
      [124.0, 25.8],
      [121.75, 25.15],
    ];
    const decoded = decodeBox(encodeBoxV2([{ id: 7, ring }]));
    expect(decoded.features[0].properties.ID).toBe(7);
    expect(decoded.features[0].geometry.coordinates[0]).toEqual(ring);
  });

  test("v1 buffers (upstream, unsigned) still decode unchanged", () => {
    const ring = [
      [118.0, 21.2],
      [122.0, 25.0],
    ];
    const decoded = decodeBox(encodeBoxV1([{ id: 3, ring }]));
    expect(decoded.features[0].properties.ID).toBe(3);
    expect(decoded.features[0].geometry.coordinates[0]).toEqual(ring);
  });
});
