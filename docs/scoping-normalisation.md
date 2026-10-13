# Scoping & normalisation — decision O3

**Decision (recorded in `phase1-decisions.md`):** the region rules live as
**data** in [`data/region/venezuela.json`](../data/region/venezuela.json); the
geography is **adopted verbatim from the legacy estate** into `data/`
([`data/README.md`](../data/README.md) documents provenance); the rules below
say how sources are cut, merged and named. Nothing in this file needs to be
re-derived from memory — the datasets already exist and are verified.

---

## Region of interest

`bbox = [-73.4, 0.6, -59.8, 12.2]` (west, south, east, north). An event is
**ingested** when its epicentre falls inside the box, regardless of source
coverage — global sources are cut here, at the NET, once (D1).

The box **deliberately includes the Trinidad / Paria margin.** Events there are
felt in Sucre and Delta Amacuro; filtering them out would blind the east. They
arrive classified as `neighbour` instead.

## Classification (`event.place.scope_class`)

Assigned at ingest, using the adopted polygons:

1. **`venezuela-mainland`** — epicentre inside an ADM1 polygon
   (`ve-states.json`). `state_code`/`state_name_es` name that entity; when the
   ADM2 table resolves a municipio (`ve-region.json`), it is named too.
2. **`venezuela-offshore`** — inside the box, sea side of the Natural Earth
   coastline (`world.json` ray-cast), within `nearest_fallback_km` (100 km) of
   a Venezuelan entity. Named "frente a las costas de *estado*".
3. **`neighbour`** — inside the box, outside Venezuela entirely (Trinidad,
   Grenada, Curaçao, open foreign sea). Kept in the catalogue; alertable only
   at `min_magnitude_alert_neighbour` (M≥6.0) because an M6 next door is a
   Venezuela problem too.
4. **`outside`** — outside the box. Never ingested by the normal path;
   reserved for manual records (scenario fixtures, felt reports from abroad).

v1 uses polygon tests plus the naming table's coordinates; the legacy
`alertEngine`'s ray-cast offshore test is the reference implementation when the
domain modules port (legacy-inventory.md §2.2).

## Magnitude: publish one, keep them all

Sources disagree — `mww` vs `mb` vs a generic `M`. The rule:

- **Preferred order:** moment types first (`mww`, `mwc`, `mwb`, `mwr`), then
  generic moment `M`, then `Ms`, `mb`, `ml`, `md`.
- **Published** `event.magnitude` = the *anchor* source's value at the highest
  precedence it offers, with its true type — **never an average, never a silent
  conversion.**
- **Kept:** every source's own value, verbatim, in `event.magnitude.raw[]`
  (`data-model.md`).

When EMSC later publishes Mw 7.2 for what USGS called mww 7.3, both survive in
the record; the published value says which authority it came from.

## Depth

Kilometres, positive down, clamped to `[0, 800]`. When a source reports
uncertainty it is kept (`epicentre_uncertainty_km`). When a source **fixed**
the depth — USGS's 10 km default convention — the record says so:
`depth_constrained: false`. A fixed depth must never masquerade as a measured
one (same discipline as provenance in `data-model.md`).

## Origin time

Always UTC, ISO 8601. Local time is presentation, never data. If correlated
sources disagree by more than 30 s, the anchor's time is kept and the spread is
recorded in `correlation.time_spread_s`.

## Place names

- The datasets' names are **native `es-VE`** — Spanish is the base locale, not
  a translation layer (`ve-region.json`, `ve-states.json`).
- Municipality naming comes free: 335 municipios with codes
  (`stateCode×1000 + index`) — already complete, no v2 needed for coverage.
- Alert-text assembly ("sensible en *estado*", "frente a las costas de
  *estado*") happens above this layer; O3 guarantees it receives correct,
  Spanish, coded data.

## The one thing v1 does not do

Point-in-polygon runs on the **ADM1** set only at ingest time; ADM2 polygons
(`ve-municipios.json`) are adopted but used for naming via the table, not for
per-event ADM2 resolution. That is a performance choice for the NET's hot path
and is stated here rather than discovered later.
