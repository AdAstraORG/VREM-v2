# apps/pc — Venezuela routes through `region.json`, not `box.bin`

**Owner ruling, 2026-10-15.** The Venezuelan region data goes into the fork's
**region** pipeline (`region.json` / `region.bin`). `encodeBox()` is **not**
called with Venezuelan data. No format change, no decoder change, no refactor of
`scripts/encode-data.mjs`.

This document records why, what it costs, and one thing the Wave 3 visual gate
must **not** report as a finding.

---

## 1. Why `encodeBox()` cannot carry Venezuela

`scripts/encode-data.mjs` encodes `box.bin` coordinates as **unsigned LEB128**
varints at scale 100. Two independent blockers, both verified in the source:

```js
:22   if (n < 0 || !Number.isInteger(n)) throw new Error(`varint needs a non-negative int, got ${n}`);
:112  if (li / SCALE !== lon || la / SCALE !== lat) throw new Error(`box lossy ${lon},${lat}`);
```

1. **Sign.** Venezuela's longitudes (−73.4…−59.8) become −7340…−5980 and throw
   at line 22. The failure is a **hard throw, not silent corruption** — the good
   version of this defect.
2. **Precision.** Line 112 rejects any coordinate with more than 2 decimals.
   Upstream's `box.json` is Taiwan-only (43 features, lon 120.89–121.38, all
   2dp), which is why it passes. geoBoundaries data carries ~6–7 dp and would
   throw `box lossy` even after the sign was fixed.

Fixing only the varint would therefore not have been enough; the second blocker
is a **data** edit belonging to whoever lands the grid.

## 2. Why the bypass is free of structural cost

`encodeRegion` stores latitude/longitude as **f64** (`lib/bindata.ts:101`).
There is no sign constraint and no fixed-point precision constraint, so
Venezuelan coordinates flow through the existing pipeline unchanged.

It is also the pipeline the brief already names — *"the client-side world view is
a data edit (`data/region/` pattern), not code"* — and the one GLM's lane already
owns. The source data is already in the repo: `data/ve-region.json`.

`decodeBox` reads the box format's version byte and discards it
(`lib/bindata.ts:121`), so the format was already versionable. Had the polygon
route been chosen, the compatible path was zigzag coordinates emitted as
version 2, leaving Taiwan's committed `box.bin` byte-identical as version 1.

## 3. What it costs — and one cost is functional, not cosmetic

`box.bin` has **two** consumers, which is why this is recorded rather than
assumed harmless (`features/box/polygons.ts:1-4`):

> "The detection-box polygons: drawn by `box.ts` during an alert, and used by
> the `rts.v1` reader to tell which box a triggered station stands in."

So routing Venezuela around `box.bin` gives up:

1. **The painted detection-box overlay** during an alert — visual.
2. **The station→box lookup** the `rts.v1` reader performs — **functional**.

(1) is accepted and deliberate. **(2) is an open question for the binding lane,
not a closed one:** if the Venezuelan path consumes `rts.v1`, bypassing
`box.bin` costs a capability rather than some paint. If VREM drives intensity
from `/node/health` node positions and SSE, it may not — but that is DeepSeek's
to confirm, and the answer belongs in the ledger rather than in this file.

## 4. Carve-out for the Wave 3 visual gate

`apps/pc/docs/baseline/README.md` states the contract: *"Anything the baseline
shows and the directive did not change must still be here, unchanged. A visual
diff that shows an unordered change is a finding."*

`02-main-map.png` shows **Taiwan land + counties**, and `04-settings-panel.png`
shows the **region picker** (臺南市 > 仁德區).

- The **region picker** is `region.json` and is expected to change to Venezuelan
  municipios — that is change #1 and #2, ordered.
- The **detection-box polygon overlay** will be **absent** for Venezuela. That
  absence is a **decided consequence of this ruling, not an unordered change**,
  and must not be filed as a scope-fence finding.

Equally: a Taiwan *county polygon fill* surviving into the Venezuelan build is
not a pass. It would mean `box.bin` was fed Taiwan data and is exactly the
residue the gate exists to catch.

## 5. Not done here

No code changed by this ruling. The encoder, the decoder and the build script
are untouched; `box.bin`, `region.bin` and `time.bin` are unmodified.

One neighbouring question this ruling does **not** settle, raised here because
it is the same class of defect: `encodeTime` writes delta-varints over a
catalogue of earthquake times (`encode-data.mjs:5-11`), which is upstream's
Taiwan data. Whether VREM's binding still consumes `time.bin` at all is the
binding lane's to determine. If it does, it inherits the same unsigned-varint
constraint — though timestamps are non-negative, so unlike longitude it will
not throw.