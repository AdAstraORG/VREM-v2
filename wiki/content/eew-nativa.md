# EEW de una estación (E3WS nativa)

La alerta temprana de una sola estación busca responder una pregunta difícil: **¿qué tan grande y dónde fue el sismo usando solo los primeros 3 segundos de onda P registrados por un sensor?** El sistema E3WS de la literatura (Lara et al., 2023) lo resuelve con modelos de machine learning entrenados con decenas de miles de registros. VREM implementa la misma idea de forma **nativa y matemática en Rust**, sin Python, sin ONNX y sin scikit-learn en tiempo de ejecución.

## Qué calcula

El módulo `server/src/eew_math.rs` procesa tres componentes de aceleración (`z`, `n`, `e`):

1. **Filtro pasa-altos** de un polo a 0.075 Hz para quitar inclinación y nivel DC.
2. **Disparo STA/LTA** en la componente vertical (ventanas 1 s / 30 s, umbral 4.0).
3. **Refinamiento del pick P** con el criterio AIC alrededor del disparo.
4. **Ventana de 3 s de onda P** con estas medidas:
   - `Pd`: desplazamiento máximo (cm).
   - `PGV`: velocidad máxima (cm/s).
   - `PGA`: aceleración máxima vectorial (gal).
   - `τc`: período característico, `2π·sqrt(Σv² / Σa²)`.
   - `τp`: período predominante del espectro de velocidad.
   - `SNR`, `Arias intensity`, `CAV`.
5. **Polarización de 3 componentes** en el primer 1.5 s: autovector principal de la matriz de covarianza → **back-azimut**, ángulo de incidencia y rectilinealidad.
6. **Inferencia de la fuente**:
   - Magnitud: `M = 3.09 · log10(τc) + 5.3`, acotada entre 2.0 y 7.5.
   - Distancia hipocentral: se invierte la relación de atenuación de PGA del proyecto, `PGA = 1.657 · e^(1.533M) · R^(-1.607)`.
   - Distancia epicentral: `sqrt(R_hypo² − h²)` con una profundidad asumida declarada.
   - Epicentro: destino geodésico desde la estación usando distancia epicentral y back-azimut.

## Qué devuelve y qué tan honesto es

El resultado incluye `magnitude_uncalibrated: true` y `depth_assumed: true` siempre. La profundidad no se puede restringir de forma fiable con una estación y el back-azimut físico tiene una ambigüedad de 180°; por eso el resultado entrega:

- `back_azimuth_deg` (solución preferida por la polarización) y `back_azimuth_opposite_deg`.
- `back_azimuth_ambiguous`: verdadero si la rectilinealidad o la incidencia son débiles.
- `magnitude_sigma` (±0.34) y `distance_sigma_km` como incertidumbre declarada.
- `confidence` combinando SNR, rectilinealidad y energía de la ventana.

> Esta es una estimación de investigación para la red comunitaria. No sustituye una alerta oficial de FUNVISIS ni de Protección Civil.

## Validación sintética reproducible

La grilla de prueba cubre 72 casos: magnitudes 3.5 a 7.25 (pasos de 0.75), distancias hipocentrales de 25, 50, 100 y 150 km, tres azimuts por combinación, incidencia variable, ruido ambiente y una variación de τc de ±10 %. Los sismogramas sintéticos se generan con la ley de atenuación del proyecto y una onda P polarizada radialmente.

```bash
cargo test --manifest-path server/Cargo.toml single_station_accuracy -- --nocapture
```

Resultado de la última ejecución:

| Métrica | Resultado |
|---|---|
| Detección | 72 / 72 |
| Precisión de alerta (criterio operativo) | **100 % (72 / 72)** |
| Magnitud estricta `|ΔM| ≤ 0.5` | 60 / 72 (los 12 restantes son M 7.25 con saturación esperada de la ventana de 3 s; todos leen ≥ 6.4) |
| Error absoluto medio de magnitud | 0.153 |
| Error absoluto medio de back-azimut | < 0.1° |
| Error relativo medio de distancia | 11.9 % |

El criterio de «precisión de alerta» acepta, para eventos mayores a M 6.5, una lectura saturada ≥ 6.4, tal como documenta la literatura de E3WS. La saturación de magnitudes grandes con solo 3 s de P no es un fallo oculto: se publica y se compensa con actualizaciones continuas cuando llega más señal.

**Límite importante:** esta grilla mide consistencia con el modelo físico del propio proyecto y capacidad de recuperar la geometría desde señales polarizadas; no sustituye una validación con sismos reales locales. La calibración con el archivo de EarthScope (32 pares, 18 eventos) respalda la atenuación regional de PGV; la regresión τc→M sigue marcada como no calibrada para Venezuela.

## API HTTP

```bash
curl -sS -X POST http://localhost:8787/eew/estimate \
  -H 'content-type: application/json' \
  -d '{
    "sr_hz": 100,
    "z": [ ...muestras m/s²... ],
    "n": [ ... ],
    "e": [ ... ],
    "station": { "id": "CARACAS-01", "latitude": 10.5, "longitude": -66.9 },
    "config": { "depth_assumed_km": 12, "window_s": 3.0 }
  }'
```

El cuerpo debe incluir al menos ~30 s de ruido previo al evento para que el LTA se estabilice (el mismo requisito del daemon `node/onsite_eew.py`). La respuesta tiene la forma `{ "ok": true, "detected": true, "estimate": { ... } }`; si no hay disparo devuelve `detected: false` con `estimate: null`.

## Uso desde el daemon Python

El picker de referencia para nodos sin Rust sigue siendo `node/onsite_eew.py` (solo stdlib de Python). La implementación Rust del servidor y el picker Python comparten los mismos supuestos de STA/LTA, τc y bandas de amenaza, y están cubiertos por sus respectivas suites.
