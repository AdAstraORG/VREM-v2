# Calibration results — the `calibrated: false` era ends, with receipts

**Status: ola 3 (2026-10-13 noche) — veredicto vigente `calibrated: "true"`,
margen 92% (`calibration/fit_results.json`, `margin_pct: 91.96`).**

> **Corrección de este encabezado (2026-10-14).** Antes decía `partial`, y
> estaba bien que lo dijera: en el momento de escribirse, la revisión de la ola 3
> había destapado una discrepancia entre la cadena interna de `fit_model.py` y la
> fórmula publicada de Si-Midorikawa, y mientras no se reconciliara el stamp
> honesto era `partial`. Esa discrepancia **resultó ser falsa** — un artefacto
> de evaluar el holdout con la observación inflada por el bug de ganancia (ver
> «la cadena NO tenía bug», más abajo). Retirada la discrepancia, la ola 3
> terminó en `true`, y este encabezado nunca se actualizó: llegó a decir
> `partial` mientras la línea 60 y `fit_results.json:339` decían `true`. El
> artefacto de máquina y la línea 60 mandan.

**Y el alcance del veredicto, que es lo que este encabezado debe dejar claro.**
`true` describe **el modelo de atenuación PGV regional** ajustado contra 32
pares del archivo, a 72–1093 km. **No** describe:

- la rama PGA (el ajuste fue solo PGV);
- el campo cercano < 30 km, que ningún dato venezolano constriñe;
- el término de sitio del valle de Caracas;
- **ni mucho menos las magnitudes de una sola estación**, y en particular las
  de τ_c que producirá el teléfono. El ajuste nunca tocó τ_c ni MAG7tp3
  («Dejar ausente», `calibration/corpus-proposal.md`). El scatter típico es de
  ~0.5 dex (**×3.25 en PGV**) y el peor par de entrenamiento llega a −1.707
  dex, sobre dos estaciones, una a 600–1100 km de las fuentes. Un `true` aquí
  **no** es un aval para una magnitud estimada por un teléfono.

Historia completa: ola 1 abajo (true/7.2%, frágil), ola 2 (partial/−15.4%, con
el bug de ganancia), ola 3 aquí. Cada número es reproducible:
`python calibration/build_dataset.py`, `python calibration/fit_model.py`,
`python calibration/review_independent_check.py`.

---

## Ola 3 — el bug de ganancia corregido, y el veredicto real: `true` con margen 92%

**1. Bug de ganancia encontrado y corregido** (hallado por la auditoría
independiente de la ola 2, verificado con repro en vivo). Para las ventanas
2017–2018 de IU.SDV el dataset servía el stream `10.BHZ` (STS-2, 3.2628e10
counts/(m/s)) pero lo escalaba con la sensibilidad de la época `00` (STS-1VBB,
5.5956e9) → **PGV inflado ×5.83 (+0.766 dex)** en 3 pares, uno de ellos del
holdout. `build_dataset.py` ahora resuelve la ganancia para el código de
locación **efectivamente servido** y rechaza el par si esa época no existe
(`loc_served` queda en el CSV como provenance). Con la corrección, el
`true`/7.2% de la ola 1 resulta ser un artefacto del mismo bug (ola 1
corregida: margen +81%).

**2. Dataset engordado y verificado.** 32 pares de 18 eventos (27 épocas del
`stations_history.json` cotejadas 27/27 contra los StationXML crudos; 14 pares
nuevos de 9 eventos 2001–2013; dos PGVs verificados en vivo contra el servicio
al 7e-7 y 3e-6; 3 IDs nuevos cotejados contra la API de USGS al milisegundo).

**3. Re-ajuste oficial sobre los datos corregidos:**

- k = **−0.523041** (×0.30 regional sobre la cadena congelada)
- holdout 2018 por estación: CU.GRGR resid **+0.048** dex, IU.SDV resid
  **−0.022** dex — ambas esencialmente perfectas
- margen del veredicto: **92.0%** del presupuesto 0.60 dex
- leave-one-event-out: **0 de 17** remociones voltean el veredicto
- la cadena con k=0 ya ganaba fuera de muestra (0.511 vs 0.819 del refit):
  el factor k mejora TRAIN y HOLDOUT a la vez — sin tensión estación-cerca/
  estación-lejos (esa "tensión" era del par mal medido)

**4. Retracción y lección (nuestro propio control de calidad falló primero y
después se autocorrigió).** Una versión anterior de esta sección afirmaba que
la cadena interna de `fit_model.py` "se desvía de la fórmula publicada en
~0.7 dex en la estación de extrapolación". **Eso era falso** — un artefacto de
haber evaluado el holdout con la observación inflada por el bug (dos
verificaciones independientes, la auditoría y un cálculo a mano de la fórmula
publicada, usaron la misma observación vieja y por eso coincidían en el
error). Verificación definitiva de la ola 3: los residuos crudos del
`fit_results.json` se reproducen al 4º decimal evaluando la fórmula publicada
a mano sobre el `pairs.csv` corregido (CU.GRGR −0.4748, IU.SDV −0.5454). El
LOO de la auditoría llevaba además la observación vieja hardcodeada y un signo
de k invertido — corregidos en
`calibration/review_independent_check.py`. La cadena implementa la fórmula
publicada fielmente; lo que el ajuste declara es un **ajuste regional real**.

**5. Veredicto vigente: `calibrated: "true"` con margen 92%, en 32 pares /
18 eventos, con el holdout reservado validado por estación.** Las reservas que
siguen en pie (declaradas, no ocultas): el holdout es UN evento
intermedio-profundo fuera del régimen somero de la cadena; el término de
magnitud descansa en 17 medias de evento; la ventana PGV es convención
propia; el valle de Caracas sigue sin estación local y M>7.5 extrapola. La
integración a `physics/` está ahora **soportada por la evidencia** con el
manejo de unidades correcto — como propuesta en
`../calibration/corpus-proposal.md`, pendiente de decisión humana.

---

## Ola 2 — la corrida que destapó el bug (historia)
## Ola 2 — la corrida que destapó el bug (historia)


**Ola 2 update (2026-10-14): the 32-pair refit below supersedes the verdict
above.** The published verdict is now `calibrated: "partial"` (margin
−15.4 %), and the independent review demonstrates that the drop is a gain
artifact of 3 pairs, not new evidence. The ola-1 text further down is
preserved as history, untouched.

---

## Ola 2 (sensibilidades históricas)

**Ejecutada 2026-10-13/14 sobre el mismo protocolo de la ola 1** — mismas dos
formas, mismo holdout reservado us1000gez7 (nunca participa del ajuste),
misma criteristica mecánica. Reproducible con
`python calibration/fit_model.py` y auditada con
`python calibration/_review_ola2/audit_offline.py` (offline) y
`python calibration/_review_ola2/audit_live.py` (contra-chequeo vivo contra
EarthScope, 5 peticiones espaciadas 1.5 s). Ambas auditorías se corrieron en
la sesión de este reporte: `audit_offline.py` reproduce `fit_results.json`
exactamente (k, residuos, margen, veredicto; copia de reproducción:
`_review_ola2/fit_results_reproduced.json`).

**Dataset extendido: 18 → 32 pares.** +14 pares de 9 eventos nuevos
(2001–2013) que la ola 1 saltó por falta de época de sensibilidad. La ola 2
los midió con las **sensibilidades históricas** de
`calibration/data/stations_history.json` (épocas descargadas de EarthScope
por `calibration/fetch_stations_history.py`; las 27 épocas BHZ del history
matchean el StationXML cacheado, Chequeo 1 de la auditoría). 4 de los 9
eventos nuevos solo aportan par en IU.SDV. NOTA de conteo: la ola 1
describía el catálogo de trabajo como 17 eventos; el conteo directo de
`calibration/data/catalog.csv` en esta sesión da **18 filas** (M 5.5–7.5,
2001–2026), y las 18 están en `pairs.csv` (17 de entrenamiento + el
holdout). La discrepancia de conteo queda declarada, no resuelta.

**Forma ganadora: `si-midorikawa-adjustment`, otra vez** — holdout RMS
calibrado 0.490 < wu-refit 0.670 dex, y la cadena **cruda sin k** sigue
ganando (0.370):

| | wu-refit | si-midorikawa (cruda, k=0) | si-midorikawa (calibrada) |
|---|---|---|---|
| parámetros ajustados | a=−2.122131, b=0.783078, c=2.427935 | — | **k = −0.471991 dex → factor ×0.337295** (`fit_results.json:45-46`) |
| train RMS (30 pares) | 0.474 dex | 0.709 dex | 0.529 dex |
| holdout RMS (2 pares) | 0.670 dex | 0.370 dex | **0.490 dex** |

**Holdout 2018 Carúpano (M 7.3, prof. 146.8 km), estación por estación**
(`fit_results.json:309-336`):

| Estación | R_hypo km | resid calibrado (dex) | factor |
|---|---|---|---|
| CU.GRGR | 250.8 | −0.0028 | ×1.007 sobre |
| IU.SDV | 885.0 | **+0.6924** | **×4.9 debajo** |

Leave-one-event-out (17 eventos de entrenamiento, ambos re-ajustes por
evento): **0 flips** de veredicto — `partial` en los 17
(`fit_results.json:71-283`).

**El margen publicado NO mejoró: +7.2 % → −15.4 %.** `fit_results.json:304`
registra `'margin_improved': false`; k pasa de −0.336563 (ola 1) a −0.471991,
shift **−0.1354 dex** (Δ margen −22.6 puntos). El peor residuo de holdout
(0.692 dex, en IU.SDV) excede el presupuesto de 0.6 dex y el veredicto
mecánico cae a **`calibrated: "partial"`** (`fit_results.json:339-343`), tras
ser reproducido por la revisión independiente. Este documento lo publica así:
**el estado actual publicado de la calibración es `partial`, no el `true` de
la ola 1.**

### El empeoramiento es un artefacto demostrado — el bug de ganancia, no la evidencia nueva

La auditoría (`_review_ola2/`) encontró que **3 pares de IU.SDV 2017–2018
están mal-ganados en `pairs.csv`**: `build_dataset.py` aplica la sensibilidad
de la época `loc 00` (STS-1VBB, 5.5956e9 counts/(m/s)) — la convención de la
ola 1, declarada a propósito en `build_dataset.py:40-45` — a ventanas que el
servicio sirve del stream `10.BHZ` de 40 sps (STS-2, ganancia propia
3.2628e10). Con la ganancia chica, el PGV publicado de esos 3 pares está
**inflado ×5.83 (+0.77 dex)**. Los 3 pares: **us2000bivm (2017-11-05),
us1000gez7 (el holdout, 2018-08-21) y us1000gfc8 (2018-08-22)**, siempre
IU.SDV; los otros 29 pares resuelven limpio (Chequeo 2 de `audit_offline.py`).

`audit_live.py` lo confirmó contra el servicio vivo: para us1000gfc8,
`loc=00` no devuelve nada (HTTP 204) y `loc=10` sirve 8400 muestras a 40 sps;
dividir esas cuentas por 5.5956e9 reproduce `pairs.csv` al 4·10⁻⁷ relativo
(bug confirmado); dividirlas por 3.2628e10 da el valor corregido. Las épocas
históricas 2001–2013 reproducen bien — el bug es solo de la era 2015–2020 de
IU.SDV servida desde `10.BHZ`.

**Contrafactual auditado, in-memory, misma criteristica** (`audit_offline.py`
Chequeo 5, corrido en esta sesión; el veredicto de la fila 2 verificado
aparte en la misma sesión):

| dataset | k (dex) | peor holdout \|resid\| | margen | veredicto |
|---|---|---|---|---|
| ola 1 publicada (18 pares) | −0.3366 | 0.557 dex | +7.2 % | true |
| **ola 1 con los 3 pares corregidos** | −0.4323 | 0.113 dex | **+81.2 %** | true (RMS ratio 0.18) |
| ola 2 publicada (32 pares) | −0.4720 | 0.692 dex | −15.4 % | partial |
| **ola 2 con los 3 pares corregidos** | **−0.5230** | **0.048 dex** | **+92.0 %** | **true** (hoRMS 0.038) |

Lectura: **el dataset engordado SÍ robustece la calibración** — a ganancia
limpia, el margen sube de +81.2 % (ola 1) a +92.0 % (ola 2) y k converge de
−0.4720 a **−0.5230**. Lo que degrada el veredicto publicado (7.2 % →
−15.4 %) es el **bug de ganancia de `build_dataset.py` sobre los 3 pares
2017–2018 de IU.SDV**, no la evidencia nueva. El propio holdout estaba
contaminado: la "×3.6 debajo" que la ola 1 reportó en IU.SDV (×4.9 en la ola
2) era el PGV inflado por el bug, no física — corregido, ambas estaciones del
holdout quedan dentro de ×1.12 (la lejana IU.SDV, ×1.05). Los contrafactuals
escépticos apuntan al mismo diagnóstico: sin el par LOO-dominante
usp000gwtx-IU.SDV el margen publicado es −5.3 %, y sin los 9 pares pre-2014
de IU.SDV, −5.2 % — el dataset nuevo no es el problema.

**Estado honesto:** veredicto publicado `partial` (−15.4 %); corrección
demostrada pero **NO aplicada** al dataset — corregir `build_dataset.py`,
regenerar `pairs.csv` y re-ajustar es la ola 2.1 pendiente. La propuesta de
cobro a `physics/` (`../calibration/corpus-proposal.md`) quedó actualizada en
clave conservadora: nada cruza mientras el número publicado esté contaminado.

### Las ciegas que siguen (con 32 pares, siguen ciegas)

- **El valle de Caracas sigue sin estación.** Ningún path termina en el valle
  ni muestrea su amplificación de suelo blando; el ×1.31 de la cadena sigue
  siendo un promedio japonés de roca de ingeniería a superficie, no un término
  de sitio de Caracas. Calibrar atenuación no lo cambia.
- **Sobre M 7.5 seguimos extrapolando sin datos.** El mayor evento ajustado es
  M 7.5 y la región M ≥ 7 sigue apoyada en pocas medias de evento.
- **Cariaco 1997 sigue fuera por construcción.** SDV calla en 1997; constreñir
  ese evento exige ajustar catálogos de intensidad sentida (macrosísmicos
  FUNVISIS / DYFI) — otro dataset, no intentado aquí.
- Nuevo y declarado: **3 pares de eventos casi-simultáneos dentro del
  dataset** (Chequeo 3 de la auditoría: us6000t7zp/t7zc a 0.01 h;
  us6000rcqw/rcnw a 5.5 h y 20 km; usp000eu2n/eu32 a 5.2 h y 7 km). No son
  eventos independientes: el n efectivo es menor que 17 y los residuos de esos
  pares están correlacionados.

---

> **Historia — a partir de aquí, la ola 1 se conserva textual.** El
> `calibrated: "true"` y el margen +7.2 % que se describen abajo fueron el
> estado publicado el 2026-10-13; la sección de ola 2 de arriba los sustituye
> como estado actual. Nada del texto original fue editado.

## 1. What was fitted, and on what

**The observable.** PGV = max|v| on the vertical channel (BHZ), in a fixed
window from origin −30 s to origin +180 s
(`calibration/build_dataset.py:79-80`). The window is a *convention, not a
standard*: strong-motion PGV is normally band-limited and instrument-corrected;
ours is a self-consistent measure of broadband vertical velocity — good enough
to calibrate one model against itself, and labelled as such in every caveat.

**Counts → m/s.** Each count series is divided by the instrument sensitivity
(counts per m/s) of the epoch valid at event time, taken from the
pre-generated `calibration/data/stations.json` (source: EarthScope FDSN
station service, level=response; raw XML kept at
`calibration/data/stations_raw.xml`). **StationXML was NOT parsed inside the
download script** — the gain table was fetched and reduced once, beforehand;
`build_dataset.py` only looks epochs up (`build_dataset.py:173-207`). Epochs
actually used:

| Station | Epoch | Sensor | Sensitivity (counts per m/s) |
|---|---|---|---|
| IU.SDV (Santo Domingo, Mérida Andes, 8.884 N, −70.634) | 2015-01-29 → 2020-08-05 | STS-1VBB w/E300 | 5.5956e9 |
| IU.SDV | 2020-08-05 → open | STS-2 High-gain | 3.2628e10 |
| CU.GRGR (Grenville, Grenada) | 2014-07-06 → 2018-07-06 | Velocity Sensor | 2.4478e9 |
| CU.GRGR | 2018-07-06 → 2024-02-15 | Velocity Sensor | 1.9848e9 |

**Processing.** miniSEED decoded with **obspy 1.5.1 on Python 3.14.0**
(verified in this session: `import obspy` → `1.5.1`), demean only — no
instrument-response deconvolution, no filtering (`build_dataset.py:274-289`).
Download via EarthScope `fdsnws/dataselect` with stdlib `urllib`
(`service.earthscope.org`; the old `service.iris.edu` host 301-redirects
there and urllib follows it), 1.2 s politeness gap between requests, retries
on 429/5xx, and a location-code `10` fallback for off-nominal eras
(`build_dataset.py:76, 84-86, 342-343`).

**PGA, with an honest label.** `pairs.csv` also carries `pga_ms2_approx`:
max|dv/dt| by numerical differentiation of the velocity trace
(`build_dataset.py:286`). That is an **approximation** — no response
deconvolution stands behind it — and it is marked `pga_ms2_approx` everywhere
it appears. **It was not used in the fit.** The calibration is PGV-only.

**The dataset.** 18 pairs = 9 events × 2 stations, no gaps. From the 17-event
working catalog (`calibration/data/catalog.csv`, M 5.5–7.5, 2001–2026), the 9
events below yielded usable waveforms at both stations (8400 samples = 210 s
at 40 Hz each; one window, us10007ggp at IU.SDV, came back half-length at
4200 samples and was kept — well above the 10-sample floor):

| Event | Date | M | Depth km | Place | Role |
|---|---|---|---|---|---|
| us6000t7zp | 2026-06-24 | 7.5 | 10 | 20 km W of Catia La Mar | train |
| **us1000gez7** | **2018-08-21** | **7.3** | **146.8** | **40 km ENE of Carúpano** | **HOLDOUT** |
| us6000t7zc | 2026-06-24 | 7.2 | 10 | 20 km E of San Felipe | train |
| us6000rcqw | 2025-09-25 | 6.3 | 14 | Mene Grande | train |
| us6000rcnw | 2025-09-24 | 6.2 | 9 | Mene Grande | train |
| us7000mu1p | 2024-06-23 | 6.0 | 77 | 20 km NE of Yaguaraparo | train |
| us10007ggp | 2016-12-06 | 5.9 | 31.8 | SW of Scarborough (TT) | train |
| us1000gfc8 | 2018-08-22 | 5.8 | 108 | 35 km E of Carúpano | train |
| us2000bivm | 2017-11-05 | 5.5 | 47.2 | SE of Saint David's (Grenada) | train |

R_hypo spans 87–1093 km. Distances are epicentral (haversine) with
hypocentral correction √(epi² + depth²) (`build_dataset.py:349-350`).

## 2. The protocol — declared before fitting, applied mechanically

Both candidate forms and the verdict bar were fixed **before** the fit ran
(`calibration/fit_model.py:20-42` docstring; constants at `fit_model.py:60-76`):

- The 2018 anchor **us1000gez7 is reserved**: it takes no part in either fit.
- **Form A `wu-refit`**: `log10 PGV[m/s] = a + b·M − c·log10(R_hypo)`, OLS.
- **Form B `si-midorikawa-adjustment`**: the operational Si & Midorikawa (1999)
  JMA-EEW chain **frozen** (0.58·M + 0.0038·D − 1.29 − log10(X + 0.0028·10^0.5M)
  − 0.002·X; Utsu half-length; site ×1.31) with exactly **one** fitted
  multiplicative factor k in log10.
- **Verdict**: < 12 training pairs → `false`; winner holdout |resid| ≤ 0.60 dex
  at *every* holdout station **and** holdout RMS ≤ 2× its train RMS → `true`;
  ≤ 1.00 dex → `partial`; else `false`. Winner = lower holdout RMS, ties on
  train RMS (`fit_model.py:35-40, 73-76`; `fit_results.json:18-24`).

## 3. Results

| | wu-refit | si-midorikawa-adjustment (raw, k=0) | si-midorikawa-adjustment (calibrated) |
|---|---|---|---|
| fitted params | a=−1.293992, b=0.489019, c=1.992553 | — | **k = −0.336563 dex → factor ×0.46072** |
| train RMS (16 pairs) | 0.362 dex | 0.589 dex | 0.483 dex |
| holdout RMS (2 pairs) | 0.819 dex | 0.370 dex | **0.406 dex** |

**Winner: `si-midorikawa-adjustment`** (0.406 < 0.819). And the choice is not
an artefact of k: the frozen chain **without any fitted factor still beats the
refit** out of sample (0.370 vs 0.819 dex). Venezuela looks like the region the
Si-Midorikawa chain was built for, shifted by one regional factor — not like a
place needing a new attenuation law.

**Holdout 2018 Carúpano (M 7.3, depth 146.8 km), station by station:**

| Station | R_hypo km | PGV obs (m/s) | SM cal pred (m/s) | resid (dex) | factor | wu-refit resid (dex) → factor |
|---|---|---|---|---|---|---|
| CU.GRGR | 250.8 | 2.192e-2 | 3.014e-2 | −0.138 | ×0.73 over | +0.846 → ×7.0 under |
| IU.SDV | 885.0 | 1.567e-3 | 4.347e-4 | **+0.557** | **×3.6 under** | +0.791 → ×6.2 under |

The worst calibrated error on reserved data is a **×3.6** under-prediction at
the far station; the refit's worst is ×7.0. The k factor helps the close
station and costs at the far one — a station term we deliberately did not fit
(one factor, two stations; `fit_results.json:105`).

## 4. The independent audit — what it checked, what it found

`calibration/review_independent_check.py` re-derives everything from
`pairs.csv` + `catalog.csv` **without importing `fit_model.py`** (Cramer's-rule
OLS, its own chain implementation). Run in this session, full output:

- **Parameters reproduce exactly** from the pairs table alone: wu
  (−1.293992, 0.489019, 1.992553) and k −0.336563 — match=True (`[1a]`, `[2a]`).
- **No holdout leakage**: fitting on all 18 pairs gives different numbers
  (wu a=−2.272; k=−0.313) — the reported fits demonstrably never saw the
  reserved event (`[1b]`, `[2b]`).
- **Verdict implies `true` mechanically**: n_train 16 ≥ 12; max |resid|
  0.557 ≤ 0.6; RMS ratio 0.840 ≤ 2 (`[3]`).
- **Margin is thin**: 92.8 % of the 0.6-dex budget is spent (0.043 dex ≈ ×1.10
  headroom, `[4a]`). The verdict flips to `partial` if k were below −0.3796
  (`[4b]`). Leave-one-event-out: dropping any single training event keeps the
  IU.SDV holdout residual ≤ +0.593 < 0.6 — **no single-event removal flips the
  verdict**, but dropping us10007ggp comes within 0.007 dex of doing so (`[4c]`).
- **Extrapolation check**: the holdout sits inside the training M range
  (5.5–7.5) and R range (87–1093 km) but **outside the depth range**
  (train 9–108 km vs holdout 146.8 km) — `true` covers an extrapolation in
  depth, stated, not hidden (`[5a]`).
- **Units are coherent end to end**: the raw chain's bias is −0.337 dex; a
  cm/s-vs-m/s slip would be ~2 dex (`[5c]`). PGA/PGV ratios 9–18 /s are
  physically plausible dominant frequencies.

**Audit-script fix, disclosed:** `review_independent_check.py:105` crashed on
first run with `NameError` — its sort lambda declared parameter `e` but the
body referenced `eid`. One-character fix (`eid` → `e`), applied in this
session; sections `[0]`–`[4b]` were already verified before the fix, and
`[4c]`–`[5c]` were produced by the fixed script. No computed quantity changed.

## 5. The verdict, and what "true" is allowed to mean

`fit_results.json:91-107` records `calibrated: "true"`, winner
`si-midorikawa-adjustment`. After the independent review: **APPROBADO con
reservas explícitas**. What the evidence actually sustains:

- The criteria were **predeclared** (`fit_model.py:35-40, 73-76`), applied
  mechanically, and every number reproduces exactly under an independent
  re-implementation. The holdout never entered estimation. Units are coherent
  from counts to dex.
- A **single regional factor (×0.461)** carries the frozen Si-Midorikawa chain
  to a worst error of ×3.6 on a reserved event at two stations — better than
  the refit's ×7 — and the chain wins even with k set to zero.
- So `calibrated: "true"` is justified **as "passes the pre-declared bar"** —
  not as "calibration demonstrated". The reserves are already in the JSON and
  they are binding: **7.2 % margin** left on the residual budget; **effective n
  of 8 events** (the magnitude term rests on 8 event means, not 16 independent
  observations); the holdout validates an **extrapolation in depth**; and the
  holdout was also used to **choose the winner**, so the verdict is mildly
  optimistic by construction (`fit_results.json:99-106`).
- **Pending before any production payoff:** integrate k into `physics/`
  *respecting the cm/s domain* — pasting the m/s-representation numbers
  naively is a 2-dex error (the full trap-by-trap walkthrough is
  `../calibration/corpus-proposal.md`) — and reserve more events to widen the
  7.2 % margin before anyone leans on it.

## 6. The blind spots that remain (and now have numbers attached)

- **The Caracas valley is still blind.** Both stations sit west/northeast
  (Mérida Andes, Grenada); no path terminates in the valley and no station
  samples its soft-soil amplification. The ×1.31 JMA site factor in the chain
  is a Japanese engineering-bedrock-to-surface average, **not** a Caracas site
  term. Until a Caracas-side stream exists (the R1818 host, or the mesh), the
  valley stays a declared blind zone — calibration of attenuation does not
  change that.
- **Above M 7.5 we extrapolate with nothing under us.** The largest fitted
  event is M 7.5; only three event means (2 train + 1 holdout) support the
  M ≥ 7 region at all. The magnitude term has 8 rungs; the top rung is thin.
- **Cariaco 1997 remains outside this fit entirely.** The waveform archive at
  SDV is usable from ~2001 (1997 is silent on every channel) and the working
  catalog starts in 2001. Constraining Cariaco means fitting published
  intensity catalogs (FUNVISIS macrosísmicos / DYFI) — a different dataset,
  not attempted here.
- **The PGV convention is ours, not the industry's** (fixed origin-anchored
  window, vertical channel, demean-only). Self-consistent for calibration;
  do not compare its absolute values to strong-motion network PGVs.
- **One factor for two stations.** The close-station/far-station tension in the
  holdout (−0.138 vs +0.557 dex) is a hint of a distance- or station-dependent
  term we chose not to fit. With 8 events, fitting it would have been
  overfitting theatre.

---

*Artefacts of record (ola 1): `calibration/fit_results.json` (the fit),
`calibration/data/pairs.csv` (the measurements),
`calibration/review_independent_check.py` (the audit),
`calibration/build_dataset.py` + `calibration/data/stations.json` (the
observable). Proposal for the physics payoff:
`calibration/corpus-proposal.md`. Plan this executes:
`docs/calibration-plan.md`.*

*Artefacts of record (ola 2): `calibration/fit_results.json` (the 32-pair
fit; the wave-1 fit is preserved as `calibration/fit_results_wave1.json`) +
`calibration/data/pairs.csv` alongside the preserved
`calibration/data/pairs_wave1.csv`; `calibration/data/stations_history.json`
+ `calibration/fetch_stations_history.py` (épocas históricas de sensibilidad);
`calibration/_review_ola2/audit_offline.py`, `audit_live.py` y
`fit_results_reproduced.json` (la revisión independiente y el contrafactual
de corrección de ganancia).*
