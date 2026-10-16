/** Canonical JSON and the seen-id -- docs/p2p-relay.md section 3.
 *
 * A frame's identity is sha256 over the canonical record: JSON with object
 * keys sorted lexicographically at every depth. Two relays holding the same
 * record must compute the same hash regardless of the key order each happened
 * to serialise, so the hash is recomputed here on every receiver and never
 * trusted from the wire.
 */

export function isObj(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function canonical(value: unknown): string {
  return JSON.stringify(sorted(value));
}

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (isObj(value)) {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(value).sort()) out[k] = sorted(value[k]);
    return out;
  }
  return value;
}

export function sha256Hex(text: string): string {
  return new Bun.CryptoHasher("sha256").update(text).digest("hex");
}

/** The seen-id of a record: sha256(canonical(record)), hex. */
export function seenId(record: unknown): string {
  return sha256Hex(canonical(record));
}
