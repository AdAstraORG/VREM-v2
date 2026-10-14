# Propuesta de cobro al corpus de `physics/` — revisión humana antes de aplicar

**Status: PROPUESTA — CONGELADA desde la ola 2 (ver §0). Nada de esto está
aplicado.** Escrita 2026-10-13 tras el fit y la auditoría independiente
(`fit_results.json`, `docs/calibration-results.md`).
`physics/` no fue tocado hoy. Si el humano aprueba, esto se ejecuta como su
propio commit — el cobro del plan (`docs/calibration-plan.md` §4: "corpus +
golden regenerated, `model_ref` bumped, `calibrated: true` stamped **only
where the fit supports it**").

---

## 0. Actualización ola 2 (2026-10-14): el margen NO mejoró → el cobro queda CONGELADO

La ola 2 (`docs/calibration-results.md` §"Ola 2 (sensibilidades históricas)")
re-ajustó la misma cadena sobre **32 pares** (+14 de 9 eventos 2001–2013 con
sensibilidades históricas) y el veredicto **publicado bajó de `true` a
`partial`**: margen **+7.2 % → −15.4 %** (`fit_results.json:304`
`'margin_improved': false`; k −0.336563 → −0.471991, shift −0.1354 dex).
Regla del encargo: margen mejorado → subir de tono; margen no mejorado →
mantener conservadora. **Un margen negativo es lo más conservador que hay.
Consecuencias:**

1. **Nada cruza a `physics/` hoy.** Los flips `calibrated: true` de §4 y el
   stamp de §5 describían el estado ola-1 y quedaron **obsoletos**: con
   veredicto `partial` no hay stamp "true" que justificar.
2. **La constante de §1 quedó obsoleta dos veces.** El k ola-1
   (−0.336563 → ×0.46072) fue ajustado con 2 de sus 16 pares de entrenamiento
   mal-ganados y su peor residuo de holdout venía de un par mal-ganado. El k
   ola-2 publicado es **−0.471991 (×0.337295)** — y ni ese es definitivo, ver
   el punto 3.
3. **El empeoramiento es un artefacto demostrado, no evidencia nueva.** La
   auditoría independiente (`calibration/_review_ola2/audit_offline.py` +
   `audit_live.py`) probó que `build_dataset.py` aplica la sensibilidad STS-1
   de la época `loc 00` (5.5956e9) a 3 ventanas de IU.SDV 2017–2018 que el
   servicio sirve del stream `10.BHZ` STS-2 de 40 sps (ganancia propia
   3.2628e10) → PGV inflado ×5.83 (+0.77 dex) en us2000bivm, **us1000gez7 (el
   holdout)** y us1000gfc8. Corregidos esos 3 pares a la ganancia de su
   propio stream (misma criteristica): **ola 1 = +81.2 % y ola 2 = +92.0 %
   de margen, k limpio −0.5230, veredicto `true` en ambos.** El dataset
   engordado SÍ robustece la calibración; lo que degrada el veredicto
   publicado es el bug de ganancia de `build_dataset.py`, no la evidencia
   nueva.
4. **Recomendación actualizada: NO cobrar todavía.** El camino es una **ola
   2.1 dentro de `calibration/`**: corregir la resolución de ganancia de
   `build_dataset.py` (convención ola-1 declarada a propósito en
   `build_dataset.py:40-45`), regenerar `pairs.csv`, re-ajustar, y reabrir
   esta propuesta con el k limpio y el margen que de verdad salga. Lo del
   punto 3 es un contrafactual auditado, no un fit — no se cobra con él.

Las secciones §1–§7 se conservan como el rito correcto para el día del cobro:
la trampa del dominio cm/s (§1), la lista de regeneración (§2) y el bump de
`model_ref` (§3) no dependen del valor de la constante. Lo que cambia ese día:
la constante, el veredicto citado y el texto del stamp.

---

## 1. La única constante que cambia: el factor regional k

La forma ganadora `si-midorikawa-adjustment` congela TODA la cadena
operacional y añade **un solo factor multiplicativo**:

```
k_log10 = -0.336563   →   factor = 10^k = 0.46072     (fit_results.json:44-47)
```

> **OBSOLETA desde la ola 2 (§0):** este k ya no describe ningún estado
> publicable. El k publicado hoy es **−0.471991 (×0.337295)**
> (`fit_results.json:45-46`) y el k limpio proyectado por el contrafactual de
> corrección de ganancia es **−0.5230 (×0.3004)**. El mecanismo de esta
> sección sigue idéntico; la constante la fija el re-fit de la ola 2.1.

**Dónde vive hoy el código** — la rama PGV de `shaking.ts`:

```ts
// physics/shaking.ts:86-94  (el mismo cálculo, línea por línea, en seismology.rs:78-85)
const gpv600 = 10 ** (0.58 * magW + 0.0038 * depthKm - 1.29
    - Math.log10(x + 0.0028 * 10 ** (0.5 * magW)) - 0.002 * x);
const pgv = gpv600 * 1.31;                       // ← esta línea
return 2.68 + 1.72 * Math.log10(pgv);
```

**Cambio propuesto** (una línea por implementación, más la constante
documentada):

```ts
/**
 * Venezuela regional adjustment, fitted 2026-10 from 16 event×station PGV
 * pairs (8 events, IU.SDV + CU.GRGR; EarthScope waveforms) with the 2018
 * Carúpano M7.3 event reserved as holdout. k = -0.336563 dex.
 * Receipts: calibration/fit_results.json, docs/calibration-results.md.
 * DIMENSIONLESS: identical in cm/s or m/s — see the trap below.
 */
const VE_REGIONAL_PGV_FACTOR = 0.46072;

const pgv = gpv600 * 1.31 * VE_REGIONAL_PGV_FACTOR;   // shaking.ts:93, seismology.rs:84
```

### LA TRAMPA DEL DOMINIO cm/s — leer antes de integrar

`fit_results.json:46-47` dice que el factor "absorbe el paso cm/s→m/s
(−2 dex)". Eso es cierto **solo en la representación m/s del script de fit**
(`fit_model.py:190-193` multiplica la cadena por 10⁻² *antes* de ajustar k).
**No** significa que el archivo cm/s necesite re-aplicar 2 dex:

- ✅ Correcto: `pgv_cm_s × 0.46072` — el factor es adimensional y conmuta con
  la conversión de unidades.
- ❌ Incorrecto: `pgv_cm_s × 46.07` (= 10^(k+2)) — cuenta la conversión de
  unidades **dos veces**: sobre-predicción de ×100 = +2 dex exactos.

Verificación aritmética contra el holdout reservado (CU.GRGR, M 7.3,
D 146.8 km, R 250.8 km): cadena cruda 6.5419 cm/s × 0.46072 = **3.0140 cm/s**
= los `0.030139871 m/s` del JSON (`fit_results.json:74`). Cualquier
implementación que no reproduzca esa igualdad tiene la trampa activada.

Equivalentemente, en forma dex: sumar `k = -0.336563` al log10 del PGV final,
en cualquier unidad, es lo mismo que multiplicar por 0.46072.

### Efecto medible del cambio

- La intensidad de la rama PGV baja **1.72 × 0.336563 ≈ 0.579 bandas MMI**
  en todos los puntos donde la rama PGV está activa (el factor es global).
- La conmutación de ramas NO cambia: la decide la rama PGA antes de que la
  rama PGV corra (`shaking.ts:149-155`), y la rama PGA no se toca.
- **La rama PGA (Taiwán, 1.657·e^(1.533M)·r^−1.607) queda EXACTAMENTE igual y
  sigue sin calibrar.** Este fit es de PGV; la columna `pga_ms2_approx` no
  entró al ajuste. Cualquier stamp "calibrado" cubre shindo/MMI vía PGV, no el
  campo `pga` de `ShakingEstimate`.
- Todo lo demás queda congelado: 0.58, 0.0038, −1.29, 0.0028, 0.002, 1.31,
  Utsu, 2.68 + 1.72·log10 — cada uno con su recibo en
  `docs/physics-references.md` #1, #3–#5.
- **Piso X: no tocar.** El fit usó guardia de 1 km (`fit_model.py:71`), el
  código operativo usa 3 km (`shaking.ts:85`, `seismology.rs:78`); el piso
  **nunca se disparó** en el fit (`fit_results.json:107`) y la discrepancia es
  muerta en el dominio ajustado. Unificarlos es otro cambio, para otra
  decisión.

## 2. Qué hay que regenerar

| Artefacto | Acción | Comando |
|---|---|---|
| `physics/test/fixtures/attenuation-golden.tsv` | **regenerar completo** — las filas que activan la rama PGV cambian (shindo −0.579 bandas); las columnas `pga` e `hipocentralKm` y las filas sin rama PGV quedan igual | `bun run golden` desde `physics/` (`package.json`; `test/gen-golden.ts` es el único escritor) |
| `physics/test/fixtures/attenuation-corpus.tsv` | **extender**, no reescribir: las 25 entradas actuales son inputs y no cambian; añadir 2–3 filas que fijen el régimen calibrado (p.ej. `carupano-2018-holdout-grgr 10.7731 -62.9019 12.13237 -61.65407 146.82 7.3` y el mismo punto a distancia de IU.SDV) para que el contrato golden incluya el caso del holdout | edición manual del TSV de inputs |
| Ambas suites | `bun test` (44 tests JS) **y** `bun run test:rust` (13 del gemelo Rust) — el gemelo compila con `rustc --test`, ~1 s | desde `physics/` |
| `fixtures/scenarios/*.prediction.json` (2 archivos) | **regenerar**: el MMI predicho baja ~0.6 bandas y el `model_ref` cambia | `bun run scripts/scenarios.ts` desde `net/` |
| Aceptación D3 (`docs/ground-motion.md`) | **re-graduar**: la tabla de escenarios y el hallazgo "under-predicts by ~1.11 bands" cambian de carácter — la calibración mueve las predicciones hacia abajo; re-publicar el hallazgo con los números nuevos | re-corrida + reescritura de la sección |

Drift cosmético conocido: `bun run golden` reescribe 3 líneas de cabecera del
golden (generador viejo vs header commiteado; las 20 filas numéricas eran
byte-idénticas) — documentado en `physics/README.md:74-83`. Tras este cambio
las filas SÍ cambian (es el punto), pero el rito sigue siendo el mismo:
diff de líneas sin `#`, no del archivo.

## 3. Bump de `model_ref`: `wu-attenuation@1` → `wu-attenuation@2-ve`

El sufijo `@2-ve` marca "segunda revisión, calibrada Venezuela". Valores
exactos a cambiar:

- `web/src/model.ts:36` — `GROUND_MOTION_MODEL_REF = "wu-attenuation@2-ve"`
- `net/scripts/scenarios.ts:49` — `MODEL_REF = "wu-attenuation@2-ve (Si & Midorikawa 1999 JMA-EEW chain + VREM regional factor k=-0.336563, fitted 2026-10; docs/calibration-results.md)"` y `:153` — `model: "wu-attenuation@2-ve"`
- `fixtures/scenarios/*.prediction.json` — vía regeneración (arriba)
- `schemas/provenance.schema.json:20` — texto de ejemplo del enum
- `docs/data-model.md:88,134` — ejemplos de provenance
- `web/README.md:137,273` — narrativa
- `docs/ground-motion.md:22` — el párrafo de derivados

(Nota: `wu-attenuation` como nombre familiar ya es inexacto — la forma
ganadora es la cadena Si-Midorikawa con factor regional, no el e-form de Wu.
Renombrar la familia a `sm-chain@2-ve` sería MÁS honesto pero rompe más
referencias; queda a juicio del humano. La propuesta mínima mantiene
`wu-attenuation@2-ve` como pidió el plan `docs/calibration-plan.md:75`.)

## 4. Qué stamps `calibrated` se justifican — y cuáles NO

### SÍ justificados por este fit

1. **`net/scripts/scenarios.ts:54`** — `calibrated: false` → `calibrated: true`
   en la provenance de ground-motion, **con el texto de reservas** (§5 abajo).
2. **`net/scripts/scenarios.ts:159`** — reemplazar el string
   `"NOT calibrated for Venezuela: ... site amplification fixed at 1.0 ..."`
   por la verdad nueva (propuesta textual en §5).
3. **`physics/shaking.ts:35-41`** — el párrafo "Note what this is NOT: it is
   not calibrated for Venezuela..." se reescribe: rama PGV calibrada
   (k = −0.336563 dex, 16 pares, 8 eventos, holdout 2018, reservas), rama PGA
   **sigue sin calibrar**.
4. **`physics/README.md:96-101`** — el caveat "Not calibrated for Venezuela"
   se sustituye por el calibrado-con-reservas; la frase "the honest route to a
   calibrated table is fitting DYFI-style felt reports" queda para el hueco
   que de verdad sigue abierto (intensidad sentida, sitio por sitio).
5. **`docs/ground-motion.md` §"Stated confidence"** — ídem.
6. **`web/README.md:137`** — el caveat del client-side, ídem.

### NO justificados (y por qué, para que nadie los encienda después)

1. **`config/nodes.json` — el `calibrated` por nodo.** Ese flag es del sensor
   de magnitud del picker: es lo que permite leer `m_uncalibrated: false` como
   magnitud calibrada (`net/src/node.ts:244-251, 571`; la nota del propio
   `config/nodes.json:8`: "setting it is a calibration claim"). **Este fit no
   tocó magnitudes de picker** (nada de τc, nada de MAG7tp3). Dejar ausente.
   La validación de un estimador de magnitud es el siguiente trabajo del plan
   (`docs/calibration-plan.md` §3).
2. **`event.magnitude.provenance.calibrated`** (`net/src/node.ts:598, 637`) —
   hereda del descriptor de nodo; por lo mismo: no se toca.
3. **El campo `pga` de `ShakingEstimate`.** La rama Taiwán sigue con
   `calibrated` de facto falso; si el shell muestra PGA, muestra la reserva.

## 5. Texto propuesto para el stamp calibrado (una sola verdad, citada en todos lados)

**OBSOLETO desde la ola 2 (§0):** cita el margen 7.2 % y el k −0.336563 del
estado ola-1, ambos ya sin valor publicable. Se conserva para mostrar la
estructura del stamp; el texto nuevo se redacta con los números del re-fit de
la ola 2.1.

> Calibrated for Venezuela 2026-10 by VREM/calibration: the operational
> Si & Midorikawa (1999) PGV600 chain with a single regional factor
> ×0.46072 (k = −0.336563 dex), fitted on 16 event×station PGV pairs
> (8 events M 5.5–7.5, IU.SDV + CU.GRGR, EarthScope waveforms 2001–2026),
> 2018 Carúpano M7.3 reserved as holdout (worst error ×3.6). Verdict
> `calibrated: true` = passes the pre-declared bar — NOT "calibration
> demonstrated": 7.2 % margin on the residual budget, 8 effective events,
> holdout extrapolates in depth, winner chosen on the same holdout. The
> Caracas valley has no local station and stays a blind zone; M > 7.5 has
> no data; the PGA branch remains uncalibrated. Receipts:
> docs/calibration-results.md, calibration/fit_results.json.

## 6. Drift documental que el cobro debe reconciliar (encontrado hoy, no arreglado)

Los docs dicen que la amplificación de sitio está **fijada en 1.0** y citan
`regions/ve/site.json` — que **no existe** en el repo; el código aplica
**×1.31** desde siempre del move:

- afirma 1.0: `docs/ground-motion.md:54-56`, `physics/README.md:96-98`,
  `shaking.ts:35-39`, `net/scripts/scenarios.ts:159`
- aplica 1.31: `shaking.ts:93`, `seismology.rs:84`
- referencia muerta: `regions/ve/site.json` (no hay tal archivo bajo `config/`)

El cobro reescribe esos párrafos de todos modos (§4); al hacerlo, el texto
queda alineado con el código — no al revés.

## 7. Precondiciones y checklist de revisión

Precondiciones del veredicto (`fit_results.json:99-106`,
`docs/calibration-results.md` §5): integrar k respetando el dominio cm/s (§1
de este documento — la trampa de los +2 dex) y reservar más eventos antes de
tratar el margen como asentado. Ninguna de las dos bloquea la revisión; la
segunda es trabajo posterior por diseño del protocolo.

**Precondición nueva, bloqueante (ola 2, §0):** corregir el bug de ganancia
de `build_dataset.py` (los 3 pares IU.SDV 2017–2018; recibos en
`_review_ola2/`), regenerar `pairs.csv` y re-ajustar. Hasta que eso exista,
este documento no se ejecuta — no hay constante ni veredicto vigente que
cobrar.

Checklist para el humano:

- [ ] **(OLA 2.1, BLOQUEANTE)** ¿Corregido el bug de ganancia, `pairs.csv`
      regenerado y re-fit corrido? Sin esto, el resto del checklist no se
      plantea.
- [ ] ¿Aprueba la constante `VE_REGIONAL_PGV_FACTOR = 0.46072` y su nombre?
      *(obsoleta tras la ola 2 — se re-planteará con el k del re-fit)*
- [ ] ¿Aprueba aplicar el factor DESPUÉS del ×1.31 de sitio (así se ajustó)?
- [ ] ¿`wu-attenuation@2-ve` o renombrar la familia (§3, nota)?
- [ ] ¿Las filas de corpus añadidas (§2)?
- [ ] ¿El texto del stamp (§5) y el alcance de los flips (§4)?
- [ ] ¿Re-graduación de la aceptación D3 con los números nuevos (§2)?

Después: UN commit que aplica `physics/` + regeneraciones + stamps, con los
nuevos goldens en el diff. Sin prisa: el fit ya está cobrado en
`calibration/`; esto solo decide cuándo cruza a producción.
# Propuesta de cobro al corpus de `physics/` — revisión humana antes de aplicar

**Status: PROPUESTA — CONGELADA desde la ola 2 (ver §0). Nada de esto está
aplicado.** Escrita 2026-10-13 tras el fit y la auditoría independiente
(`fit_results.json`, `docs/calibration-results.md`).
`physics/` no fue tocado hoy. Si el humano aprueba, esto se ejecuta como su
propio commit — el cobro del plan (`docs/calibration-plan.md` §4: "corpus +
golden regenerated, `model_ref` bumped, `calibrated: true` stamped **only
where the fit supports it**").

---

## 0. Actualización ola 2 (2026-10-14): el margen NO mejoró → el cobro queda CONGELADO

La ola 2 (`docs/calibration-results.md` §"Ola 2 (sensibilidades históricas)")
re-ajustó la misma cadena sobre **32 pares** (+14 de 9 eventos 2001–2013 con
sensibilidades históricas) y el veredicto **publicado bajó de `true` a
`partial`**: margen **+7.2 % → −15.4 %** (`fit_results.json:304`
`'margin_improved': false`; k −0.336563 → −0.471991, shift −0.1354 dex).
Regla del encargo: margen mejorado → subir de tono; margen no mejorado →
mantener conservadora. **Un margen negativo es lo más conservador que hay.
Consecuencias:**

1. **Nada cruza a `physics/` hoy.** Los flips `calibrated: true` de §4 y el
   stamp de §5 describían el estado ola-1 y quedaron **obsoletos**: con
   veredicto `partial` no hay stamp "true" que justificar.
2. **La constante de §1 quedó obsoleta dos veces.** El k ola-1
   (−0.336563 → ×0.46072) fue ajustado con 2 de sus 16 pares de entrenamiento
   mal-ganados y su peor residuo de holdout venía de un par mal-ganado. El k
   ola-2 publicado es **−0.471991 (×0.337295)** — y ni ese es definitivo, ver
   el punto 3.
3. **El empeoramiento es un artefacto demostrado, no evidencia nueva.** La
   auditoría independiente (`calibration/_review_ola2/audit_offline.py` +
   `audit_live.py`) probó que `build_dataset.py` aplica la sensibilidad STS-1
   de la época `loc 00` (5.5956e9) a 3 ventanas de IU.SDV 2017–2018 que el
   servicio sirve del stream `10.BHZ` STS-2 de 40 sps (ganancia propia
   3.2628e10) → PGV inflado ×5.83 (+0.77 dex) en us2000bivm, **us1000gez7 (el
   holdout)** y us1000gfc8. Corregidos esos 3 pares a la ganancia de su
   propio stream (misma criteristica): **ola 1 = +81.2 % y ola 2 = +92.0 %
   de margen, k limpio −0.5230, veredicto `true` en ambos.** El dataset
   engordado SÍ robustece la calibración; lo que degrada el veredicto
   publicado es el bug de ganancia de `build_dataset.py`, no la evidencia
   nueva.
4. **Recomendación actualizada: NO cobrar todavía.** El camino es una **ola
   2.1 dentro de `calibration/`**: corregir la resolución de ganancia de
   `build_dataset.py` (convención ola-1 declarada a propósito en
   `build_dataset.py:40-45`), regenerar `pairs.csv`, re-ajustar, y reabrir
   esta propuesta con el k limpio y el margen que de verdad salga. Lo del
   punto 3 es un contrafactual auditado, no un fit — no se cobra con él.

Las secciones §1–§7 se conservan como el rito correcto para el día del cobro:
la trampa del dominio cm/s (§1), la lista de regeneración (§2) y el bump de
`model_ref` (§3) no dependen del valor de la constante. Lo que cambia ese día:
la constante, el veredicto citado y el texto del stamp.

---

## 1. La única constante que cambia: el factor regional k

La forma ganadora `si-midorikawa-adjustment` congela TODA la cadena
operacional y añade **un solo factor multiplicativo**:

```
k_log10 = -0.336563   →   factor = 10^k = 0.46072     (fit_results.json:44-47)
```

> **OBSOLETA desde la ola 2 (§0):** este k ya no describe ningún estado
> publicable. El k publicado hoy es **−0.471991 (×0.337295)**
> (`fit_results.json:45-46`) y el k limpio proyectado por el contrafactual de
> corrección de ganancia es **−0.5230 (×0.3004)**. El mecanismo de esta
> sección sigue idéntico; la constante la fija el re-fit de la ola 2.1.

**Dónde vive hoy el código** — la rama PGV de `shaking.ts`:

```ts
// physics/shaking.ts:86-94  (el mismo cálculo, línea por línea, en seismology.rs:78-85)
const gpv600 = 10 ** (0.58 * magW + 0.0038 * depthKm - 1.29
    - Math.log10(x + 0.0028 * 10 ** (0.5 * magW)) - 0.002 * x);
const pgv = gpv600 * 1.31;                       // ← esta línea
return 2.68 + 1.72 * Math.log10(pgv);
```

**Cambio propuesto** (una línea por implementación, más la constante
documentada):

```ts
/**
 * Venezuela regional adjustment, fitted 2026-10 from 16 event×station PGV
 * pairs (8 events, IU.SDV + CU.GRGR; EarthScope waveforms) with the 2018
 * Carúpano M7.3 event reserved as holdout. k = -0.336563 dex.
 * Receipts: calibration/fit_results.json, docs/calibration-results.md.
 * DIMENSIONLESS: identical in cm/s or m/s — see the trap below.
 */
const VE_REGIONAL_PGV_FACTOR = 0.46072;

const pgv = gpv600 * 1.31 * VE_REGIONAL_PGV_FACTOR;   // shaking.ts:93, seismology.rs:84
```

### LA TRAMPA DEL DOMINIO cm/s — leer antes de integrar

`fit_results.json:46-47` dice que el factor "absorbe el paso cm/s→m/s
(−2 dex)". Eso es cierto **solo en la representación m/s del script de fit**
(`fit_model.py:190-193` multiplica la cadena por 10⁻² *antes* de ajustar k).
**No** significa que el archivo cm/s necesite re-aplicar 2 dex:

- ✅ Correcto: `pgv_cm_s × 0.46072` — el factor es adimensional y conmuta con
  la conversión de unidades.
- ❌ Incorrecto: `pgv_cm_s × 46.07` (= 10^(k+2)) — cuenta la conversión de
  unidades **dos veces**: sobre-predicción de ×100 = +2 dex exactos.

Verificación aritmética contra el holdout reservado (CU.GRGR, M 7.3,
D 146.8 km, R 250.8 km): cadena cruda 6.5419 cm/s × 0.46072 = **3.0140 cm/s**
= los `0.030139871 m/s` del JSON (`fit_results.json:74`). Cualquier
implementación que no reproduzca esa igualdad tiene la trampa activada.

Equivalentemente, en forma dex: sumar `k = -0.336563` al log10 del PGV final,
en cualquier unidad, es lo mismo que multiplicar por 0.46072.

### Efecto medible del cambio

- La intensidad de la rama PGV baja **1.72 × 0.336563 ≈ 0.579 bandas MMI**
  en todos los puntos donde la rama PGV está activa (el factor es global).
- La conmutación de ramas NO cambia: la decide la rama PGA antes de que la
  rama PGV corra (`shaking.ts:149-155`), y la rama PGA no se toca.
- **La rama PGA (Taiwán, 1.657·e^(1.533M)·r^−1.607) queda EXACTAMENTE igual y
  sigue sin calibrar.** Este fit es de PGV; la columna `pga_ms2_approx` no
  entró al ajuste. Cualquier stamp "calibrado" cubre shindo/MMI vía PGV, no el
  campo `pga` de `ShakingEstimate`.
- Todo lo demás queda congelado: 0.58, 0.0038, −1.29, 0.0028, 0.002, 1.31,
  Utsu, 2.68 + 1.72·log10 — cada uno con su recibo en
  `docs/physics-references.md` #1, #3–#5.
- **Piso X: no tocar.** El fit usó guardia de 1 km (`fit_model.py:71`), el
  código operativo usa 3 km (`shaking.ts:85`, `seismology.rs:78`); el piso
  **nunca se disparó** en el fit (`fit_results.json:107`) y la discrepancia es
  muerta en el dominio ajustado. Unificarlos es otro cambio, para otra
  decisión.

## 2. Qué hay que regenerar

| Artefacto | Acción | Comando |
|---|---|---|
| `physics/test/fixtures/attenuation-golden.tsv` | **regenerar completo** — las filas que activan la rama PGV cambian (shindo −0.579 bandas); las columnas `pga` e `hipocentralKm` y las filas sin rama PGV quedan igual | `bun run golden` desde `physics/` (`package.json`; `test/gen-golden.ts` es el único escritor) |
| `physics/test/fixtures/attenuation-corpus.tsv` | **extender**, no reescribir: las 25 entradas actuales son inputs y no cambian; añadir 2–3 filas que fijen el régimen calibrado (p.ej. `carupano-2018-holdout-grgr 10.7731 -62.9019 12.13237 -61.65407 146.82 7.3` y el mismo punto a distancia de IU.SDV) para que el contrato golden incluya el caso del holdout | edición manual del TSV de inputs |
| Ambas suites | `bun test` (44 tests JS) **y** `bun run test:rust` (13 del gemelo Rust) — el gemelo compila con `rustc --test`, ~1 s | desde `physics/` |
| `fixtures/scenarios/*.prediction.json` (2 archivos) | **regenerar**: el MMI predicho baja ~0.6 bandas y el `model_ref` cambia | `bun run scripts/scenarios.ts` desde `net/` |
| Aceptación D3 (`docs/ground-motion.md`) | **re-graduar**: la tabla de escenarios y el hallazgo "under-predicts by ~1.11 bands" cambian de carácter — la calibración mueve las predicciones hacia abajo; re-publicar el hallazgo con los números nuevos | re-corrida + reescritura de la sección |

Drift cosmético conocido: `bun run golden` reescribe 3 líneas de cabecera del
golden (generador viejo vs header commiteado; las 20 filas numéricas eran
byte-idénticas) — documentado en `physics/README.md:74-83`. Tras este cambio
las filas SÍ cambian (es el punto), pero el rito sigue siendo el mismo:
diff de líneas sin `#`, no del archivo.

## 3. Bump de `model_ref`: `wu-attenuation@1` → `wu-attenuation@2-ve`

El sufijo `@2-ve` marca "segunda revisión, calibrada Venezuela". Valores
exactos a cambiar:

- `web/src/model.ts:36` — `GROUND_MOTION_MODEL_REF = "wu-attenuation@2-ve"`
- `net/scripts/scenarios.ts:49` — `MODEL_REF = "wu-attenuation@2-ve (Si & Midorikawa 1999 JMA-EEW chain + VREM regional factor k=-0.336563, fitted 2026-10; docs/calibration-results.md)"` y `:153` — `model: "wu-attenuation@2-ve"`
- `fixtures/scenarios/*.prediction.json` — vía regeneración (arriba)
- `schemas/provenance.schema.json:20` — texto de ejemplo del enum
- `docs/data-model.md:88,134` — ejemplos de provenance
- `web/README.md:137,273` — narrativa
- `docs/ground-motion.md:22` — el párrafo de derivados

(Nota: `wu-attenuation` como nombre familiar ya es inexacto — la forma
ganadora es la cadena Si-Midorikawa con factor regional, no el e-form de Wu.
Renombrar la familia a `sm-chain@2-ve` sería MÁS honesto pero rompe más
referencias; queda a juicio del humano. La propuesta mínima mantiene
`wu-attenuation@2-ve` como pidió el plan `docs/calibration-plan.md:75`.)

## 4. Qué stamps `calibrated` se justifican — y cuáles NO

### SÍ justificados por este fit

1. **`net/scripts/scenarios.ts:54`** — `calibrated: false` → `calibrated: true`
   en la provenance de ground-motion, **con el texto de reservas** (§5 abajo).
2. **`net/scripts/scenarios.ts:159`** — reemplazar el string
   `"NOT calibrated for Venezuela: ... site amplification fixed at 1.0 ..."`
   por la verdad nueva (propuesta textual en §5).
3. **`physics/shaking.ts:35-41`** — el párrafo "Note what this is NOT: it is
   not calibrated for Venezuela..." se reescribe: rama PGV calibrada
   (k = −0.336563 dex, 16 pares, 8 eventos, holdout 2018, reservas), rama PGA
   **sigue sin calibrar**.
4. **`physics/README.md:96-101`** — el caveat "Not calibrated for Venezuela"
   se sustituye por el calibrado-con-reservas; la frase "the honest route to a
   calibrated table is fitting DYFI-style felt reports" queda para el hueco
   que de verdad sigue abierto (intensidad sentida, sitio por sitio).
5. **`docs/ground-motion.md` §"Stated confidence"** — ídem.
6. **`web/README.md:137`** — el caveat del client-side, ídem.

### NO justificados (y por qué, para que nadie los encienda después)

1. **`config/nodes.json` — el `calibrated` por nodo.** Ese flag es del sensor
   de magnitud del picker: es lo que permite leer `m_uncalibrated: false` como
   magnitud calibrada (`net/src/node.ts:244-251, 571`; la nota del propio
   `config/nodes.json:8`: "setting it is a calibration claim"). **Este fit no
   tocó magnitudes de picker** (nada de τc, nada de MAG7tp3). Dejar ausente.
   La validación de un estimador de magnitud es el siguiente trabajo del plan
   (`docs/calibration-plan.md` §3).
2. **`event.magnitude.provenance.calibrated`** (`net/src/node.ts:598, 637`) —
   hereda del descriptor de nodo; por lo mismo: no se toca.
3. **El campo `pga` de `ShakingEstimate`.** La rama Taiwán sigue con
   `calibrated` de facto falso; si el shell muestra PGA, muestra la reserva.

## 5. Texto propuesto para el stamp calibrado (una sola verdad, citada en todos lados)

**OBSOLETO desde la ola 2 (§0):** cita el margen 7.2 % y el k −0.336563 del
estado ola-1, ambos ya sin valor publicable. Se conserva para mostrar la
estructura del stamp; el texto nuevo se redacta con los números del re-fit de
la ola 2.1.

> Calibrated for Venezuela 2026-10 by VREM/calibration: the operational
> Si & Midorikawa (1999) PGV600 chain with a single regional factor
> ×0.46072 (k = −0.336563 dex), fitted on 16 event×station PGV pairs
> (8 events M 5.5–7.5, IU.SDV + CU.GRGR, EarthScope waveforms 2001–2026),
> 2018 Carúpano M7.3 reserved as holdout (worst error ×3.6). Verdict
> `calibrated: true` = passes the pre-declared bar — NOT "calibration
> demonstrated": 7.2 % margin on the residual budget, 8 effective events,
> holdout extrapolates in depth, winner chosen on the same holdout. The
> Caracas valley has no local station and stays a blind zone; M > 7.5 has
> no data; the PGA branch remains uncalibrated. Receipts:
> docs/calibration-results.md, calibration/fit_results.json.

## 6. Drift documental que el cobro debe reconciliar (encontrado hoy, no arreglado)

Los docs dicen que la amplificación de sitio está **fijada en 1.0** y citan
`regions/ve/site.json` — que **no existe** en el repo; el código aplica
**×1.31** desde siempre del move:

- afirma 1.0: `docs/ground-motion.md:54-56`, `physics/README.md:96-98`,
  `shaking.ts:35-39`, `net/scripts/scenarios.ts:159`
- aplica 1.31: `shaking.ts:93`, `seismology.rs:84`
- referencia muerta: `regions/ve/site.json` (no hay tal archivo bajo `config/`)

El cobro reescribe esos párrafos de todos modos (§4); al hacerlo, el texto
queda alineado con el código — no al revés.

## 7. Precondiciones y checklist de revisión

Precondiciones del veredicto (`fit_results.json:99-106`,
`docs/calibration-results.md` §5): integrar k respetando el dominio cm/s (§1
de este documento — la trampa de los +2 dex) y reservar más eventos antes de
tratar el margen como asentado. Ninguna de las dos bloquea la revisión; la
segunda es trabajo posterior por diseño del protocolo.

**Precondición nueva, bloqueante (ola 2, §0):** corregir el bug de ganancia
de `build_dataset.py` (los 3 pares IU.SDV 2017–2018; recibos en
`_review_ola2/`), regenerar `pairs.csv` y re-ajustar. Hasta que eso exista,
este documento no se ejecuta — no hay constante ni veredicto vigente que
cobrar.

Checklist para el humano:

- [ ] **(OLA 2.1, BLOQUEANTE)** ¿Corregido el bug de ganancia, `pairs.csv`
      regenerado y re-fit corrido? Sin esto, el resto del checklist no se
      plantea.
- [ ] ¿Aprueba la constante `VE_REGIONAL_PGV_FACTOR = 0.46072` y su nombre?
      *(obsoleta tras la ola 2 — se re-planteará con el k del re-fit)*
- [ ] ¿Aprueba aplicar el factor DESPUÉS del ×1.31 de sitio (así se ajustó)?
- [ ] ¿`wu-attenuation@2-ve` o renombrar la familia (§3, nota)?
- [ ] ¿Las filas de corpus añadidas (§2)?
- [ ] ¿El texto del stamp (§5) y el alcance de los flips (§4)?
- [ ] ¿Re-graduación de la aceptación D3 con los números nuevos (§2)?

Después: UN commit que aplica `physics/` + regeneraciones + stamps, con los
nuevos goldens en el diff. Sin prisa: el fit ya está cobrado en
`calibration/`; esto solo decide cuándo cruza a producción.


---

## ACTUALIZACIÓN ola 3 (2026-10-13 noche) — recomendación vigente: NO integrar todavía

El bug de ganancia se corrigió (`build_dataset.py`: la ganancia pertenece al
stream servido; `loc_served` en el CSV) y el dataset engordó a 32 pares /
18 eventos. Pero la reconciliación de cadenas quedó ABIERTA: la cadena interna
de `fit_model.py` y la fórmula publicada de Si-Midorikawa discrepan ~0.7 dex en
el holdout SDV (extrapolación en profundidad), y el LOO de dos implementaciones
se contradice (0/17 vs 17/17 flips — la del fit quedó documentada como bug).
**Recomendación: ola 4 = reconciliar la cadena con la fórmula publicada
(probablemente el tratamiento de X/D para eventos intermedio-profundos) + término
por estación o segundo evento reservado. Sólo entonces: regenerar corpus/golden
con `model_ref: wu-attenuation@2-ve` y stamp `calibrated: true` por estación
donde los residuos lo sostengan. `physics/` no se toca hasta entonces.**
# Propuesta de cobro al corpus de `physics/` — revisión humana antes de aplicar

**Status: PROPUESTA — CONGELADA desde la ola 2 (ver §0). Nada de esto está
aplicado.** Escrita 2026-10-13 tras el fit y la auditoría independiente
(`fit_results.json`, `docs/calibration-results.md`).
`physics/` no fue tocado hoy. Si el humano aprueba, esto se ejecuta como su
propio commit — el cobro del plan (`docs/calibration-plan.md` §4: "corpus +
golden regenerated, `model_ref` bumped, `calibrated: true` stamped **only
where the fit supports it**").

---

## 0. Actualización ola 2 (2026-10-14): el margen NO mejoró → el cobro queda CONGELADO

La ola 2 (`docs/calibration-results.md` §"Ola 2 (sensibilidades históricas)")
re-ajustó la misma cadena sobre **32 pares** (+14 de 9 eventos 2001–2013 con
sensibilidades históricas) y el veredicto **publicado bajó de `true` a
`partial`**: margen **+7.2 % → −15.4 %** (`fit_results.json:304`
`'margin_improved': false`; k −0.336563 → −0.471991, shift −0.1354 dex).
Regla del encargo: margen mejorado → subir de tono; margen no mejorado →
mantener conservadora. **Un margen negativo es lo más conservador que hay.
Consecuencias:**

1. **Nada cruza a `physics/` hoy.** Los flips `calibrated: true` de §4 y el
   stamp de §5 describían el estado ola-1 y quedaron **obsoletos**: con
   veredicto `partial` no hay stamp "true" que justificar.
2. **La constante de §1 quedó obsoleta dos veces.** El k ola-1
   (−0.336563 → ×0.46072) fue ajustado con 2 de sus 16 pares de entrenamiento
   mal-ganados y su peor residuo de holdout venía de un par mal-ganado. El k
   ola-2 publicado es **−0.471991 (×0.337295)** — y ni ese es definitivo, ver
   el punto 3.
3. **El empeoramiento es un artefacto demostrado, no evidencia nueva.** La
   auditoría independiente (`calibration/_review_ola2/audit_offline.py` +
   `audit_live.py`) probó que `build_dataset.py` aplica la sensibilidad STS-1
   de la época `loc 00` (5.5956e9) a 3 ventanas de IU.SDV 2017–2018 que el
   servicio sirve del stream `10.BHZ` STS-2 de 40 sps (ganancia propia
   3.2628e10) → PGV inflado ×5.83 (+0.77 dex) en us2000bivm, **us1000gez7 (el
   holdout)** y us1000gfc8. Corregidos esos 3 pares a la ganancia de su
   propio stream (misma criteristica): **ola 1 = +81.2 % y ola 2 = +92.0 %
   de margen, k limpio −0.5230, veredicto `true` en ambos.** El dataset
   engordado SÍ robustece la calibración; lo que degrada el veredicto
   publicado es el bug de ganancia de `build_dataset.py`, no la evidencia
   nueva.
4. **Recomendación actualizada: NO cobrar todavía.** El camino es una **ola
   2.1 dentro de `calibration/`**: corregir la resolución de ganancia de
   `build_dataset.py` (convención ola-1 declarada a propósito en
   `build_dataset.py:40-45`), regenerar `pairs.csv`, re-ajustar, y reabrir
   esta propuesta con el k limpio y el margen que de verdad salga. Lo del
   punto 3 es un contrafactual auditado, no un fit — no se cobra con él.

Las secciones §1–§7 se conservan como el rito correcto para el día del cobro:
la trampa del dominio cm/s (§1), la lista de regeneración (§2) y el bump de
`model_ref` (§3) no dependen del valor de la constante. Lo que cambia ese día:
la constante, el veredicto citado y el texto del stamp.

---

## 1. La única constante que cambia: el factor regional k

La forma ganadora `si-midorikawa-adjustment` congela TODA la cadena
operacional y añade **un solo factor multiplicativo**:

```
k_log10 = -0.336563   →   factor = 10^k = 0.46072     (fit_results.json:44-47)
```

> **OBSOLETA desde la ola 2 (§0):** este k ya no describe ningún estado
> publicable. El k publicado hoy es **−0.471991 (×0.337295)**
> (`fit_results.json:45-46`) y el k limpio proyectado por el contrafactual de
> corrección de ganancia es **−0.5230 (×0.3004)**. El mecanismo de esta
> sección sigue idéntico; la constante la fija el re-fit de la ola 2.1.

**Dónde vive hoy el código** — la rama PGV de `shaking.ts`:

```ts
// physics/shaking.ts:86-94  (el mismo cálculo, línea por línea, en seismology.rs:78-85)
const gpv600 = 10 ** (0.58 * magW + 0.0038 * depthKm - 1.29
    - Math.log10(x + 0.0028 * 10 ** (0.5 * magW)) - 0.002 * x);
const pgv = gpv600 * 1.31;                       // ← esta línea
return 2.68 + 1.72 * Math.log10(pgv);
```

**Cambio propuesto** (una línea por implementación, más la constante
documentada):

```ts
/**
 * Venezuela regional adjustment, fitted 2026-10 from 16 event×station PGV
 * pairs (8 events, IU.SDV + CU.GRGR; EarthScope waveforms) with the 2018
 * Carúpano M7.3 event reserved as holdout. k = -0.336563 dex.
 * Receipts: calibration/fit_results.json, docs/calibration-results.md.
 * DIMENSIONLESS: identical in cm/s or m/s — see the trap below.
 */
const VE_REGIONAL_PGV_FACTOR = 0.46072;

const pgv = gpv600 * 1.31 * VE_REGIONAL_PGV_FACTOR;   // shaking.ts:93, seismology.rs:84
```

### LA TRAMPA DEL DOMINIO cm/s — leer antes de integrar

`fit_results.json:46-47` dice que el factor "absorbe el paso cm/s→m/s
(−2 dex)". Eso es cierto **solo en la representación m/s del script de fit**
(`fit_model.py:190-193` multiplica la cadena por 10⁻² *antes* de ajustar k).
**No** significa que el archivo cm/s necesite re-aplicar 2 dex:

- ✅ Correcto: `pgv_cm_s × 0.46072` — el factor es adimensional y conmuta con
  la conversión de unidades.
- ❌ Incorrecto: `pgv_cm_s × 46.07` (= 10^(k+2)) — cuenta la conversión de
  unidades **dos veces**: sobre-predicción de ×100 = +2 dex exactos.

Verificación aritmética contra el holdout reservado (CU.GRGR, M 7.3,
D 146.8 km, R 250.8 km): cadena cruda 6.5419 cm/s × 0.46072 = **3.0140 cm/s**
= los `0.030139871 m/s` del JSON (`fit_results.json:74`). Cualquier
implementación que no reproduzca esa igualdad tiene la trampa activada.

Equivalentemente, en forma dex: sumar `k = -0.336563` al log10 del PGV final,
en cualquier unidad, es lo mismo que multiplicar por 0.46072.

### Efecto medible del cambio

- La intensidad de la rama PGV baja **1.72 × 0.336563 ≈ 0.579 bandas MMI**
  en todos los puntos donde la rama PGV está activa (el factor es global).
- La conmutación de ramas NO cambia: la decide la rama PGA antes de que la
  rama PGV corra (`shaking.ts:149-155`), y la rama PGA no se toca.
- **La rama PGA (Taiwán, 1.657·e^(1.533M)·r^−1.607) queda EXACTAMENTE igual y
  sigue sin calibrar.** Este fit es de PGV; la columna `pga_ms2_approx` no
  entró al ajuste. Cualquier stamp "calibrado" cubre shindo/MMI vía PGV, no el
  campo `pga` de `ShakingEstimate`.
- Todo lo demás queda congelado: 0.58, 0.0038, −1.29, 0.0028, 0.002, 1.31,
  Utsu, 2.68 + 1.72·log10 — cada uno con su recibo en
  `docs/physics-references.md` #1, #3–#5.
- **Piso X: no tocar.** El fit usó guardia de 1 km (`fit_model.py:71`), el
  código operativo usa 3 km (`shaking.ts:85`, `seismology.rs:78`); el piso
  **nunca se disparó** en el fit (`fit_results.json:107`) y la discrepancia es
  muerta en el dominio ajustado. Unificarlos es otro cambio, para otra
  decisión.

## 2. Qué hay que regenerar

| Artefacto | Acción | Comando |
|---|---|---|
| `physics/test/fixtures/attenuation-golden.tsv` | **regenerar completo** — las filas que activan la rama PGV cambian (shindo −0.579 bandas); las columnas `pga` e `hipocentralKm` y las filas sin rama PGV quedan igual | `bun run golden` desde `physics/` (`package.json`; `test/gen-golden.ts` es el único escritor) |
| `physics/test/fixtures/attenuation-corpus.tsv` | **extender**, no reescribir: las 25 entradas actuales son inputs y no cambian; añadir 2–3 filas que fijen el régimen calibrado (p.ej. `carupano-2018-holdout-grgr 10.7731 -62.9019 12.13237 -61.65407 146.82 7.3` y el mismo punto a distancia de IU.SDV) para que el contrato golden incluya el caso del holdout | edición manual del TSV de inputs |
| Ambas suites | `bun test` (44 tests JS) **y** `bun run test:rust` (13 del gemelo Rust) — el gemelo compila con `rustc --test`, ~1 s | desde `physics/` |
| `fixtures/scenarios/*.prediction.json` (2 archivos) | **regenerar**: el MMI predicho baja ~0.6 bandas y el `model_ref` cambia | `bun run scripts/scenarios.ts` desde `net/` |
| Aceptación D3 (`docs/ground-motion.md`) | **re-graduar**: la tabla de escenarios y el hallazgo "under-predicts by ~1.11 bands" cambian de carácter — la calibración mueve las predicciones hacia abajo; re-publicar el hallazgo con los números nuevos | re-corrida + reescritura de la sección |

Drift cosmético conocido: `bun run golden` reescribe 3 líneas de cabecera del
golden (generador viejo vs header commiteado; las 20 filas numéricas eran
byte-idénticas) — documentado en `physics/README.md:74-83`. Tras este cambio
las filas SÍ cambian (es el punto), pero el rito sigue siendo el mismo:
diff de líneas sin `#`, no del archivo.

## 3. Bump de `model_ref`: `wu-attenuation@1` → `wu-attenuation@2-ve`

El sufijo `@2-ve` marca "segunda revisión, calibrada Venezuela". Valores
exactos a cambiar:

- `web/src/model.ts:36` — `GROUND_MOTION_MODEL_REF = "wu-attenuation@2-ve"`
- `net/scripts/scenarios.ts:49` — `MODEL_REF = "wu-attenuation@2-ve (Si & Midorikawa 1999 JMA-EEW chain + VREM regional factor k=-0.336563, fitted 2026-10; docs/calibration-results.md)"` y `:153` — `model: "wu-attenuation@2-ve"`
- `fixtures/scenarios/*.prediction.json` — vía regeneración (arriba)
- `schemas/provenance.schema.json:20` — texto de ejemplo del enum
- `docs/data-model.md:88,134` — ejemplos de provenance
- `web/README.md:137,273` — narrativa
- `docs/ground-motion.md:22` — el párrafo de derivados

(Nota: `wu-attenuation` como nombre familiar ya es inexacto — la forma
ganadora es la cadena Si-Midorikawa con factor regional, no el e-form de Wu.
Renombrar la familia a `sm-chain@2-ve` sería MÁS honesto pero rompe más
referencias; queda a juicio del humano. La propuesta mínima mantiene
`wu-attenuation@2-ve` como pidió el plan `docs/calibration-plan.md:75`.)

## 4. Qué stamps `calibrated` se justifican — y cuáles NO

### SÍ justificados por este fit

1. **`net/scripts/scenarios.ts:54`** — `calibrated: false` → `calibrated: true`
   en la provenance de ground-motion, **con el texto de reservas** (§5 abajo).
2. **`net/scripts/scenarios.ts:159`** — reemplazar el string
   `"NOT calibrated for Venezuela: ... site amplification fixed at 1.0 ..."`
   por la verdad nueva (propuesta textual en §5).
3. **`physics/shaking.ts:35-41`** — el párrafo "Note what this is NOT: it is
   not calibrated for Venezuela..." se reescribe: rama PGV calibrada
   (k = −0.336563 dex, 16 pares, 8 eventos, holdout 2018, reservas), rama PGA
   **sigue sin calibrar**.
4. **`physics/README.md:96-101`** — el caveat "Not calibrated for Venezuela"
   se sustituye por el calibrado-con-reservas; la frase "the honest route to a
   calibrated table is fitting DYFI-style felt reports" queda para el hueco
   que de verdad sigue abierto (intensidad sentida, sitio por sitio).
5. **`docs/ground-motion.md` §"Stated confidence"** — ídem.
6. **`web/README.md:137`** — el caveat del client-side, ídem.

### NO justificados (y por qué, para que nadie los encienda después)

1. **`config/nodes.json` — el `calibrated` por nodo.** Ese flag es del sensor
   de magnitud del picker: es lo que permite leer `m_uncalibrated: false` como
   magnitud calibrada (`net/src/node.ts:244-251, 571`; la nota del propio
   `config/nodes.json:8`: "setting it is a calibration claim"). **Este fit no
   tocó magnitudes de picker** (nada de τc, nada de MAG7tp3). Dejar ausente.
   La validación de un estimador de magnitud es el siguiente trabajo del plan
   (`docs/calibration-plan.md` §3).
2. **`event.magnitude.provenance.calibrated`** (`net/src/node.ts:598, 637`) —
   hereda del descriptor de nodo; por lo mismo: no se toca.
3. **El campo `pga` de `ShakingEstimate`.** La rama Taiwán sigue con
   `calibrated` de facto falso; si el shell muestra PGA, muestra la reserva.

## 5. Texto propuesto para el stamp calibrado (una sola verdad, citada en todos lados)

**OBSOLETO desde la ola 2 (§0):** cita el margen 7.2 % y el k −0.336563 del
estado ola-1, ambos ya sin valor publicable. Se conserva para mostrar la
estructura del stamp; el texto nuevo se redacta con los números del re-fit de
la ola 2.1.

> Calibrated for Venezuela 2026-10 by VREM/calibration: the operational
> Si & Midorikawa (1999) PGV600 chain with a single regional factor
> ×0.46072 (k = −0.336563 dex), fitted on 16 event×station PGV pairs
> (8 events M 5.5–7.5, IU.SDV + CU.GRGR, EarthScope waveforms 2001–2026),
> 2018 Carúpano M7.3 reserved as holdout (worst error ×3.6). Verdict
> `calibrated: true` = passes the pre-declared bar — NOT "calibration
> demonstrated": 7.2 % margin on the residual budget, 8 effective events,
> holdout extrapolates in depth, winner chosen on the same holdout. The
> Caracas valley has no local station and stays a blind zone; M > 7.5 has
> no data; the PGA branch remains uncalibrated. Receipts:
> docs/calibration-results.md, calibration/fit_results.json.

## 6. Drift documental que el cobro debe reconciliar (encontrado hoy, no arreglado)

Los docs dicen que la amplificación de sitio está **fijada en 1.0** y citan
`regions/ve/site.json` — que **no existe** en el repo; el código aplica
**×1.31** desde siempre del move:

- afirma 1.0: `docs/ground-motion.md:54-56`, `physics/README.md:96-98`,
  `shaking.ts:35-39`, `net/scripts/scenarios.ts:159`
- aplica 1.31: `shaking.ts:93`, `seismology.rs:84`
- referencia muerta: `regions/ve/site.json` (no hay tal archivo bajo `config/`)

El cobro reescribe esos párrafos de todos modos (§4); al hacerlo, el texto
queda alineado con el código — no al revés.

## 7. Precondiciones y checklist de revisión

Precondiciones del veredicto (`fit_results.json:99-106`,
`docs/calibration-results.md` §5): integrar k respetando el dominio cm/s (§1
de este documento — la trampa de los +2 dex) y reservar más eventos antes de
tratar el margen como asentado. Ninguna de las dos bloquea la revisión; la
segunda es trabajo posterior por diseño del protocolo.

**Precondición nueva, bloqueante (ola 2, §0):** corregir el bug de ganancia
de `build_dataset.py` (los 3 pares IU.SDV 2017–2018; recibos en
`_review_ola2/`), regenerar `pairs.csv` y re-ajustar. Hasta que eso exista,
este documento no se ejecuta — no hay constante ni veredicto vigente que
cobrar.

Checklist para el humano:

- [ ] **(OLA 2.1, BLOQUEANTE)** ¿Corregido el bug de ganancia, `pairs.csv`
      regenerado y re-fit corrido? Sin esto, el resto del checklist no se
      plantea.
- [ ] ¿Aprueba la constante `VE_REGIONAL_PGV_FACTOR = 0.46072` y su nombre?
      *(obsoleta tras la ola 2 — se re-planteará con el k del re-fit)*
- [ ] ¿Aprueba aplicar el factor DESPUÉS del ×1.31 de sitio (así se ajustó)?
- [ ] ¿`wu-attenuation@2-ve` o renombrar la familia (§3, nota)?
- [ ] ¿Las filas de corpus añadidas (§2)?
- [ ] ¿El texto del stamp (§5) y el alcance de los flips (§4)?
- [ ] ¿Re-graduación de la aceptación D3 con los números nuevos (§2)?

Después: UN commit que aplica `physics/` + regeneraciones + stamps, con los
nuevos goldens en el diff. Sin prisa: el fit ya está cobrado en
`calibration/`; esto solo decide cuándo cruza a producción.
# Propuesta de cobro al corpus de `physics/` — revisión humana antes de aplicar

**Status: PROPUESTA — CONGELADA desde la ola 2 (ver §0). Nada de esto está
aplicado.** Escrita 2026-10-13 tras el fit y la auditoría independiente
(`fit_results.json`, `docs/calibration-results.md`).
`physics/` no fue tocado hoy. Si el humano aprueba, esto se ejecuta como su
propio commit — el cobro del plan (`docs/calibration-plan.md` §4: "corpus +
golden regenerated, `model_ref` bumped, `calibrated: true` stamped **only
where the fit supports it**").

---

## 0. Actualización ola 2 (2026-10-14): el margen NO mejoró → el cobro queda CONGELADO

La ola 2 (`docs/calibration-results.md` §"Ola 2 (sensibilidades históricas)")
re-ajustó la misma cadena sobre **32 pares** (+14 de 9 eventos 2001–2013 con
sensibilidades históricas) y el veredicto **publicado bajó de `true` a
`partial`**: margen **+7.2 % → −15.4 %** (`fit_results.json:304`
`'margin_improved': false`; k −0.336563 → −0.471991, shift −0.1354 dex).
Regla del encargo: margen mejorado → subir de tono; margen no mejorado →
mantener conservadora. **Un margen negativo es lo más conservador que hay.
Consecuencias:**

1. **Nada cruza a `physics/` hoy.** Los flips `calibrated: true` de §4 y el
   stamp de §5 describían el estado ola-1 y quedaron **obsoletos**: con
   veredicto `partial` no hay stamp "true" que justificar.
2. **La constante de §1 quedó obsoleta dos veces.** El k ola-1
   (−0.336563 → ×0.46072) fue ajustado con 2 de sus 16 pares de entrenamiento
   mal-ganados y su peor residuo de holdout venía de un par mal-ganado. El k
   ola-2 publicado es **−0.471991 (×0.337295)** — y ni ese es definitivo, ver
   el punto 3.
3. **El empeoramiento es un artefacto demostrado, no evidencia nueva.** La
   auditoría independiente (`calibration/_review_ola2/audit_offline.py` +
   `audit_live.py`) probó que `build_dataset.py` aplica la sensibilidad STS-1
   de la época `loc 00` (5.5956e9) a 3 ventanas de IU.SDV 2017–2018 que el
   servicio sirve del stream `10.BHZ` STS-2 de 40 sps (ganancia propia
   3.2628e10) → PGV inflado ×5.83 (+0.77 dex) en us2000bivm, **us1000gez7 (el
   holdout)** y us1000gfc8. Corregidos esos 3 pares a la ganancia de su
   propio stream (misma criteristica): **ola 1 = +81.2 % y ola 2 = +92.0 %
   de margen, k limpio −0.5230, veredicto `true` en ambos.** El dataset
   engordado SÍ robustece la calibración; lo que degrada el veredicto
   publicado es el bug de ganancia de `build_dataset.py`, no la evidencia
   nueva.
4. **Recomendación actualizada: NO cobrar todavía.** El camino es una **ola
   2.1 dentro de `calibration/`**: corregir la resolución de ganancia de
   `build_dataset.py` (convención ola-1 declarada a propósito en
   `build_dataset.py:40-45`), regenerar `pairs.csv`, re-ajustar, y reabrir
   esta propuesta con el k limpio y el margen que de verdad salga. Lo del
   punto 3 es un contrafactual auditado, no un fit — no se cobra con él.

Las secciones §1–§7 se conservan como el rito correcto para el día del cobro:
la trampa del dominio cm/s (§1), la lista de regeneración (§2) y el bump de
`model_ref` (§3) no dependen del valor de la constante. Lo que cambia ese día:
la constante, el veredicto citado y el texto del stamp.

---

## 1. La única constante que cambia: el factor regional k

La forma ganadora `si-midorikawa-adjustment` congela TODA la cadena
operacional y añade **un solo factor multiplicativo**:

```
k_log10 = -0.336563   →   factor = 10^k = 0.46072     (fit_results.json:44-47)
```

> **OBSOLETA desde la ola 2 (§0):** este k ya no describe ningún estado
> publicable. El k publicado hoy es **−0.471991 (×0.337295)**
> (`fit_results.json:45-46`) y el k limpio proyectado por el contrafactual de
> corrección de ganancia es **−0.5230 (×0.3004)**. El mecanismo de esta
> sección sigue idéntico; la constante la fija el re-fit de la ola 2.1.

**Dónde vive hoy el código** — la rama PGV de `shaking.ts`:

```ts
// physics/shaking.ts:86-94  (el mismo cálculo, línea por línea, en seismology.rs:78-85)
const gpv600 = 10 ** (0.58 * magW + 0.0038 * depthKm - 1.29
    - Math.log10(x + 0.0028 * 10 ** (0.5 * magW)) - 0.002 * x);
const pgv = gpv600 * 1.31;                       // ← esta línea
return 2.68 + 1.72 * Math.log10(pgv);
```

**Cambio propuesto** (una línea por implementación, más la constante
documentada):

```ts
/**
 * Venezuela regional adjustment, fitted 2026-10 from 16 event×station PGV
 * pairs (8 events, IU.SDV + CU.GRGR; EarthScope waveforms) with the 2018
 * Carúpano M7.3 event reserved as holdout. k = -0.336563 dex.
 * Receipts: calibration/fit_results.json, docs/calibration-results.md.
 * DIMENSIONLESS: identical in cm/s or m/s — see the trap below.
 */
const VE_REGIONAL_PGV_FACTOR = 0.46072;

const pgv = gpv600 * 1.31 * VE_REGIONAL_PGV_FACTOR;   // shaking.ts:93, seismology.rs:84
```

### LA TRAMPA DEL DOMINIO cm/s — leer antes de integrar

`fit_results.json:46-47` dice que el factor "absorbe el paso cm/s→m/s
(−2 dex)". Eso es cierto **solo en la representación m/s del script de fit**
(`fit_model.py:190-193` multiplica la cadena por 10⁻² *antes* de ajustar k).
**No** significa que el archivo cm/s necesite re-aplicar 2 dex:

- ✅ Correcto: `pgv_cm_s × 0.46072` — el factor es adimensional y conmuta con
  la conversión de unidades.
- ❌ Incorrecto: `pgv_cm_s × 46.07` (= 10^(k+2)) — cuenta la conversión de
  unidades **dos veces**: sobre-predicción de ×100 = +2 dex exactos.

Verificación aritmética contra el holdout reservado (CU.GRGR, M 7.3,
D 146.8 km, R 250.8 km): cadena cruda 6.5419 cm/s × 0.46072 = **3.0140 cm/s**
= los `0.030139871 m/s` del JSON (`fit_results.json:74`). Cualquier
implementación que no reproduzca esa igualdad tiene la trampa activada.

Equivalentemente, en forma dex: sumar `k = -0.336563` al log10 del PGV final,
en cualquier unidad, es lo mismo que multiplicar por 0.46072.

### Efecto medible del cambio

- La intensidad de la rama PGV baja **1.72 × 0.336563 ≈ 0.579 bandas MMI**
  en todos los puntos donde la rama PGV está activa (el factor es global).
- La conmutación de ramas NO cambia: la decide la rama PGA antes de que la
  rama PGV corra (`shaking.ts:149-155`), y la rama PGA no se toca.
- **La rama PGA (Taiwán, 1.657·e^(1.533M)·r^−1.607) queda EXACTAMENTE igual y
  sigue sin calibrar.** Este fit es de PGV; la columna `pga_ms2_approx` no
  entró al ajuste. Cualquier stamp "calibrado" cubre shindo/MMI vía PGV, no el
  campo `pga` de `ShakingEstimate`.
- Todo lo demás queda congelado: 0.58, 0.0038, −1.29, 0.0028, 0.002, 1.31,
  Utsu, 2.68 + 1.72·log10 — cada uno con su recibo en
  `docs/physics-references.md` #1, #3–#5.
- **Piso X: no tocar.** El fit usó guardia de 1 km (`fit_model.py:71`), el
  código operativo usa 3 km (`shaking.ts:85`, `seismology.rs:78`); el piso
  **nunca se disparó** en el fit (`fit_results.json:107`) y la discrepancia es
  muerta en el dominio ajustado. Unificarlos es otro cambio, para otra
  decisión.

## 2. Qué hay que regenerar

| Artefacto | Acción | Comando |
|---|---|---|
| `physics/test/fixtures/attenuation-golden.tsv` | **regenerar completo** — las filas que activan la rama PGV cambian (shindo −0.579 bandas); las columnas `pga` e `hipocentralKm` y las filas sin rama PGV quedan igual | `bun run golden` desde `physics/` (`package.json`; `test/gen-golden.ts` es el único escritor) |
| `physics/test/fixtures/attenuation-corpus.tsv` | **extender**, no reescribir: las 25 entradas actuales son inputs y no cambian; añadir 2–3 filas que fijen el régimen calibrado (p.ej. `carupano-2018-holdout-grgr 10.7731 -62.9019 12.13237 -61.65407 146.82 7.3` y el mismo punto a distancia de IU.SDV) para que el contrato golden incluya el caso del holdout | edición manual del TSV de inputs |
| Ambas suites | `bun test` (44 tests JS) **y** `bun run test:rust` (13 del gemelo Rust) — el gemelo compila con `rustc --test`, ~1 s | desde `physics/` |
| `fixtures/scenarios/*.prediction.json` (2 archivos) | **regenerar**: el MMI predicho baja ~0.6 bandas y el `model_ref` cambia | `bun run scripts/scenarios.ts` desde `net/` |
| Aceptación D3 (`docs/ground-motion.md`) | **re-graduar**: la tabla de escenarios y el hallazgo "under-predicts by ~1.11 bands" cambian de carácter — la calibración mueve las predicciones hacia abajo; re-publicar el hallazgo con los números nuevos | re-corrida + reescritura de la sección |

Drift cosmético conocido: `bun run golden` reescribe 3 líneas de cabecera del
golden (generador viejo vs header commiteado; las 20 filas numéricas eran
byte-idénticas) — documentado en `physics/README.md:74-83`. Tras este cambio
las filas SÍ cambian (es el punto), pero el rito sigue siendo el mismo:
diff de líneas sin `#`, no del archivo.

## 3. Bump de `model_ref`: `wu-attenuation@1` → `wu-attenuation@2-ve`

El sufijo `@2-ve` marca "segunda revisión, calibrada Venezuela". Valores
exactos a cambiar:

- `web/src/model.ts:36` — `GROUND_MOTION_MODEL_REF = "wu-attenuation@2-ve"`
- `net/scripts/scenarios.ts:49` — `MODEL_REF = "wu-attenuation@2-ve (Si & Midorikawa 1999 JMA-EEW chain + VREM regional factor k=-0.336563, fitted 2026-10; docs/calibration-results.md)"` y `:153` — `model: "wu-attenuation@2-ve"`
- `fixtures/scenarios/*.prediction.json` — vía regeneración (arriba)
- `schemas/provenance.schema.json:20` — texto de ejemplo del enum
- `docs/data-model.md:88,134` — ejemplos de provenance
- `web/README.md:137,273` — narrativa
- `docs/ground-motion.md:22` — el párrafo de derivados

(Nota: `wu-attenuation` como nombre familiar ya es inexacto — la forma
ganadora es la cadena Si-Midorikawa con factor regional, no el e-form de Wu.
Renombrar la familia a `sm-chain@2-ve` sería MÁS honesto pero rompe más
referencias; queda a juicio del humano. La propuesta mínima mantiene
`wu-attenuation@2-ve` como pidió el plan `docs/calibration-plan.md:75`.)

## 4. Qué stamps `calibrated` se justifican — y cuáles NO

### SÍ justificados por este fit

1. **`net/scripts/scenarios.ts:54`** — `calibrated: false` → `calibrated: true`
   en la provenance de ground-motion, **con el texto de reservas** (§5 abajo).
2. **`net/scripts/scenarios.ts:159`** — reemplazar el string
   `"NOT calibrated for Venezuela: ... site amplification fixed at 1.0 ..."`
   por la verdad nueva (propuesta textual en §5).
3. **`physics/shaking.ts:35-41`** — el párrafo "Note what this is NOT: it is
   not calibrated for Venezuela..." se reescribe: rama PGV calibrada
   (k = −0.336563 dex, 16 pares, 8 eventos, holdout 2018, reservas), rama PGA
   **sigue sin calibrar**.
4. **`physics/README.md:96-101`** — el caveat "Not calibrated for Venezuela"
   se sustituye por el calibrado-con-reservas; la frase "the honest route to a
   calibrated table is fitting DYFI-style felt reports" queda para el hueco
   que de verdad sigue abierto (intensidad sentida, sitio por sitio).
5. **`docs/ground-motion.md` §"Stated confidence"** — ídem.
6. **`web/README.md:137`** — el caveat del client-side, ídem.

### NO justificados (y por qué, para que nadie los encienda después)

1. **`config/nodes.json` — el `calibrated` por nodo.** Ese flag es del sensor
   de magnitud del picker: es lo que permite leer `m_uncalibrated: false` como
   magnitud calibrada (`net/src/node.ts:244-251, 571`; la nota del propio
   `config/nodes.json:8`: "setting it is a calibration claim"). **Este fit no
   tocó magnitudes de picker** (nada de τc, nada de MAG7tp3). Dejar ausente.
   La validación de un estimador de magnitud es el siguiente trabajo del plan
   (`docs/calibration-plan.md` §3).
2. **`event.magnitude.provenance.calibrated`** (`net/src/node.ts:598, 637`) —
   hereda del descriptor de nodo; por lo mismo: no se toca.
3. **El campo `pga` de `ShakingEstimate`.** La rama Taiwán sigue con
   `calibrated` de facto falso; si el shell muestra PGA, muestra la reserva.

## 5. Texto propuesto para el stamp calibrado (una sola verdad, citada en todos lados)

**OBSOLETO desde la ola 2 (§0):** cita el margen 7.2 % y el k −0.336563 del
estado ola-1, ambos ya sin valor publicable. Se conserva para mostrar la
estructura del stamp; el texto nuevo se redacta con los números del re-fit de
la ola 2.1.

> Calibrated for Venezuela 2026-10 by VREM/calibration: the operational
> Si & Midorikawa (1999) PGV600 chain with a single regional factor
> ×0.46072 (k = −0.336563 dex), fitted on 16 event×station PGV pairs
> (8 events M 5.5–7.5, IU.SDV + CU.GRGR, EarthScope waveforms 2001–2026),
> 2018 Carúpano M7.3 reserved as holdout (worst error ×3.6). Verdict
> `calibrated: true` = passes the pre-declared bar — NOT "calibration
> demonstrated": 7.2 % margin on the residual budget, 8 effective events,
> holdout extrapolates in depth, winner chosen on the same holdout. The
> Caracas valley has no local station and stays a blind zone; M > 7.5 has
> no data; the PGA branch remains uncalibrated. Receipts:
> docs/calibration-results.md, calibration/fit_results.json.

## 6. Drift documental que el cobro debe reconciliar (encontrado hoy, no arreglado)

Los docs dicen que la amplificación de sitio está **fijada en 1.0** y citan
`regions/ve/site.json` — que **no existe** en el repo; el código aplica
**×1.31** desde siempre del move:

- afirma 1.0: `docs/ground-motion.md:54-56`, `physics/README.md:96-98`,
  `shaking.ts:35-39`, `net/scripts/scenarios.ts:159`
- aplica 1.31: `shaking.ts:93`, `seismology.rs:84`
- referencia muerta: `regions/ve/site.json` (no hay tal archivo bajo `config/`)

El cobro reescribe esos párrafos de todos modos (§4); al hacerlo, el texto
queda alineado con el código — no al revés.

## 7. Precondiciones y checklist de revisión

Precondiciones del veredicto (`fit_results.json:99-106`,
`docs/calibration-results.md` §5): integrar k respetando el dominio cm/s (§1
de este documento — la trampa de los +2 dex) y reservar más eventos antes de
tratar el margen como asentado. Ninguna de las dos bloquea la revisión; la
segunda es trabajo posterior por diseño del protocolo.

**Precondición nueva, bloqueante (ola 2, §0):** corregir el bug de ganancia
de `build_dataset.py` (los 3 pares IU.SDV 2017–2018; recibos en
`_review_ola2/`), regenerar `pairs.csv` y re-ajustar. Hasta que eso exista,
este documento no se ejecuta — no hay constante ni veredicto vigente que
cobrar.

Checklist para el humano:

- [ ] **(OLA 2.1, BLOQUEANTE)** ¿Corregido el bug de ganancia, `pairs.csv`
      regenerado y re-fit corrido? Sin esto, el resto del checklist no se
      plantea.
- [ ] ¿Aprueba la constante `VE_REGIONAL_PGV_FACTOR = 0.46072` y su nombre?
      *(obsoleta tras la ola 2 — se re-planteará con el k del re-fit)*
- [ ] ¿Aprueba aplicar el factor DESPUÉS del ×1.31 de sitio (así se ajustó)?
- [ ] ¿`wu-attenuation@2-ve` o renombrar la familia (§3, nota)?
- [ ] ¿Las filas de corpus añadidas (§2)?
- [ ] ¿El texto del stamp (§5) y el alcance de los flips (§4)?
- [ ] ¿Re-graduación de la aceptación D3 con los números nuevos (§2)?

Después: UN commit que aplica `physics/` + regeneraciones + stamps, con los
nuevos goldens en el diff. Sin prisa: el fit ya está cobrado en
`calibration/`; esto solo decide cuándo cruza a producción.


---

## ACTUALIZACIÓN ola 3 (2026-10-13 noche) — recomendación vigente: NO integrar todavía

El bug de ganancia se corrigió (`build_dataset.py`: la ganancia pertenece al
stream servido; `loc_served` en el CSV) y el dataset engordó a 32 pares /
18 eventos. Pero la reconciliación de cadenas quedó ABIERTA: la cadena interna
de `fit_model.py` y la fórmula publicada de Si-Midorikawa discrepan ~0.7 dex en
el holdout SDV (extrapolación en profundidad), y el LOO de dos implementaciones
se contradice (0/17 vs 17/17 flips — la del fit quedó documentada como bug).
**Recomendación: ola 4 = reconciliar la cadena con la fórmula publicada
(probablemente el tratamiento de X/D para eventos intermedio-profundos) + término
por estación o segundo evento reservado. Sólo entonces: regenerar corpus/golden
con `model_ref: wu-attenuation@2-ve` y stamp `calibrated: true` por estación
donde los residuos lo sostengan. `physics/` no se toca hasta entonces.**


---

## ACTUALIZACIÓN ola 3 (2026-10-13 noche) — la integración ahora está SOPORTADA por la evidencia

El bug de ganancia se corrigió (3 pares 2017-2018 de IU.SDV estaban inflados
x5.83) y el dataset engordó a 32 pares / 18 eventos. La "discrepancia entre la
cadena interna y la fórmula publicada" reportada brevemente fue RETIRADA: era
un artefacto de la observación inflada (el ajuste, la auditoría y un cálculo a
mano de la fórmula publicada ahora concuerdan al 4º decimal).

**Recomendación vigente: integrar con estas condiciones.**

1. `model_ref: wu-attenuation@2-ve` = cadena Si-Midorikawa congelada + ajuste
   regional log10 k = -0.523041 (x0.30).
2. DOMINIO: el k del fit vive en el marco m/s (la cadena del fit convierte
   cm/s -> m/s). En `physics/shaking.ts` (cm/s nativo) el ajuste equivalente
   es SUMAR +1.477041 dex al log10 del PGV de la cadena (=-0.523041 + 2).
   Pegar -0.523 directamente es el error de ~2 dex que la propuesta anterior
   ya advertía. Walkthrough unidad-por-unidad en el PR de integración.
3. Regenerar corpus + golden con los stamps `calibrated: true` y la nota de
   validez: ajuste regional sobre 32 pares / 17 eventos de entrenamiento,
   holdout = Carúpano 2018 (residuos +0.048/-0.022 dex).
4. Reservas que quedan declaradas en el doc de resultados: Caracas sin
   estación local, M>7.5 extrapola, convención de ventana propia.
# Propuesta de cobro al corpus de `physics/` — revisión humana antes de aplicar

**Status: PROPUESTA — CONGELADA desde la ola 2 (ver §0). Nada de esto está
aplicado.** Escrita 2026-10-13 tras el fit y la auditoría independiente
(`fit_results.json`, `docs/calibration-results.md`).
`physics/` no fue tocado hoy. Si el humano aprueba, esto se ejecuta como su
propio commit — el cobro del plan (`docs/calibration-plan.md` §4: "corpus +
golden regenerated, `model_ref` bumped, `calibrated: true` stamped **only
where the fit supports it**").

---

## 0. Actualización ola 2 (2026-10-14): el margen NO mejoró → el cobro queda CONGELADO

La ola 2 (`docs/calibration-results.md` §"Ola 2 (sensibilidades históricas)")
re-ajustó la misma cadena sobre **32 pares** (+14 de 9 eventos 2001–2013 con
sensibilidades históricas) y el veredicto **publicado bajó de `true` a
`partial`**: margen **+7.2 % → −15.4 %** (`fit_results.json:304`
`'margin_improved': false`; k −0.336563 → −0.471991, shift −0.1354 dex).
Regla del encargo: margen mejorado → subir de tono; margen no mejorado →
mantener conservadora. **Un margen negativo es lo más conservador que hay.
Consecuencias:**

1. **Nada cruza a `physics/` hoy.** Los flips `calibrated: true` de §4 y el
   stamp de §5 describían el estado ola-1 y quedaron **obsoletos**: con
   veredicto `partial` no hay stamp "true" que justificar.
2. **La constante de §1 quedó obsoleta dos veces.** El k ola-1
   (−0.336563 → ×0.46072) fue ajustado con 2 de sus 16 pares de entrenamiento
   mal-ganados y su peor residuo de holdout venía de un par mal-ganado. El k
   ola-2 publicado es **−0.471991 (×0.337295)** — y ni ese es definitivo, ver
   el punto 3.
3. **El empeoramiento es un artefacto demostrado, no evidencia nueva.** La
   auditoría independiente (`calibration/_review_ola2/audit_offline.py` +
   `audit_live.py`) probó que `build_dataset.py` aplica la sensibilidad STS-1
   de la época `loc 00` (5.5956e9) a 3 ventanas de IU.SDV 2017–2018 que el
   servicio sirve del stream `10.BHZ` STS-2 de 40 sps (ganancia propia
   3.2628e10) → PGV inflado ×5.83 (+0.77 dex) en us2000bivm, **us1000gez7 (el
   holdout)** y us1000gfc8. Corregidos esos 3 pares a la ganancia de su
   propio stream (misma criteristica): **ola 1 = +81.2 % y ola 2 = +92.0 %
   de margen, k limpio −0.5230, veredicto `true` en ambos.** El dataset
   engordado SÍ robustece la calibración; lo que degrada el veredicto
   publicado es el bug de ganancia de `build_dataset.py`, no la evidencia
   nueva.
4. **Recomendación actualizada: NO cobrar todavía.** El camino es una **ola
   2.1 dentro de `calibration/`**: corregir la resolución de ganancia de
   `build_dataset.py` (convención ola-1 declarada a propósito en
   `build_dataset.py:40-45`), regenerar `pairs.csv`, re-ajustar, y reabrir
   esta propuesta con el k limpio y el margen que de verdad salga. Lo del
   punto 3 es un contrafactual auditado, no un fit — no se cobra con él.

Las secciones §1–§7 se conservan como el rito correcto para el día del cobro:
la trampa del dominio cm/s (§1), la lista de regeneración (§2) y el bump de
`model_ref` (§3) no dependen del valor de la constante. Lo que cambia ese día:
la constante, el veredicto citado y el texto del stamp.

---

## 1. La única constante que cambia: el factor regional k

La forma ganadora `si-midorikawa-adjustment` congela TODA la cadena
operacional y añade **un solo factor multiplicativo**:

```
k_log10 = -0.336563   →   factor = 10^k = 0.46072     (fit_results.json:44-47)
```

> **OBSOLETA desde la ola 2 (§0):** este k ya no describe ningún estado
> publicable. El k publicado hoy es **−0.471991 (×0.337295)**
> (`fit_results.json:45-46`) y el k limpio proyectado por el contrafactual de
> corrección de ganancia es **−0.5230 (×0.3004)**. El mecanismo de esta
> sección sigue idéntico; la constante la fija el re-fit de la ola 2.1.

**Dónde vive hoy el código** — la rama PGV de `shaking.ts`:

```ts
// physics/shaking.ts:86-94  (el mismo cálculo, línea por línea, en seismology.rs:78-85)
const gpv600 = 10 ** (0.58 * magW + 0.0038 * depthKm - 1.29
    - Math.log10(x + 0.0028 * 10 ** (0.5 * magW)) - 0.002 * x);
const pgv = gpv600 * 1.31;                       // ← esta línea
return 2.68 + 1.72 * Math.log10(pgv);
```

**Cambio propuesto** (una línea por implementación, más la constante
documentada):

```ts
/**
 * Venezuela regional adjustment, fitted 2026-10 from 16 event×station PGV
 * pairs (8 events, IU.SDV + CU.GRGR; EarthScope waveforms) with the 2018
 * Carúpano M7.3 event reserved as holdout. k = -0.336563 dex.
 * Receipts: calibration/fit_results.json, docs/calibration-results.md.
 * DIMENSIONLESS: identical in cm/s or m/s — see the trap below.
 */
const VE_REGIONAL_PGV_FACTOR = 0.46072;

const pgv = gpv600 * 1.31 * VE_REGIONAL_PGV_FACTOR;   // shaking.ts:93, seismology.rs:84
```

### LA TRAMPA DEL DOMINIO cm/s — leer antes de integrar

`fit_results.json:46-47` dice que el factor "absorbe el paso cm/s→m/s
(−2 dex)". Eso es cierto **solo en la representación m/s del script de fit**
(`fit_model.py:190-193` multiplica la cadena por 10⁻² *antes* de ajustar k).
**No** significa que el archivo cm/s necesite re-aplicar 2 dex:

- ✅ Correcto: `pgv_cm_s × 0.46072` — el factor es adimensional y conmuta con
  la conversión de unidades.
- ❌ Incorrecto: `pgv_cm_s × 46.07` (= 10^(k+2)) — cuenta la conversión de
  unidades **dos veces**: sobre-predicción de ×100 = +2 dex exactos.

Verificación aritmética contra el holdout reservado (CU.GRGR, M 7.3,
D 146.8 km, R 250.8 km): cadena cruda 6.5419 cm/s × 0.46072 = **3.0140 cm/s**
= los `0.030139871 m/s` del JSON (`fit_results.json:74`). Cualquier
implementación que no reproduzca esa igualdad tiene la trampa activada.

Equivalentemente, en forma dex: sumar `k = -0.336563` al log10 del PGV final,
en cualquier unidad, es lo mismo que multiplicar por 0.46072.

### Efecto medible del cambio

- La intensidad de la rama PGV baja **1.72 × 0.336563 ≈ 0.579 bandas MMI**
  en todos los puntos donde la rama PGV está activa (el factor es global).
- La conmutación de ramas NO cambia: la decide la rama PGA antes de que la
  rama PGV corra (`shaking.ts:149-155`), y la rama PGA no se toca.
- **La rama PGA (Taiwán, 1.657·e^(1.533M)·r^−1.607) queda EXACTAMENTE igual y
  sigue sin calibrar.** Este fit es de PGV; la columna `pga_ms2_approx` no
  entró al ajuste. Cualquier stamp "calibrado" cubre shindo/MMI vía PGV, no el
  campo `pga` de `ShakingEstimate`.
- Todo lo demás queda congelado: 0.58, 0.0038, −1.29, 0.0028, 0.002, 1.31,
  Utsu, 2.68 + 1.72·log10 — cada uno con su recibo en
  `docs/physics-references.md` #1, #3–#5.
- **Piso X: no tocar.** El fit usó guardia de 1 km (`fit_model.py:71`), el
  código operativo usa 3 km (`shaking.ts:85`, `seismology.rs:78`); el piso
  **nunca se disparó** en el fit (`fit_results.json:107`) y la discrepancia es
  muerta en el dominio ajustado. Unificarlos es otro cambio, para otra
  decisión.

## 2. Qué hay que regenerar

| Artefacto | Acción | Comando |
|---|---|---|
| `physics/test/fixtures/attenuation-golden.tsv` | **regenerar completo** — las filas que activan la rama PGV cambian (shindo −0.579 bandas); las columnas `pga` e `hipocentralKm` y las filas sin rama PGV quedan igual | `bun run golden` desde `physics/` (`package.json`; `test/gen-golden.ts` es el único escritor) |
| `physics/test/fixtures/attenuation-corpus.tsv` | **extender**, no reescribir: las 25 entradas actuales son inputs y no cambian; añadir 2–3 filas que fijen el régimen calibrado (p.ej. `carupano-2018-holdout-grgr 10.7731 -62.9019 12.13237 -61.65407 146.82 7.3` y el mismo punto a distancia de IU.SDV) para que el contrato golden incluya el caso del holdout | edición manual del TSV de inputs |
| Ambas suites | `bun test` (44 tests JS) **y** `bun run test:rust` (13 del gemelo Rust) — el gemelo compila con `rustc --test`, ~1 s | desde `physics/` |
| `fixtures/scenarios/*.prediction.json` (2 archivos) | **regenerar**: el MMI predicho baja ~0.6 bandas y el `model_ref` cambia | `bun run scripts/scenarios.ts` desde `net/` |
| Aceptación D3 (`docs/ground-motion.md`) | **re-graduar**: la tabla de escenarios y el hallazgo "under-predicts by ~1.11 bands" cambian de carácter — la calibración mueve las predicciones hacia abajo; re-publicar el hallazgo con los números nuevos | re-corrida + reescritura de la sección |

Drift cosmético conocido: `bun run golden` reescribe 3 líneas de cabecera del
golden (generador viejo vs header commiteado; las 20 filas numéricas eran
byte-idénticas) — documentado en `physics/README.md:74-83`. Tras este cambio
las filas SÍ cambian (es el punto), pero el rito sigue siendo el mismo:
diff de líneas sin `#`, no del archivo.

## 3. Bump de `model_ref`: `wu-attenuation@1` → `wu-attenuation@2-ve`

El sufijo `@2-ve` marca "segunda revisión, calibrada Venezuela". Valores
exactos a cambiar:

- `web/src/model.ts:36` — `GROUND_MOTION_MODEL_REF = "wu-attenuation@2-ve"`
- `net/scripts/scenarios.ts:49` — `MODEL_REF = "wu-attenuation@2-ve (Si & Midorikawa 1999 JMA-EEW chain + VREM regional factor k=-0.336563, fitted 2026-10; docs/calibration-results.md)"` y `:153` — `model: "wu-attenuation@2-ve"`
- `fixtures/scenarios/*.prediction.json` — vía regeneración (arriba)
- `schemas/provenance.schema.json:20` — texto de ejemplo del enum
- `docs/data-model.md:88,134` — ejemplos de provenance
- `web/README.md:137,273` — narrativa
- `docs/ground-motion.md:22` — el párrafo de derivados

(Nota: `wu-attenuation` como nombre familiar ya es inexacto — la forma
ganadora es la cadena Si-Midorikawa con factor regional, no el e-form de Wu.
Renombrar la familia a `sm-chain@2-ve` sería MÁS honesto pero rompe más
referencias; queda a juicio del humano. La propuesta mínima mantiene
`wu-attenuation@2-ve` como pidió el plan `docs/calibration-plan.md:75`.)

## 4. Qué stamps `calibrated` se justifican — y cuáles NO

### SÍ justificados por este fit

1. **`net/scripts/scenarios.ts:54`** — `calibrated: false` → `calibrated: true`
   en la provenance de ground-motion, **con el texto de reservas** (§5 abajo).
2. **`net/scripts/scenarios.ts:159`** — reemplazar el string
   `"NOT calibrated for Venezuela: ... site amplification fixed at 1.0 ..."`
   por la verdad nueva (propuesta textual en §5).
3. **`physics/shaking.ts:35-41`** — el párrafo "Note what this is NOT: it is
   not calibrated for Venezuela..." se reescribe: rama PGV calibrada
   (k = −0.336563 dex, 16 pares, 8 eventos, holdout 2018, reservas), rama PGA
   **sigue sin calibrar**.
4. **`physics/README.md:96-101`** — el caveat "Not calibrated for Venezuela"
   se sustituye por el calibrado-con-reservas; la frase "the honest route to a
   calibrated table is fitting DYFI-style felt reports" queda para el hueco
   que de verdad sigue abierto (intensidad sentida, sitio por sitio).
5. **`docs/ground-motion.md` §"Stated confidence"** — ídem.
6. **`web/README.md:137`** — el caveat del client-side, ídem.

### NO justificados (y por qué, para que nadie los encienda después)

1. **`config/nodes.json` — el `calibrated` por nodo.** Ese flag es del sensor
   de magnitud del picker: es lo que permite leer `m_uncalibrated: false` como
   magnitud calibrada (`net/src/node.ts:244-251, 571`; la nota del propio
   `config/nodes.json:8`: "setting it is a calibration claim"). **Este fit no
   tocó magnitudes de picker** (nada de τc, nada de MAG7tp3). Dejar ausente.
   La validación de un estimador de magnitud es el siguiente trabajo del plan
   (`docs/calibration-plan.md` §3).
2. **`event.magnitude.provenance.calibrated`** (`net/src/node.ts:598, 637`) —
   hereda del descriptor de nodo; por lo mismo: no se toca.
3. **El campo `pga` de `ShakingEstimate`.** La rama Taiwán sigue con
   `calibrated` de facto falso; si el shell muestra PGA, muestra la reserva.

## 5. Texto propuesto para el stamp calibrado (una sola verdad, citada en todos lados)

**OBSOLETO desde la ola 2 (§0):** cita el margen 7.2 % y el k −0.336563 del
estado ola-1, ambos ya sin valor publicable. Se conserva para mostrar la
estructura del stamp; el texto nuevo se redacta con los números del re-fit de
la ola 2.1.

> Calibrated for Venezuela 2026-10 by VREM/calibration: the operational
> Si & Midorikawa (1999) PGV600 chain with a single regional factor
> ×0.46072 (k = −0.336563 dex), fitted on 16 event×station PGV pairs
> (8 events M 5.5–7.5, IU.SDV + CU.GRGR, EarthScope waveforms 2001–2026),
> 2018 Carúpano M7.3 reserved as holdout (worst error ×3.6). Verdict
> `calibrated: true` = passes the pre-declared bar — NOT "calibration
> demonstrated": 7.2 % margin on the residual budget, 8 effective events,
> holdout extrapolates in depth, winner chosen on the same holdout. The
> Caracas valley has no local station and stays a blind zone; M > 7.5 has
> no data; the PGA branch remains uncalibrated. Receipts:
> docs/calibration-results.md, calibration/fit_results.json.

## 6. Drift documental que el cobro debe reconciliar (encontrado hoy, no arreglado)

Los docs dicen que la amplificación de sitio está **fijada en 1.0** y citan
`regions/ve/site.json` — que **no existe** en el repo; el código aplica
**×1.31** desde siempre del move:

- afirma 1.0: `docs/ground-motion.md:54-56`, `physics/README.md:96-98`,
  `shaking.ts:35-39`, `net/scripts/scenarios.ts:159`
- aplica 1.31: `shaking.ts:93`, `seismology.rs:84`
- referencia muerta: `regions/ve/site.json` (no hay tal archivo bajo `config/`)

El cobro reescribe esos párrafos de todos modos (§4); al hacerlo, el texto
queda alineado con el código — no al revés.

## 7. Precondiciones y checklist de revisión

Precondiciones del veredicto (`fit_results.json:99-106`,
`docs/calibration-results.md` §5): integrar k respetando el dominio cm/s (§1
de este documento — la trampa de los +2 dex) y reservar más eventos antes de
tratar el margen como asentado. Ninguna de las dos bloquea la revisión; la
segunda es trabajo posterior por diseño del protocolo.

**Precondición nueva, bloqueante (ola 2, §0):** corregir el bug de ganancia
de `build_dataset.py` (los 3 pares IU.SDV 2017–2018; recibos en
`_review_ola2/`), regenerar `pairs.csv` y re-ajustar. Hasta que eso exista,
este documento no se ejecuta — no hay constante ni veredicto vigente que
cobrar.

Checklist para el humano:

- [ ] **(OLA 2.1, BLOQUEANTE)** ¿Corregido el bug de ganancia, `pairs.csv`
      regenerado y re-fit corrido? Sin esto, el resto del checklist no se
      plantea.
- [ ] ¿Aprueba la constante `VE_REGIONAL_PGV_FACTOR = 0.46072` y su nombre?
      *(obsoleta tras la ola 2 — se re-planteará con el k del re-fit)*
- [ ] ¿Aprueba aplicar el factor DESPUÉS del ×1.31 de sitio (así se ajustó)?
- [ ] ¿`wu-attenuation@2-ve` o renombrar la familia (§3, nota)?
- [ ] ¿Las filas de corpus añadidas (§2)?
- [ ] ¿El texto del stamp (§5) y el alcance de los flips (§4)?
- [ ] ¿Re-graduación de la aceptación D3 con los números nuevos (§2)?

Después: UN commit que aplica `physics/` + regeneraciones + stamps, con los
nuevos goldens en el diff. Sin prisa: el fit ya está cobrado en
`calibration/`; esto solo decide cuándo cruza a producción.
# Propuesta de cobro al corpus de `physics/` — revisión humana antes de aplicar

**Status: PROPUESTA — CONGELADA desde la ola 2 (ver §0). Nada de esto está
aplicado.** Escrita 2026-10-13 tras el fit y la auditoría independiente
(`fit_results.json`, `docs/calibration-results.md`).
`physics/` no fue tocado hoy. Si el humano aprueba, esto se ejecuta como su
propio commit — el cobro del plan (`docs/calibration-plan.md` §4: "corpus +
golden regenerated, `model_ref` bumped, `calibrated: true` stamped **only
where the fit supports it**").

---

## 0. Actualización ola 2 (2026-10-14): el margen NO mejoró → el cobro queda CONGELADO

La ola 2 (`docs/calibration-results.md` §"Ola 2 (sensibilidades históricas)")
re-ajustó la misma cadena sobre **32 pares** (+14 de 9 eventos 2001–2013 con
sensibilidades históricas) y el veredicto **publicado bajó de `true` a
`partial`**: margen **+7.2 % → −15.4 %** (`fit_results.json:304`
`'margin_improved': false`; k −0.336563 → −0.471991, shift −0.1354 dex).
Regla del encargo: margen mejorado → subir de tono; margen no mejorado →
mantener conservadora. **Un margen negativo es lo más conservador que hay.
Consecuencias:**

1. **Nada cruza a `physics/` hoy.** Los flips `calibrated: true` de §4 y el
   stamp de §5 describían el estado ola-1 y quedaron **obsoletos**: con
   veredicto `partial` no hay stamp "true" que justificar.
2. **La constante de §1 quedó obsoleta dos veces.** El k ola-1
   (−0.336563 → ×0.46072) fue ajustado con 2 de sus 16 pares de entrenamiento
   mal-ganados y su peor residuo de holdout venía de un par mal-ganado. El k
   ola-2 publicado es **−0.471991 (×0.337295)** — y ni ese es definitivo, ver
   el punto 3.
3. **El empeoramiento es un artefacto demostrado, no evidencia nueva.** La
   auditoría independiente (`calibration/_review_ola2/audit_offline.py` +
   `audit_live.py`) probó que `build_dataset.py` aplica la sensibilidad STS-1
   de la época `loc 00` (5.5956e9) a 3 ventanas de IU.SDV 2017–2018 que el
   servicio sirve del stream `10.BHZ` STS-2 de 40 sps (ganancia propia
   3.2628e10) → PGV inflado ×5.83 (+0.77 dex) en us2000bivm, **us1000gez7 (el
   holdout)** y us1000gfc8. Corregidos esos 3 pares a la ganancia de su
   propio stream (misma criteristica): **ola 1 = +81.2 % y ola 2 = +92.0 %
   de margen, k limpio −0.5230, veredicto `true` en ambos.** El dataset
   engordado SÍ robustece la calibración; lo que degrada el veredicto
   publicado es el bug de ganancia de `build_dataset.py`, no la evidencia
   nueva.
4. **Recomendación actualizada: NO cobrar todavía.** El camino es una **ola
   2.1 dentro de `calibration/`**: corregir la resolución de ganancia de
   `build_dataset.py` (convención ola-1 declarada a propósito en
   `build_dataset.py:40-45`), regenerar `pairs.csv`, re-ajustar, y reabrir
   esta propuesta con el k limpio y el margen que de verdad salga. Lo del
   punto 3 es un contrafactual auditado, no un fit — no se cobra con él.

Las secciones §1–§7 se conservan como el rito correcto para el día del cobro:
la trampa del dominio cm/s (§1), la lista de regeneración (§2) y el bump de
`model_ref` (§3) no dependen del valor de la constante. Lo que cambia ese día:
la constante, el veredicto citado y el texto del stamp.

---

## 1. La única constante que cambia: el factor regional k

La forma ganadora `si-midorikawa-adjustment` congela TODA la cadena
operacional y añade **un solo factor multiplicativo**:

```
k_log10 = -0.336563   →   factor = 10^k = 0.46072     (fit_results.json:44-47)
```

> **OBSOLETA desde la ola 2 (§0):** este k ya no describe ningún estado
> publicable. El k publicado hoy es **−0.471991 (×0.337295)**
> (`fit_results.json:45-46`) y el k limpio proyectado por el contrafactual de
> corrección de ganancia es **−0.5230 (×0.3004)**. El mecanismo de esta
> sección sigue idéntico; la constante la fija el re-fit de la ola 2.1.

**Dónde vive hoy el código** — la rama PGV de `shaking.ts`:

```ts
// physics/shaking.ts:86-94  (el mismo cálculo, línea por línea, en seismology.rs:78-85)
const gpv600 = 10 ** (0.58 * magW + 0.0038 * depthKm - 1.29
    - Math.log10(x + 0.0028 * 10 ** (0.5 * magW)) - 0.002 * x);
const pgv = gpv600 * 1.31;                       // ← esta línea
return 2.68 + 1.72 * Math.log10(pgv);
```

**Cambio propuesto** (una línea por implementación, más la constante
documentada):

```ts
/**
 * Venezuela regional adjustment, fitted 2026-10 from 16 event×station PGV
 * pairs (8 events, IU.SDV + CU.GRGR; EarthScope waveforms) with the 2018
 * Carúpano M7.3 event reserved as holdout. k = -0.336563 dex.
 * Receipts: calibration/fit_results.json, docs/calibration-results.md.
 * DIMENSIONLESS: identical in cm/s or m/s — see the trap below.
 */
const VE_REGIONAL_PGV_FACTOR = 0.46072;

const pgv = gpv600 * 1.31 * VE_REGIONAL_PGV_FACTOR;   // shaking.ts:93, seismology.rs:84
```

### LA TRAMPA DEL DOMINIO cm/s — leer antes de integrar

`fit_results.json:46-47` dice que el factor "absorbe el paso cm/s→m/s
(−2 dex)". Eso es cierto **solo en la representación m/s del script de fit**
(`fit_model.py:190-193` multiplica la cadena por 10⁻² *antes* de ajustar k).
**No** significa que el archivo cm/s necesite re-aplicar 2 dex:

- ✅ Correcto: `pgv_cm_s × 0.46072` — el factor es adimensional y conmuta con
  la conversión de unidades.
- ❌ Incorrecto: `pgv_cm_s × 46.07` (= 10^(k+2)) — cuenta la conversión de
  unidades **dos veces**: sobre-predicción de ×100 = +2 dex exactos.

Verificación aritmética contra el holdout reservado (CU.GRGR, M 7.3,
D 146.8 km, R 250.8 km): cadena cruda 6.5419 cm/s × 0.46072 = **3.0140 cm/s**
= los `0.030139871 m/s` del JSON (`fit_results.json:74`). Cualquier
implementación que no reproduzca esa igualdad tiene la trampa activada.

Equivalentemente, en forma dex: sumar `k = -0.336563` al log10 del PGV final,
en cualquier unidad, es lo mismo que multiplicar por 0.46072.

### Efecto medible del cambio

- La intensidad de la rama PGV baja **1.72 × 0.336563 ≈ 0.579 bandas MMI**
  en todos los puntos donde la rama PGV está activa (el factor es global).
- La conmutación de ramas NO cambia: la decide la rama PGA antes de que la
  rama PGV corra (`shaking.ts:149-155`), y la rama PGA no se toca.
- **La rama PGA (Taiwán, 1.657·e^(1.533M)·r^−1.607) queda EXACTAMENTE igual y
  sigue sin calibrar.** Este fit es de PGV; la columna `pga_ms2_approx` no
  entró al ajuste. Cualquier stamp "calibrado" cubre shindo/MMI vía PGV, no el
  campo `pga` de `ShakingEstimate`.
- Todo lo demás queda congelado: 0.58, 0.0038, −1.29, 0.0028, 0.002, 1.31,
  Utsu, 2.68 + 1.72·log10 — cada uno con su recibo en
  `docs/physics-references.md` #1, #3–#5.
- **Piso X: no tocar.** El fit usó guardia de 1 km (`fit_model.py:71`), el
  código operativo usa 3 km (`shaking.ts:85`, `seismology.rs:78`); el piso
  **nunca se disparó** en el fit (`fit_results.json:107`) y la discrepancia es
  muerta en el dominio ajustado. Unificarlos es otro cambio, para otra
  decisión.

## 2. Qué hay que regenerar

| Artefacto | Acción | Comando |
|---|---|---|
| `physics/test/fixtures/attenuation-golden.tsv` | **regenerar completo** — las filas que activan la rama PGV cambian (shindo −0.579 bandas); las columnas `pga` e `hipocentralKm` y las filas sin rama PGV quedan igual | `bun run golden` desde `physics/` (`package.json`; `test/gen-golden.ts` es el único escritor) |
| `physics/test/fixtures/attenuation-corpus.tsv` | **extender**, no reescribir: las 25 entradas actuales son inputs y no cambian; añadir 2–3 filas que fijen el régimen calibrado (p.ej. `carupano-2018-holdout-grgr 10.7731 -62.9019 12.13237 -61.65407 146.82 7.3` y el mismo punto a distancia de IU.SDV) para que el contrato golden incluya el caso del holdout | edición manual del TSV de inputs |
| Ambas suites | `bun test` (44 tests JS) **y** `bun run test:rust` (13 del gemelo Rust) — el gemelo compila con `rustc --test`, ~1 s | desde `physics/` |
| `fixtures/scenarios/*.prediction.json` (2 archivos) | **regenerar**: el MMI predicho baja ~0.6 bandas y el `model_ref` cambia | `bun run scripts/scenarios.ts` desde `net/` |
| Aceptación D3 (`docs/ground-motion.md`) | **re-graduar**: la tabla de escenarios y el hallazgo "under-predicts by ~1.11 bands" cambian de carácter — la calibración mueve las predicciones hacia abajo; re-publicar el hallazgo con los números nuevos | re-corrida + reescritura de la sección |

Drift cosmético conocido: `bun run golden` reescribe 3 líneas de cabecera del
golden (generador viejo vs header commiteado; las 20 filas numéricas eran
byte-idénticas) — documentado en `physics/README.md:74-83`. Tras este cambio
las filas SÍ cambian (es el punto), pero el rito sigue siendo el mismo:
diff de líneas sin `#`, no del archivo.

## 3. Bump de `model_ref`: `wu-attenuation@1` → `wu-attenuation@2-ve`

El sufijo `@2-ve` marca "segunda revisión, calibrada Venezuela". Valores
exactos a cambiar:

- `web/src/model.ts:36` — `GROUND_MOTION_MODEL_REF = "wu-attenuation@2-ve"`
- `net/scripts/scenarios.ts:49` — `MODEL_REF = "wu-attenuation@2-ve (Si & Midorikawa 1999 JMA-EEW chain + VREM regional factor k=-0.336563, fitted 2026-10; docs/calibration-results.md)"` y `:153` — `model: "wu-attenuation@2-ve"`
- `fixtures/scenarios/*.prediction.json` — vía regeneración (arriba)
- `schemas/provenance.schema.json:20` — texto de ejemplo del enum
- `docs/data-model.md:88,134` — ejemplos de provenance
- `web/README.md:137,273` — narrativa
- `docs/ground-motion.md:22` — el párrafo de derivados

(Nota: `wu-attenuation` como nombre familiar ya es inexacto — la forma
ganadora es la cadena Si-Midorikawa con factor regional, no el e-form de Wu.
Renombrar la familia a `sm-chain@2-ve` sería MÁS honesto pero rompe más
referencias; queda a juicio del humano. La propuesta mínima mantiene
`wu-attenuation@2-ve` como pidió el plan `docs/calibration-plan.md:75`.)

## 4. Qué stamps `calibrated` se justifican — y cuáles NO

### SÍ justificados por este fit

1. **`net/scripts/scenarios.ts:54`** — `calibrated: false` → `calibrated: true`
   en la provenance de ground-motion, **con el texto de reservas** (§5 abajo).
2. **`net/scripts/scenarios.ts:159`** — reemplazar el string
   `"NOT calibrated for Venezuela: ... site amplification fixed at 1.0 ..."`
   por la verdad nueva (propuesta textual en §5).
3. **`physics/shaking.ts:35-41`** — el párrafo "Note what this is NOT: it is
   not calibrated for Venezuela..." se reescribe: rama PGV calibrada
   (k = −0.336563 dex, 16 pares, 8 eventos, holdout 2018, reservas), rama PGA
   **sigue sin calibrar**.
4. **`physics/README.md:96-101`** — el caveat "Not calibrated for Venezuela"
   se sustituye por el calibrado-con-reservas; la frase "the honest route to a
   calibrated table is fitting DYFI-style felt reports" queda para el hueco
   que de verdad sigue abierto (intensidad sentida, sitio por sitio).
5. **`docs/ground-motion.md` §"Stated confidence"** — ídem.
6. **`web/README.md:137`** — el caveat del client-side, ídem.

### NO justificados (y por qué, para que nadie los encienda después)

1. **`config/nodes.json` — el `calibrated` por nodo.** Ese flag es del sensor
   de magnitud del picker: es lo que permite leer `m_uncalibrated: false` como
   magnitud calibrada (`net/src/node.ts:244-251, 571`; la nota del propio
   `config/nodes.json:8`: "setting it is a calibration claim"). **Este fit no
   tocó magnitudes de picker** (nada de τc, nada de MAG7tp3). Dejar ausente.
   La validación de un estimador de magnitud es el siguiente trabajo del plan
   (`docs/calibration-plan.md` §3).
2. **`event.magnitude.provenance.calibrated`** (`net/src/node.ts:598, 637`) —
   hereda del descriptor de nodo; por lo mismo: no se toca.
3. **El campo `pga` de `ShakingEstimate`.** La rama Taiwán sigue con
   `calibrated` de facto falso; si el shell muestra PGA, muestra la reserva.

## 5. Texto propuesto para el stamp calibrado (una sola verdad, citada en todos lados)

**OBSOLETO desde la ola 2 (§0):** cita el margen 7.2 % y el k −0.336563 del
estado ola-1, ambos ya sin valor publicable. Se conserva para mostrar la
estructura del stamp; el texto nuevo se redacta con los números del re-fit de
la ola 2.1.

> Calibrated for Venezuela 2026-10 by VREM/calibration: the operational
> Si & Midorikawa (1999) PGV600 chain with a single regional factor
> ×0.46072 (k = −0.336563 dex), fitted on 16 event×station PGV pairs
> (8 events M 5.5–7.5, IU.SDV + CU.GRGR, EarthScope waveforms 2001–2026),
> 2018 Carúpano M7.3 reserved as holdout (worst error ×3.6). Verdict
> `calibrated: true` = passes the pre-declared bar — NOT "calibration
> demonstrated": 7.2 % margin on the residual budget, 8 effective events,
> holdout extrapolates in depth, winner chosen on the same holdout. The
> Caracas valley has no local station and stays a blind zone; M > 7.5 has
> no data; the PGA branch remains uncalibrated. Receipts:
> docs/calibration-results.md, calibration/fit_results.json.

## 6. Drift documental que el cobro debe reconciliar (encontrado hoy, no arreglado)

Los docs dicen que la amplificación de sitio está **fijada en 1.0** y citan
`regions/ve/site.json` — que **no existe** en el repo; el código aplica
**×1.31** desde siempre del move:

- afirma 1.0: `docs/ground-motion.md:54-56`, `physics/README.md:96-98`,
  `shaking.ts:35-39`, `net/scripts/scenarios.ts:159`
- aplica 1.31: `shaking.ts:93`, `seismology.rs:84`
- referencia muerta: `regions/ve/site.json` (no hay tal archivo bajo `config/`)

El cobro reescribe esos párrafos de todos modos (§4); al hacerlo, el texto
queda alineado con el código — no al revés.

## 7. Precondiciones y checklist de revisión

Precondiciones del veredicto (`fit_results.json:99-106`,
`docs/calibration-results.md` §5): integrar k respetando el dominio cm/s (§1
de este documento — la trampa de los +2 dex) y reservar más eventos antes de
tratar el margen como asentado. Ninguna de las dos bloquea la revisión; la
segunda es trabajo posterior por diseño del protocolo.

**Precondición nueva, bloqueante (ola 2, §0):** corregir el bug de ganancia
de `build_dataset.py` (los 3 pares IU.SDV 2017–2018; recibos en
`_review_ola2/`), regenerar `pairs.csv` y re-ajustar. Hasta que eso exista,
este documento no se ejecuta — no hay constante ni veredicto vigente que
cobrar.

Checklist para el humano:

- [ ] **(OLA 2.1, BLOQUEANTE)** ¿Corregido el bug de ganancia, `pairs.csv`
      regenerado y re-fit corrido? Sin esto, el resto del checklist no se
      plantea.
- [ ] ¿Aprueba la constante `VE_REGIONAL_PGV_FACTOR = 0.46072` y su nombre?
      *(obsoleta tras la ola 2 — se re-planteará con el k del re-fit)*
- [ ] ¿Aprueba aplicar el factor DESPUÉS del ×1.31 de sitio (así se ajustó)?
- [ ] ¿`wu-attenuation@2-ve` o renombrar la familia (§3, nota)?
- [ ] ¿Las filas de corpus añadidas (§2)?
- [ ] ¿El texto del stamp (§5) y el alcance de los flips (§4)?
- [ ] ¿Re-graduación de la aceptación D3 con los números nuevos (§2)?

Después: UN commit que aplica `physics/` + regeneraciones + stamps, con los
nuevos goldens en el diff. Sin prisa: el fit ya está cobrado en
`calibration/`; esto solo decide cuándo cruza a producción.


---

## ACTUALIZACIÓN ola 3 (2026-10-13 noche) — recomendación vigente: NO integrar todavía

El bug de ganancia se corrigió (`build_dataset.py`: la ganancia pertenece al
stream servido; `loc_served` en el CSV) y el dataset engordó a 32 pares /
18 eventos. Pero la reconciliación de cadenas quedó ABIERTA: la cadena interna
de `fit_model.py` y la fórmula publicada de Si-Midorikawa discrepan ~0.7 dex en
el holdout SDV (extrapolación en profundidad), y el LOO de dos implementaciones
se contradice (0/17 vs 17/17 flips — la del fit quedó documentada como bug).
**Recomendación: ola 4 = reconciliar la cadena con la fórmula publicada
(probablemente el tratamiento de X/D para eventos intermedio-profundos) + término
por estación o segundo evento reservado. Sólo entonces: regenerar corpus/golden
con `model_ref: wu-attenuation@2-ve` y stamp `calibrated: true` por estación
donde los residuos lo sostengan. `physics/` no se toca hasta entonces.**
# Propuesta de cobro al corpus de `physics/` — revisión humana antes de aplicar

**Status: PROPUESTA — CONGELADA desde la ola 2 (ver §0). Nada de esto está
aplicado.** Escrita 2026-10-13 tras el fit y la auditoría independiente
(`fit_results.json`, `docs/calibration-results.md`).
`physics/` no fue tocado hoy. Si el humano aprueba, esto se ejecuta como su
propio commit — el cobro del plan (`docs/calibration-plan.md` §4: "corpus +
golden regenerated, `model_ref` bumped, `calibrated: true` stamped **only
where the fit supports it**").

---

## 0. Actualización ola 2 (2026-10-14): el margen NO mejoró → el cobro queda CONGELADO

La ola 2 (`docs/calibration-results.md` §"Ola 2 (sensibilidades históricas)")
re-ajustó la misma cadena sobre **32 pares** (+14 de 9 eventos 2001–2013 con
sensibilidades históricas) y el veredicto **publicado bajó de `true` a
`partial`**: margen **+7.2 % → −15.4 %** (`fit_results.json:304`
`'margin_improved': false`; k −0.336563 → −0.471991, shift −0.1354 dex).
Regla del encargo: margen mejorado → subir de tono; margen no mejorado →
mantener conservadora. **Un margen negativo es lo más conservador que hay.
Consecuencias:**

1. **Nada cruza a `physics/` hoy.** Los flips `calibrated: true` de §4 y el
   stamp de §5 describían el estado ola-1 y quedaron **obsoletos**: con
   veredicto `partial` no hay stamp "true" que justificar.
2. **La constante de §1 quedó obsoleta dos veces.** El k ola-1
   (−0.336563 → ×0.46072) fue ajustado con 2 de sus 16 pares de entrenamiento
   mal-ganados y su peor residuo de holdout venía de un par mal-ganado. El k
   ola-2 publicado es **−0.471991 (×0.337295)** — y ni ese es definitivo, ver
   el punto 3.
3. **El empeoramiento es un artefacto demostrado, no evidencia nueva.** La
   auditoría independiente (`calibration/_review_ola2/audit_offline.py` +
   `audit_live.py`) probó que `build_dataset.py` aplica la sensibilidad STS-1
   de la época `loc 00` (5.5956e9) a 3 ventanas de IU.SDV 2017–2018 que el
   servicio sirve del stream `10.BHZ` STS-2 de 40 sps (ganancia propia
   3.2628e10) → PGV inflado ×5.83 (+0.77 dex) en us2000bivm, **us1000gez7 (el
   holdout)** y us1000gfc8. Corregidos esos 3 pares a la ganancia de su
   propio stream (misma criteristica): **ola 1 = +81.2 % y ola 2 = +92.0 %
   de margen, k limpio −0.5230, veredicto `true` en ambos.** El dataset
   engordado SÍ robustece la calibración; lo que degrada el veredicto
   publicado es el bug de ganancia de `build_dataset.py`, no la evidencia
   nueva.
4. **Recomendación actualizada: NO cobrar todavía.** El camino es una **ola
   2.1 dentro de `calibration/`**: corregir la resolución de ganancia de
   `build_dataset.py` (convención ola-1 declarada a propósito en
   `build_dataset.py:40-45`), regenerar `pairs.csv`, re-ajustar, y reabrir
   esta propuesta con el k limpio y el margen que de verdad salga. Lo del
   punto 3 es un contrafactual auditado, no un fit — no se cobra con él.

Las secciones §1–§7 se conservan como el rito correcto para el día del cobro:
la trampa del dominio cm/s (§1), la lista de regeneración (§2) y el bump de
`model_ref` (§3) no dependen del valor de la constante. Lo que cambia ese día:
la constante, el veredicto citado y el texto del stamp.

---

## 1. La única constante que cambia: el factor regional k

La forma ganadora `si-midorikawa-adjustment` congela TODA la cadena
operacional y añade **un solo factor multiplicativo**:

```
k_log10 = -0.336563   →   factor = 10^k = 0.46072     (fit_results.json:44-47)
```

> **OBSOLETA desde la ola 2 (§0):** este k ya no describe ningún estado
> publicable. El k publicado hoy es **−0.471991 (×0.337295)**
> (`fit_results.json:45-46`) y el k limpio proyectado por el contrafactual de
> corrección de ganancia es **−0.5230 (×0.3004)**. El mecanismo de esta
> sección sigue idéntico; la constante la fija el re-fit de la ola 2.1.

**Dónde vive hoy el código** — la rama PGV de `shaking.ts`:

```ts
// physics/shaking.ts:86-94  (el mismo cálculo, línea por línea, en seismology.rs:78-85)
const gpv600 = 10 ** (0.58 * magW + 0.0038 * depthKm - 1.29
    - Math.log10(x + 0.0028 * 10 ** (0.5 * magW)) - 0.002 * x);
const pgv = gpv600 * 1.31;                       // ← esta línea
return 2.68 + 1.72 * Math.log10(pgv);
```

**Cambio propuesto** (una línea por implementación, más la constante
documentada):

```ts
/**
 * Venezuela regional adjustment, fitted 2026-10 from 16 event×station PGV
 * pairs (8 events, IU.SDV + CU.GRGR; EarthScope waveforms) with the 2018
 * Carúpano M7.3 event reserved as holdout. k = -0.336563 dex.
 * Receipts: calibration/fit_results.json, docs/calibration-results.md.
 * DIMENSIONLESS: identical in cm/s or m/s — see the trap below.
 */
const VE_REGIONAL_PGV_FACTOR = 0.46072;

const pgv = gpv600 * 1.31 * VE_REGIONAL_PGV_FACTOR;   // shaking.ts:93, seismology.rs:84
```

### LA TRAMPA DEL DOMINIO cm/s — leer antes de integrar

`fit_results.json:46-47` dice que el factor "absorbe el paso cm/s→m/s
(−2 dex)". Eso es cierto **solo en la representación m/s del script de fit**
(`fit_model.py:190-193` multiplica la cadena por 10⁻² *antes* de ajustar k).
**No** significa que el archivo cm/s necesite re-aplicar 2 dex:

- ✅ Correcto: `pgv_cm_s × 0.46072` — el factor es adimensional y conmuta con
  la conversión de unidades.
- ❌ Incorrecto: `pgv_cm_s × 46.07` (= 10^(k+2)) — cuenta la conversión de
  unidades **dos veces**: sobre-predicción de ×100 = +2 dex exactos.

Verificación aritmética contra el holdout reservado (CU.GRGR, M 7.3,
D 146.8 km, R 250.8 km): cadena cruda 6.5419 cm/s × 0.46072 = **3.0140 cm/s**
= los `0.030139871 m/s` del JSON (`fit_results.json:74`). Cualquier
implementación que no reproduzca esa igualdad tiene la trampa activada.

Equivalentemente, en forma dex: sumar `k = -0.336563` al log10 del PGV final,
en cualquier unidad, es lo mismo que multiplicar por 0.46072.

### Efecto medible del cambio

- La intensidad de la rama PGV baja **1.72 × 0.336563 ≈ 0.579 bandas MMI**
  en todos los puntos donde la rama PGV está activa (el factor es global).
- La conmutación de ramas NO cambia: la decide la rama PGA antes de que la
  rama PGV corra (`shaking.ts:149-155`), y la rama PGA no se toca.
- **La rama PGA (Taiwán, 1.657·e^(1.533M)·r^−1.607) queda EXACTAMENTE igual y
  sigue sin calibrar.** Este fit es de PGV; la columna `pga_ms2_approx` no
  entró al ajuste. Cualquier stamp "calibrado" cubre shindo/MMI vía PGV, no el
  campo `pga` de `ShakingEstimate`.
- Todo lo demás queda congelado: 0.58, 0.0038, −1.29, 0.0028, 0.002, 1.31,
  Utsu, 2.68 + 1.72·log10 — cada uno con su recibo en
  `docs/physics-references.md` #1, #3–#5.
- **Piso X: no tocar.** El fit usó guardia de 1 km (`fit_model.py:71`), el
  código operativo usa 3 km (`shaking.ts:85`, `seismology.rs:78`); el piso
  **nunca se disparó** en el fit (`fit_results.json:107`) y la discrepancia es
  muerta en el dominio ajustado. Unificarlos es otro cambio, para otra
  decisión.

## 2. Qué hay que regenerar

| Artefacto | Acción | Comando |
|---|---|---|
| `physics/test/fixtures/attenuation-golden.tsv` | **regenerar completo** — las filas que activan la rama PGV cambian (shindo −0.579 bandas); las columnas `pga` e `hipocentralKm` y las filas sin rama PGV quedan igual | `bun run golden` desde `physics/` (`package.json`; `test/gen-golden.ts` es el único escritor) |
| `physics/test/fixtures/attenuation-corpus.tsv` | **extender**, no reescribir: las 25 entradas actuales son inputs y no cambian; añadir 2–3 filas que fijen el régimen calibrado (p.ej. `carupano-2018-holdout-grgr 10.7731 -62.9019 12.13237 -61.65407 146.82 7.3` y el mismo punto a distancia de IU.SDV) para que el contrato golden incluya el caso del holdout | edición manual del TSV de inputs |
| Ambas suites | `bun test` (44 tests JS) **y** `bun run test:rust` (13 del gemelo Rust) — el gemelo compila con `rustc --test`, ~1 s | desde `physics/` |
| `fixtures/scenarios/*.prediction.json` (2 archivos) | **regenerar**: el MMI predicho baja ~0.6 bandas y el `model_ref` cambia | `bun run scripts/scenarios.ts` desde `net/` |
| Aceptación D3 (`docs/ground-motion.md`) | **re-graduar**: la tabla de escenarios y el hallazgo "under-predicts by ~1.11 bands" cambian de carácter — la calibración mueve las predicciones hacia abajo; re-publicar el hallazgo con los números nuevos | re-corrida + reescritura de la sección |

Drift cosmético conocido: `bun run golden` reescribe 3 líneas de cabecera del
golden (generador viejo vs header commiteado; las 20 filas numéricas eran
byte-idénticas) — documentado en `physics/README.md:74-83`. Tras este cambio
las filas SÍ cambian (es el punto), pero el rito sigue siendo el mismo:
diff de líneas sin `#`, no del archivo.

## 3. Bump de `model_ref`: `wu-attenuation@1` → `wu-attenuation@2-ve`

El sufijo `@2-ve` marca "segunda revisión, calibrada Venezuela". Valores
exactos a cambiar:

- `web/src/model.ts:36` — `GROUND_MOTION_MODEL_REF = "wu-attenuation@2-ve"`
- `net/scripts/scenarios.ts:49` — `MODEL_REF = "wu-attenuation@2-ve (Si & Midorikawa 1999 JMA-EEW chain + VREM regional factor k=-0.336563, fitted 2026-10; docs/calibration-results.md)"` y `:153` — `model: "wu-attenuation@2-ve"`
- `fixtures/scenarios/*.prediction.json` — vía regeneración (arriba)
- `schemas/provenance.schema.json:20` — texto de ejemplo del enum
- `docs/data-model.md:88,134` — ejemplos de provenance
- `web/README.md:137,273` — narrativa
- `docs/ground-motion.md:22` — el párrafo de derivados

(Nota: `wu-attenuation` como nombre familiar ya es inexacto — la forma
ganadora es la cadena Si-Midorikawa con factor regional, no el e-form de Wu.
Renombrar la familia a `sm-chain@2-ve` sería MÁS honesto pero rompe más
referencias; queda a juicio del humano. La propuesta mínima mantiene
`wu-attenuation@2-ve` como pidió el plan `docs/calibration-plan.md:75`.)

## 4. Qué stamps `calibrated` se justifican — y cuáles NO

### SÍ justificados por este fit

1. **`net/scripts/scenarios.ts:54`** — `calibrated: false` → `calibrated: true`
   en la provenance de ground-motion, **con el texto de reservas** (§5 abajo).
2. **`net/scripts/scenarios.ts:159`** — reemplazar el string
   `"NOT calibrated for Venezuela: ... site amplification fixed at 1.0 ..."`
   por la verdad nueva (propuesta textual en §5).
3. **`physics/shaking.ts:35-41`** — el párrafo "Note what this is NOT: it is
   not calibrated for Venezuela..." se reescribe: rama PGV calibrada
   (k = −0.336563 dex, 16 pares, 8 eventos, holdout 2018, reservas), rama PGA
   **sigue sin calibrar**.
4. **`physics/README.md:96-101`** — el caveat "Not calibrated for Venezuela"
   se sustituye por el calibrado-con-reservas; la frase "the honest route to a
   calibrated table is fitting DYFI-style felt reports" queda para el hueco
   que de verdad sigue abierto (intensidad sentida, sitio por sitio).
5. **`docs/ground-motion.md` §"Stated confidence"** — ídem.
6. **`web/README.md:137`** — el caveat del client-side, ídem.

### NO justificados (y por qué, para que nadie los encienda después)

1. **`config/nodes.json` — el `calibrated` por nodo.** Ese flag es del sensor
   de magnitud del picker: es lo que permite leer `m_uncalibrated: false` como
   magnitud calibrada (`net/src/node.ts:244-251, 571`; la nota del propio
   `config/nodes.json:8`: "setting it is a calibration claim"). **Este fit no
   tocó magnitudes de picker** (nada de τc, nada de MAG7tp3). Dejar ausente.
   La validación de un estimador de magnitud es el siguiente trabajo del plan
   (`docs/calibration-plan.md` §3).
2. **`event.magnitude.provenance.calibrated`** (`net/src/node.ts:598, 637`) —
   hereda del descriptor de nodo; por lo mismo: no se toca.
3. **El campo `pga` de `ShakingEstimate`.** La rama Taiwán sigue con
   `calibrated` de facto falso; si el shell muestra PGA, muestra la reserva.

## 5. Texto propuesto para el stamp calibrado (una sola verdad, citada en todos lados)

**OBSOLETO desde la ola 2 (§0):** cita el margen 7.2 % y el k −0.336563 del
estado ola-1, ambos ya sin valor publicable. Se conserva para mostrar la
estructura del stamp; el texto nuevo se redacta con los números del re-fit de
la ola 2.1.

> Calibrated for Venezuela 2026-10 by VREM/calibration: the operational
> Si & Midorikawa (1999) PGV600 chain with a single regional factor
> ×0.46072 (k = −0.336563 dex), fitted on 16 event×station PGV pairs
> (8 events M 5.5–7.5, IU.SDV + CU.GRGR, EarthScope waveforms 2001–2026),
> 2018 Carúpano M7.3 reserved as holdout (worst error ×3.6). Verdict
> `calibrated: true` = passes the pre-declared bar — NOT "calibration
> demonstrated": 7.2 % margin on the residual budget, 8 effective events,
> holdout extrapolates in depth, winner chosen on the same holdout. The
> Caracas valley has no local station and stays a blind zone; M > 7.5 has
> no data; the PGA branch remains uncalibrated. Receipts:
> docs/calibration-results.md, calibration/fit_results.json.

## 6. Drift documental que el cobro debe reconciliar (encontrado hoy, no arreglado)

Los docs dicen que la amplificación de sitio está **fijada en 1.0** y citan
`regions/ve/site.json` — que **no existe** en el repo; el código aplica
**×1.31** desde siempre del move:

- afirma 1.0: `docs/ground-motion.md:54-56`, `physics/README.md:96-98`,
  `shaking.ts:35-39`, `net/scripts/scenarios.ts:159`
- aplica 1.31: `shaking.ts:93`, `seismology.rs:84`
- referencia muerta: `regions/ve/site.json` (no hay tal archivo bajo `config/`)

El cobro reescribe esos párrafos de todos modos (§4); al hacerlo, el texto
queda alineado con el código — no al revés.

## 7. Precondiciones y checklist de revisión

Precondiciones del veredicto (`fit_results.json:99-106`,
`docs/calibration-results.md` §5): integrar k respetando el dominio cm/s (§1
de este documento — la trampa de los +2 dex) y reservar más eventos antes de
tratar el margen como asentado. Ninguna de las dos bloquea la revisión; la
segunda es trabajo posterior por diseño del protocolo.

**Precondición nueva, bloqueante (ola 2, §0):** corregir el bug de ganancia
de `build_dataset.py` (los 3 pares IU.SDV 2017–2018; recibos en
`_review_ola2/`), regenerar `pairs.csv` y re-ajustar. Hasta que eso exista,
este documento no se ejecuta — no hay constante ni veredicto vigente que
cobrar.

Checklist para el humano:

- [ ] **(OLA 2.1, BLOQUEANTE)** ¿Corregido el bug de ganancia, `pairs.csv`
      regenerado y re-fit corrido? Sin esto, el resto del checklist no se
      plantea.
- [ ] ¿Aprueba la constante `VE_REGIONAL_PGV_FACTOR = 0.46072` y su nombre?
      *(obsoleta tras la ola 2 — se re-planteará con el k del re-fit)*
- [ ] ¿Aprueba aplicar el factor DESPUÉS del ×1.31 de sitio (así se ajustó)?
- [ ] ¿`wu-attenuation@2-ve` o renombrar la familia (§3, nota)?
- [ ] ¿Las filas de corpus añadidas (§2)?
- [ ] ¿El texto del stamp (§5) y el alcance de los flips (§4)?
- [ ] ¿Re-graduación de la aceptación D3 con los números nuevos (§2)?

Después: UN commit que aplica `physics/` + regeneraciones + stamps, con los
nuevos goldens en el diff. Sin prisa: el fit ya está cobrado en
`calibration/`; esto solo decide cuándo cruza a producción.
# Propuesta de cobro al corpus de `physics/` — revisión humana antes de aplicar

**Status: PROPUESTA — CONGELADA desde la ola 2 (ver §0). Nada de esto está
aplicado.** Escrita 2026-10-13 tras el fit y la auditoría independiente
(`fit_results.json`, `docs/calibration-results.md`).
`physics/` no fue tocado hoy. Si el humano aprueba, esto se ejecuta como su
propio commit — el cobro del plan (`docs/calibration-plan.md` §4: "corpus +
golden regenerated, `model_ref` bumped, `calibrated: true` stamped **only
where the fit supports it**").

---

## 0. Actualización ola 2 (2026-10-14): el margen NO mejoró → el cobro queda CONGELADO

La ola 2 (`docs/calibration-results.md` §"Ola 2 (sensibilidades históricas)")
re-ajustó la misma cadena sobre **32 pares** (+14 de 9 eventos 2001–2013 con
sensibilidades históricas) y el veredicto **publicado bajó de `true` a
`partial`**: margen **+7.2 % → −15.4 %** (`fit_results.json:304`
`'margin_improved': false`; k −0.336563 → −0.471991, shift −0.1354 dex).
Regla del encargo: margen mejorado → subir de tono; margen no mejorado →
mantener conservadora. **Un margen negativo es lo más conservador que hay.
Consecuencias:**

1. **Nada cruza a `physics/` hoy.** Los flips `calibrated: true` de §4 y el
   stamp de §5 describían el estado ola-1 y quedaron **obsoletos**: con
   veredicto `partial` no hay stamp "true" que justificar.
2. **La constante de §1 quedó obsoleta dos veces.** El k ola-1
   (−0.336563 → ×0.46072) fue ajustado con 2 de sus 16 pares de entrenamiento
   mal-ganados y su peor residuo de holdout venía de un par mal-ganado. El k
   ola-2 publicado es **−0.471991 (×0.337295)** — y ni ese es definitivo, ver
   el punto 3.
3. **El empeoramiento es un artefacto demostrado, no evidencia nueva.** La
   auditoría independiente (`calibration/_review_ola2/audit_offline.py` +
   `audit_live.py`) probó que `build_dataset.py` aplica la sensibilidad STS-1
   de la época `loc 00` (5.5956e9) a 3 ventanas de IU.SDV 2017–2018 que el
   servicio sirve del stream `10.BHZ` STS-2 de 40 sps (ganancia propia
   3.2628e10) → PGV inflado ×5.83 (+0.77 dex) en us2000bivm, **us1000gez7 (el
   holdout)** y us1000gfc8. Corregidos esos 3 pares a la ganancia de su
   propio stream (misma criteristica): **ola 1 = +81.2 % y ola 2 = +92.0 %
   de margen, k limpio −0.5230, veredicto `true` en ambos.** El dataset
   engordado SÍ robustece la calibración; lo que degrada el veredicto
   publicado es el bug de ganancia de `build_dataset.py`, no la evidencia
   nueva.
4. **Recomendación actualizada: NO cobrar todavía.** El camino es una **ola
   2.1 dentro de `calibration/`**: corregir la resolución de ganancia de
   `build_dataset.py` (convención ola-1 declarada a propósito en
   `build_dataset.py:40-45`), regenerar `pairs.csv`, re-ajustar, y reabrir
   esta propuesta con el k limpio y el margen que de verdad salga. Lo del
   punto 3 es un contrafactual auditado, no un fit — no se cobra con él.

Las secciones §1–§7 se conservan como el rito correcto para el día del cobro:
la trampa del dominio cm/s (§1), la lista de regeneración (§2) y el bump de
`model_ref` (§3) no dependen del valor de la constante. Lo que cambia ese día:
la constante, el veredicto citado y el texto del stamp.

---

## 1. La única constante que cambia: el factor regional k

La forma ganadora `si-midorikawa-adjustment` congela TODA la cadena
operacional y añade **un solo factor multiplicativo**:

```
k_log10 = -0.336563   →   factor = 10^k = 0.46072     (fit_results.json:44-47)
```

> **OBSOLETA desde la ola 2 (§0):** este k ya no describe ningún estado
> publicable. El k publicado hoy es **−0.471991 (×0.337295)**
> (`fit_results.json:45-46`) y el k limpio proyectado por el contrafactual de
> corrección de ganancia es **−0.5230 (×0.3004)**. El mecanismo de esta
> sección sigue idéntico; la constante la fija el re-fit de la ola 2.1.

**Dónde vive hoy el código** — la rama PGV de `shaking.ts`:

```ts
// physics/shaking.ts:86-94  (el mismo cálculo, línea por línea, en seismology.rs:78-85)
const gpv600 = 10 ** (0.58 * magW + 0.0038 * depthKm - 1.29
    - Math.log10(x + 0.0028 * 10 ** (0.5 * magW)) - 0.002 * x);
const pgv = gpv600 * 1.31;                       // ← esta línea
return 2.68 + 1.72 * Math.log10(pgv);
```

**Cambio propuesto** (una línea por implementación, más la constante
documentada):

```ts
/**
 * Venezuela regional adjustment, fitted 2026-10 from 16 event×station PGV
 * pairs (8 events, IU.SDV + CU.GRGR; EarthScope waveforms) with the 2018
 * Carúpano M7.3 event reserved as holdout. k = -0.336563 dex.
 * Receipts: calibration/fit_results.json, docs/calibration-results.md.
 * DIMENSIONLESS: identical in cm/s or m/s — see the trap below.
 */
const VE_REGIONAL_PGV_FACTOR = 0.46072;

const pgv = gpv600 * 1.31 * VE_REGIONAL_PGV_FACTOR;   // shaking.ts:93, seismology.rs:84
```

### LA TRAMPA DEL DOMINIO cm/s — leer antes de integrar

`fit_results.json:46-47` dice que el factor "absorbe el paso cm/s→m/s
(−2 dex)". Eso es cierto **solo en la representación m/s del script de fit**
(`fit_model.py:190-193` multiplica la cadena por 10⁻² *antes* de ajustar k).
**No** significa que el archivo cm/s necesite re-aplicar 2 dex:

- ✅ Correcto: `pgv_cm_s × 0.46072` — el factor es adimensional y conmuta con
  la conversión de unidades.
- ❌ Incorrecto: `pgv_cm_s × 46.07` (= 10^(k+2)) — cuenta la conversión de
  unidades **dos veces**: sobre-predicción de ×100 = +2 dex exactos.

Verificación aritmética contra el holdout reservado (CU.GRGR, M 7.3,
D 146.8 km, R 250.8 km): cadena cruda 6.5419 cm/s × 0.46072 = **3.0140 cm/s**
= los `0.030139871 m/s` del JSON (`fit_results.json:74`). Cualquier
implementación que no reproduzca esa igualdad tiene la trampa activada.

Equivalentemente, en forma dex: sumar `k = -0.336563` al log10 del PGV final,
en cualquier unidad, es lo mismo que multiplicar por 0.46072.

### Efecto medible del cambio

- La intensidad de la rama PGV baja **1.72 × 0.336563 ≈ 0.579 bandas MMI**
  en todos los puntos donde la rama PGV está activa (el factor es global).
- La conmutación de ramas NO cambia: la decide la rama PGA antes de que la
  rama PGV corra (`shaking.ts:149-155`), y la rama PGA no se toca.
- **La rama PGA (Taiwán, 1.657·e^(1.533M)·r^−1.607) queda EXACTAMENTE igual y
  sigue sin calibrar.** Este fit es de PGV; la columna `pga_ms2_approx` no
  entró al ajuste. Cualquier stamp "calibrado" cubre shindo/MMI vía PGV, no el
  campo `pga` de `ShakingEstimate`.
- Todo lo demás queda congelado: 0.58, 0.0038, −1.29, 0.0028, 0.002, 1.31,
  Utsu, 2.68 + 1.72·log10 — cada uno con su recibo en
  `docs/physics-references.md` #1, #3–#5.
- **Piso X: no tocar.** El fit usó guardia de 1 km (`fit_model.py:71`), el
  código operativo usa 3 km (`shaking.ts:85`, `seismology.rs:78`); el piso
  **nunca se disparó** en el fit (`fit_results.json:107`) y la discrepancia es
  muerta en el dominio ajustado. Unificarlos es otro cambio, para otra
  decisión.

## 2. Qué hay que regenerar

| Artefacto | Acción | Comando |
|---|---|---|
| `physics/test/fixtures/attenuation-golden.tsv` | **regenerar completo** — las filas que activan la rama PGV cambian (shindo −0.579 bandas); las columnas `pga` e `hipocentralKm` y las filas sin rama PGV quedan igual | `bun run golden` desde `physics/` (`package.json`; `test/gen-golden.ts` es el único escritor) |
| `physics/test/fixtures/attenuation-corpus.tsv` | **extender**, no reescribir: las 25 entradas actuales son inputs y no cambian; añadir 2–3 filas que fijen el régimen calibrado (p.ej. `carupano-2018-holdout-grgr 10.7731 -62.9019 12.13237 -61.65407 146.82 7.3` y el mismo punto a distancia de IU.SDV) para que el contrato golden incluya el caso del holdout | edición manual del TSV de inputs |
| Ambas suites | `bun test` (44 tests JS) **y** `bun run test:rust` (13 del gemelo Rust) — el gemelo compila con `rustc --test`, ~1 s | desde `physics/` |
| `fixtures/scenarios/*.prediction.json` (2 archivos) | **regenerar**: el MMI predicho baja ~0.6 bandas y el `model_ref` cambia | `bun run scripts/scenarios.ts` desde `net/` |
| Aceptación D3 (`docs/ground-motion.md`) | **re-graduar**: la tabla de escenarios y el hallazgo "under-predicts by ~1.11 bands" cambian de carácter — la calibración mueve las predicciones hacia abajo; re-publicar el hallazgo con los números nuevos | re-corrida + reescritura de la sección |

Drift cosmético conocido: `bun run golden` reescribe 3 líneas de cabecera del
golden (generador viejo vs header commiteado; las 20 filas numéricas eran
byte-idénticas) — documentado en `physics/README.md:74-83`. Tras este cambio
las filas SÍ cambian (es el punto), pero el rito sigue siendo el mismo:
diff de líneas sin `#`, no del archivo.

## 3. Bump de `model_ref`: `wu-attenuation@1` → `wu-attenuation@2-ve`

El sufijo `@2-ve` marca "segunda revisión, calibrada Venezuela". Valores
exactos a cambiar:

- `web/src/model.ts:36` — `GROUND_MOTION_MODEL_REF = "wu-attenuation@2-ve"`
- `net/scripts/scenarios.ts:49` — `MODEL_REF = "wu-attenuation@2-ve (Si & Midorikawa 1999 JMA-EEW chain + VREM regional factor k=-0.336563, fitted 2026-10; docs/calibration-results.md)"` y `:153` — `model: "wu-attenuation@2-ve"`
- `fixtures/scenarios/*.prediction.json` — vía regeneración (arriba)
- `schemas/provenance.schema.json:20` — texto de ejemplo del enum
- `docs/data-model.md:88,134` — ejemplos de provenance
- `web/README.md:137,273` — narrativa
- `docs/ground-motion.md:22` — el párrafo de derivados

(Nota: `wu-attenuation` como nombre familiar ya es inexacto — la forma
ganadora es la cadena Si-Midorikawa con factor regional, no el e-form de Wu.
Renombrar la familia a `sm-chain@2-ve` sería MÁS honesto pero rompe más
referencias; queda a juicio del humano. La propuesta mínima mantiene
`wu-attenuation@2-ve` como pidió el plan `docs/calibration-plan.md:75`.)

## 4. Qué stamps `calibrated` se justifican — y cuáles NO

### SÍ justificados por este fit

1. **`net/scripts/scenarios.ts:54`** — `calibrated: false` → `calibrated: true`
   en la provenance de ground-motion, **con el texto de reservas** (§5 abajo).
2. **`net/scripts/scenarios.ts:159`** — reemplazar el string
   `"NOT calibrated for Venezuela: ... site amplification fixed at 1.0 ..."`
   por la verdad nueva (propuesta textual en §5).
3. **`physics/shaking.ts:35-41`** — el párrafo "Note what this is NOT: it is
   not calibrated for Venezuela..." se reescribe: rama PGV calibrada
   (k = −0.336563 dex, 16 pares, 8 eventos, holdout 2018, reservas), rama PGA
   **sigue sin calibrar**.
4. **`physics/README.md:96-101`** — el caveat "Not calibrated for Venezuela"
   se sustituye por el calibrado-con-reservas; la frase "the honest route to a
   calibrated table is fitting DYFI-style felt reports" queda para el hueco
   que de verdad sigue abierto (intensidad sentida, sitio por sitio).
5. **`docs/ground-motion.md` §"Stated confidence"** — ídem.
6. **`web/README.md:137`** — el caveat del client-side, ídem.

### NO justificados (y por qué, para que nadie los encienda después)

1. **`config/nodes.json` — el `calibrated` por nodo.** Ese flag es del sensor
   de magnitud del picker: es lo que permite leer `m_uncalibrated: false` como
   magnitud calibrada (`net/src/node.ts:244-251, 571`; la nota del propio
   `config/nodes.json:8`: "setting it is a calibration claim"). **Este fit no
   tocó magnitudes de picker** (nada de τc, nada de MAG7tp3). Dejar ausente.
   La validación de un estimador de magnitud es el siguiente trabajo del plan
   (`docs/calibration-plan.md` §3).
2. **`event.magnitude.provenance.calibrated`** (`net/src/node.ts:598, 637`) —
   hereda del descriptor de nodo; por lo mismo: no se toca.
3. **El campo `pga` de `ShakingEstimate`.** La rama Taiwán sigue con
   `calibrated` de facto falso; si el shell muestra PGA, muestra la reserva.

## 5. Texto propuesto para el stamp calibrado (una sola verdad, citada en todos lados)

**OBSOLETO desde la ola 2 (§0):** cita el margen 7.2 % y el k −0.336563 del
estado ola-1, ambos ya sin valor publicable. Se conserva para mostrar la
estructura del stamp; el texto nuevo se redacta con los números del re-fit de
la ola 2.1.

> Calibrated for Venezuela 2026-10 by VREM/calibration: the operational
> Si & Midorikawa (1999) PGV600 chain with a single regional factor
> ×0.46072 (k = −0.336563 dex), fitted on 16 event×station PGV pairs
> (8 events M 5.5–7.5, IU.SDV + CU.GRGR, EarthScope waveforms 2001–2026),
> 2018 Carúpano M7.3 reserved as holdout (worst error ×3.6). Verdict
> `calibrated: true` = passes the pre-declared bar — NOT "calibration
> demonstrated": 7.2 % margin on the residual budget, 8 effective events,
> holdout extrapolates in depth, winner chosen on the same holdout. The
> Caracas valley has no local station and stays a blind zone; M > 7.5 has
> no data; the PGA branch remains uncalibrated. Receipts:
> docs/calibration-results.md, calibration/fit_results.json.

## 6. Drift documental que el cobro debe reconciliar (encontrado hoy, no arreglado)

Los docs dicen que la amplificación de sitio está **fijada en 1.0** y citan
`regions/ve/site.json` — que **no existe** en el repo; el código aplica
**×1.31** desde siempre del move:

- afirma 1.0: `docs/ground-motion.md:54-56`, `physics/README.md:96-98`,
  `shaking.ts:35-39`, `net/scripts/scenarios.ts:159`
- aplica 1.31: `shaking.ts:93`, `seismology.rs:84`
- referencia muerta: `regions/ve/site.json` (no hay tal archivo bajo `config/`)

El cobro reescribe esos párrafos de todos modos (§4); al hacerlo, el texto
queda alineado con el código — no al revés.

## 7. Precondiciones y checklist de revisión

Precondiciones del veredicto (`fit_results.json:99-106`,
`docs/calibration-results.md` §5): integrar k respetando el dominio cm/s (§1
de este documento — la trampa de los +2 dex) y reservar más eventos antes de
tratar el margen como asentado. Ninguna de las dos bloquea la revisión; la
segunda es trabajo posterior por diseño del protocolo.

**Precondición nueva, bloqueante (ola 2, §0):** corregir el bug de ganancia
de `build_dataset.py` (los 3 pares IU.SDV 2017–2018; recibos en
`_review_ola2/`), regenerar `pairs.csv` y re-ajustar. Hasta que eso exista,
este documento no se ejecuta — no hay constante ni veredicto vigente que
cobrar.

Checklist para el humano:

- [ ] **(OLA 2.1, BLOQUEANTE)** ¿Corregido el bug de ganancia, `pairs.csv`
      regenerado y re-fit corrido? Sin esto, el resto del checklist no se
      plantea.
- [ ] ¿Aprueba la constante `VE_REGIONAL_PGV_FACTOR = 0.46072` y su nombre?
      *(obsoleta tras la ola 2 — se re-planteará con el k del re-fit)*
- [ ] ¿Aprueba aplicar el factor DESPUÉS del ×1.31 de sitio (así se ajustó)?
- [ ] ¿`wu-attenuation@2-ve` o renombrar la familia (§3, nota)?
- [ ] ¿Las filas de corpus añadidas (§2)?
- [ ] ¿El texto del stamp (§5) y el alcance de los flips (§4)?
- [ ] ¿Re-graduación de la aceptación D3 con los números nuevos (§2)?

Después: UN commit que aplica `physics/` + regeneraciones + stamps, con los
nuevos goldens en el diff. Sin prisa: el fit ya está cobrado en
`calibration/`; esto solo decide cuándo cruza a producción.


---

## ACTUALIZACIÓN ola 3 (2026-10-13 noche) — recomendación vigente: NO integrar todavía

El bug de ganancia se corrigió (`build_dataset.py`: la ganancia pertenece al
stream servido; `loc_served` en el CSV) y el dataset engordó a 32 pares /
18 eventos. Pero la reconciliación de cadenas quedó ABIERTA: la cadena interna
de `fit_model.py` y la fórmula publicada de Si-Midorikawa discrepan ~0.7 dex en
el holdout SDV (extrapolación en profundidad), y el LOO de dos implementaciones
se contradice (0/17 vs 17/17 flips — la del fit quedó documentada como bug).
**Recomendación: ola 4 = reconciliar la cadena con la fórmula publicada
(probablemente el tratamiento de X/D para eventos intermedio-profundos) + término
por estación o segundo evento reservado. Sólo entonces: regenerar corpus/golden
con `model_ref: wu-attenuation@2-ve` y stamp `calibrated: true` por estación
donde los residuos lo sostengan. `physics/` no se toca hasta entonces.**


---

## ACTUALIZACIÓN ola 3 (2026-10-13 noche) — la integración ahora está SOPORTADA por la evidencia

El bug de ganancia se corrigió (3 pares 2017-2018 de IU.SDV estaban inflados
x5.83) y el dataset engordó a 32 pares / 18 eventos. La "discrepancia entre la
cadena interna y la fórmula publicada" reportada brevemente fue RETIRADA: era
un artefacto de la observación inflada (el ajuste, la auditoría y un cálculo a
mano de la fórmula publicada ahora concuerdan al 4º decimal).

**Recomendación vigente: integrar con estas condiciones.**

1. `model_ref: wu-attenuation@2-ve` = cadena Si-Midorikawa congelada + ajuste
   regional log10 k = -0.523041 (x0.30).
2. DOMINIO: el k del fit vive en el marco m/s (la cadena del fit convierte
   cm/s -> m/s). En `physics/shaking.ts` (cm/s nativo) el ajuste equivalente
   es SUMAR +1.477041 dex al log10 del PGV de la cadena (=-0.523041 + 2).
   Pegar -0.523 directamente es el error de ~2 dex que la propuesta anterior
   ya advertía. Walkthrough unidad-por-unidad en el PR de integración.
3. Regenerar corpus + golden con los stamps `calibrated: true` y la nota de
   validez: ajuste regional sobre 32 pares / 17 eventos de entrenamiento,
   holdout = Carúpano 2018 (residuos +0.048/-0.022 dex).
4. Reservas que quedan declaradas en el doc de resultados: Caracas sin
   estación local, M>7.5 extrapola, convención de ventana propia.


---

## ACTUALIZACIÓN final (integración aplicada) — CORRECCIÓN de esta propia propuesta

El punto 2 de la recomendación anterior contenía un ERROR de mi parte: decía
"sumar +1.477041 dex en el marco cm/s". El ajuste es MULTIPLICATIVO (x0.29987
= 10^-0.523041) y por tanto INVARIANTE de unidad: se aplica x0.29987 al PGV de
la cadena en cm/s, m/s o lo que sea — no hay "+1.477" que sumar. Esa fue
exactamente la trampa que el walkthrough unidad-por-unidad debía cazar, y la
cazó en casa.

**Estado: INTEGRADA** en `physics/shaking.ts` y `physics/seismology.rs`
(factor regional x0.29987, dominio R_hypo >= 72 km, taper log-lineal 30-72 km,
campo cercano < 30 km intacto), corpus + golden regenerados, ambas
implementaciones de acuerdo (44/44 JS, 13/13 Rust), predicciones de escenario
regeneradas (D3 acceptance PASS).
