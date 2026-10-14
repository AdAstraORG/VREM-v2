# Scenario ground motion — D3's acceptance, computed and published

**Status:** acceptance **PASS** (2026-10-13). Both scenarios yield a scoped,
normalised O1 record plus predicted intensity, and the classifier separates
them exactly as their fixtures expect — one `venezuela-mainland`, one
`venezuela-offshore`, both Sucre (`VE-R`).

Committed artifacts:

- `../fixtures/scenarios/1997-cariaco-m7.0.prediction.json`
- `../fixtures/scenarios/2018-carupano-m7.3.prediction.json`
- the runner: `../net/scripts/scenarios.ts` (re-runnable: `bun run scripts/scenarios.ts` from `net/`)

---

## What was computed

For each scenario: the fixture's parameters → the NET's own normaliser and
geography → predicted PGA, JMA shindo, **MMI**, and iasp91 P/S arrival times
at the **10 nearest municipios** of the adopted dataset (335 points), every
derived value carrying a provenance stamp (`kind: model`,
`model_ref: wu-attenuation@1`).

## The two scenarios, side by side

| | 1997 Cariaco M7.0 | 2018 Carúpano M7.3 |
|---|---|---|
| Depth | 19.9 km — **shallow** | 146.8 km — **intermediate** |
| Classifier | venezuela-mainland / VE-R ✓ | venezuela-offshore / VE-R ✓ |
| Predicted MMI at nearest place | **7** (Andrés Mata, 18 km) | **5** (Arismendi, ~19 km epicentral) |
| Observed max MMI | 7.667 | 6.105 |
| Verdict | **within one band — pass (graded)** | **gap of ~1.1 bands — published as a finding** |

## The finding, stated plainly

**The shallow case validates the model; the intermediate case measures its
limit — and both results are the deliverable.**

- **Cariaco 1997 (shallow).** The relation reproduces destructive near-field
  shaking within one MMI band at ~20 km. This is the regime the model was
  built for, and the regime that kills people on the Venezuelan coast.
- **Carúpano 2018 (intermediate).** At 146.8 km depth the Wu relation
  under-predicts by ~1.1 MMI bands. This is *known physics, not a bug*: the
  relation is fitted to shallow crustal attenuation, and intermediate-depth
  events (which Venezuela's Margarita/Paria cluster produces regularly)
  consistently shake the surface harder than a naive hypocentral-distance law
  predicts. The gap is recorded in each prediction's
  `derived.confidence.finding`. Closing it needs regional calibration data —
  strong-motion records from exactly the network this project is trying to
  wake up.

## Stated confidence (verbatim from the published records)

- **Not calibrated for Venezuela**: no regional Vs30 grid; JMA site
  amplification fixed at 1.0. The Caracas valley and the Maracaibo basin
  shake harder than the model says. Treat absolute values as
  order-of-magnitude; trust the relative pattern across places.
- **1-D travel times**: arrivals use iasp91 (`time.json`, byte-identical with
  TREM-Lite's); local crustal structure shifts arrivals by seconds.
- **Coarse receiving points**: the nearest-municipio table approximates
  place exposure; a state-capital or population-weighted digest is the next
  refinement, not a different truth.
- **An official FUNVISIS/Protección Civil intensity, when one exists,
  overrides all of the above.** Companion, not competitor.

## What this acceptance proves about the pipeline

fixture → normaliser → **classifier** (real ADM1 polygons + coastline) →
**merged physics** (TREM-Lite core `domain/vrem/`, pinned by the 44-case
corpus and the Rust twin's 13) → O1 record with provenance-stamped `derived`
→ published artifact. The same path a live USGS event takes through VREM-NET,
differing only in where the bytes enter.


---

## Ola 3 — las predicciones ahora corren con la física calibrada

Desde la integración del ajuste regional (k = −0.523 dex, ×0.30 en PGV),
`estimateShaking` aplica la calibración dentro de su dominio (R_hypo ≥ 72 km,
con taper log-lineal 30–72 km hacia la relación publicada; campo cercano
< 30 km intacto). Consecuencias medidas:

- **Cariaco 1997 (27 km, campo cercano): predicción sin cambio** — MMI 7 vs
  observado 7.667, el chequeo graduado sigue pasando. El dominio calibrado
  empieza donde empiezan los datos.
- **Carúpano 2018 (148–885 km): sin cambio en estas filas** — a esa distancia
  el shindo cae en la rama PGA (sin calibrar): el gap intermedio-profundo de
  ~1.1 bandas se mantiene reportado. La calibración PGV sevalida contra el
  holdout en el marco del fit (residuos +0.048/−0.022 dex a 251/885 km).
- El `pga_ms2_approx` y la convención de ventana siguen siendo los de
  siempre; nada de esto cambia la honestidad del PGA branch.

**Estado: la cadena ya no es "no calibrada" — es "calibrada en su dominio,
con las ciegas declaradas".** El stamp `calibrated: true` de D5 ahora tiene
respaldo: 32 pares, 18 eventos, holdout reservado, auditoría independiente,
y las dos implementaciones (TS + Rust) de acuerdo contra el mismo golden.
