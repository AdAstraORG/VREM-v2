# Propuesta de cobro al corpus de `physics/` — revisión humana antes de aplicar

**Status: PROPUESTA. Nada de esto está aplicado.** Escrita 2026-10-13 tras el
fit y la auditoría independiente (`fit_results.json`, `docs/calibration-results.md`).
`physics/` no fue tocado hoy. Si el humano aprueba, esto se ejecuta como su
propio commit — el cobro del plan (`docs/calibration-plan.md` §4: "corpus +
golden regenerated, `model_ref` bumped, `calibrated: true` stamped **only
where the fit supports it**").

---

## 1. La única constante que cambia: el factor regional k

La forma ganadora `si-midorikawa-adjustment` congela TODA la cadena
operacional y añade **un solo factor multiplicativo**:

```
k_log10 = -0.336563   →   factor = 10^k = 0.46072     (fit_results.json:44-47)
```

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

Checklist para el humano:

- [ ] ¿Aprueba la constante `VE_REGIONAL_PGV_FACTOR = 0.46072` y su nombre?
- [ ] ¿Aprueba aplicar el factor DESPUÉS del ×1.31 de sitio (así se ajustó)?
- [ ] ¿`wu-attenuation@2-ve` o renombrar la familia (§3, nota)?
- [ ] ¿Las filas de corpus añadidas (§2)?
- [ ] ¿El texto del stamp (§5) y el alcance de los flips (§4)?
- [ ] ¿Re-graduación de la aceptación D3 con los números nuevos (§2)?

Después: UN commit que aplica `physics/` + regeneraciones + stamps, con los
nuevos goldens en el diff. Sin prisa: el fit ya está cobrado en
`calibration/`; esto solo decide cuándo cruza a producción.
