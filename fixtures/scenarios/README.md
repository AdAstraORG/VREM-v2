# Scenario events

Two real, reviewed Venezuelan earthquakes, pinned as **scenario inputs for
decision D3** — verification is mathematical here: we compute the predicted
ground motion for these sources and publish it with stated confidence, because
the region's events cannot serve as felt ground truth
(`../docs/phase1-decisions.md`, D3).

Each fixture carries:

- the **event parameters** as the anchor source (USGS) published them,
  fetched from the FDSN event service on 2026-10-13;
- an `expected_scoping` block — these double as expected outputs for the O3
  classifier (one offshore, one mainland, both Sucre);
- `why_this_event` — what the scenario stresses in the model.

## Pairing

| | 1997 Cariaco | 2018 Carúpano |
|---|---|---|
| Magnitude | 7.0 (mwc) | 7.3 (mww) |
| Depth | **19.9 km — shallow** | **146.8 km — intermediate** |
| Max MMI | ~VII–VIII (destructive) | ~VI (felt, limited damage) |
| Scope class | venezuela-mainland | venezuela-offshore |

Same margin, opposite depths, opposite outcomes — exactly the pair an
attenuation model must separate honestly.

## Relation to the attenuation corpus

The legacy estate also carries a seeded **attenuation corpus + golden files**
(`../docs/legacy-inventory.md` §2.2) — synthetic physics vectors for the Wu relation. That
corpus tests the *formula*; these fixtures test the *pipeline* (real events →
scoping → normalised record → predicted ground motion). Both are wanted; the
corpus ports with the physics (roadmap: legacy-fit §6 step 1).
