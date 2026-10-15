# The data model — decision O1

**Decision (recorded in `phase1-decisions.md`):** the internal shapes are JSON
Schema draft 2020-12, plain data files under `schemas/`:

- [`alert-record.schema.json`](../schemas/alert-record.schema.json) — the
  **internal alert record**, the single shape every layer speaks. Upstreams
  enter VREM-NET in this shape; clients receive alerts in this shape.
- [`source-descriptor.schema.json`](../schemas/source-descriptor.schema.json) —
  one entry per upstream, with **freshness as a property of the source**.

Both are runtime-neutral on purpose: nothing in this decision commits VREM-NET
to Bun or Python. The schemas are validatable by any conformant validator and
consumable as plain data.

---

## Why these choices

### One record, many sources, provenance kept

The Phase 1 reality is multi-source by construction: USGS anchors, EMSC
confirms, IU.SDV and AM.R1818 verify, FUNVISIS may answer any day (D2). So the
record carries a `sources[]` array — one entry per upstream contribution, each
with the source's own event id, retrieval time, and **health state at retrieval
time**. `record_id` is VREM's own uuid; source ids never sit at the top level.
When correlation merges a USGS and an EMSC report into one record, nothing
about where each number came from is lost.

### `status`: agencies revise and cancel

USGS moved the 2018 Carúpano event's magnitude and the record must be able to
say so. `provisional → confirmed → revised` models the normal life; `cancelled`
exists because a cancelled event must be **propagated as a cancellation**, not
silently deleted. Deletion is how a system quietly lies about what it once
said.

### `derived`: the quarantine field for our own maths

D3 says Phase 1 verification is our own predictions — predicted ground motion,
P/S arrivals. Those are *not* observations and must never be mistaken for
them. They live in `derived`, the record's **only** free-form section. If a
number did not come from an authority, it cannot appear anywhere else in the
record.

### Freshness belongs to the source, not the system

A global "stale after 5 minutes" would brand AM.R1818 dead while it is working
exactly as its delivery path allows (~1 h), and would bless IU.SDV as fresh on
data that is days old. The descriptor carries `expected_latency_s` plus
`stale_after_s` / `offline_after_s` **per source**, measured where we could
measure (`docs/sensor-inventory.md`), estimated where we could not — and the
estimates are labelled as such.

### The shape is versioned, not stretchable

`additionalProperties: false` everywhere except `derived`. Early-phase
temptation is to make every field optional and grow the shape ad hoc; that
debt lands on Phase 3, when clients in three languages and two runtimes all
have to guess. Incompatible change = new version. The one-honest-alert rule
applies to the data model too.

### v2 (decision D5): every magnitude states where it came from

Phase 2's node detections forced the first bump, for the best reason: a
picker magnitude is a model output and must say so **in the record**, not by
mangling its type string. v2 requires `event.magnitude.provenance` on every
record:

- authoritative → `{kind: "source", source_ref: "usgs:us1000gez7"}`
- detection → `{kind: "model", model_ref: "wu-kanamori-single-station@1",
  calibrated: false}` — `calibrated` is **required and must be stated** on
  model stamps (silence must never read as trust), and `true` is a claim only
  the registry can make for a node.

The worked example below predates v2 and is kept as the v1 record it was;
the only difference in a v2 record is the stamp on the magnitude.

### Provenance: the discipline we inherit from the legacy estate

The old `server.cjs` earned one rule the hard way (see `legacy-fit.md` §1 and
`legacy-inventory.md` §2.3): it once max()'d **modelled** PGA into the **measured**
field, and had to be fixed to stop. That antipattern is precisely how an honest
system starts inventing numbers. So every value VREM itself computes carries a
provenance stamp — [`provenance.schema.json`](../schemas/provenance.schema.json):

```json
{ "kind": "model", "model_ref": "wu-attenuation@1", "age_ms": 42000 }
```

- `measured` — an instrument reported it.
- `source` — an authority published it.
- `model` — VREM computed it (attenuation, arrivals, centroids).

And the companion rule: **aggregates are built from measured or source values
only.** A model may refine a display; it may never enter an aggregate that
claims to describe the ground.

## A worked example

The 2018 Carúpano earthquake, as VREM would hold it (abbreviated; shown with
the v3 magnitude — the one field the v2 record lacked):

```json
{
  "schema_version": 3,
  "record_id": "0192876a-1b2c-7d3e-8f40-5a6b7c8d9e0f",
  "kind": "authoritative-event",
  "status": "confirmed",
  "event": {
    "origin_time_utc": "2018-08-21T21:31:47.600Z",
    "location": { "latitude": 10.7731, "longitude": -62.9019, "depth_km": 146.82 },
    "magnitude": {
      "value": 7.3, "type": "mww", "uncalibrated": false,
      "provenance": { "kind": "source", "source_ref": "usgs:us1000gez7" },
      "raw": [
        { "source_id": "usgs", "value": 7.3, "type": "mww" },
        { "source_id": "emsc", "value": 7.3, "type": "M" }
      ]
    },
```
    "place": {
      "raw": "40 km ENE of Carúpano, Venezuela",
      "scope_class": "venezuela-offshore",
      "state_code": "VE-R", "state_name_es": "Sucre"
    }
  },
  "sources": [
    { "source_id": "usgs", "source_event_id": "us1000gez7",
      "retrieved_at_utc": "2018-08-21T21:35:00Z", "freshness": "live", "role": "anchor" }
  ],
  "derived": {
    "predicted_pga_gal": {
      "value": 8.4,
      "provenance": { "kind": "model", "model_ref": "wu-attenuation@1", "age_ms": 42000 }
    }
  },
  "issued_at_utc": "2018-08-21T21:35:01Z"
}
```

## What this does **not** decide

- The VREM-NET runtime (Bun vs Python) — the schemas are data.
- Alert thresholds (magnitude cutoffs, neighbour handling) — that is O3, and it
  lives in `data/region/venezuela.json`, tunable without touching the schema.
- The wire format between NET and clients (SSE framing, encoding) — D1 names
  the Taiwan pattern; the record is the *payload*, not the envelope.
