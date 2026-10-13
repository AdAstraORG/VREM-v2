# VREM datasets

Adopted **2026-10-13** from the legacy estate
(`D:\dev\VREM\packages\core\src\data\`, inventoried in `../docs/legacy-inventory.md`
§4.10, verdict in `../docs/legacy-fit.md` §1). They are adopted **verbatim,
filenames included** — the domain modules we port next import these paths, and
renaming them would buy nothing.

Everything here is AGPL-3.0-compatible with this repository (byte-identical
licence, verified in `../docs/legacy-inventory.md` §1), and built from public sources.

| File | Size | Content | Origin |
|---|---|---|---|
| `ve-states.json` | 514 KB | GeoJSON ADM1 — Venezuela's federal entities, polygon per entity | geoBoundaries, via `scripts/gen-ve-geo.mjs` (legacy) |
| `ve-municipios.json` | 1.3 MB | GeoJSON ADM2 — **335 municipios** | geoBoundaries, same generator |
| `ve-region.json` | 29 KB | Flat naming table `{estado: {municipio: {code, lat, lon, site, area}}}`; codes = `stateCode×1000 + index` | generated with the above |
| `venezuela-faults.json` | 250 KB | **221 GEM active-fault segments** (Boconó, San Sebastián, El Pilar…) | GEM Global Active Faults |
| `world.json` | 167 KB | Natural Earth 110m coastline — the offshore ray-cast line | Natural Earth |
| `time.json` | 1.0 MB | **iasp91** travel-time table, 106 depths × `{P, S, D, R}` | iasp91 reference model |
| `ve-stations.json` | 46 KB | Station inventory with an in-file Spanish provenance string from the FDSN audit | see below |
| `region/venezuela.json` | — | **O3's rules as data**: bbox, thresholds, correlation window, naming config | this repository |

## Deliberately NOT adopted (yet)

- `box.json` (detection-box grid, 0.5° cells) — a Phase 2 asset; adopt with the
  detection layer that consumes it.
- `region.json` (legacy, **Taiwan**) — vestigial Taiwan weight; `INCOMPATIBLE`
  with this kitchen by design. Venezuela's rules live in
  `region/venezuela.json`.

## Honesty notes

- **`ve-stations.json` must be re-audited before operational trust.** The
  legacy `rebuild-stations.py` exists precisely because the old estate once
  carried ten fabricated or misnamed station codes ("Shake Caracas", `GE.VE`…).
  The file's own `source` field documents its audit; re-run the audit against
  FDSN before any station list we publish.
- **`site.json` (amplification) was not adopted** because its value is a
  deliberate `null` — there is no VE Vs30 grid, and a test in the legacy estate
  asserts it stays null. Do not "fix" it with an invented constant.
- The geodata are *de facto* boundaries; nothing here is a political statement
  (see `../docs/legacy-inventory.md` §5 for the precedent of capping the minimap span for
  exactly this reason).
